import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asTenantId, PRODUCT_CATALOG, type ProductSlug } from '@7star/contracts';
import { hashPasswordPbkdf2 } from '@7star/auth';
import { applyPendingMigrations, withTenantTransaction } from '@7star/db';
import { signStripeWebhookHeaderForTest } from '@7star/payments';
import type { VaultKeyConfig } from '@7star/vault';
import {
  createCoreApiApp,
  decryptDrSnapshotEnvelope,
  OpsAndDrService,
  type OffHostDrStorageAdapter,
} from '../apps/core-api/src/index.ts';
import { validateCoreServerEnv } from '../apps/core-api/src/server.ts';
import { createEmbeddedPostgresPool } from './helpers/pglitePool.ts';

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.git') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkTsFiles(full, out);
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('7Star Labs Monorepo — Day 6 Infra-as-Code, 100-Tenant Concurrency, AES-256-GCM Scratch DR Drill & OWASP Audit', () => {
  let primaryDb!: Awaited<ReturnType<typeof createEmbeddedPostgresPool>>;
  let scratchDb!: Awaited<ReturnType<typeof createEmbeddedPostgresPool>>;
  let app!: ReturnType<typeof createCoreApiApp>;
  let opsService!: OpsAndDrService;

  const vaultCfg: VaultKeyConfig = {
    masterKey: '7star-day6-production-vault-master-key-64-chars-entropy-verified!',
    environment: 'production',
  };
  const jwtSecret = '7star-day6-hs256-jwt-signing-secret-minimum-32-chars-verified!!';
  const opsTelemetryToken = '7star-day6-ops-telemetry-daemon-secret-token-64-chars-verified!!';
  const stripeWebhookSecret = 'whsec_day6_100tenant_concurrency_verified';

  const founderEmail = 'founder@7starlabs.com';
  const founderPassword = '7Star!Founder#2026';

  let founderToken = '';
  const provisionedHospitalityTenantIds: string[] = [];

  let stripeSessionSeq = 0;
  const mockGatewayFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      stripeSessionSeq += 1;
      const id = `cs_day6_${stripeSessionSeq}`;
      return new Response(
        JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected external fetch in Day 6 test: ${url}`);
  };

  async function apiJson<T = Record<string, unknown>>(
    method: string,
    path: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string> }
  ): Promise<{ status: number; json: T }> {
    const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
    if (opts?.token) headers['Authorization'] = `Bearer ${opts.token}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(`http://localhost${path}`, {
      method,
      headers,
      ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const json = (await res.json()) as T;
    return { status: res.status, json };
  }

  beforeAll(async () => {
    primaryDb = await createEmbeddedPostgresPool();
    scratchDb = await createEmbeddedPostgresPool();

    const applied = await applyPendingMigrations(primaryDb.pool);
    expect(applied).toContain('0006_day6_ops_telemetry_vapid_and_dr.sql');

    const founderHash = await hashPasswordPbkdf2(founderPassword);
    const client = await primaryDb.pool.connect();
    try {
      await client.query(
        `INSERT INTO platform.principals (
           id, email, phone_e164, full_name, password_hash, is_founder_admin, active
         ) VALUES ($1, $2, $3, $4, $5, TRUE, TRUE)`,
        ['prc_founder_day6', founderEmail, '254758667974', '7Star Founder', founderHash]
      );
    } finally {
      client.release();
    }

    const opsConfig = {
      opsTelemetryToken,
      vault: vaultCfg,
    };
    opsService = new OpsAndDrService(primaryDb.pool, opsConfig);

    app = createCoreApiApp({
      pool: primaryDb.pool,
      authConfig: {
        jwtSigningSecret: jwtSecret,
        vault: vaultCfg,
      },
      hqConfig: {
        platformBaseDomain: '7starlabs.com',
        vault: vaultCfg,
        paymentRails: {
          stripe: {
            secretKey: 'sk_test_day6_concurrency_mock',
            webhookSecret: stripeWebhookSecret,
          },
          fetchImpl: mockGatewayFetch,
        },
      },
      opsConfig,
    });

    const loginRes = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { email: founderEmail, password: founderPassword },
    });
    expect(loginRes.status).toBe(200);
    founderToken = loginRes.json.accessToken;
  });

  afterAll(async () => {
    await primaryDb.close();
    await scratchDb.close();
  });

  it('1. 100-Tenant Scale & Multi-Rail Concurrency Gate: provisions 100 isolated clients across all 4 products, handles concurrent duplicate webhooks with 0 deadlocks & enforces NOBYPASSRLS', async () => {
    const productRotation: readonly ProductSlug[] = [
      'hospitality_os',
      'kadi_loyalty',
      'marketing_os',
      'media_studio',
    ];
    let expectedMrrKes = 0;

    // Provision 100 isolated client tenants (25 per product line)
    for (let i = 1; i <= 100; i++) {
      const productSlug = productRotation[(i - 1) % productRotation.length]!;
      const tier = i % 3 === 0 ? 'enterprise' : i % 2 === 0 ? 'growth' : 'starter';
      expectedMrrKes += PRODUCT_CATALOG[productSlug].monthlyRetainerByTierKes[tier];

      const padded = String(i).padStart(3, '0');
      const prov = await apiJson<{ provisioned: { tenantId: string; setupInvoice: { id: string; totalAmountKes: number } } }>(
        'POST',
        '/v1/hq/clients/provision',
        {
          token: founderToken,
          body: {
            clientLegalName: `Enterprise Client ${padded} Holdings Ltd`,
            productSlug,
            tenantSlug: `client_fleet_${padded}`,
            businessDisplayName: `Fleet Venue ${padded}`,
            location: 'Nairobi, Kenya',
            planTier: tier,
            ownerUsername: 'owner',
            ownerFullName: `Director ${padded}`,
            ownerPhone: `254710000${padded}`,
            ownerPassword: `Fleet!SecurePass#${padded}`,
          },
        }
      );
      expect(prov.status).toBe(201);
      if (productSlug === 'hospitality_os') {
        provisionedHospitalityTenantIds.push(prov.json.provisioned.tenantId);
      }

      // Settle first 5 HQ setup pilot invoices to verify multi-rail HQ revenue ledger in DR parity
      if (i <= 5) {
        const settleHq = await apiJson(
          'POST',
          `/v1/hq/invoices/${prov.json.provisioned.setupInvoice.id}/settle`,
          {
            token: founderToken,
            body: {
              idempotencyKey: `hq_fleet_settle_${padded}`,
              paymentMethod: 'stripe_card',
              currency: 'KES',
              paidAmountKes: prov.json.provisioned.setupInvoice.totalAmountKes,
              cardBrand: 'visa',
              cardLast4: '4242',
              providerReceipt: `HQ-VISA-${padded}`,
              providerResultCode: 0,
            },
          }
        );
        expect(settleHq.status).toBe(200);
      }
    }

    expect(provisionedHospitalityTenantIds).toHaveLength(25);

    const overview = await apiJson<{
      overview: {
        financials: {
          activeSubscriptions: number;
          monthlyRecurringRevenueKes: number;
          totalCollectedRevenueKes: number;
        };
      };
    }>('GET', '/v1/hq/overview', { token: founderToken });
    expect(overview.status).toBe(200);
    expect(overview.json.overview.financials.activeSubscriptions).toBe(100);
    expect(overview.json.overview.financials.monthlyRecurringRevenueKes).toBe(expectedMrrKes);
    expect(overview.json.overview.financials.totalCollectedRevenueKes).toBeGreaterThan(0);

    // Concurrent multi-venue orders + 5 simultaneous duplicate Stripe Visa webhook deliveries!
    const sampleVenues = provisionedHospitalityTenantIds.slice(0, 5);
    const preparedCheckouts: Array<{
      tenantId: string;
      orderId: string;
      csId: string;
      expectedMinorUnits: number;
    }> = [];

    for (const [idx, tId] of sampleVenues.entries()) {
      const cat = await apiJson<{ item: { id: string } }>('POST', `/v1/venues/${tId}/catalog`, {
        token: founderToken,
        body: {
          sku: `SIGNATURE-${idx + 1}`,
          name: `Signature Bottle #${idx + 1}`,
          category: 'VIP Spirits',
          station: 'bar',
          priceKes: 13_000,
          stockQty: 5,
        },
      });
      expect(cat.status).toBe(201);

      const ord = await apiJson<{ order: { orderId: string } }>('POST', `/v1/venues/${tId}/orders`, {
        body: {
          idempotencyKey: `conc_ord_${tId}`,
          tableLabel: 'VIP-1',
          guestName: `VIP Patron ${idx + 1}`,
          guestPhone: `25472255500${idx}`,
          items: [{ catalogItemId: cat.json.item.id, quantity: 1 }],
        },
      });
      expect(ord.status).toBe(201);

      const co = await apiJson<{
        checkout: { providerCheckoutId: string; expectedMinorUnits: number };
      }>('POST', `/v1/venues/${tId}/orders/${ord.json.order.orderId}/checkout`, {
        body: { paymentMethod: 'stripe_card', currency: 'USD' },
      });
      expect(co.status).toBe(201);

      preparedCheckouts.push({
        tenantId: tId,
        orderId: ord.json.order.orderId,
        csId: co.json.checkout.providerCheckoutId,
        expectedMinorUnits: co.json.checkout.expectedMinorUnits,
      });
    }

    // Fire 15 concurrent Stripe webhooks (3 duplicate deliveries per order across all 5 venues simultaneously!)
    const concurrentWebhookPromises: Promise<Response>[] = [];
    for (const co of preparedCheckouts) {
      const payload = JSON.stringify({
        id: `evt_conc_${co.csId}`,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: co.csId,
            payment_intent: `pi_${co.csId}`,
            payment_status: 'paid',
            amount_total: co.expectedMinorUnits,
            currency: 'usd',
            client_reference_id: co.orderId,
            metadata: {
              order_id: co.orderId,
              tenant_id: co.tenantId,
              card_brand: 'visa',
              card_last4: '4000',
            },
          },
        },
      });
      const sig = await signStripeWebhookHeaderForTest(payload, stripeWebhookSecret);
      for (let dup = 0; dup < 3; dup++) {
        concurrentWebhookPromises.push(
          Promise.resolve(
            app.request(`http://localhost/v1/webhooks/stripe/${co.tenantId}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sig },
              body: payload,
            })
          )
        );
      }
    }

    const webhookResponses = await Promise.all(concurrentWebhookPromises);
    expect(webhookResponses.every((r) => r.status === 200)).toBe(true);

    // Prove exact once-only ledger credit (1 row per venue, stock decremented by 1 -> 4, NOT 3!) & NOBYPASSRLS isolation across 100th tenant
    for (const co of preparedCheckouts) {
      const venueCounts = await withTenantTransaction(
        primaryDb.pool,
        asTenantId(co.tenantId),
        async (tx) => {
          const led = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hospitality.payment_ledger`);
          const stock = await tx.query<{ stock_qty: number }>(`SELECT stock_qty FROM hospitality.catalog_items LIMIT 1`);
          return {
            ledgerRows: Number(led.rows[0]?.c ?? 0),
            remainingStock: Number(stock.rows[0]?.stock_qty ?? -1),
          };
        }
      );
      expect(venueCounts).toEqual({ ledgerRows: 1, remainingStock: 4 });
    }

    // Untouched 25th hospitality tenant MUST see 0 orders and 0 ledger rows under PostgreSQL NOBYPASSRLS!
    const lastHospTenant = provisionedHospitalityTenantIds[24]!;
    const isolatedCheck = await withTenantTransaction(
      primaryDb.pool,
      asTenantId(lastHospTenant),
      async (tx) => {
        const ord = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hospitality.orders`);
        const led = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM hospitality.payment_ledger`);
        return { orders: Number(ord.rows[0]?.c ?? -1), ledger: Number(led.rows[0]?.c ?? -1) };
      }
    );
    expect(isolatedCheck).toEqual({ orders: 0, ledger: 0 });
  }, 120_000);

  it('2. Authenticated Cluster Heartbeats, Anti-SSRF VAPID Web Push Whitelist & Server Env Validation', async () => {
    // Missing or wrong Ops token MUST fail closed with 401
    const unauthHb = await apiJson<{ error: { code: string } }>('POST', '/v1/ops/heartbeat', {
      body: {
        nodeId: 'gce-7star-primary-01',
        postgresOk: true,
        pgbouncerOk: true,
        coreApiOk: true,
        diskUsedPct: 34,
        memUsedPct: 48,
      },
    });
    expect(unauthHb.status).toBe(401);
    expect(unauthHb.json.error.code).toBe('INVALID_OPS_TELEMETRY_TOKEN');

    // Valid constant-time Ops token records healthy & critical heartbeats
    const okHb = await apiJson<{ heartbeat: { status: string } }>('POST', '/v1/ops/heartbeat', {
      headers: { 'X-7Star-Ops-Token': opsTelemetryToken },
      body: {
        nodeId: 'gce-7star-primary-01',
        postgresOk: true,
        pgbouncerOk: true,
        coreApiOk: true,
        diskUsedPct: 38,
        memUsedPct: 51,
        activeDbConnections: 14,
      },
    });
    expect(okHb.status).toBe(201);
    expect(okHb.json.heartbeat.status).toBe('healthy');

    const critHb = await apiJson<{ heartbeat: { status: string } }>('POST', '/v1/ops/heartbeat', {
      headers: { 'X-7Star-Ops-Token': opsTelemetryToken },
      body: {
        nodeId: 'gce-7star-primary-01',
        postgresOk: true,
        pgbouncerOk: false,
        coreApiOk: true,
        diskUsedPct: 93,
        memUsedPct: 62,
      },
    });
    expect(critHb.status).toBe(201);
    expect(critHb.json.heartbeat.status).toBe('critical');

    // Anti-SSRF VAPID Web Push Guard: blocks AWS/GCE metadata & arbitrary internal URLs!
    for (const maliciousEndpoint of [
      'https://169.254.169.254/latest/meta-data/iam',
      'https://internal-admin.corp.local/push',
      'http://fcm.googleapis.com/fcm/send/insecure',
    ]) {
      const blockedPush = await apiJson('POST', '/v1/auth/vapid/subscribe', {
        token: founderToken,
        body: {
          endpointUrl: maliciousEndpoint,
          p256dhBase64Url: 'BOr9x77starTestP256dhPublicKeyMaterialValidLength123456',
          authBase64Url: '7starAuthSecretValid1234',
        },
      });
      expect(blockedPush.status).toBe(400);
    }

    // Valid FCM HTTPS push endpoint succeeds
    const validPush = await apiJson<{ subscription: { active: boolean } }>(
      'POST',
      '/v1/auth/vapid/subscribe',
      {
        token: founderToken,
        body: {
          endpointUrl: 'https://fcm.googleapis.com/fcm/send/7star_founder_device_01',
          p256dhBase64Url: 'BOr9x77starTestP256dhPublicKeyMaterialValidLength123456',
          authBase64Url: '7starAuthSecretValid1234',
          userAgentLabel: 'Founder Mobile Lockscreen',
        },
      }
    );
    expect(validPush.status).toBe(201);
    expect(validPush.json.subscription.active).toBe(true);

    // Server boot environment validator rejects weak secrets cleanly
    expect(() =>
      validateCoreServerEnv({
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
        JWT_SIGNING_SECRET: 'too_short',
        MASTER_VAULT_KEY: 'too_short',
        OPS_TELEMETRY_TOKEN: 'too_short',
        EDGE_CORE_SHARED_SECRET: 'too_short',
      })
    ).toThrowError(/CORE_SERVER_ENV_INVALID/);
  });

  it('3. Live Off-Host AES-256-GCM Encrypted DR Snapshot -> Tamper Detection -> Isolated Scratch PostgreSQL 16 Restore Drill (100/100 Tenants & Exact Shilling Parity)', async () => {
    const offHostBlobs = new Map<string, string>();
    const offHostVault: OffHostDrStorageAdapter = {
      providerName: 'cloudflare_dr_kv',
      async putEncryptedSnapshot(key, envelope) {
        offHostBlobs.set(key, envelope);
      },
      async getEncryptedSnapshot(key) {
        return offHostBlobs.get(key) ?? null;
      },
    };

    // Accidental Data Loss Prevention Gate #1: Refuses to run restore drill against primaryDb.pool!
    await expect(
      opsService.runEncryptedDrBackupAndScratchRestoreDrill({
        offHostStorage: offHostVault,
        scratchPool: primaryDb.pool,
        stamp: '20261210-091500Z',
        meta: { requestId: 'req_dr_guard_1', ipHash: '127001' },
      })
    ).rejects.toMatchObject({
      code: 'SCRATCH_POOL_IS_PRIMARY_FORBIDDEN',
      statusCode: 409,
    });

    // Execute full 100-tenant encrypted off-host DR backup + isolated scratch PostgreSQL 16 restore drill!
    const drillResult = await opsService.runEncryptedDrBackupAndScratchRestoreDrill({
      offHostStorage: offHostVault,
      scratchPool: scratchDb.pool,
      stamp: '20261210-092000Z',
      meta: { requestId: 'req_dr_live_1', ipHash: '127001' },
    });

    expect(drillResult.offhostOk).toBe(true);
    expect(drillResult.restoreVerified).toBe(true);
    expect(drillResult.parityMetrics.totalClients).toBe(100);
    expect(drillResult.parityMetrics.totalProductTenants).toBe(100);
    expect(drillResult.parityMetrics.hospitalityLedgerTotalKes).toBe(65_000); // 5 * 13,000 KES

    // Confirm off-host encrypted blob contains ZERO plaintext client names, slugs, or receipts!
    const storedCiphertext = offHostBlobs.get(drillResult.storageKey)!;
    expect(storedCiphertext.startsWith('7star-dr-gcm-v1.20261210-092000Z.')).toBe(true);
    expect(storedCiphertext).not.toContain('client_fleet_001');
    expect(storedCiphertext).not.toContain('HQ-VISA-001');
    expect(storedCiphertext).not.toContain('Enterprise Client');

    // Flipping 1 character of ciphertext MUST fail AES-256-GCM authentication closed!
    const lastChar = storedCiphertext.at(-1) === 'A' ? 'B' : 'A';
    const tamperedCiphertext = storedCiphertext.slice(0, -1) + lastChar;
    await expect(
      decryptDrSnapshotEnvelope({
        masterKey: vaultCfg.masterKey,
        expectedStamp: '20261210-092000Z',
        envelope: tamperedCiphertext,
      })
    ).rejects.toMatchObject({
      code: 'DR_SNAPSHOT_DECRYPT_FAILED',
      statusCode: 500,
    });

    // Accidental Data Loss Prevention Gate #2: Re-running restore into non-empty scratchDb MUST abort with 409!
    await expect(
      opsService.runEncryptedDrBackupAndScratchRestoreDrill({
        offHostStorage: offHostVault,
        scratchPool: scratchDb.pool,
        stamp: '20261210-092500Z',
        meta: { requestId: 'req_dr_nonempty_2', ipHash: '127001' },
      })
    ).rejects.toMatchObject({
      code: 'SCRATCH_DB_NOT_EMPTY_DATA_LOSS_PREVENTED',
      statusCode: 409,
    });

    // Verify Founder HQ Ops Health summary now shows verified DR drill + latest cluster heartbeat
    const opsSummary = await apiJson<{
      opsHealth: {
        latestHeartbeat: { node_id: string };
        recentDrRuns: Array<{ stamp: string; offhost_ok: boolean; restore_verified: boolean }>;
      };
    }>('GET', '/v1/hq/ops/health', { token: founderToken });
    expect(opsSummary.status).toBe(200);
    expect(opsSummary.json.opsHealth.latestHeartbeat.node_id).toBe('gce-7star-primary-01');
    expect(opsSummary.json.opsHealth.recentDrRuns[0]).toMatchObject({
      stamp: '20261210-092000Z',
      offhost_ok: true,
      restore_verified: true,
    });
  }, 90_000);

  it('4. OWASP & Production Readiness Codebase + Infrastructure-as-Code Hardening Audit', () => {
    const repoRoot = resolve(__dirname, '..');
    const sourceFiles = [
      ...walkTsFiles(join(repoRoot, 'packages')),
      ...walkTsFiles(join(repoRoot, 'apps')),
    ];
    expect(sourceFiles.length).toBeGreaterThanOrEqual(25);

    for (const file of sourceFiles) {
      const code = readFileSync(file, 'utf8');
      // Zero dynamic code execution primitives anywhere in platform code
      expect(code, `Forbidden eval/Function in ${file}`).not.toMatch(/\beval\s*\(|\bnew\s+Function\s*\(/);
      // Zero child_process shell spawning inside runtime packages/apps
      expect(code, `Forbidden child_process in ${file}`).not.toMatch(/from\s+['"]node:child_process['"]/);
    }

    // Audit Docker Compose least-privilege & network isolation invariants
    const composeYaml = readFileSync(
      join(repoRoot, 'infra/docker/docker-compose.prod.yml'),
      'utf8'
    );
    expect(composeYaml).toContain('127.0.0.1:8787:8787');
    expect(composeYaml).not.toMatch(/["']?5432:5432["']?/); // Postgres/PgBouncer NEVER exposed to host/internet!
    expect(composeYaml).toContain('read_only: true');
    expect(composeYaml).toContain('no-new-privileges:true');
    expect(composeYaml).toContain('scram-sha-256');

    const dockerfile = readFileSync(
      join(repoRoot, 'infra/docker/Dockerfile.core-api'),
      'utf8'
    );
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('HEALTHCHECK');

    // Audit Cloudflare Wrangler config against workers-best-practices
    const wranglerJsonc = readFileSync(
      join(repoRoot, 'infra/cloudflare/wrangler.edge-gateway.jsonc'),
      'utf8'
    );
    expect(wranglerJsonc).toContain('"compatibility_date": "2026-12-10"');
    expect(wranglerJsonc).toContain('"nodejs_compat"');
    expect(wranglerJsonc).toContain('"traces":');
    expect(wranglerJsonc).not.toMatch(/sk_live|whsec_|META_APP_SECRET"\s*:/);
  });
});
