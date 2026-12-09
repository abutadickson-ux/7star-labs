import { Hono, type Context } from 'hono';
import {
  ActivateTotpRequestSchema,
  ChangePasswordRequestSchema,
  CreateLeadDealSchema,
  DomainError,
  IssueHqInvoiceSchema,
  LoginRequestSchema,
  PasswordResetConfirmSchema,
  PasswordResetRequestSchema,
  PLAN_TIER_QUOTAS,
  PRODUCT_CATALOG,
  ProvisionProductTenantSchema,
  RefreshTokenRequestSchema,
  SealTenantCredentialSchema,
  SettleHqInvoiceSchema,
  UpdateTenantQuotaGovernanceSchema,
  UpdateTenantStatusSchema,
  VerifyMfaLoginSchema,
} from '@7star/contracts';
import {
  EnterpriseAuthService,
  randomHex,
  sha256Hex,
  type AuthenticatedSession,
  type AuthRuntimeConfig,
  type RequestAuditMeta,
} from '@7star/auth';
import type { DbPoolLike } from '@7star/db';
import { verifyPayFirstSettlement } from '@7star/payments';
import {
  HqControlPlaneService,
  type HqControlPlaneConfig,
} from './services/hqControlPlaneService.ts';

export interface CoreApiDependencies {
  readonly pool: DbPoolLike;
  readonly authConfig: AuthRuntimeConfig;
  readonly hqConfig: HqControlPlaneConfig;
}

type AppVariables = {
  requestId: string;
  auditMeta: RequestAuditMeta;
  session: AuthenticatedSession;
};

function parseZodOrThrow<T>(schema: { safeParse: (raw: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ message?: string }> } } }, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid request payload.');
  }
  return parsed.data;
}

export function createCoreApiApp(deps?: CoreApiDependencies) {
  const app = new Hono<{ Variables: AppVariables }>();

  const authService = deps ? new EnterpriseAuthService(deps.pool, deps.authConfig) : null;
  const hqService = deps ? new HqControlPlaneService(deps.pool, deps.hqConfig) : null;

  const requireDeps = () => {
    if (!authService || !hqService) {
      throw new DomainError(503, 'DB_POOL_UNBOUND', 'Database pool is not bound in this runtime.');
    }
    return { authService, hqService };
  };

  app.use('*', async (c, next) => {
    const requestId = `req_${randomHex(10)}`;
    const forwardedIp = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? '0.0.0.0';
    const ipHash = (await sha256Hex(forwardedIp)).slice(0, 16);
    c.set('requestId', requestId);
    c.set('auditMeta', { requestId, ipHash });
    c.header('X-Request-Id', requestId);
    await next();
  });

  app.onError((err, c) => {
    const requestId = c.get('requestId');
    if (err instanceof DomainError) {
      return c.json(
        {
          ok: false,
          error: {
            code: err.code,
            message: err.message,
            requestId,
          },
        },
        err.statusCode as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503
      );
    }
    return c.json(
      {
        ok: false,
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected internal error occurred.',
          requestId,
        },
      },
      500
    );
  });

  const requireAuth = async (c: Context<{ Variables: AppVariables }>, next: () => Promise<void>) => {
    const { authService: svc } = requireDeps();
    const header = c.req.header('authorization') ?? '';
    if (!header.toLowerCase().startsWith('bearer ')) {
      throw new DomainError(401, 'MISSING_BEARER_TOKEN', 'Authorization: Bearer <token> header is required.');
    }
    const token = header.slice(7).trim();
    const session = await svc.authenticateAccessToken(token);
    c.set('session', session);
    await next();
  };

  // -------------------------------------------------------------------------
  // Public Health & Catalog
  // -------------------------------------------------------------------------
  app.get('/v1/health', (c) => {
    return c.json({
      ok: true,
      company: '7Star Labs',
      service: '7star-core-api',
      version: '2.0.0-day2',
      architecture: 'single-postgres-rls-typescript',
    });
  });

  app.get('/v1/hq/products', (c) => {
    return c.json({
      ok: true,
      company: '7Star Labs',
      products: Object.values(PRODUCT_CATALOG),
      planQuotas: PLAN_TIER_QUOTAS,
    });
  });

  app.post('/v1/hq/leads/validate', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    const data = parseZodOrThrow(CreateLeadDealSchema, raw);
    return c.json({ ok: true, lead: data }, 201);
  });

  app.post('/v1/payments/verify-settlement', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    const decision = verifyPayFirstSettlement(raw);
    return c.json({ ok: true, decision });
  });

  // -------------------------------------------------------------------------
  // Day 2: Authentication, TOTP 2FA & Self-Service Password Recovery Routes
  // -------------------------------------------------------------------------
  app.post('/v1/auth/login', async (c) => {
    const { authService: svc } = requireDeps();
    const body = parseZodOrThrow(LoginRequestSchema, await c.req.json().catch(() => null));
    const result = await svc.login(body, c.get('auditMeta'));
    return c.json({ ok: true, ...result });
  });

  app.post('/v1/auth/2fa/verify-login', async (c) => {
    const { authService: svc } = requireDeps();
    const body = parseZodOrThrow(VerifyMfaLoginSchema, await c.req.json().catch(() => null));
    const result = await svc.verifyMfaLogin(body, c.get('auditMeta'));
    return c.json({ ok: true, ...result });
  });

  app.post('/v1/auth/refresh', async (c) => {
    const { authService: svc } = requireDeps();
    const body = parseZodOrThrow(RefreshTokenRequestSchema, await c.req.json().catch(() => null));
    const result = await svc.refreshSession(body.refreshToken, c.get('auditMeta'));
    return c.json({ ok: true, ...result });
  });

  app.post('/v1/auth/logout', requireAuth, async (c) => {
    const { authService: svc } = requireDeps();
    await svc.logoutSession(c.get('session'), c.get('auditMeta'));
    return c.json({ ok: true });
  });

  app.get('/v1/auth/me', requireAuth, (c) => {
    return c.json({ ok: true, session: c.get('session') });
  });

  app.post('/v1/auth/2fa/setup', requireAuth, async (c) => {
    const { authService: svc } = requireDeps();
    const setup = await svc.enrollAndActivateTotp({
      session: c.get('session'),
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, ...setup });
  });

  app.post('/v1/auth/2fa/activate', requireAuth, async (c) => {
    const { authService: svc } = requireDeps();
    const raw = (await c.req.json().catch(() => null)) as { secretBase32?: string; code?: string } | null;
    const parsedCode = parseZodOrThrow(ActivateTotpRequestSchema, { code: raw?.code });
    if (!raw?.secretBase32) {
      throw new DomainError(400, 'MISSING_TOTP_SECRET', 'secretBase32 from /v1/auth/2fa/setup is required.');
    }
    const activated = await svc.enrollAndActivateTotp({
      session: c.get('session'),
      secretBase32: raw.secretBase32,
      verificationCode: parsedCode.code,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, ...activated });
  });

  app.post('/v1/auth/change-password', requireAuth, async (c) => {
    const { authService: svc } = requireDeps();
    const body = parseZodOrThrow(ChangePasswordRequestSchema, await c.req.json().catch(() => null));
    const res = await svc.changePassword(
      c.get('session'),
      body.currentPassword,
      body.newPassword,
      c.get('auditMeta')
    );
    return c.json({ ok: true, ...res });
  });

  app.post('/v1/auth/password-reset/request', async (c) => {
    const { authService: svc } = requireDeps();
    const body = parseZodOrThrow(PasswordResetRequestSchema, await c.req.json().catch(() => null));
    const res = await svc.requestPasswordReset(body, c.get('auditMeta'));
    return c.json({ ok: true, ...res });
  });

  app.post('/v1/auth/password-reset/confirm', async (c) => {
    const { authService: svc } = requireDeps();
    const body = parseZodOrThrow(PasswordResetConfirmSchema, await c.req.json().catch(() => null));
    const res = await svc.confirmPasswordReset(body, c.get('auditMeta'));
    return c.json({ ok: true, ...res });
  });

  // -------------------------------------------------------------------------
  // Day 2: 7Star Labs HQ Control Plane Routes (Founder Administration)
  // -------------------------------------------------------------------------
  app.get('/v1/hq/overview', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const overview = await hq.getCompanyOverview(c.get('session'));
    return c.json({ ok: true, overview });
  });

  app.post('/v1/hq/leads', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(CreateLeadDealSchema, await c.req.json().catch(() => null));
    const created = await hq.createLeadDeal(c.get('session'), body, c.get('auditMeta'));
    return c.json({ ok: true, lead: created }, 201);
  });

  app.get('/v1/hq/leads', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const leads = await hq.listLeads(c.get('session'));
    return c.json({ ok: true, leads });
  });

  app.post('/v1/hq/clients/provision', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(ProvisionProductTenantSchema, await c.req.json().catch(() => null));
    const provisioned = await hq.provisionProductTenant(c.get('session'), body, c.get('auditMeta'));
    return c.json({ ok: true, provisioned }, 201);
  });

  app.post('/v1/hq/invoices', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(IssueHqInvoiceSchema, await c.req.json().catch(() => null));
    const invoice = await hq.issueInvoice(c.get('session'), body, c.get('auditMeta'));
    return c.json({ ok: true, invoice }, 201);
  });

  app.post('/v1/hq/invoices/:invoiceId/settle', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(SettleHqInvoiceSchema, await c.req.json().catch(() => null));
    const settled = await hq.settleInvoice(
      c.get('session'),
      c.req.param('invoiceId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, settled });
  });

  app.patch('/v1/hq/tenants/:tenantId/quota', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(UpdateTenantQuotaGovernanceSchema, await c.req.json().catch(() => null));
    const updated = await hq.updateTenantQuotaGovernance(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, quota: updated });
  });

  app.patch('/v1/hq/tenants/:tenantId/status', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(UpdateTenantStatusSchema, await c.req.json().catch(() => null));
    const updated = await hq.updateTenantStatus(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, tenant: updated });
  });

  app.put('/v1/hq/tenants/:tenantId/vault', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(SealTenantCredentialSchema, await c.req.json().catch(() => null));
    const sealed = await hq.sealTenantCredential(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, vault: sealed });
  });

  return app;
}

export const coreApiApp = createCoreApiApp();
