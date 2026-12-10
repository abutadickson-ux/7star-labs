import {
  asPrincipalId,
  DomainError,
  type ClusterHeartbeatIngestInput,
  type DrBackupRunReportInput,
  type RegisterVapidSubscriptionInput,
} from '@7star/contracts';
import {
  assertHqFounderAccess,
  base64UrlToBytes,
  bytesToBase64Url,
  randomHex,
  recordAuditLog,
  sha256Hex,
  timingSafeEqualStr,
  type AuthenticatedSession,
  type RequestAuditMeta,
} from '@7star/auth';
import {
  applyPendingMigrations,
  withHqAdminTransaction,
  type DbPoolLike,
} from '@7star/db';
import type { VaultKeyConfig } from '@7star/vault';

const enc = new TextEncoder();
const dec = new TextDecoder();
const DR_ENVELOPE_PREFIX = '7star-dr-gcm-v1';

/**
 * Compile-time whitelisted table DAG in strict foreign-key dependency order.
 * Never accepts user-supplied table names.
 */
const DR_SNAPSHOT_TABLES = [
  { schema: 'platform', table: 'principals' },
  { schema: 'hq', table: 'clients' },
  { schema: 'hq', table: 'leads' },
  { schema: 'hq', table: 'product_tenants' },
  { schema: 'hq', table: 'subscriptions' },
  { schema: 'hq', table: 'invoices' },
  { schema: 'hq', table: 'payment_attempts' },
  { schema: 'hq', table: 'payment_ledger' },
  { schema: 'platform', table: 'mfa_totp' },
  { schema: 'platform', table: 'credential_vault' },
  { schema: 'platform', table: 'processed_webhook_events' },
  { schema: 'hospitality', table: 'tenants' },
  { schema: 'hospitality', table: 'tenant_quotas' },
  { schema: 'hospitality', table: 'staff_memberships' },
  { schema: 'hospitality', table: 'venue_zones' },
  { schema: 'hospitality', table: 'catalog_items' },
  { schema: 'hospitality', table: 'guests' },
  { schema: 'hospitality', table: 'orders' },
  { schema: 'hospitality', table: 'order_items' },
  { schema: 'hospitality', table: 'payment_attempts' },
  { schema: 'hospitality', table: 'payment_ledger' },
  { schema: 'hospitality', table: 'station_tickets' },
  { schema: 'hospitality', table: 'reservations' },
  { schema: 'hospitality', table: 'wa_threads' },
  { schema: 'hospitality', table: 'wa_messages' },
  { schema: 'hospitality', table: 'wa_templates' },
  { schema: 'hospitality', table: 'wa_campaigns' },
  { schema: 'hospitality', table: 'blocked_senders' },
] as const;

export interface OffHostDrStorageAdapter {
  readonly providerName: string;
  putEncryptedSnapshot(key: string, encryptedEnvelope: string): Promise<void>;
  getEncryptedSnapshot(key: string): Promise<string | null>;
}

export interface OpsAndDrConfig {
  readonly opsTelemetryToken?: string | undefined;
  readonly drMasterKey?: string | undefined;
  readonly vault: VaultKeyConfig;
}

interface LogicalDatabaseSnapshot {
  readonly formatVersion: 1;
  readonly stamp: string;
  readonly exportedAtIso: string;
  readonly metrics: {
    readonly totalClients: number;
    readonly totalProductTenants: number;
    readonly hqLedgerTotalKes: number;
    readonly hospitalityLedgerTotalKes: number;
  };
  readonly tables: Readonly<Record<string, readonly Record<string, unknown>[]>>;
}

async function deriveDrAesGcmKey(
  masterSecret: string,
  stamp: string,
  usages: ('encrypt' | 'decrypt')[]
): Promise<CryptoKey> {
  const clean = masterSecret.trim();
  if (clean.length < 32) {
    throw new DomainError(
      503,
      'DR_ENCRYPTION_KEY_TOO_SHORT',
      'Off-host DR encryption key must be at least 32 characters.'
    );
  }
  const ikmRaw = enc.encode(clean);
  const ikmBuf = new ArrayBuffer(ikmRaw.byteLength);
  new Uint8Array(ikmBuf).set(ikmRaw);

  const hkdfKey = await crypto.subtle.importKey('raw', ikmBuf, 'HKDF', false, ['deriveKey']);
  const saltRaw = enc.encode('7star-labs-offhost-dr-hkdf-salt-v1');
  const saltBuf = new ArrayBuffer(saltRaw.byteLength);
  new Uint8Array(saltBuf).set(saltRaw);

  const infoRaw = enc.encode(`7star:dr:snapshot:v1:${stamp}`);
  const infoBuf = new ArrayBuffer(infoRaw.byteLength);
  new Uint8Array(infoBuf).set(infoRaw);

  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: saltBuf, info: infoBuf },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  );
}

export async function encryptDrSnapshotEnvelope(params: {
  readonly masterKey: string;
  readonly stamp: string;
  readonly plaintextJson: string;
}): Promise<string> {
  const key = await deriveDrAesGcmKey(params.masterKey, params.stamp, ['encrypt']);
  const ivBuf = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuf);
  crypto.getRandomValues(iv);

  const aadRaw = enc.encode(`7star:dr:aad:v1:${params.stamp}`);
  const aadBuf = new ArrayBuffer(aadRaw.byteLength);
  new Uint8Array(aadBuf).set(aadRaw);

  const ptRaw = enc.encode(params.plaintextJson);
  const ptBuf = new ArrayBuffer(ptRaw.byteLength);
  new Uint8Array(ptBuf).set(ptRaw);

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBuf, additionalData: aadBuf, tagLength: 128 },
    key,
    ptBuf
  );

  return `${DR_ENVELOPE_PREFIX}.${params.stamp}.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipherBuf))}`;
}

export async function decryptDrSnapshotEnvelope(params: {
  readonly masterKey: string;
  readonly expectedStamp: string;
  readonly envelope: string;
}): Promise<string> {
  const parts = params.envelope.trim().split('.');
  if (
    parts.length !== 4 ||
    parts[0] !== DR_ENVELOPE_PREFIX ||
    parts[1] !== params.expectedStamp ||
    !parts[2] ||
    !parts[3]
  ) {
    throw new DomainError(500, 'DR_ENVELOPE_MALFORMED', 'Malformed or stamp-mismatched DR ciphertext envelope.');
  }

  const key = await deriveDrAesGcmKey(params.masterKey, params.expectedStamp, ['decrypt']);
  try {
    const iv = base64UrlToBytes(parts[2]);
    const cipher = base64UrlToBytes(parts[3]);
    if (iv.byteLength !== 12 || cipher.byteLength <= 16) {
      throw new Error('Invalid IV or GCM tag size');
    }
    const aadRaw = enc.encode(`7star:dr:aad:v1:${params.expectedStamp}`);
    const aadBuf = new ArrayBuffer(aadRaw.byteLength);
    new Uint8Array(aadBuf).set(aadRaw);

    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv.buffer, additionalData: aadBuf, tagLength: 128 },
      key,
      cipher.buffer
    );
    return dec.decode(plainBuf);
  } catch {
    throw new DomainError(
      500,
      'DR_SNAPSHOT_DECRYPT_FAILED',
      'DR snapshot AES-256-GCM authentication failed (wrong key or tampered ciphertext).'
    );
  }
}

function formatUtcDrStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export class OpsAndDrService {
  private readonly pool: DbPoolLike;
  private readonly cfg: OpsAndDrConfig;

  constructor(pool: DbPoolLike, cfg: OpsAndDrConfig) {
    this.pool = pool;
    this.cfg = cfg;
  }

  private get drEncryptionSecret(): string {
    return this.cfg.drMasterKey ?? this.cfg.vault.masterKey;
  }

  public async assertValidOpsToken(providedHeader: string): Promise<void> {
    const expected = (this.cfg.opsTelemetryToken ?? '').trim();
    if (expected.length < 32) {
      throw new DomainError(
        503,
        'OPS_TELEMETRY_TOKEN_UNCONFIGURED',
        'OPS_TELEMETRY_TOKEN must be configured with at least 32 characters.'
      );
    }
    const cleanProvided = providedHeader.trim();
    if (!cleanProvided || !(await timingSafeEqualStr(cleanProvided, expected))) {
      throw new DomainError(401, 'INVALID_OPS_TELEMETRY_TOKEN', 'Invalid X-7Star-Ops-Token header.');
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Authenticated Cluster Telemetry Heartbeat Ingestion & HQ Ops View
  // ---------------------------------------------------------------------------
  public async ingestClusterHeartbeat(params: {
    readonly opsTokenHeader: string;
    readonly input: ClusterHeartbeatIngestInput;
    readonly meta: RequestAuditMeta;
  }) {
    await this.assertValidOpsToken(params.opsTokenHeader);

    const d = params.input;
    let status: 'healthy' | 'warning' | 'critical' = 'healthy';
    if (!d.postgresOk || !d.pgbouncerOk || !d.coreApiOk || d.diskUsedPct >= 90 || d.memUsedPct >= 92) {
      status = 'critical';
    } else if (d.diskUsedPct >= 80 || d.memUsedPct >= 82 || d.edgeBufferedWebhooks > 0) {
      status = 'warning';
    }

    return withHqAdminTransaction(
      this.pool,
      asPrincipalId('sys_ops_heartbeat'),
      async (tx) => {
        const ins = await tx.query<{ id: string; recorded_at: Date | string }>(
          `INSERT INTO hq.cluster_heartbeats (
             node_id, environment, postgres_ok, pgbouncer_ok, core_api_ok,
             disk_used_pct, mem_used_pct, active_db_connections, edge_buffered_webhooks,
             status, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id::text, recorded_at`,
          [
            d.nodeId,
            d.environment,
            d.postgresOk,
            d.pgbouncerOk,
            d.coreApiOk,
            d.diskUsedPct,
            d.memUsedPct,
            d.activeDbConnections,
            d.edgeBufferedWebhooks,
            status,
            d.notes,
          ]
        );

        if (status === 'critical') {
          await recordAuditLog(tx, {
            productSlug: null,
            tenantId: null,
            actorPrincipalId: null,
            actorRole: 'ops_daemon',
            action: 'hq.cluster_heartbeat_critical',
            resourceType: 'cluster_node',
            resourceId: d.nodeId,
            meta: params.meta,
            details: {
              postgresOk: d.postgresOk,
              pgbouncerOk: d.pgbouncerOk,
              coreApiOk: d.coreApiOk,
              diskUsedPct: d.diskUsedPct,
              memUsedPct: d.memUsedPct,
            },
          });
        }

        return {
          heartbeatId: ins.rows[0]!.id,
          nodeId: d.nodeId,
          status,
          recordedAt: ins.rows[0]!.recorded_at,
        };
      }
    );
  }

  public async recordExternalDrRunReport(params: {
    readonly opsTokenHeader: string;
    readonly input: DrBackupRunReportInput;
    readonly meta: RequestAuditMeta;
  }) {
    await this.assertValidOpsToken(params.opsTokenHeader);
    const r = params.input;

    return withHqAdminTransaction(
      this.pool,
      asPrincipalId('sys_ops_dr_daemon'),
      async (tx) => {
        const res = await tx.query<{ run_id: string }>(
          `INSERT INTO hq.dr_backup_runs (
             stamp, primary_db_bytes, primary_db_sha256, cipher, offhost_provider,
             offhost_ok, restore_verified, restored_tables_count, restored_rows_count, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (stamp) DO UPDATE SET
             offhost_ok = EXCLUDED.offhost_ok,
             restore_verified = EXCLUDED.restore_verified,
             restored_tables_count = EXCLUDED.restored_tables_count,
             restored_rows_count = EXCLUDED.restored_rows_count,
             notes = EXCLUDED.notes
           RETURNING run_id::text`,
          [
            r.stamp,
            r.primaryDbBytes,
            r.primaryDbSha256,
            r.cipher,
            r.offhostProvider,
            r.offhostOk,
            r.restoreVerified,
            r.restoredTablesCount,
            r.restoredRowsCount,
            r.notes,
          ]
        );

        await recordAuditLog(tx, {
          productSlug: null,
          tenantId: null,
          actorPrincipalId: null,
          actorRole: 'ops_dr_daemon',
          action: 'hq.dr_backup_run_recorded',
          resourceType: 'dr_backup_run',
          resourceId: r.stamp,
          meta: params.meta,
          details: {
            offhostOk: r.offhostOk,
            restoreVerified: r.restoreVerified,
            primaryDbBytes: r.primaryDbBytes,
          },
        });

        return {
          runId: res.rows[0]!.run_id,
          stamp: r.stamp,
          offhostOk: r.offhostOk,
          restoreVerified: r.restoreVerified,
        };
      }
    );
  }

  public async getHqOpsHealthSummary(session: AuthenticatedSession) {
    assertHqFounderAccess(session);

    return withHqAdminTransaction(this.pool, session.principalId, async (tx) => {
      const hb = await tx.query(
        `SELECT node_id, environment, postgres_ok, pgbouncer_ok, core_api_ok,
                disk_used_pct, mem_used_pct, active_db_connections,
                edge_buffered_webhooks, status, recorded_at
         FROM hq.cluster_heartbeats
         ORDER BY recorded_at DESC
         LIMIT 5`
      );
      const dr = await tx.query(
        `SELECT stamp, primary_db_bytes::text, primary_db_sha256, cipher,
                offhost_provider, offhost_ok, restore_verified,
                restored_tables_count, restored_rows_count::text, created_at
         FROM hq.dr_backup_runs
         ORDER BY created_at DESC
         LIMIT 10`
      );
      return {
        latestHeartbeat: hb.rows[0] ?? null,
        recentHeartbeats: hb.rows,
        recentDrRuns: dr.rows,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 2. SSRF-Guarded RFC 8292 VAPID Web Push Subscription Registration
  // ---------------------------------------------------------------------------
  public async registerVapidSubscription(params: {
    readonly session: AuthenticatedSession;
    readonly input: RegisterVapidSubscriptionInput;
    readonly meta: RequestAuditMeta;
  }) {
    return withHqAdminTransaction(this.pool, params.session.principalId, async (tx) => {
      const subId = `vap_${randomHex(12)}`;
      const res = await tx.query<{ id: string }>(
        `INSERT INTO platform.vapid_subscriptions (
           id, principal_id, tenant_id, endpoint_url, p256dh_base64url,
           auth_base64url, user_agent_label, active
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
         ON CONFLICT (principal_id, endpoint_url) DO UPDATE SET
           p256dh_base64url = EXCLUDED.p256dh_base64url,
           auth_base64url = EXCLUDED.auth_base64url,
           user_agent_label = EXCLUDED.user_agent_label,
           active = TRUE,
           updated_at = NOW()
         RETURNING id`,
        [
          subId,
          params.session.principalId,
          params.session.tenantId,
          params.input.endpointUrl,
          params.input.p256dhBase64Url,
          params.input.authBase64Url,
          params.input.userAgentLabel,
        ]
      );

      await recordAuditLog(tx, {
        productSlug: params.session.productSlug,
        tenantId: params.session.tenantId,
        actorPrincipalId: params.session.principalId,
        actorRole: params.session.role,
        action: 'platform.vapid_subscription_registered',
        resourceType: 'vapid_subscription',
        resourceId: res.rows[0]!.id,
        meta: params.meta,
        details: { origin: new URL(params.input.endpointUrl).origin },
      });

      return {
        subscriptionId: res.rows[0]!.id,
        active: true as const,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Automated AES-256-GCM Off-Host Encrypted DR Snapshot + Isolated Scratch-DB
  //    Restore Verification Drill (Complies with accidental-data-loss-prevention!)
  // ---------------------------------------------------------------------------
  public async runEncryptedDrBackupAndScratchRestoreDrill(params: {
    readonly offHostStorage: OffHostDrStorageAdapter;
    readonly scratchPool: DbPoolLike;
    readonly stamp?: string | undefined;
    readonly meta: RequestAuditMeta;
  }) {
    // ACCIDENTAL DATA LOSS PREVENTION GATE #1: Scratch pool MUST NOT be the primary pool!
    if (params.scratchPool === this.pool) {
      throw new DomainError(
        409,
        'SCRATCH_POOL_IS_PRIMARY_FORBIDDEN',
        'DR restore verification refuses to run against the primary database pool.'
      );
    }

    const stamp = params.stamp ?? formatUtcDrStamp();
    const storageKey = `7star_dr_${stamp}.gcm`;

    // Step 1: Export point-in-time consistent logical snapshot inside REPEATABLE READ READ ONLY transaction
    // (`BEGIN ISOLATION LEVEL ...` must precede the `SELECT set_config(...)` query in PostgreSQL!)
    const exportClient = await this.pool.connect();
    let snapshot: LogicalDatabaseSnapshot;
    try {
      await exportClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await exportClient.query(
        `SELECT set_config('app.is_hq_admin', 'true', true),
                set_config('app.tenant_id', '', true),
                set_config('app.actor_id', 'sys_dr_snapshot_exporter', true)`
      );

      const tablesPayload: Record<string, readonly Record<string, unknown>[]> = {};
      for (const t of DR_SNAPSHOT_TABLES) {
        const fq = `${t.schema}.${t.table}`;
        const rowsRes = await exportClient.query(`SELECT * FROM ${fq}`);
        tablesPayload[fq] = rowsRes.rows;
      }

      const cliCnt = await exportClient.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hq.clients`);
      const tntCnt = await exportClient.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hq.product_tenants`);
      const hqSum = await exportClient.query<{ s: string }>(
        `SELECT COALESCE(SUM(amount_kes), 0)::text AS s FROM hq.payment_ledger`
      );
      const hospSum = await exportClient.query<{ s: string }>(
        `SELECT COALESCE(SUM(amount_kes), 0)::text AS s FROM hospitality.payment_ledger WHERE direction = 'credit'`
      );

      snapshot = {
        formatVersion: 1,
        stamp,
        exportedAtIso: new Date().toISOString(),
        metrics: {
          totalClients: Number(cliCnt.rows[0]?.c ?? 0),
          totalProductTenants: Number(tntCnt.rows[0]?.c ?? 0),
          hqLedgerTotalKes: Number(hqSum.rows[0]?.s ?? 0),
          hospitalityLedgerTotalKes: Number(hospSum.rows[0]?.s ?? 0),
        },
        tables: tablesPayload,
      };
      await exportClient.query('COMMIT');
    } catch (err) {
      await exportClient.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      exportClient.release();
    }

    const plaintextJson = JSON.stringify(snapshot);
    const primaryDbBytes = enc.encode(plaintextJson).byteLength;
    const primaryDbSha256 = await sha256Hex(plaintextJson);

    // Step 2: Authenticated AES-256-GCM Encryption + Off-Host Upload
    const encryptedEnvelope = await encryptDrSnapshotEnvelope({
      masterKey: this.drEncryptionSecret,
      stamp,
      plaintextJson,
    });
    await params.offHostStorage.putEncryptedSnapshot(storageKey, encryptedEnvelope);

    // Step 3: Fetch back from Off-Host Vault, Verify AES-256-GCM Tag + SHA-256 Digest
    const fetchedEnvelope = await params.offHostStorage.getEncryptedSnapshot(storageKey);
    if (!fetchedEnvelope) {
      throw new DomainError(502, 'DR_OFFHOST_READBACK_EMPTY', 'Off-host DR storage returned null on verification readback.');
    }
    const decryptedJson = await decryptDrSnapshotEnvelope({
      masterKey: this.drEncryptionSecret,
      expectedStamp: stamp,
      envelope: fetchedEnvelope,
    });
    const decryptedSha = await sha256Hex(decryptedJson);
    if (decryptedSha !== primaryDbSha256) {
      throw new DomainError(500, 'DR_SHA256_MISMATCH', 'Decrypted DR snapshot SHA-256 mismatch.');
    }
    const parsedSnapshot = JSON.parse(decryptedJson) as LogicalDatabaseSnapshot;

    // Step 4: Apply Migrations to Ephemeral Scratch PostgreSQL & Assert Empty Before Restore!
    await applyPendingMigrations(params.scratchPool);

    const restoreSummary = await withHqAdminTransaction(
      params.scratchPool,
      asPrincipalId('sys_dr_scratch_restorer'),
      async (scratchTx) => {
        // ACCIDENTAL DATA LOSS PREVENTION GATE #2: Refuse to restore into any non-empty database!
        const existingClients = await scratchTx.query<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM hq.clients`
        );
        if (Number(existingClients.rows[0]?.c ?? 0) > 0) {
          throw new DomainError(
            409,
            'SCRATCH_DB_NOT_EMPTY_DATA_LOSS_PREVENTED',
            'Target scratch database already contains client records; aborting restore drill.'
          );
        }

        let restoredTablesCount = 0;
        let restoredRowsCount = 0;

        for (const t of DR_SNAPSHOT_TABLES) {
          const fq = `${t.schema}.${t.table}`;
          const rows = parsedSnapshot.tables[fq] ?? [];
          restoredTablesCount += 1;
          if (rows.length === 0) continue;

          // Introspect target table columns & data types strictly from scratch DB schema catalog
          const colRes = await scratchTx.query<{ column_name: string; data_type: string }>(
            `SELECT column_name, data_type
             FROM information_schema.columns
             WHERE table_schema = $1 AND table_name = $2
             ORDER BY ordinal_position ASC`,
            [t.schema, t.table]
          );
          const cols = colRes.rows;
          const quotedColList = cols.map((c) => `"${c.column_name}"`).join(', ');

          for (const row of rows) {
            const values: unknown[] = [];
            const placeholders: string[] = [];

            cols.forEach((col, idx) => {
              const paramNum = idx + 1;
              const rawVal = row[col.column_name];
              if (col.data_type === 'jsonb' && rawVal !== null && rawVal !== undefined) {
                values.push(typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal));
                placeholders.push(`$${paramNum}::jsonb`);
              } else {
                values.push(rawVal === undefined ? null : rawVal);
                placeholders.push(`$${paramNum}`);
              }
            });

            await scratchTx.query(
              `INSERT INTO ${fq} (${quotedColList}) VALUES (${placeholders.join(', ')})`,
              values
            );
            restoredRowsCount += 1;
          }
        }

        // Verify 100% Tenant Count & Shilling-Exact Ledger Parity on Restored Scratch DB!
        const rCli = await scratchTx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hq.clients`);
        const rTnt = await scratchTx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hq.product_tenants`);
        const rHq = await scratchTx.query<{ s: string }>(
          `SELECT COALESCE(SUM(amount_kes), 0)::text AS s FROM hq.payment_ledger`
        );
        const rHosp = await scratchTx.query<{ s: string }>(
          `SELECT COALESCE(SUM(amount_kes), 0)::text AS s FROM hospitality.payment_ledger WHERE direction = 'credit'`
        );

        const restoredMetrics = {
          totalClients: Number(rCli.rows[0]?.c ?? -1),
          totalProductTenants: Number(rTnt.rows[0]?.c ?? -1),
          hqLedgerTotalKes: Number(rHq.rows[0]?.s ?? -1),
          hospitalityLedgerTotalKes: Number(rHosp.rows[0]?.s ?? -1),
        };

        if (
          restoredMetrics.totalClients !== parsedSnapshot.metrics.totalClients ||
          restoredMetrics.totalProductTenants !== parsedSnapshot.metrics.totalProductTenants ||
          restoredMetrics.hqLedgerTotalKes !== parsedSnapshot.metrics.hqLedgerTotalKes ||
          restoredMetrics.hospitalityLedgerTotalKes !== parsedSnapshot.metrics.hospitalityLedgerTotalKes
        ) {
          throw new DomainError(
            500,
            'DR_RESTORE_PARITY_MISMATCH',
            'Scratch DB restored row/ledger totals did not match primary snapshot.'
          );
        }

        return { restoredTablesCount, restoredRowsCount, restoredMetrics };
      }
    );

    // Step 5: Record Verified Off-Host DR Drill in Primary `hq.dr_backup_runs`
    await withHqAdminTransaction(
      this.pool,
      asPrincipalId('sys_dr_verifier'),
      async (tx) => {
        await tx.query(
          `INSERT INTO hq.dr_backup_runs (
             stamp, primary_db_bytes, primary_db_sha256, cipher, offhost_provider,
             offhost_ok, restore_verified, restored_tables_count, restored_rows_count, notes
           ) VALUES ($1, $2, $3, 'aes-256-gcm-hkdf-sha256', $4, TRUE, TRUE, $5, $6, $7)
           ON CONFLICT (stamp) DO UPDATE SET
             offhost_ok = TRUE,
             restore_verified = TRUE,
             restored_tables_count = EXCLUDED.restored_tables_count,
             restored_rows_count = EXCLUDED.restored_rows_count,
             notes = EXCLUDED.notes`,
          [
            stamp,
            primaryDbBytes,
            primaryDbSha256,
            params.offHostStorage.providerName,
            restoreSummary.restoredTablesCount,
            restoreSummary.restoredRowsCount,
            `Verified ${restoreSummary.restoredMetrics.totalProductTenants} tenants & exact ledgers`,
          ]
        );

        await recordAuditLog(tx, {
          productSlug: null,
          tenantId: null,
          actorPrincipalId: null,
          actorRole: 'dr_drill_engine',
          action: 'hq.dr_encrypted_restore_drill_verified',
          resourceType: 'dr_backup_run',
          resourceId: stamp,
          meta: params.meta,
          details: {
            storageKey,
            primaryDbBytes,
            primaryDbSha256,
            ...restoreSummary,
          },
        });
      }
    );

    return {
      stamp,
      storageKey,
      cipher: 'aes-256-gcm-hkdf-sha256' as const,
      offhostProvider: params.offHostStorage.providerName,
      offhostOk: true as const,
      restoreVerified: true as const,
      primaryDbBytes,
      primaryDbSha256,
      restoredTablesCount: restoreSummary.restoredTablesCount,
      restoredRowsCount: restoreSummary.restoredRowsCount,
      parityMetrics: restoreSummary.restoredMetrics,
    };
  }
}
