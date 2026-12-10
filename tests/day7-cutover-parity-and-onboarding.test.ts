import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asTenantId } from '@7star/contracts';
import { hashPasswordPbkdf2 } from '@7star/auth';
import { applyPendingMigrations, withTenantTransaction } from '@7star/db';
import type { VaultKeyConfig } from '@7star/vault';
import { createCoreApiApp } from '../apps/core-api/src/index.ts';
import { buildPrintableTableQrLinks } from '../apps/hospitality-pwa/src/index.ts';
import { createEmbeddedPostgresPool } from './helpers/pglitePool.ts';

describe('7Star Labs Monorepo — Day 7 Zero-Downtime Split-Brain Cutover Parity, 10-Min Onboarding Dry-Run & Portfolio Gate', () => {
  let dbHandle!: Awaited<ReturnType<typeof createEmbeddedPostgresPool>>;
  let app!: ReturnType<typeof createCoreApiApp>;

  const vaultCfg: VaultKeyConfig = {
    masterKey: '7star-day7-production-vault-master-key-64-chars-entropy-verified!',
    environment: 'production',
  };
  const jwtSecret = '7star-day7-hs256-jwt-signing-secret-minimum-32-chars-verified!!';
  const founderEmail = 'founder@7starlabs.com';
  const founderPassword = '7Star!Founder#2026';

  let founderToken = '';

  const sampleLegacyBundle = {
    migrationKey: 'stage3_to_unified_v1_20261210',
    sourceLabel: 'legacy-d1-and-lounge-os-stage3',
    declaredHqLedgerTotalKes: 95_000, // 35,000 + 30,000 + 30,000
    declaredVenueLedgerTotalKes: 46_800, // 22,500 + 18,000 + 6,300
    venues: [
      {
        legacyTenantKey: 'legacy_venue_alpha_01',
        clientLegalName: ' Rift Valley Sky Lounge Ltd',
        tenantSlug: 'rift_sky',
        businessDisplayName: 'Rift Sky Rooftop',
        location: 'Kilimani, Nairobi',
        planTier: 'growth' as const,
        ownerUsername: 'owner',
        ownerFullName: 'Daniel Mutua',
        ownerPhone: '0711333444',
        ownerPassword: 'Daniel!StrongPass#2026',
        mpesaShortcode: '522901',
        whatsappPhoneNumberId: '109223344556677',
        hqSettledRetainers: [
          {
            legacyInvoiceKey: 'd1_inv_setup_01',
            invoiceKind: 'setup_pilot' as const,
            amountKes: 35_000,
            paymentMethod: 'mpesa_stk' as const,
            providerReceipt: 'SJK35000MIG1',
          },
          {
            legacyInvoiceKey: 'd1_inv_ret_01',
            invoiceKind: 'monthly_retainer' as const,
            amountKes: 30_000,
            paymentMethod: 'stripe_card' as const,
            providerReceipt: 'pi_mig_visa_30k',
          },
        ],
        catalogItems: [
          {
            sku: 'SINGLE-MALT-18',
            name: '18yr Single Malt Reserve',
            category: 'Whisky',
            station: 'bar' as const,
            priceKes: 22_500,
            stockQty: 6,
            available: true,
          },
          {
            sku: 'PLATTER-SUPREME',
            name: 'Chef Grill Platter Supreme',
            category: 'Mains',
            station: 'kitchen' as const,
            priceKes: 6_300,
            stockQty: null,
            available: true,
          },
        ],
        guests: [
          {
            phone: '0722888111',
            fullName: 'Wanjiru Karanja',
            vipTier: 'gold' as const,
            loyaltyPoints: 405,
            lifetimeSpendKes: 40_500,
            visitCount: 3,
            marketingOptOut: false,
          },
          {
            phone: '0722888222',
            fullName: 'Opted Out Patron',
            vipTier: 'silver' as const,
            loyaltyPoints: 63,
            lifetimeSpendKes: 6_300,
            visitCount: 1,
            marketingOptOut: true,
          },
        ],
        settledOrders: [
          {
            legacyOrderKey: 'd1_ord_alpha_1',
            orderRef: 'RIFT-1001',
            tableLabel: 'VIP-1',
            guestName: 'Wanjiru Karanja',
            guestPhone: '0722888111',
            totalKes: 22_500,
            paymentMethod: 'mpesa_stk' as const,
            currency: 'KES' as const,
            providerReceipt: 'SJK22500ORD1',
            items: [{ sku: 'SINGLE-MALT-18', quantity: 1, unitPriceKes: 22_500 }],
          },
          {
            legacyOrderKey: 'd1_ord_alpha_2',
            orderRef: 'RIFT-1002',
            tableLabel: 'T3',
            guestName: 'Opted Out Patron',
            guestPhone: '0722888222',
            totalKes: 6_300,
            paymentMethod: 'paypal_order' as const,
            currency: 'USD' as const,
            paidMinorUnits: 4_847,
            providerReceipt: 'CAP_PAYPAL_MIG_02',
            items: [{ sku: 'PLATTER-SUPREME', quantity: 1, unitPriceKes: 6_300 }],
          },
        ],
      },
      {
        legacyTenantKey: 'legacy_venue_beta_02',
        clientLegalName: 'Lamu Breeze Hospitality Ltd',
        tenantSlug: 'lamu_breeze',
        businessDisplayName: 'Lamu Breeze Terrace',
        location: 'Shela, Lamu',
        planTier: 'growth' as const,
        ownerUsername: 'owner',
        ownerFullName: 'Fatuma Salim',
        ownerPhone: '0733555666',
        ownerPassword: 'Fatuma!StrongPass#2026',
        mpesaShortcode: '522902',
        hqSettledRetainers: [
          {
            legacyInvoiceKey: 'd1_inv_ret_beta_01',
            invoiceKind: 'monthly_retainer' as const,
            amountKes: 30_000,
            paymentMethod: 'mpesa_stk' as const,
            providerReceipt: 'SJK30000BETA',
          },
        ],
        catalogItems: [
          {
            sku: 'SEAFOOD-TOWER',
            name: 'Indian Ocean Seafood Tower',
            category: 'Mains',
            station: 'kitchen' as const,
            priceKes: 9_000,
            stockQty: 10,
            available: true,
          },
        ],
        guests: [],
        settledOrders: [
          {
            legacyOrderKey: 'd1_ord_beta_1',
            orderRef: 'LAMU-2001',
            tableLabel: 'DECK-2',
            guestName: 'Walk-In VIP',
            totalKes: 18_000,
            paymentMethod: 'visa_card_pdq' as const,
            currency: 'KES' as const,
            providerReceipt: 'VISA-PDQ-MIG-991',
            items: [{ sku: 'SEAFOOD-TOWER', quantity: 2, unitPriceKes: 9_000 }],
          },
        ],
      },
    ],
  };

  async function apiJson<T = Record<string, unknown>>(
    method: string,
    path: string,
    opts?: { token?: string; body?: unknown }
  ): Promise<{ status: number; json: T }> {
    const headers: Record<string, string> = {};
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
    dbHandle = await createEmbeddedPostgresPool();
    const applied = await applyPendingMigrations(dbHandle.pool);
    expect(applied).toContain('0007_day7_cutover_runs_and_readiness.sql');

    const founderHash = await hashPasswordPbkdf2(founderPassword);
    const client = await dbHandle.pool.connect();
    try {
      await client.query(
        `INSERT INTO platform.principals (
           id, email, phone_e164, full_name, password_hash, is_founder_admin, active
         ) VALUES ($1, $2, $3, $4, $5, TRUE, TRUE)`,
        ['prc_founder_day7', founderEmail, '254758667974', '7Star Founder', founderHash]
      );
    } finally {
      client.release();
    }

    app = createCoreApiApp({
      pool: dbHandle.pool,
      authConfig: { jwtSigningSecret: jwtSecret, vault: vaultCfg },
      hqConfig: { platformBaseDomain: '7starlabs.com', vault: vaultCfg },
    });

    const loginRes = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { email: founderEmail, password: founderPassword },
    });
    expect(loginRes.status).toBe(200);
    founderToken = loginRes.json.accessToken;
  });

  afterAll(async () => {
    await dbHandle.close();
  });

  it('1. executes transactional dryRun=true cutover with shilling-exact parity & 0 committed rows, and aborts on 1-KES ledger mismatch', async () => {
    // 1) Dry-run executes full SQL import + parity check, then rolls back cleanly!
    const dryRes = await apiJson<{
      cutover: {
        dryRun: boolean;
        parityVerified: boolean;
        importedTenantsCount: number;
        importedOrdersCount: number;
        verifiedHqLedgerKes: number;
        verifiedVenueLedgerKes: number;
      };
    }>('POST', '/v1/hq/cutover/import', {
      token: founderToken,
      body: { ...sampleLegacyBundle, dryRun: true },
    });
    expect(dryRes.status).toBe(200);
    expect(dryRes.json.cutover).toMatchObject({
      dryRun: true,
      parityVerified: true,
      importedTenantsCount: 2,
      importedOrdersCount: 3,
      verifiedHqLedgerKes: 95_000,
      verifiedVenueLedgerKes: 46_800,
    });

    // Confirm 0 clients/subscriptions exist in HQ after dryRun rollback!
    const overviewAfterDry = await apiJson<{
      overview: { financials: { activeSubscriptions: number; totalCollectedRevenueKes: number } };
    }>('GET', '/v1/hq/overview', { token: founderToken });
    expect(overviewAfterDry.json.overview.financials.activeSubscriptions).toBe(0);
    expect(overviewAfterDry.json.overview.financials.totalCollectedRevenueKes).toBe(0);

    // 2) Off-by-1-shilling (+1 KES) declared total MUST abort & rollback with 422 CUTOVER_LEDGER_PARITY_MISMATCH!
    const mismatchRes = await apiJson<{ error: { code: string } }>(
      'POST',
      '/v1/hq/cutover/import',
      {
        token: founderToken,
        body: {
          ...sampleLegacyBundle,
          dryRun: false,
          declaredVenueLedgerTotalKes: 46_801, // +1 KES tampering!
        },
      }
    );
    expect(mismatchRes.status).toBe(422);
    expect(mismatchRes.json.error.code).toBe('CUTOVER_LEDGER_PARITY_MISMATCH');

    const overviewAfterAbort = await apiJson<{
      overview: { financials: { activeSubscriptions: number; totalCollectedRevenueKes: number } };
    }>('GET', '/v1/hq/overview', { token: founderToken });
    expect(overviewAfterAbort.json.overview.financials.activeSubscriptions).toBe(0);
    expect(overviewAfterAbort.json.overview.financials.totalCollectedRevenueKes).toBe(0);
  });

  it('2. commits live cutover atomically, enforces idempotent re-run protection, allows immediate migrated owner login & enforces NOBYPASSRLS', async () => {
    const liveRes = await apiJson<{
      cutover: {
        cutoverRunId: string;
        dryRun: boolean;
        idempotentReRun: boolean;
        parityVerified: boolean;
        verifiedHqLedgerKes: number;
        verifiedVenueLedgerKes: number;
      };
    }>('POST', '/v1/hq/cutover/import', {
      token: founderToken,
      body: { ...sampleLegacyBundle, dryRun: false },
    });
    expect(liveRes.status).toBe(201);
    expect(liveRes.json.cutover.parityVerified).toBe(true);
    expect(liveRes.json.cutover.idempotentReRun).toBe(false);
    expect(liveRes.json.cutover.verifiedHqLedgerKes).toBe(95_000);
    expect(liveRes.json.cutover.verifiedVenueLedgerKes).toBe(46_800);

    // Re-running the EXACT SAME cutover bundle a second time returns idempotentReRun=true with ZERO double-counting!
    const rerunRes = await apiJson<{
      cutover: { idempotentReRun: boolean; verifiedHqLedgerKes: number };
    }>('POST', '/v1/hq/cutover/import', {
      token: founderToken,
      body: { ...sampleLegacyBundle, dryRun: false },
    });
    expect(rerunRes.status).toBe(201);
    expect(rerunRes.json.cutover.idempotentReRun).toBe(true);

    const overview = await apiJson<{
      overview: { financials: { activeSubscriptions: number; totalCollectedRevenueKes: number } };
    }>('GET', '/v1/hq/overview', { token: founderToken });
    expect(overview.json.overview.financials.activeSubscriptions).toBe(2);
    expect(overview.json.overview.financials.totalCollectedRevenueKes).toBe(95_000);

    // Migrated venue owner signs in immediately without downtime
    const riftOwnerLogin = await apiJson<{
      accessToken: string;
      session: { tenantId: string; role: string };
    }>('POST', '/v1/auth/login', {
      body: {
        tenantSlug: 'rift_sky',
        username: 'owner',
        password: 'Daniel!StrongPass#2026',
      },
    });
    expect(riftOwnerLogin.status).toBe(200);
    expect(riftOwnerLogin.json.session.role).toBe('venue_owner');
    const riftTenantId = riftOwnerLogin.json.session.tenantId;

    // Verify PostgreSQL NOBYPASSRLS sees ONLY Rift Sky's 2 orders (KES 28,800) and 2 guests — never Lamu Breeze's KES 18,000!
    const riftData = await withTenantTransaction(
      dbHandle.pool,
      asTenantId(riftTenantId),
      async (tx) => {
        const ord = await tx.query<{ cnt: string; sum_kes: string }>(
          `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(amount_kes), 0)::text AS sum_kes
           FROM hospitality.payment_ledger`
        );
        const gst = await tx.query<{ cnt: string; opted_out: string }>(
          `SELECT COUNT(*)::text AS cnt,
                  COUNT(*) FILTER (WHERE marketing_opt_out = TRUE)::text AS opted_out
           FROM hospitality.guests`
        );
        return {
          ordersCount: Number(ord.rows[0]?.cnt ?? 0),
          ledgerKes: Number(ord.rows[0]?.sum_kes ?? 0),
          guestsCount: Number(gst.rows[0]?.cnt ?? 0),
          optedOutCount: Number(gst.rows[0]?.opted_out ?? 0),
        };
      }
    );
    expect(riftData).toEqual({
      ordersCount: 2,
      ledgerKes: 28_800,
      guestsCount: 2,
      optedOutCount: 1,
    });
  });

  it('3. executes the full 10-Minute New Client Onboarding SOP dry-run & verifies 100% 7-Gate Go-Live Readiness Certificate', async () => {
    // Minute 0-2: Create Lead & 1-Click Provision new client `emerald_bay`
    const lead = await apiJson('POST', '/v1/hq/leads', {
      token: founderToken,
      body: {
        companyName: 'Emerald Bay Beach Club Ltd',
        contactName: 'Chloe Ndegwa',
        contactPhone: '0744111222',
        interestedProduct: 'hospitality_os',
        targetTier: 'enterprise',
        estimatedMonthlyValueKes: 65_000,
      },
    });
    expect(lead.status).toBe(201);

    const prov = await apiJson<{
      provisioned: {
        tenantId: string;
        customHostname: string;
        setupInvoice: { id: string; totalAmountKes: number };
      };
    }>('POST', '/v1/hq/clients/provision', {
      token: founderToken,
      body: {
        clientLegalName: 'Emerald Bay Beach Club Ltd',
        productSlug: 'hospitality_os',
        tenantSlug: 'emerald_bay',
        businessDisplayName: 'Emerald Bay Club',
        location: 'Watamu, Kenya',
        planTier: 'enterprise',
        ownerUsername: 'owner',
        ownerFullName: 'Chloe Ndegwa',
        ownerPhone: '0744111222',
        ownerPassword: 'Chloe!EmeraldPass#2026',
        mpesaShortcode: '522999',
        whatsappPhoneNumberId: '109777888999000',
      },
    });
    expect(prov.status).toBe(201);
    const emeraldId = prov.json.provisioned.tenantId;
    expect(prov.json.provisioned.customHostname).toBe('emerald-bay.7starlabs.com');

    // Readiness check BEFORE sealing vault secrets & menu MUST report readyForTraffic = false
    const preReadiness = await apiJson<{
      readiness: { readyForTraffic: boolean; scorePct: number };
    }>('GET', `/v1/hq/tenants/${emeraldId}/readiness`, { token: founderToken });
    expect(preReadiness.status).toBe(200);
    expect(preReadiness.json.readiness.readyForTraffic).toBe(false);
    expect(preReadiness.json.readiness.scorePct).toBeLessThan(100);

    // Minute 2-7: Settle Setup Pilot Invoice via Visa/Stripe, Seal Vault Secrets & Add Menu Item
    const settlePilot = await apiJson(
      'POST',
      `/v1/hq/invoices/${prov.json.provisioned.setupInvoice.id}/settle`,
      {
        token: founderToken,
        body: {
          idempotencyKey: 'idem_emerald_pilot_visa',
          paymentMethod: 'stripe_card',
          currency: 'KES',
          paidAmountKes: prov.json.provisioned.setupInvoice.totalAmountKes,
          cardBrand: 'visa',
          cardLast4: '4242',
          providerReceipt: 'pi_emerald_pilot_35k',
          providerResultCode: 0,
        },
      }
    );
    expect(settlePilot.status).toBe(200);

    for (const secret of [
      { secretKind: 'meta_whatsapp_token', plaintextSecret: 'meta_token_emerald_live_ready' },
      { secretKind: 'stripe_secret_key', plaintextSecret: 'sk_test_emerald_visa_ready_01' },
    ] as const) {
      const sRes = await apiJson('PUT', `/v1/hq/tenants/${emeraldId}/vault`, {
        token: founderToken,
        body: { productSlug: 'hospitality_os', ...secret },
      });
      expect(sRes.status).toBe(200);
    }

    const menuRes = await apiJson('POST', `/v1/venues/${emeraldId}/catalog`, {
      token: founderToken,
      body: {
        sku: 'CHAMPAGNE-BRUT',
        name: ' Cuvée Brut Rosé',
        category: 'Champagne',
        station: 'bar',
        priceKes: 16_500,
        stockQty: 24,
      },
    });
    expect(menuRes.status).toBe(201);

    // Minute 7-10: Re-run Go-Live Readiness Probe -> 100% Ready + Export Subdomain QR Pack!
    const postReadiness = await apiJson<{
      readiness: {
        readyForTraffic: boolean;
        scorePct: number;
        checks: Array<{ id: string; passed: boolean }>;
      };
    }>('GET', `/v1/hq/tenants/${emeraldId}/readiness`, { token: founderToken });
    expect(postReadiness.status).toBe(200);
    expect(postReadiness.json.readiness.readyForTraffic).toBe(true);
    expect(postReadiness.json.readiness.scorePct).toBe(100);
    expect(postReadiness.json.readiness.checks).toHaveLength(7);

    const handoverQrs = buildPrintableTableQrLinks({
      clientHostname: prov.json.provisioned.customHostname,
      tableLabels: ['CABANA-1', 'VIP-DECK-1'],
    });
    expect(handoverQrs[0]?.qrTargetUrl).toBe(
      'https://emerald-bay.7starlabs.com/order?table=CABANA-1'
    );
  });

  it('4. verifies non-destructive 9-folder portfolio audit (accidental-data-loss-prevention) & Founder 1-Page Manual presence', () => {
    const repoRoot = resolve(__dirname, '..');
    expect(existsSync(join(repoRoot, 'docs/company-sop/FOUNDER_1_PAGE_OPERATING_MANUAL.md'))).toBe(
      true
    );
    expect(existsSync(join(repoRoot, '7star-labs.code-workspace'))).toBe(true);
    expect(existsSync(join(repoRoot, 'infra/scripts/7star-zero-downtime-cutover.sh'))).toBe(true);
    expect(existsSync(join(repoRoot, 'infra/scripts/7star-instant-rollback.sh'))).toBe(true);

    const auditStdout = execFileSync(
      process.execPath,
      [join(repoRoot, 'scripts/archive-legacy-folders.mjs'), '--dry-run'],
      { cwd: repoRoot, encoding: 'utf8' }
    );
    const parsed = JSON.parse(auditStdout) as {
      mode: string;
      summary: {
        totalTrackedFolders: number;
        protectedCount: number;
        archivablePrototypesCount: number;
      };
    };
    expect(parsed.mode).toBe('DRY_RUN_READ_ONLY');
    expect(parsed.summary).toEqual({
      totalTrackedFolders: 9,
      presentOnDisk: expect.any(Number),
      protectedCount: 6,
      archivablePrototypesCount: 3,
    });
  });
});
