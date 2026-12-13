import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AppEnv } from '../../apps/api/src/env.ts';

interface PreparedBinding {
  sql: string;
  params: SQLInputValue[];
}

function toSqlParams(values: unknown[]): SQLInputValue[] {
  return values.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
    if (v instanceof Uint8Array) return v;
    return String(v);
  });
}

function makeMeta(changes = 0): D1Meta & Record<string, unknown> {
  return {
    duration: 0.1,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: 0,
    changed_db: changes > 0,
    changes,
  };
}

class SqliteD1PreparedStatement {
  private readonly db: DatabaseSync;
  public readonly sql: string;
  public readonly params: SQLInputValue[];

  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.db, this.sql, toSqlParams(values)) as unknown as D1PreparedStatement;
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.params);
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] ?? null) as T | null;
    }
    return row as unknown as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const res = stmt.run(...this.params);
    const changes = Number(res.changes ?? 0);
    return {
      results: [] as T[],
      success: true,
      meta: makeMeta(changes),
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as unknown as T[];
    return {
      results: rows,
      success: true,
      meta: makeMeta(0),
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params);
    return rows.map((r) => Object.values(r)) as unknown as T[];
  }
}

export class SqliteD1Adapter {
  public readonly rawDb: DatabaseSync;

  constructor(schemaSql?: string) {
    this.rawDb = new DatabaseSync(':memory:');
    this.rawDb.exec('PRAGMA foreign_keys = ON;');
    if (schemaSql) {
      this.rawDb.exec(schemaSql);
    }
  }

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.rawDb, query) as unknown as D1PreparedStatement;
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.rawDb.exec('BEGIN IMMEDIATE;');
    try {
      for (const rawStmt of statements) {
        const s = rawStmt as unknown as PreparedBinding;
        const compiled = this.rawDb.prepare(s.sql);
        const trimmed = s.sql.trim().toUpperCase();
        if (trimmed.startsWith('SELECT') || trimmed.startsWith('WITH')) {
          const rows = compiled.all(...s.params) as unknown as T[];
          results.push({ results: rows, success: true, meta: makeMeta(0) });
        } else {
          const info = compiled.run(...s.params);
          results.push({ results: [] as T[], success: true, meta: makeMeta(Number(info.changes ?? 0)) });
        }
      }
      this.rawDb.exec('COMMIT;');
      return results;
    } catch (err) {
      this.rawDb.exec('ROLLBACK;');
      throw err;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    this.rawDb.exec(query);
    return { count: 1, duration: 0.1 };
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }

  close(): void {
    this.rawDb.close();
  }
}

export class MemoryKvAdapter {
  private readonly store = new Map<string, { value: string | Uint8Array; expiresAtMs: number | null; metadata?: unknown }>();

  async get(key: string, type?: 'text' | 'json' | 'arrayBuffer' | 'stream' | { type?: string }): Promise<unknown> {
    const item = this.store.get(key);
    if (!item) return null;
    if (item.expiresAtMs !== null && Date.now() >= item.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    const mode = typeof type === 'string' ? type : type?.type ?? 'text';
    if (mode === 'arrayBuffer') {
      if (item.value instanceof Uint8Array) {
        return item.value.buffer.slice(item.value.byteOffset, item.value.byteOffset + item.value.byteLength);
      }
      const enc = new TextEncoder().encode(item.value);
      return enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength);
    }
    if (mode === 'json') {
      const str = item.value instanceof Uint8Array ? new TextDecoder().decode(item.value) : item.value;
      return JSON.parse(str);
    }
    return item.value instanceof Uint8Array ? new TextDecoder().decode(item.value) : item.value;
  }

  async getWithMetadata(key: string, type?: 'text' | 'json' | 'arrayBuffer' | { type?: string }): Promise<{ value: unknown; metadata: unknown }> {
    const item = this.store.get(key);
    if (!item) return { value: null, metadata: null };
    if (item.expiresAtMs !== null && Date.now() >= item.expiresAtMs) {
      this.store.delete(key);
      return { value: null, metadata: null };
    }
    const value = await this.get(key, type);
    return { value, metadata: item.metadata ?? null };
  }

  async put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView,
    options?: { expirationTtl?: number; metadata?: unknown }
  ): Promise<void> {
    const expiresAtMs = options?.expirationTtl ? Date.now() + options.expirationTtl * 1000 : null;
    let stored: string | Uint8Array;
    if (typeof value === 'string') {
      stored = value;
    } else if (value instanceof ArrayBuffer) {
      stored = new Uint8Array(value.slice(0));
    } else {
      stored = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    }
    this.store.set(key, { value: stored, expiresAtMs, metadata: options?.metadata });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  asKv(): KVNamespace {
    return this as unknown as KVNamespace;
  }
}

export function createTestEnv(): { env: AppEnv; db: SqliteD1Adapter; kv: MemoryKvAdapter; drKv: MemoryKvAdapter } {
  const schema1 = readFileSync(resolve('migrations/0001_initial_enterprise_schema.sql'), 'utf8');
  const schema3 = readFileSync(resolve('migrations/0003_phase3_domains_webhooks_outbox.sql'), 'utf8');
  const schema4 = readFileSync(resolve('migrations/0004_phase4_zreports_inventory_reservations_wallet.sql'), 'utf8');
  const schema5 = readFileSync(resolve('migrations/0005_phase5_edge_ingress_inbox_broadcasts.sql'), 'utf8');
  const schema6 = readFileSync(resolve('migrations/0006_phase6_web_push_alerts.sql'), 'utf8');
  const schema7 = readFileSync(resolve('migrations/0007_phase7_agency_revenue_funnel.sql'), 'utf8');
  const schema8 = readFileSync(resolve('migrations/0008_security_2fa_and_prompt_shield.sql'), 'utf8');
  const schema9 = readFileSync(resolve('migrations/0009_password_reset_and_recovery_contact.sql'), 'utf8');
  const schema10 = readFileSync(resolve('migrations/0010_stage3_plan_quotas_and_wa_vault.sql'), 'utf8');
  const schema11 = readFileSync(resolve('migrations/0011_phase8_visuals_catalog_profile.sql'), 'utf8');
  const schema12 = readFileSync(resolve('migrations/0012_phase10_pos_bom_blind_stock.sql'), 'utf8');
  const schema13 = readFileSync(resolve('migrations/0013_phase11_procurement_grn_etims.sql'), 'utf8');
  const schema14 = readFileSync(resolve('migrations/0014_phase12_hr_payroll_opex_pnl.sql'), 'utf8');
  const schema15 = readFileSync(resolve('migrations/0015_phase14_card_gateways_and_onboarding.sql'), 'utf8');
  const schema16 = readFileSync(resolve('migrations/0016_phase15_multi_industry_business_os.sql'), 'utf8');
  const schema17 = readFileSync(resolve('migrations/0017_phase16_odoo_killer_master_suite.sql'), 'utf8');
  const schema18 = readFileSync(resolve('migrations/0018_phase17_central_agency_ads_and_command.sql'), 'utf8');
  const db = new SqliteD1Adapter(
    `${schema1}\n${schema3}\n${schema4}\n${schema5}\n${schema6}\n${schema7}\n${schema8}\n${schema9}\n${schema10}\n${schema11}\n${schema12}\n${schema13}\n${schema14}\n${schema15}\n${schema16}\n${schema17}\n${schema18}`
  );
  const kv = new MemoryKvAdapter();
  const drKv = new MemoryKvAdapter();

  const env: AppEnv = {
    DB: db.asD1(),
    RATE_LIMIT_KV: kv.asKv(),
    DR_BACKUP_KV: drKv.asKv(),
    ENVIRONMENT: 'test',
    ALLOWED_ORIGINS: 'https://7starlabs.com,https://www.7starlabs.com,https://app.7starlabs.com',
    ACCESS_TOKEN_TTL_SECONDS: '900',
    REFRESH_TOKEN_TTL_SECONDS: '604800',
    JWT_SIGNING_SECRET: 'test-enterprise-jwt-signing-secret-256bit-key-0123456789abcdef',
    TENANT_VAULT_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    OPS_TELEMETRY_TOKEN: 'test_ops_telemetry_token_0123456789abcdef0123456789abcdef',
    PLATFORM_API_ORIGIN: 'https://api.7starlabs.com',
    PLATFORM_BASE_DOMAIN: '7starlabs.com',
  };

  return { env, db, kv, drKv };
}
