import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DomainError, type PrincipalId, type TenantId } from '@7star/contracts';

export interface SqlQueryResult<TRow = Record<string, unknown>> {
  readonly rows: TRow[];
  readonly rowCount: number | null;
}

export interface TransactionalDbClient {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<SqlQueryResult<TRow>>;
  release(): void;
}

export interface DbPoolLike {
  connect(): Promise<TransactionalDbClient>;
}

export interface SqlMigrationArtifact {
  readonly version: string;
  readonly filename: string;
  readonly sql: string;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = resolve(currentDir, '..', 'migrations');

export function loadOrderedSqlMigrations(migrationsDir = MIGRATIONS_DIR): SqlMigrationArtifact[] {
  const files = readdirSync(migrationsDir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(f))
    .sort((a, b) => a.localeCompare(b));

  return files.map((filename) => {
    const version = filename.split('_')[0]!;
    const sql = readFileSync(join(migrationsDir, filename), 'utf8');
    return { version, filename, sql };
  });
}

/**
 * Executes `fn` inside an atomic PostgreSQL transaction pinned to a single
 * tenant via `set_config('app.tenant_id', tenantId, true)`.
 *
 * Because `is_local = true`, tenant context automatically expires on COMMIT/ROLLBACK
 * and can never leak across pooled PgBouncer connections.
 */
export async function withTenantTransaction<T>(
  pool: DbPoolLike,
  tenantId: TenantId,
  fn: (tx: TransactionalDbClient) => Promise<T>
): Promise<T> {
  const cleanTenant = tenantId.trim();
  if (!cleanTenant) {
    throw new DomainError(400, 'MISSING_TENANT_CONTEXT', 'Tenant context is required for tenant-scoped DB operations.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.tenant_id', $1, true),
              set_config('app.is_hq_admin', 'false', true),
              set_config('role', 'sevenstar_tenant_app', true)`,
      [cleanTenant]
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes `fn` inside an atomic PostgreSQL transaction authorized for
 * 7Star Labs HQ cross-tenant administration (`app.is_hq_admin = 'true'`).
 */
export async function withHqAdminTransaction<T>(
  pool: DbPoolLike,
  actorPrincipalId: PrincipalId,
  fn: (tx: TransactionalDbClient) => Promise<T>
): Promise<T> {
  const cleanActor = actorPrincipalId.trim();
  if (!cleanActor) {
    throw new DomainError(401, 'MISSING_HQ_ACTOR', 'HQ admin principal ID is required.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.is_hq_admin', 'true', true), set_config('app.tenant_id', '', true), set_config('app.actor_id', $1, true)`,
      [cleanActor]
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Applies numbered forward-only SQL migrations atomically under a PostgreSQL
 * transaction-level advisory lock.
 */
export async function applyPendingMigrations(pool: DbPoolLike): Promise<string[]> {
  const migrations = loadOrderedSqlMigrations();
  const appliedNow: string[] = [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(7007007001)`);
    await client.query(`CREATE SCHEMA IF NOT EXISTS platform`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS platform.schema_migrations (
        version TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const existing = await client.query<{ version: string }>(`SELECT version FROM platform.schema_migrations`);
    const seen = new Set(existing.rows.map((r) => r.version));

    for (const m of migrations) {
      if (seen.has(m.version)) continue;
      await client.query(m.sql);
      await client.query(
        `INSERT INTO platform.schema_migrations (version, filename) VALUES ($1, $2)`,
        [m.version, m.filename]
      );
      appliedNow.push(m.filename);
    }

    await client.query('COMMIT');
    return appliedNow;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
