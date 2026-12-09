import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asTenantId } from '@7star/contracts';
import {
  computeTotpAtStep,
  hashPasswordPbkdf2,
  type OtpDispatchPayload,
} from '@7star/auth';
import { applyPendingMigrations } from '@7star/db';
import { unsealVaultSecret, type VaultKeyConfig } from '@7star/vault';
import { createCoreApiApp } from '../apps/core-api/src/index.ts';
import { createEmbeddedPostgresPool } from './helpers/pglitePool.ts';

describe('7Star Labs Monorepo — Day 2 Auth, TOTP 2FA & HQ Control Plane Gate (Real PostgreSQL)', () => {
  let dbHandle!: Awaited<ReturnType<typeof createEmbeddedPostgresPool>>;
  let app!: ReturnType<typeof createCoreApiApp>;
  const dispatchedOtps: OtpDispatchPayload[] = [];

  const vaultCfg: VaultKeyConfig = {
    masterKey: '7star-day2-production-vault-master-key-64-chars-entropy-verified!',
    environment: 'production',
  };
  const jwtSecret = '7star-day2-hs256-jwt-signing-secret-minimum-32-chars-verified!!';

  const founderEmail = 'founder@7starlabs.com';
  const founderPassword = '7Star!Founder#2026';

  async function apiJson<T = Record<string, unknown>>(
    method: string,
    path: string,
    opts?: { token?: string; body?: unknown }
  ): Promise<{ status: number; json: T }> {
    const headers: Record<string, string> = {};
    if (opts?.token) {
      headers['Authorization'] = `Bearer ${opts.token}`;
    }
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await app.request(
      `http://localhost${path}`,
      {
        method,
        headers,
        ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      }
    );
    const json = (await res.json()) as T;
    return { status: res.status, json };
  }

  beforeAll(async () => {
    dbHandle = await createEmbeddedPostgresPool();
    const applied = await applyPendingMigrations(dbHandle.pool);
    expect(applied).toEqual(
      expect.arrayContaining([
        '0001_hq_and_platform_core.sql',
        '0002_hospitality_os_rls.sql',
        '0003_day2_auth_reset_and_hq_ledger.sql',
      ])
    );

    // Seed 7Star Labs HQ Founder Principal
    const founderHash = await hashPasswordPbkdf2(founderPassword);
    const client = await dbHandle.pool.connect();
    try {
      await client.query(
        `INSERT INTO platform.principals (
           id, email, phone_e164, full_name, password_hash, is_founder_admin, active
         ) VALUES ($1, $2, $3, $4, $5, TRUE, TRUE)`,
        ['prc_founder_hq', founderEmail, '254758667974', '7Star Founder', founderHash]
      );
    } finally {
      client.release();
    }

    app = createCoreApiApp({
      pool: dbHandle.pool,
      authConfig: {
        jwtSigningSecret: jwtSecret,
        vault: vaultCfg,
        onDispatchPasswordResetOtp: async (payload) => {
          dispatchedOtps.push(payload);
        },
      },
      hqConfig: {
        platformBaseDomain: '7starlabs.com',
        vault: vaultCfg,
      },
    });
  });

  afterAll(async () => {
    await dbHandle.close();
  });

  it('1. authenticates HQ founder, rotates refresh tokens atomically, blocks refresh replay, and revokes on logout', async () => {
    const loginRes = await apiJson<{
      ok: boolean;
      mfaRequired: boolean;
      accessToken: string;
      refreshToken: string;
      session: { role: string; isFounderAdmin: boolean };
    }>('POST', '/v1/auth/login', {
      body: { email: founderEmail, password: founderPassword, deviceLabel: 'Founder Workstation' },
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.json.mfaRequired).toBe(false);
    expect(loginRes.json.session.role).toBe('founder_super_admin');
    expect(loginRes.json.session.isFounderAdmin).toBe(true);

    const meRes = await apiJson<{ ok: boolean; session: { principalId: string } }>('GET', '/v1/auth/me', {
      token: loginRes.json.accessToken,
    });
    expect(meRes.status).toBe(200);
    expect(meRes.json.session.principalId).toBe('prc_founder_hq');

    // Rotate refresh token
    const refreshRes = await apiJson<{
      ok: boolean;
      accessToken: string;
      refreshToken: string;
    }>('POST', '/v1/auth/refresh', {
      body: { refreshToken: loginRes.json.refreshToken },
    });
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.json.refreshToken).not.toBe(loginRes.json.refreshToken);

    // Replaying the already-rotated refresh token MUST fail closed with 401
    const replayRes = await apiJson<{ ok: boolean; error: { code: string } }>('POST', '/v1/auth/refresh', {
      body: { refreshToken: loginRes.json.refreshToken },
    });
    expect(replayRes.status).toBe(401);
    expect(replayRes.json.error.code).toBe('REFRESH_TOKEN_INVALID');

    // Logout revokes the active session immediately on server side
    const logoutRes = await apiJson('POST', '/v1/auth/logout', {
      token: refreshRes.json.accessToken,
    });
    expect(logoutRes.status).toBe(200);

    const afterLogoutMe = await apiJson<{ error: { code: string } }>('GET', '/v1/auth/me', {
      token: refreshRes.json.accessToken,
    });
    expect(afterLogoutMe.status).toBe(401);
    expect(afterLogoutMe.json.error.code).toBe('SESSION_REVOKED');
  });

  it('2. provisions multi-product tenants atomically (hospitality_os + kadi_loyalty) and blocks tenant owners from HQ routes', async () => {
    const founderLogin = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { email: founderEmail, password: founderPassword },
    });
    const founderToken = founderLogin.json.accessToken;

    // Create an HQ sales lead first
    const leadRes = await apiJson<{ lead: { id: string; contactPhone: string } }>('POST', '/v1/hq/leads', {
      token: founderToken,
      body: {
        companyName: 'Savannah Sky Hospitality Ltd',
        contactName: 'Amina Wanjiku',
        contactPhone: '0712345678',
        interestedProduct: 'hospitality_os',
        targetTier: 'growth',
        estimatedMonthlyValueKes: 30_000,
      },
    });
    expect(leadRes.status).toBe(201);
    expect(leadRes.json.lead.contactPhone).toBe('254712345678');

    // Provision Product #1: hospitality_os tenant
    const hospProv = await apiJson<{
      provisioned: {
        clientId: string;
        tenantId: string;
        subscriptionId: string;
        setupInvoice: { id: string; totalAmountKes: number };
        customHostname: string;
        monthlyRetainerKes: number;
      };
    }>('POST', '/v1/hq/clients/provision', {
      token: founderToken,
      body: {
        clientLegalName: 'Savannah Sky Hospitality Ltd',
        productSlug: 'hospitality_os',
        tenantSlug: 'savannah_sky',
        businessDisplayName: 'Savannah Sky Rooftop',
        location: 'Westlands, Nairobi',
        planTier: 'growth',
        ownerUsername: 'owner',
        ownerFullName: 'Amina Wanjiku',
        ownerPhone: '0712345678',
        ownerPassword: 'Amina!StrongPass#2026',
        mpesaShortcode: '522533',
        whatsappPhoneNumberId: '109283746501928',
      },
    });
    expect(hospProv.status).toBe(201);
    expect(hospProv.json.provisioned.customHostname).toBe('savannah-sky.7starlabs.com');
    expect(hospProv.json.provisioned.monthlyRetainerKes).toBe(30_000);
    expect(hospProv.json.provisioned.setupInvoice.totalAmountKes).toBe(35_000);

    // Provision Product #2: kadi_loyalty tenant under the same 7Star Labs HQ!
    const kadiProv = await apiJson<{
      provisioned: {
        tenantId: string;
        customHostname: string;
        monthlyRetainerKes: number;
      };
    }>('POST', '/v1/hq/clients/provision', {
      token: founderToken,
      body: {
        clientLegalName: 'Barista Collective Kenya Ltd',
        productSlug: 'kadi_loyalty',
        tenantSlug: 'barista_collective',
        businessDisplayName: 'Barista Collective',
        location: 'Kilimani, Nairobi',
        planTier: 'starter',
        ownerUsername: 'owner',
        ownerFullName: 'David Kamau',
        ownerPhone: '0722111333',
        ownerPassword: 'David!StrongPass#2026',
      },
    });
    expect(kadiProv.status).toBe(201);
    expect(kadiProv.json.provisioned.customHostname).toBe('barista-collective.7starlabs.com');
    expect(kadiProv.json.provisioned.monthlyRetainerKes).toBe(7_500);

    // Reserved HQ hostname attempt MUST be rejected
    const reservedAttempt = await apiJson<{ error: { code: string } }>('POST', '/v1/hq/clients/provision', {
      token: founderToken,
      body: {
        clientLegalName: 'Bad Host Co',
        productSlug: 'hospitality_os',
        tenantSlug: 'bad_host',
        businessDisplayName: 'Bad Host',
        location: 'Nairobi',
        customHostname: 'hq.7starlabs.com',
        ownerFullName: 'Test Owner',
        ownerPhone: '0733444555',
        ownerPassword: 'Owner!StrongPass#2026',
      },
    });
    expect(reservedAttempt.status).toBe(422);
    expect(reservedAttempt.json.error.code).toBe('RESERVED_PLATFORM_HOSTNAME');

    // Venue owner logs into savannah_sky and is strictly blocked from 7Star Labs HQ endpoints
    const venueOwnerLogin = await apiJson<{
      accessToken: string;
      session: { role: string; tenantId: string };
    }>('POST', '/v1/auth/login', {
      body: {
        tenantSlug: 'savannah_sky',
        username: 'owner',
        password: 'Amina!StrongPass#2026',
      },
    });
    expect(venueOwnerLogin.status).toBe(200);
    expect(venueOwnerLogin.json.session.role).toBe('venue_owner');
    expect(venueOwnerLogin.json.session.tenantId).toBe(hospProv.json.provisioned.tenantId);

    const forbiddenHq = await apiJson<{ error: { code: string } }>('GET', '/v1/hq/overview', {
      token: venueOwnerLogin.json.accessToken,
    });
    expect(forbiddenHq.status).toBe(403);
    expect(forbiddenHq.json.error.code).toBe('HQ_FOUNDER_REQUIRED');
  });

  it('3. enforces Pay-First HQ invoice settlement, idempotent duplicate callbacks, quota upgrades,vault sealing & suspension revocation', async () => {
    const founderLogin = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { email: founderEmail, password: founderPassword },
    });
    const founderToken = founderLogin.json.accessToken;

    // Fetch Savannah tenant & setup invoice from DB
    const tx = await dbHandle.pool.connect();
    let savannahTenantId = '';
    let setupInvoiceId = '';
    try {
      const tRes = await tx.query<{ id: string }>(
        `SELECT id FROM hq.product_tenants WHERE slug = 'savannah_sky' LIMIT 1`
      );
      savannahTenantId = tRes.rows[0]!.id;
      const iRes = await tx.query<{ id: string }>(
        `SELECT i.id FROM hq.invoices i
         JOIN hq.subscriptions s ON s.id = i.subscription_id
         WHERE s.tenant_id = $1 LIMIT 1`,
        [savannahTenantId]
      );
      setupInvoiceId = iRes.rows[0]!.id;
    } finally {
      tx.release();
    }

    // Underpaid settlement (34,999 < 35,000) MUST fail closed with 422
    const underpaid = await apiJson<{ error: { code: string } }>(
      'POST',
      `/v1/hq/invoices/${setupInvoiceId}/settle`,
      {
        token: founderToken,
        body: {
          idempotencyKey: 'idem_setup_underpaid',
          paymentMethod: 'mpesa_stk',
          paidAmountKes: 34_999,
          providerReceipt: 'SJK100UNDER',
          providerResultCode: 0,
        },
      }
    );
    expect(underpaid.status).toBe(422);
    expect(underpaid.json.error.code).toBe('PAY_FIRST_INVOICE_UNDERPAID');

    // Exact Pay-First settlement succeeds
    const settled = await apiJson<{
      settled: { status: string; paidAmountKes: number; idempotentReplay: boolean };
    }>('POST', `/v1/hq/invoices/${setupInvoiceId}/settle`, {
      token: founderToken,
      body: {
        idempotencyKey: 'idem_setup_paid_1',
        paymentMethod: 'mpesa_stk',
        paidAmountKes: 35_000,
        providerReceipt: 'SJK35000REAL',
        providerResultCode: 0,
      },
    });
    expect(settled.status).toBe(200);
    expect(settled.json.settled.status).toBe('paid');
    expect(settled.json.settled.idempotentReplay).toBe(false);

    // Duplicate webhook replay with same receipt returns idempotentReplay: true without double-crediting ledger
    const replaySettled = await apiJson<{
      settled: { idempotentReplay: boolean };
    }>('POST', `/v1/hq/invoices/${setupInvoiceId}/settle`, {
      token: founderToken,
      body: {
        idempotencyKey: 'idem_setup_paid_1',
        paymentMethod: 'mpesa_stk',
        paidAmountKes: 35_000,
        providerReceipt: 'SJK35000REAL',
        providerResultCode: 0,
      },
    });
    expect(replaySettled.status).toBe(200);
    expect(replaySettled.json.settled.idempotentReplay).toBe(true);

    // Upgrade Savannah from growth (30k) -> enterprise (65k, 180 rpm)
    const quotaUp = await apiJson<{
      quota: { planTier: string; maxAiTurnsPerMin: number; isThrottled: boolean };
    }>('PATCH', `/v1/hq/tenants/${savannahTenantId}/quota`, {
      token: founderToken,
      body: { planTier: 'enterprise', isThrottled: false },
    });
    expect(quotaUp.status).toBe(200);
    expect(quotaUp.json.quota.planTier).toBe('enterprise');
    expect(quotaUp.json.quota.maxAiTurnsPerMin).toBe(180);

    // Seal dedicated Meta token in Vault and rotate key_version 1 -> 2
    const seal1 = await apiJson<{ vault: { keyVersion: number } }>(
      'PUT',
      `/v1/hq/tenants/${savannahTenantId}/vault`,
      {
        token: founderToken,
        body: {
          productSlug: 'hospitality_os',
          secretKind: 'meta_whatsapp_token',
          plaintextSecret: 'EAAG_SAVANNAH_DEDICATED_META_TOKEN_V1',
        },
      }
    );
    expect(seal1.status).toBe(200);
    expect(seal1.json.vault.keyVersion).toBe(1);

    const seal2 = await apiJson<{ vault: { keyVersion: number } }>(
      'PUT',
      `/v1/hq/tenants/${savannahTenantId}/vault`,
      {
        token: founderToken,
        body: {
          productSlug: 'hospitality_os',
          secretKind: 'meta_whatsapp_token',
          plaintextSecret: 'EAAG_SAVANNAH_DEDICATED_META_TOKEN_V2',
        },
      }
    );
    expect(seal2.status).toBe(200);
    expect(seal2.json.vault.keyVersion).toBe(2);

    // Confirm raw DB contains ZERO plaintext and decrypts cleanly with @7star/vault
    const verifyTx = await dbHandle.pool.connect();
    try {
      const vRes = await verifyTx.query<{ sealed_envelope: string }>(
        `SELECT sealed_envelope FROM platform.credential_vault
         WHERE product_slug = 'hospitality_os' AND tenant_id = $1 AND secret_kind = 'meta_whatsapp_token'`,
        [savannahTenantId]
      );
      const envelope = vRes.rows[0]!.sealed_envelope;
      expect(envelope).not.toContain('EAAG_SAVANNAH');
      const decrypted = await unsealVaultSecret(vaultCfg, {
        product: 'hospitality_os',
        tenantId: asTenantId(savannahTenantId),
        secretKind: 'meta_whatsapp_token',
        sealedEnvelope: envelope,
      });
      expect(decrypted).toBe('EAAG_SAVANNAH_DEDICATED_META_TOKEN_V2');
    } finally {
      verifyTx.release();
    }

    // Verify HQ Company Overview aggregates exact MRR (65,000 + 7,500 = 72,500) & collected revenue (35,000)
    const overviewRes = await apiJson<{
      overview: {
        financials: {
          activeSubscriptions: number;
          monthlyRecurringRevenueKes: number;
          totalCollectedRevenueKes: number;
        };
        products: Array<{ productSlug: string; totalTenants: number }>;
      };
    }>('GET', '/v1/hq/overview', { token: founderToken });
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.json.overview.financials.activeSubscriptions).toBe(2);
    expect(overviewRes.json.overview.financials.monthlyRecurringRevenueKes).toBe(72_500);
    expect(overviewRes.json.overview.financials.totalCollectedRevenueKes).toBe(35_000);
    expect(overviewRes.json.overview.products).toHaveLength(2);

    // Suspending Savannah immediately revokes active owner sessions!
    const ownerLogin = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { tenantSlug: 'savannah_sky', username: 'owner', password: 'Amina!StrongPass#2026' },
    });
    expect(ownerLogin.status).toBe(200);

    const suspendRes = await apiJson<{ tenant: { status: string; revokedSessions: number } }>(
      'PATCH',
      `/v1/hq/tenants/${savannahTenantId}/status`,
      {
        token: founderToken,
        body: { status: 'suspended', reason: 'Compliance hold test' },
      }
    );
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.json.tenant.revokedSessions).toBeGreaterThanOrEqual(1);

    const ownerMeAfterSuspend = await apiJson('GET', '/v1/auth/me', {
      token: ownerLogin.json.accessToken,
    });
    expect(ownerMeAfterSuspend.status).toBe(401);

    // Re-activate Savannah for subsequent tests
    await apiJson('PATCH', `/v1/hq/tenants/${savannahTenantId}/status`, {
      token: founderToken,
      body: { status: 'active' },
    });
  });

  it('4. enforces 5-strike brute-force lockout, OTP reset attempt cap, password rotation & RFC 6238 TOTP 2FA replay block', async () => {
    // 5 wrong passwords on Savannah owner triggers 15-min lockout
    for (let i = 1; i <= 5; i++) {
      const bad = await apiJson('POST', '/v1/auth/login', {
        body: { tenantSlug: 'savannah_sky', username: 'owner', password: `WrongPass#${i}` },
      });
      expect(bad.status).toBe(401);
    }

    // 6th attempt even with CORRECT password MUST fail with 429 ACCOUNT_LOCKED
    const lockedAttempt = await apiJson<{ error: { code: string } }>('POST', '/v1/auth/login', {
      body: { tenantSlug: 'savannah_sky', username: 'owner', password: 'Amina!StrongPass#2026' },
    });
    expect(lockedAttempt.status).toBe(429);
    expect(lockedAttempt.json.error.code).toBe('ACCOUNT_LOCKED');

    // Request self-service password reset OTP via phone (zero enumeration)
    dispatchedOtps.length = 0;
    const resetReq = await apiJson<{ accepted: boolean }>('POST', '/v1/auth/password-reset/request', {
      body: { identifier: '0712345678' },
    });
    expect(resetReq.status).toBe(200);
    expect(resetReq.json.accepted).toBe(true);
    expect(dispatchedOtps).toHaveLength(1);
    const realOtp = dispatchedOtps[0]!.otpCode;
    expect(realOtp).toMatch(/^\d{6}$/);

    // Complete password reset -> clears lockout and rotates password
    const newOwnerPass = 'Amina!RotatedSecure#2027';
    const resetConfirm = await apiJson<{ reset: boolean }>('POST', '/v1/auth/password-reset/confirm', {
      body: { identifier: '0712345678', otpCode: realOtp, newPassword: newOwnerPass },
    });
    expect(resetConfirm.status).toBe(200);
    expect(resetConfirm.json.reset).toBe(true);

    // Owner signs in cleanly with new password and enrolls RFC 6238 TOTP 2FA
    const ownerLogin = await apiJson<{ accessToken: string }>('POST', '/v1/auth/login', {
      body: { tenantSlug: 'savannah_sky', username: 'owner', password: newOwnerPass },
    });
    expect(ownerLogin.status).toBe(200);

    const setup2fa = await apiJson<{
      secretBase32: string;
      otpauthUri: string;
      recoveryCodes: string[];
    }>('POST', '/v1/auth/2fa/setup', { token: ownerLogin.json.accessToken });
    expect(setup2fa.status).toBe(200);
    expect(setup2fa.json.otpauthUri).toContain('otpauth://totp/');

    const stepNow = Math.floor(Date.now() / 1_000 / 30);
    const enrollCode = await computeTotpAtStep(setup2fa.json.secretBase32, stepNow - 1);
    const activate2fa = await apiJson<{ activated: boolean; recoveryCodes: string[] }>(
      'POST',
      '/v1/auth/2fa/activate',
      {
        token: ownerLogin.json.accessToken,
        body: { secretBase32: setup2fa.json.secretBase32, code: enrollCode },
      }
    );
    expect(activate2fa.status).toBe(200);
    expect(activate2fa.json.activated).toBe(true);
    const savedRecoveryCode = activate2fa.json.recoveryCodes[0]!;

    // Next login requires MFA challenge
    const mfaChallengeLogin = await apiJson<{
      mfaRequired: boolean;
      mfaChallengeToken: string;
    }>('POST', '/v1/auth/login', {
      body: { tenantSlug: 'savannah_sky', username: 'owner', password: newOwnerPass },
    });
    expect(mfaChallengeLogin.status).toBe(200);
    expect(mfaChallengeLogin.json.mfaRequired).toBe(true);

    // Using mfaChallengeToken as a Bearer access token MUST fail closed with 401
    const illegalAccess = await apiJson<{ error: { code: string } }>('GET', '/v1/auth/me', {
      token: mfaChallengeLogin.json.mfaChallengeToken,
    });
    expect(illegalAccess.status).toBe(401);
    expect(illegalAccess.json.error.code).toBe('INVALID_ACCESS_TOKEN_PURPOSE');

    // Valid TOTP at currentStep succeeds
    const liveTotp = await computeTotpAtStep(setup2fa.json.secretBase32, stepNow);
    const mfaVerified = await apiJson<{
      accessToken: string;
      session: { mfaVerified: boolean };
    }>('POST', '/v1/auth/2fa/verify-login', {
      body: { mfaChallengeToken: mfaChallengeLogin.json.mfaChallengeToken, code: liveTotp },
    });
    expect(mfaVerified.status).toBe(200);
    expect(mfaVerified.json.session.mfaVerified).toBe(true);

    // Replaying the EXACT SAME TOTP code in the same 30s window MUST fail with TOTP_REPLAY_DETECTED
    const mfaChallenge2 = await apiJson<{ mfaChallengeToken: string }>('POST', '/v1/auth/login', {
      body: { tenantSlug: 'savannah_sky', username: 'owner', password: newOwnerPass },
    });
    const replayTotp = await apiJson<{ error: { code: string } }>('POST', '/v1/auth/2fa/verify-login', {
      body: { mfaChallengeToken: mfaChallenge2.json.mfaChallengeToken, code: liveTotp },
    });
    expect(replayTotp.status).toBe(401);
    expect(replayTotp.json.error.code).toBe('TOTP_REPLAY_DETECTED');

    // Single-use recovery code works ONCE and is burned permanently
    const recoveryOk = await apiJson<{ session: { mfaVerified: boolean } }>('POST', '/v1/auth/2fa/verify-login', {
      body: { mfaChallengeToken: mfaChallenge2.json.mfaChallengeToken, code: savedRecoveryCode },
    });
    expect(recoveryOk.status).toBe(200);
    expect(recoveryOk.json.session.mfaVerified).toBe(true);

    const recoveryReplay = await apiJson<{ error: { code: string } }>('POST', '/v1/auth/2fa/verify-login', {
      body: { mfaChallengeToken: mfaChallenge2.json.mfaChallengeToken, code: savedRecoveryCode },
    });
    expect(recoveryReplay.status).toBe(401);
    expect(recoveryReplay.json.error.code).toBe('INVALID_RECOVERY_CODE');
  });
});
