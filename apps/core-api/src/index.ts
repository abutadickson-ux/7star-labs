import { Hono, type Context } from 'hono';
import {
  ActivateTotpRequestSchema,
  AdvanceStationTicketSchema,
  ChangePasswordRequestSchema,
  ClusterHeartbeatIngestSchema,
  CompleteStudioShotSchema,
  CounterPosSettleOrderSchema,
  CreateLeadDealSchema,
  CreatePayFirstOrderSchema,
  CreateReservationSchema,
  CreateStudioFilmProjectSchema,
  CreateVenueStaffSchema,
  CreateVipBroadcastCampaignSchema,
  DomainError,
  DrBackupRunReportSchema,
  HumanTakeoverToggleSchema,
  InitiateHqInvoiceCheckoutSchema,
  InitiateOrderCheckoutSchema,
  IssueHqInvoiceSchema,
  LeaseNextStudioShotSchema,
  LegacySplitBrainImportBundleSchema,
  LoginRequestSchema,
  PasswordResetConfirmSchema,
  PasswordResetRequestSchema,
  PLAN_TIER_QUOTAS,
  PRODUCT_CATALOG,
  ProvisionProductTenantSchema,
  RefreshTokenRequestSchema,
  RegisterVapidSubscriptionSchema,
  SealTenantCredentialSchema,
  SeedStudioFilmShotsSchema,
  SendHumanInboxReplySchema,
  SettleHqInvoiceSchema,
  StationEnum,
  UpdateCatalogInventorySchema,
  UpdateStudioShotPromptSchema,
  UpdateTenantQuotaGovernanceSchema,
  UpdateTenantStatusSchema,
  UpsertCatalogItemSchema,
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
  HospitalityOpsService,
  type HospitalityOpsConfig,
} from './services/hospitalityOpsService.ts';
import {
  HqControlPlaneService,
  type HqControlPlaneConfig,
} from './services/hqControlPlaneService.ts';
import {
  WhatsAppConciergeService,
  type WhatsAppConciergeConfig,
} from './services/whatsappConciergeService.ts';
import {
  OpsAndDrService,
  type OffHostDrStorageAdapter,
  type OpsAndDrConfig,
} from './services/opsAndDrService.ts';
import { CutoverMigrationService } from './services/cutoverMigrationService.ts';
import {
  FilmStudioControlPlaneService,
  type FilmStudioMediaStorageConfig,
} from './services/filmStudioService.ts';
import {
  EDGE_SIGNATURE_HEADER,
  EDGE_TIMESTAMP_HEADER,
} from '@7star/whatsapp-ai';

export type { PlatformPaymentRailsConfig } from './services/paymentRailsConfig.ts';
export type { HospitalityOpsConfig } from './services/hospitalityOpsService.ts';
export type { HqControlPlaneConfig } from './services/hqControlPlaneService.ts';
export type { WhatsAppConciergeConfig } from './services/whatsappConciergeService.ts';
export {
  OpsAndDrService,
  encryptDrSnapshotEnvelope,
  decryptDrSnapshotEnvelope,
  type OffHostDrStorageAdapter,
  type OpsAndDrConfig,
} from './services/opsAndDrService.ts';

export interface CoreApiDependencies {
  readonly pool: DbPoolLike;
  readonly authConfig: AuthRuntimeConfig;
  readonly hqConfig: HqControlPlaneConfig;
  readonly hospitalityConfig?: HospitalityOpsConfig | undefined;
  readonly whatsappConfig?: WhatsAppConciergeConfig | undefined;
  readonly opsConfig?: OpsAndDrConfig | undefined;
  readonly studioStorageConfig?: FilmStudioMediaStorageConfig | undefined;
}

type AppVariables = {
  requestId: string;
  auditMeta: RequestAuditMeta;
  session: AuthenticatedSession;
};

function parseZodOrThrow<T>(
  schema: {
    safeParse: (
      raw: unknown
    ) =>
      | { success: true; data: T }
      | { success: false; error: { issues: Array<{ message?: string }> } };
  },
  raw: unknown
): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new DomainError(
      400,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Invalid request payload.'
    );
  }
  return parsed.data;
}

export function createCoreApiApp(deps?: CoreApiDependencies) {
  const app = new Hono<{ Variables: AppVariables }>();

  const authService = deps ? new EnterpriseAuthService(deps.pool, deps.authConfig) : null;
  const hqService = deps ? new HqControlPlaneService(deps.pool, deps.hqConfig) : null;
  const hospitalityService = deps
    ? new HospitalityOpsService(
        deps.pool,
        deps.hospitalityConfig ?? {
          platformBaseDomain: deps.hqConfig.platformBaseDomain,
          vault: deps.hqConfig.vault,
          defaultRails: deps.hqConfig.paymentRails,
        }
      )
    : null;
  const whatsappService =
    deps && hospitalityService
      ? new WhatsAppConciergeService(
          deps.pool,
          hospitalityService,
          deps.whatsappConfig ?? {
            vault: deps.hqConfig.vault,
            fetchImpl: deps.hqConfig.paymentRails?.fetchImpl,
          }
        )
      : null;
  const opsService = deps
    ? new OpsAndDrService(
        deps.pool,
        deps.opsConfig ?? {
          vault: deps.hqConfig.vault,
        }
      )
    : null;
  const cutoverService = deps
    ? new CutoverMigrationService(deps.pool, {
        platformBaseDomain: deps.hqConfig.platformBaseDomain,
      })
    : null;
  const filmStudioService = deps
    ? new FilmStudioControlPlaneService(deps.pool, deps.studioStorageConfig)
    : null;

  const requireDeps = () => {
    if (
      !authService ||
      !hqService ||
      !hospitalityService ||
      !whatsappService ||
      !opsService ||
      !cutoverService ||
      !filmStudioService
    ) {
      throw new DomainError(503, 'DB_POOL_UNBOUND', 'Database pool is not bound in this runtime.');
    }
    return {
      authService,
      hqService,
      hospitalityService,
      whatsappService,
      opsService,
      cutoverService,
      filmStudioService,
    };
  };

  app.use('*', async (c, next) => {
    const requestId = `req_${randomHex(10)}`;
    const forwardedIp =
      c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? '0.0.0.0';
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
        err.statusCode as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503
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

  const requireAuth = async (
    c: Context<{ Variables: AppVariables }>,
    next: () => Promise<void>
  ) => {
    const { authService: svc } = requireDeps();
    const header = c.req.header('authorization') ?? '';
    if (!header.toLowerCase().startsWith('bearer ')) {
      throw new DomainError(
        401,
        'MISSING_BEARER_TOKEN',
        'Authorization: Bearer <token> header is required.'
      );
    }
    const token = header.slice(7).trim();
    const session = await svc.authenticateAccessToken(token);
    c.set('session', session);
    await next();
  };

  const resolveOptionalSession = async (
    c: Context<{ Variables: AppVariables }>
  ): Promise<AuthenticatedSession | null> => {
    const header = c.req.header('authorization') ?? '';
    if (!header.toLowerCase().startsWith('bearer ')) {
      return null;
    }
    const { authService: svc } = requireDeps();
    return svc.authenticateAccessToken(header.slice(7).trim());
  };

  // -------------------------------------------------------------------------
  // Public Health & Catalog
  // -------------------------------------------------------------------------
  app.get('/v1/health', (c) => {
    return c.json({
      ok: true,
      company: '7Star Labs',
      service: '7star-core-api',
      version: '2.4.0-day7-ga',
      architecture: 'single-postgres-rls-typescript',
      paymentRails: ['daraja_mpesa', 'stripe_visa_card', 'paypal_orders_v2', 'visa_card_pdq', 'cash'],
      aiConcierge: 'gemini-4-hydrogen+gemini-decision-1',
      drEncryption: 'aes-256-gcm-hkdf-sha256',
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
    const raw = (await c.req.json().catch(() => null)) as {
      secretBase32?: string;
      code?: string;
    } | null;
    const parsedCode = parseZodOrThrow(ActivateTotpRequestSchema, { code: raw?.code });
    if (!raw?.secretBase32) {
      throw new DomainError(
        400,
        'MISSING_TOTP_SECRET',
        'secretBase32 from /v1/auth/2fa/setup is required.'
      );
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
  // Day 2 & Day 3: 7Star Labs HQ Control Plane & Multi-Rail HQ Billing Routes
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
    const body = parseZodOrThrow(
      ProvisionProductTenantSchema,
      await c.req.json().catch(() => null)
    );
    const provisioned = await hq.provisionProductTenant(c.get('session'), body, c.get('auditMeta'));
    return c.json({ ok: true, provisioned }, 201);
  });

  app.post('/v1/hq/invoices', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(IssueHqInvoiceSchema, await c.req.json().catch(() => null));
    const invoice = await hq.issueInvoice(c.get('session'), body, c.get('auditMeta'));
    return c.json({ ok: true, invoice }, 201);
  });

  app.post('/v1/hq/invoices/:invoiceId/checkout', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(
      InitiateHqInvoiceCheckoutSchema,
      await c.req.json().catch(() => null)
    );
    const checkout = await hq.initiateInvoiceCheckout(
      c.get('session'),
      c.req.param('invoiceId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, checkout }, 201);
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

  app.post('/v1/hq/payments/paypal/:paypalOrderId/capture', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const raw = (await c.req.json().catch(() => ({}))) as { idempotencyKey?: string } | null;
    const paypalOrderId = c.req.param('paypalOrderId') ?? '';
    const idempotencyKey =
      raw?.idempotencyKey?.trim() ||
      c.req.header('idempotency-key')?.trim() ||
      `hq_pp_cap_${paypalOrderId}`;
    const settled = await hq.captureHqPayPalInvoice(
      c.get('session'),
      paypalOrderId,
      idempotencyKey,
      c.get('auditMeta')
    );
    return c.json({ ok: true, settled });
  });

  app.patch('/v1/hq/tenants/:tenantId/quota', requireAuth, async (c) => {
    const { hqService: hq } = requireDeps();
    const body = parseZodOrThrow(
      UpdateTenantQuotaGovernanceSchema,
      await c.req.json().catch(() => null)
    );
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

  // -------------------------------------------------------------------------
  // Day 3: Payment Gateway Webhooks (HQ & Multi-Tenant Hospitality OS)
  //        Note: `/v1/webhooks/stripe/hq` MUST precede `/:tenantId`!
  // -------------------------------------------------------------------------
  app.post('/v1/webhooks/stripe/hq', async (c) => {
    const { hqService: hq } = requireDeps();
    const rawBody = await c.req.text();
    const sig = c.req.header('stripe-signature') ?? '';
    const result = await hq.handleHqStripeWebhook(rawBody, sig, c.get('auditMeta'));
    return c.json({ ok: true, ...result });
  });

  app.post('/v1/webhooks/stripe/:tenantId', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const rawBody = await c.req.text();
    const sig = c.req.header('stripe-signature') ?? '';
    const result = await hosp.handleStripeWebhook({
      rawTenantId: c.req.param('tenantId') ?? '',
      rawBody,
      stripeSignatureHeader: sig,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, ...result });
  });

  app.post('/v1/webhooks/daraja/:tenantId', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const webhookToken =
      c.req.header('x-daraja-webhook-token') ?? c.req.query('token') ?? '';
    const rawPayload: unknown = await c.req.json().catch(() => null);
    const result = await hosp.handleDarajaCallback({
      rawTenantId: c.req.param('tenantId') ?? '',
      webhookToken,
      rawPayload,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, ...result });
  });

  // -------------------------------------------------------------------------
  // Day 3: Product #1 Hospitality OS (Staff, Catalog, Pay-First Multi-Rail POS,
  //        Strict FIFO KDS, Auto-86, VIP Reservations & RS256 Wallet Passes)
  // -------------------------------------------------------------------------
  app.post('/v1/venues/:tenantId/staff', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const body = parseZodOrThrow(CreateVenueStaffSchema, await c.req.json().catch(() => null));
    const staff = await hosp.createStaffMember(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, staff }, 201);
  });

  app.get('/v1/venues/:tenantId/catalog', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const onlyAvailable = c.req.query('available') === 'true';
    const items = await hosp.listCatalogItems(c.req.param('tenantId') ?? '', { onlyAvailable });
    return c.json({ ok: true, items });
  });

  app.post('/v1/venues/:tenantId/catalog', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const body = parseZodOrThrow(UpsertCatalogItemSchema, await c.req.json().catch(() => null));
    const item = await hosp.upsertCatalogItem(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, item }, 201);
  });

  app.patch('/v1/venues/:tenantId/catalog/:itemId/inventory', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const body = parseZodOrThrow(
      UpdateCatalogInventorySchema,
      await c.req.json().catch(() => null)
    );
    const item = await hosp.updateCatalogInventory(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      c.req.param('itemId') ?? '',
      body,
      c.get('auditMeta')
    );
    return c.json({ ok: true, item });
  });

  app.post('/v1/venues/:tenantId/orders', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const session = await resolveOptionalSession(c);
    const body = parseZodOrThrow(CreatePayFirstOrderSchema, await c.req.json().catch(() => null));
    const order = await hosp.createPayFirstOrder({
      session,
      rawTenantId: c.req.param('tenantId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, order }, order.idempotentReplay ? 200 : 201);
  });

  app.get('/v1/venues/:tenantId/orders/:orderId', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const order = await hosp.getOrderDetails(
      c.req.param('tenantId') ?? '',
      c.req.param('orderId') ?? ''
    );
    return c.json({ ok: true, order });
  });

  app.post('/v1/venues/:tenantId/orders/:orderId/checkout', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const body = parseZodOrThrow(
      InitiateOrderCheckoutSchema,
      await c.req.json().catch(() => null)
    );
    const checkout = await hosp.initiateOrderCheckout({
      rawTenantId: c.req.param('tenantId') ?? '',
      orderId: c.req.param('orderId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, checkout }, 201);
  });

  app.post('/v1/venues/:tenantId/orders/:orderId/settle-counter', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const body = parseZodOrThrow(
      CounterPosSettleOrderSchema,
      await c.req.json().catch(() => null)
    );
    const settled = await hosp.settleCounterPosOrder({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      orderId: c.req.param('orderId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, settled });
  });

  app.post('/v1/venues/:tenantId/payments/paypal/:paypalOrderId/capture', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const raw = (await c.req.json().catch(() => ({}))) as { idempotencyKey?: string } | null;
    const paypalOrderId = c.req.param('paypalOrderId') ?? '';
    const idempotencyKey =
      raw?.idempotencyKey?.trim() ||
      c.req.header('idempotency-key')?.trim() ||
      `pp_cap_${paypalOrderId}`;
    const settled = await hosp.capturePayPalCheckout({
      rawTenantId: c.req.param('tenantId') ?? '',
      paypalOrderId,
      idempotencyKey,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, settled });
  });

  app.get('/v1/venues/:tenantId/kds/tickets', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const rawStation = c.req.query('station');
    const stationFilter = rawStation ? parseZodOrThrow(StationEnum, rawStation) : undefined;
    const includeDispatched = c.req.query('includeDispatched') === 'true';
    const tickets = await hosp.listStationTickets({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      stationFilter,
      includeDispatched,
    });
    return c.json({ ok: true, tickets });
  });

  app.patch('/v1/venues/:tenantId/kds/tickets/:ticketId', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const body = parseZodOrThrow(
      AdvanceStationTicketSchema,
      await c.req.json().catch(() => null)
    );
    const ticket = await hosp.advanceStationTicket({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      ticketId: c.req.param('ticketId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, ticket });
  });

  app.get('/v1/venues/:tenantId/zones', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const zones = await hosp.listVenueZones(c.req.param('tenantId') ?? '');
    return c.json({ ok: true, zones });
  });

  app.post('/v1/venues/:tenantId/reservations', async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const session = await resolveOptionalSession(c);
    const body = parseZodOrThrow(CreateReservationSchema, await c.req.json().catch(() => null));
    const reservation = await hosp.createReservation({
      session,
      rawTenantId: c.req.param('tenantId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, reservation }, 201);
  });

  app.get('/v1/venues/:tenantId/reservations', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const reservations = await hosp.listReservations(
      c.get('session'),
      c.req.param('tenantId') ?? ''
    );
    return c.json({ ok: true, reservations });
  });

  app.post('/v1/venues/:tenantId/guests/:guestId/wallet-pass', requireAuth, async (c) => {
    const { hospitalityService: hosp } = requireDeps();
    const pass = await hosp.issueGuestWalletPass({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      guestId: c.req.param('guestId') ?? '',
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, pass });
  });

  // -------------------------------------------------------------------------
  // Day 4: Zero-Trust Meta WhatsApp v26 Webhook, Human Takeover Inbox & VIP Broadcasts
  // -------------------------------------------------------------------------
  app.get('/v1/webhooks/whatsapp', async (c) => {
    const { whatsappService: wa } = requireDeps();
    const challenge = await wa.verifyWebhookChallenge({
      mode: c.req.query('hub.mode') ?? '',
      verifyToken: c.req.query('hub.verify_token') ?? '',
      challenge: c.req.query('hub.challenge') ?? '',
      tenantIdHint: c.req.query('tenantId'),
    });
    return c.text(challenge, 200);
  });

  app.post('/v1/webhooks/whatsapp', async (c) => {
    const { whatsappService: wa } = requireDeps();
    const rawBody = await c.req.text();
    const result = await wa.handleWebhookIngress({
      rawBody,
      metaSignatureHeader: c.req.header('x-hub-signature-256') ?? '',
      edgeTimestampHeader: c.req.header(EDGE_TIMESTAMP_HEADER),
      edgeSignatureHeader: c.req.header(EDGE_SIGNATURE_HEADER),
      pathname: '/v1/webhooks/whatsapp',
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, ...result });
  });

  app.get('/v1/venues/:tenantId/inbox/threads', requireAuth, async (c) => {
    const { whatsappService: wa } = requireDeps();
    const threads = await wa.listInboxThreads(
      c.get('session'),
      c.req.param('tenantId') ?? ''
    );
    return c.json({ ok: true, threads });
  });

  app.get('/v1/venues/:tenantId/inbox/threads/:threadId/messages', requireAuth, async (c) => {
    const { whatsappService: wa } = requireDeps();
    const messages = await wa.getThreadMessages(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      c.req.param('threadId') ?? ''
    );
    return c.json({ ok: true, messages });
  });

  app.post('/v1/venues/:tenantId/inbox/threads/:threadId/takeover', requireAuth, async (c) => {
    const { whatsappService: wa } = requireDeps();
    const body = parseZodOrThrow(
      HumanTakeoverToggleSchema,
      await c.req.json().catch(() => null)
    );
    const takeover = await wa.toggleHumanTakeover({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      threadId: c.req.param('threadId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, takeover });
  });

  app.post('/v1/venues/:tenantId/inbox/threads/:threadId/reply', requireAuth, async (c) => {
    const { whatsappService: wa } = requireDeps();
    const body = parseZodOrThrow(
      SendHumanInboxReplySchema,
      await c.req.json().catch(() => null)
    );
    const reply = await wa.sendHumanInboxReply({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      threadId: c.req.param('threadId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, reply }, 201);
  });

  app.get('/v1/venues/:tenantId/whatsapp/templates', requireAuth, async (c) => {
    const { whatsappService: wa } = requireDeps();
    const templates = await wa.listTemplates(
      c.get('session'),
      c.req.param('tenantId') ?? ''
    );
    return c.json({ ok: true, templates });
  });

  app.post('/v1/venues/:tenantId/broadcasts', requireAuth, async (c) => {
    const { whatsappService: wa } = requireDeps();
    const body = parseZodOrThrow(
      CreateVipBroadcastCampaignSchema,
      await c.req.json().catch(() => null)
    );
    const broadcast = await wa.createAndSendVipBroadcast({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, broadcast }, body.dryRun ? 200 : 201);
  });

  // -------------------------------------------------------------------------
  // Day 6: Authenticated Ops Telemetry Heartbeats, DR Ledger & VAPID Subscriptions
  // -------------------------------------------------------------------------
  app.post('/v1/ops/heartbeat', async (c) => {
    const { opsService: ops } = requireDeps();
    const body = parseZodOrThrow(
      ClusterHeartbeatIngestSchema,
      await c.req.json().catch(() => null)
    );
    const recorded = await ops.ingestClusterHeartbeat({
      opsTokenHeader: c.req.header('x-7star-ops-token') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, heartbeat: recorded }, 201);
  });

  app.post('/v1/ops/dr/record', async (c) => {
    const { opsService: ops } = requireDeps();
    const body = parseZodOrThrow(
      DrBackupRunReportSchema,
      await c.req.json().catch(() => null)
    );
    const run = await ops.recordExternalDrRunReport({
      opsTokenHeader: c.req.header('x-7star-ops-token') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, drRun: run }, 201);
  });

  app.get('/v1/hq/ops/health', requireAuth, async (c) => {
    const { opsService: ops } = requireDeps();
    const summary = await ops.getHqOpsHealthSummary(c.get('session'));
    return c.json({ ok: true, opsHealth: summary });
  });

  app.post('/v1/auth/vapid/subscribe', requireAuth, async (c) => {
    const { opsService: ops } = requireDeps();
    const body = parseZodOrThrow(
      RegisterVapidSubscriptionSchema,
      await c.req.json().catch(() => null)
    );
    const subscription = await ops.registerVapidSubscription({
      session: c.get('session'),
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, subscription }, 201);
  });

  // -------------------------------------------------------------------------
  // Day 7: Zero-Downtime Cutover Migration, Ledger Reconciliation & Readiness Probe
  // -------------------------------------------------------------------------
  app.post('/v1/hq/cutover/import', requireAuth, async (c) => {
    const { cutoverService: cutover } = requireDeps();
    const body = parseZodOrThrow(
      LegacySplitBrainImportBundleSchema,
      await c.req.json().catch(() => null)
    );
    const result = await cutover.importLegacySplitBrainBundle({
      session: c.get('session'),
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, cutover: result }, body.dryRun ? 200 : 201);
  });

  app.get('/v1/hq/cutover/runs', requireAuth, async (c) => {
    const { cutoverService: cutover } = requireDeps();
    const runs = await cutover.listCutoverRuns(c.get('session'));
    return c.json({ ok: true, runs });
  });

  app.get('/v1/hq/tenants/:tenantId/readiness', requireAuth, async (c) => {
    const { cutoverService: cutover } = requireDeps();
    const readiness = await cutover.evaluateTenantGoLiveReadiness(
      c.get('session'),
      c.req.param('tenantId') ?? ''
    );
    return c.json({ ok: true, readiness });
  });

  // -------------------------------------------------------------------------
  // Phase 4: Dedicated PostgreSQL 16 Film Studio Control Plane + SKIP LOCKED Queue
  // -------------------------------------------------------------------------
  app.get('/v1/studio/:tenantId/projects', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const projects = await studio.listFilmProjects(
      c.get('session'),
      c.req.param('tenantId') ?? ''
    );
    return c.json({ ok: true, projects });
  });

  app.post('/v1/studio/:tenantId/projects', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const body = parseZodOrThrow(
      CreateStudioFilmProjectSchema,
      await c.req.json().catch(() => null)
    );
    const project = await studio.createFilmProject({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, project }, 201);
  });

  app.get('/v1/studio/:tenantId/projects/:projectId', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const detail = await studio.getFilmProjectDetail(
      c.get('session'),
      c.req.param('tenantId') ?? '',
      c.req.param('projectId') ?? ''
    );
    return c.json({ ok: true, ...detail });
  });

  app.post('/v1/studio/:tenantId/projects/:projectId/shots/seed', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const body = parseZodOrThrow(
      SeedStudioFilmShotsSchema,
      await c.req.json().catch(() => null)
    );
    const result = await studio.seedFilmShots({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      projectId: c.req.param('projectId') ?? '',
      input: body,
    });
    return c.json({ ok: true, ...result }, 201);
  });

  app.post('/v1/studio/:tenantId/projects/:projectId/gates/:gate', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const gate = c.req.param('gate') ?? '';
    if (
      gate !== 'approve_render' &&
      gate !== 'approve_canary' &&
      gate !== 'pause_render' &&
      gate !== 'retry_failed'
    ) {
      throw new DomainError(400, 'INVALID_STUDIO_GATE', `Unsupported studio gate action: ${gate}`);
    }
    const project = await studio.transitionProjectGate({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      projectId: c.req.param('projectId') ?? '',
      gate,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, project });
  });

  app.patch('/v1/studio/:tenantId/projects/:projectId/shots/:shotId', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const body = parseZodOrThrow(
      UpdateStudioShotPromptSchema,
      await c.req.json().catch(() => null)
    );
    const shot = await studio.updateShotPromptAndRequeue({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      projectId: c.req.param('projectId') ?? '',
      shotId: c.req.param('shotId') ?? '',
      input: body,
      meta: c.get('auditMeta'),
    });
    return c.json({ ok: true, shot });
  });

  app.post('/v1/studio/:tenantId/projects/:projectId/shots/lease', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const body = parseZodOrThrow(
      LeaseNextStudioShotSchema,
      await c.req.json().catch(() => ({}))
    );
    const lease = await studio.leaseNextRenderShot({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      projectId: c.req.param('projectId') ?? '',
      input: body,
    });
    return c.json({ ok: true, lease });
  });

  app.post('/v1/studio/:tenantId/projects/:projectId/shots/:shotId/complete', requireAuth, async (c) => {
    const { filmStudioService: studio } = requireDeps();
    const body = parseZodOrThrow(
      CompleteStudioShotSchema,
      await c.req.json().catch(() => null)
    );
    const result = await studio.completeLeasedShot({
      session: c.get('session'),
      rawTenantId: c.req.param('tenantId') ?? '',
      projectId: c.req.param('projectId') ?? '',
      shotId: c.req.param('shotId') ?? '',
      input: body,
    });
    return c.json({ ok: true, ...result });
  });

  return app;
}

export const coreApiApp = createCoreApiApp();
