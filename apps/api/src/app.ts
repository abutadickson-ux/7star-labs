import { Hono, type Context } from 'hono';
import { z, type ZodTypeAny } from 'zod';
import {
  AdjustInventorySchema,
  AgencyCaptureLeadSchema,
  AgencyCrmAuthSchema,
  AgencyOnboardingSchema,
  AgencySendRetainerStkSchema,
  AgencyStartPilotSchema,
  AgencyUpdateLeadSchema,
  AgencyUpdatePilotSchema,
  asTenantId,
  BroadcastPreviewSchema,
  ChangePasswordSchema,
  CloseShiftReportSchema,
  ClusterHeartbeatSchema,
  ConfirmPasswordResetSchema,
  CreateMenuItemSchema,
  CreateOrderSchema,
  CreateReservationSchema,
  CreateStaffSchema,
  CreateTenantSchema,
  CreateWhatsAppTemplateSchema,
  DarajaStkCallbackSchema,
  Disable2faSchema,
  DispatchTicketSchema,
  Enable2faSchema,
  FlagRefundSchema,
  InboxOptOutSchema,
  InboxReplySchema,
  InboxTakeoverSchema,
  InitiateMpesaStkSchema,
  IssueDoorPassSchema,
  LaunchBroadcastSchema,
  LoginRequestSchema,
  ManualBlockPhoneSchema,
  MirrorWhatsAppMessageSchema,
  PublicAgentChatSchema,
  PublicOrderSchema,
  RefreshRequestSchema,
  RegisterGuestSchema,
  RequestPasswordResetSchema,
  ROLE_PERMISSIONS,
  SetTenantWhatsappTokenSchema,
  SettlePaymentSchema,
  StationEnum,
  TestPushAlertSchema,
  UnblockPhoneSchema,
  UnsubscribePushSchema,
  UpdateAutomationRuleSchema,
  UpdateMenuItemSchema,
  UpdatePushSubscriptionSchema,
  UpdateRecoveryContactSchema,
  UpdateReservationSchema,
  UpdateStaffSchema,
  UpdateTenantIntegrationsSchema,
  UpdateTenantQuotaSchema,
  UpdateWhatsAppTemplateSchema,
  UpsertPushSubscriptionSchema,
  VerifyDoorSchema,
  VerifyLogin2faSchema,
  WalletPushSchema,
  WhatsAppWebhookSchema,
} from '../../../packages/contracts/src/index.ts';
import { AppError, toErrorResponse } from './lib/errors.ts';
import { getPrincipal, requireAuth, requirePermission } from './middleware/auth.ts';
import { securityAndTelemetryMiddleware, type AppContextEnv } from './middleware/security.ts';
import {
  assertAgencyExecutiveAccess,
  captureAgencyLead,
  getAgencyCrmDashboard,
  getPublicAgencyPilotStatus,
  handleAgencyDarajaCallback,
  sendAgencyRetainerStk,
  startAgencyPilotCheckout,
  submitAgencyOnboarding,
  updateAgencyLead,
  updateAgencyPilotStatus,
} from './services/agencyFunnelService.ts';
import {
  changeOwnPassword,
  confirmPasswordReset,
  createStaffMember,
  disable2fa,
  enable2fa,
  get2faStatus,
  issueManagerPasswordResetCode,
  listStaff,
  loginStaff,
  logoutSession,
  refreshSession,
  requestPasswordReset,
  revokeAllSessionsForStaff,
  setup2fa,
  updateOwnRecoveryContact,
  updateStaffMember,
  verifyLogin2fa,
} from './services/authService.ts';
import {
  listBlockedNumbers,
  manualBlockPhone,
  unblockPhone,
} from './services/promptShieldService.ts';
import {
  getExecutiveAnalytics,
  getOpsPulse,
  provisionTenantClientSubdomain,
} from './services/domainProvisionService.ts';
import {
  getPublicVenueBundle,
  getPublicVipCardView,
  resolveTenantByHost,
  resolveTenantBySlugOrHost,
} from './services/domainService.ts';
import {
  getRotatingPreview,
  issueDoorPass,
  listDoorPasses,
  listDoorScans,
  verifyDoorEntry,
} from './services/doorService.ts';
import { adjustMenuItemInventory, listInventoryMovements } from './services/inventoryService.ts';
import {
  cancelCampaign,
  createTemplate,
  launchBroadcastCampaign,
  listAutomationRules,
  listCampaigns,
  listTemplates,
  previewBroadcastCampaign,
  processDueBroadcastDispatches,
  runDueBroadcastAutomations,
  updateAutomationRule,
  updateTemplate,
} from './services/broadcastService.ts';
import {
  getInboxThreadDetail,
  listInboxThreads,
  mirrorExternalWhatsAppMessage,
  sendHumanInboxReply,
  setThreadMarketingOptOut,
  toggleThreadAiTakeover,
} from './services/inboxService.ts';
import {
  getIngressQueueOverview,
  handleMetaCloudIngress,
  processDueWhatsAppIngressQueue,
  retryAllDeadLetterIngress,
  retryIngressQueueItem,
  verifyMetaWebhookChallenge,
} from './services/whatsappEdgeIngressService.ts';
import { runAgentAccessibilityDiagnostics } from './services/agentDiagnosticsService.ts';
import { getSanitizedWatchdogStatus, runHealthWatchdog } from './services/healthWatchdogService.ts';
import {
  assertOpsTelemetryAuth,
  downloadEncryptedDrSnapshot,
  recordClusterHeartbeat,
  uploadEncryptedDrSnapshot,
} from './services/opsTelemetryService.ts';
import { setOrClearTenantWhatsAppToken } from './services/tenantTokenService.ts';
import { handlePublicWebAgentChat } from './services/publicAgentService.ts';
import {
  createPublicGuestOrder,
  getPublicOrderStatus,
  handleDarajaStkCallback,
  handleWhatsAppIngressWebhook,
  initiateMpesaStkPush,
  listPaymentAttempts,
} from './services/mpesaService.ts';
import {
  createOrder,
  flagOrderRefund,
  listLedger,
  listOrders,
  listStationTickets,
  settleOrderPayment,
  updateStationTicket,
} from './services/orderLedgerService.ts';
import {
  listOutboxDeliveries,
  processDueOutboxEvents,
  retryOutboxEvent,
} from './services/outboxWorker.ts';
import { createReservation, listReservations, updateReservation } from './services/reservationService.ts';
import {
  closeShiftZReport,
  exportLedgerCsv,
  exportShiftReportCsv,
  getShiftPreview,
  listShiftReports,
  verifyShiftCloseChain,
} from './services/shiftReportService.ts';
import {
  createMenuItem,
  getDashboardSummary,
  getPlatformFleetOverview,
  getTenantIntegrations,
  listAuditLog,
  listGuests,
  listMenu,
  listOutbox,
  listTenants,
  listWalletPushes,
  pauseGuestAi,
  provisionTenant,
  registerGuestPublic,
  sendWalletPush,
  updateKitchenStatus,
  updateMenuItem,
  updateTenantIntegrations,
  updateTenantQuota,
  updateTenantStatus,
} from './services/tenantService.ts';
import { generateGuestGoogleWalletPass } from './services/walletService.ts';
import {
  deleteStaffPushSubscription,
  getPushConfigForStaff,
  notifyStaffKdsTickets,
  notifyStaffVipReservation,
  sendTestPushToStaff,
  updateStaffPushSubscription,
  upsertStaffPushSubscription,
} from './services/webPushService.ts';
import {
  renderClientCardHtml,
  renderClientHubHtml,
  renderClientJoinHtml,
  renderClientOpsHtml,
  renderClientPayHtml,
  renderClientReserveHtml,
} from './web/clientPortalRenderer.ts';

async function parseJsonBody<S extends ZodTypeAny>(c: Context<AppContextEnv>, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request payload failed schema validation.', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return parsed.data as z.output<S>;
}

function getMeta(c: Context<AppContextEnv>) {
  return {
    requestId: c.get('requestId'),
    ipHash: c.get('ipHash'),
  };
}

export function createApp(): Hono<AppContextEnv> {
  const app = new Hono<AppContextEnv>();

  const getOptionalCtx = (c: Context<AppContextEnv>): { waitUntil(promise: Promise<unknown>): void } | undefined => {
    try {
      const ctx = c.executionCtx;
      return { waitUntil: (p: Promise<unknown>) => ctx.waitUntil(p) };
    } catch {
      return undefined;
    }
  };

  const runBackground = (c: Context<AppContextEnv>, task: Promise<unknown>): void => {
    const safe = task.catch(() => {});
    const ctx = getOptionalCtx(c);
    if (ctx) {
      ctx.waitUntil(safe);
    } else {
      void safe;
    }
  };

  // Flush D1 outbox to downstream n8n/Postgres immediately in Cloudflare Workers without racing unit-test teardown
  const flushTenantOutboxIfWorker = (c: Context<AppContextEnv>, tenantId: ReturnType<typeof asTenantId>): void => {
    const ctx = getOptionalCtx(c);
    if (ctx) {
      ctx.waitUntil(processDueOutboxEvents(c.env, { tenantId, limit: 15 }).catch(() => {}));
    }
  };

  app.use('*', securityAndTelemetryMiddleware);

  // Global error handler — structured ApiErrorEnvelope, zero stack trace leakage
  app.onError((err, c) => {
    const requestId = c.get('requestId') ?? 'req_unknown';
    const { status, body } = toErrorResponse(err, requestId);
    c.header('X-Request-Id', requestId);
    c.header('Cache-Control', 'no-store');
    return c.json(body, status);
  });

  app.notFound((c) => {
    const requestId = c.get('requestId') ?? 'req_unknown';
    return c.json(
      {
        ok: false,
        error: {
          code: 'NOT_FOUND',
          message: `Route '${c.req.method} ${c.req.path}' does not exist.`,
          requestId,
        },
      },
      404
    );
  });

  // -------------------------------------------------------------------------
  // Host-Aware Client Subdomain White-Label Portal & API Root
  // (e.g. https://tribe.7starlabs.com serves The Tribe Lounge; api.7starlabs.com serves JSON)
  // -------------------------------------------------------------------------
  app.get('/', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (hostTenant) {
      return c.html(renderClientHubHtml(hostTenant));
    }
    return c.json({
      ok: true,
      service: '7Star Enterprise Hospitality OS API',
      version: '1.6.0',
      docs: 'https://app.7starlabs.com/os/',
      health: '/v1/health',
    });
  });

  app.get('/join', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access client registration via your venue subdomain.');
    }
    return c.html(renderClientJoinHtml(hostTenant));
  });

  app.get('/reserve', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access VIP booth reservations via your venue subdomain.');
    }
    return c.html(renderClientReserveHtml(hostTenant));
  });

  app.get('/card/:code', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access VIP cards via your venue subdomain.');
    }
    return c.html(renderClientCardHtml(hostTenant, c.req.param('code')));
  });

  app.get('/pay', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access checkout via your venue subdomain.');
    }
    return c.html(renderClientPayHtml(hostTenant));
  });

  app.get('/ops', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access client staff ops via your venue subdomain.');
    }
    return c.html(renderClientOpsHtml(hostTenant));
  });

  app.get('/door', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Door pass links must be opened on the venue subdomain.');
    }
    const code = (c.req.query('code') ?? '').trim().toUpperCase();
    if (code && !code.startsWith('PASS-')) {
      return c.redirect(`/card/${encodeURIComponent(code)}`, 302);
    }
    return c.redirect('/join', 302);
  });

  app.get('/v1/health', async (c) => {
    const watchdog = await getSanitizedWatchdogStatus(c.env);
    return c.json({
      ok: true,
      service: '7star-os-api',
      version: '1.8.0',
      environment: c.env.ENVIRONMENT ?? 'production',
      timestamp: new Date().toISOString(),
      requestId: c.get('requestId'),
      ...(watchdog ? { watchdog } : {}),
    });
  });

  app.get('/v1/ready', async (c) => {
    const started = Date.now();
    try {
      const probe = await c.env.DB.prepare('SELECT 1 AS alive').first<{ alive: number }>();
      if (probe?.alive !== 1) {
        throw new Error('DB health probe returned unexpected payload');
      }
      return c.json({
        ok: true,
        db: 'ok',
        latencyMs: Date.now() - started,
        timestamp: new Date().toISOString(),
      });
    } catch {
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Primary database health check failed.');
    }
  });

  // -------------------------------------------------------------------------
  // Public Rate-Limited Client-Subdomain Venue, VIP Card & Pay-First APIs
  // -------------------------------------------------------------------------
  app.get('/v1/public/venue', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const data = await getPublicVenueBundle(c.env, tenant);
    return c.json({ ok: true, data });
  });

  app.get('/v1/public/menu', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const data = await getPublicVenueBundle(c.env, tenant);
    return c.json({ ok: true, data: { venue: data.venue, menu: data.menu, zones: data.zones } });
  });

  app.post('/v1/public/agent/chat', async (c) => {
    const body = await parseJsonBody(c, PublicAgentChatSchema);
    const tenant = await resolveTenantBySlugOrHost(c.env, body.tenantSlug ?? c.req.query('tenant'), c.req.header('host'));
    const data = await handlePublicWebAgentChat(c.env, tenant, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/public/card/:code', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const data = await getPublicVipCardView(c.env, tenant, c.req.param('code'));
    return c.json({ ok: true, data });
  });

  app.get('/v1/public/card/:code/wallet-link', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const data = await generateGuestGoogleWalletPass(c.env, tenant, c.req.param('code'));
    return c.json({ ok: true, data });
  });

  app.post('/v1/public/reservations', async (c) => {
    const body = await parseJsonBody(c, CreateReservationSchema);
    const tenant = await resolveTenantBySlugOrHost(c.env, body.tenantSlug ?? c.req.query('tenant'), c.req.header('host'));
    const data = await createReservation(c.env, tenant, body, null, getMeta(c));
    runBackground(
      c,
      notifyStaffVipReservation(c.env, {
        tenantId: asTenantId(tenant.id),
        guestName: body.guestName,
        zoneName: body.zoneName,
        reservationDate: body.reservationDate,
        timeSlot: body.timeSlot,
        partySize: body.partySize,
      })
    );
    return c.json({ ok: true, data }, 201);
  });

  const HostAwareRegisterSchema = RegisterGuestSchema.extend({
    tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
  });

  app.post('/v1/public/register', async (c) => {
    const body = await parseJsonBody(c, HostAwareRegisterSchema);
    const tenant = await resolveTenantBySlugOrHost(c.env, body.tenantSlug, c.req.header('host'));
    const data = await registerGuestPublic(c.env, { ...body, tenantSlug: tenant.slug }, getMeta(c));
    return c.json({ ok: true, data }, data.isNewMember ? 201 : 200);
  });

  app.post('/v1/public/orders', async (c) => {
    const body = await parseJsonBody(c, PublicOrderSchema);
    const tenant = await resolveTenantBySlugOrHost(c.env, body.tenantSlug, c.req.header('host'));
    const data = await createPublicGuestOrder(c.env, tenant, body, getMeta(c));
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.get('/v1/public/orders/:id', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const data = await getPublicOrderStatus(c.env, tenant, c.req.param('id'));
    return c.json({ ok: true, data });
  });

  app.post('/v1/public/orders/:id/mpesa-stk', async (c) => {
    const body = await parseJsonBody(c, InitiateMpesaStkSchema);
    const tenant = await resolveTenantBySlugOrHost(c.env, body.tenantSlug ?? c.req.query('tenant'), c.req.header('host'));
    const data = await initiateMpesaStkPush(
      c.env,
      tenant,
      c.req.param('id'),
      body.phone,
      null,
      'guest_public',
      getMeta(c)
    );
    return c.json({ ok: true, data }, 201);
  });

  // -------------------------------------------------------------------------
  // Phase 7: Sovereign 7starlabs.com Agency Revenue Funnel (Zero DuckDNS SPOF)
  // -------------------------------------------------------------------------
  app.post('/v1/agency', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Request payload must be a JSON object.');
    }
    const obj = raw as Record<string, unknown>;
    const action = typeof obj.action === 'string' ? obj.action.trim() : '';
    const meta = getMeta(c);
    const execOpts = { ctx: getOptionalCtx(c) };
    const authHeader = c.req.header('authorization');

    const parseAction = <S extends ZodTypeAny>(schema: S, input: unknown): z.output<S> => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          firstIssue?.message || 'Request payload failed schema validation.',
          {
            issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          }
        );
      }
      return parsed.data as z.output<S>;
    };

    switch (action) {
      case 'capture_lead': {
        const input = parseAction(AgencyCaptureLeadSchema, obj);
        const data = await captureAgencyLead(c.env, input, meta, execOpts);
        return c.json(data, 201);
      }
      case 'start_pilot_checkout': {
        const headerIdemp = c.req.header('idempotency-key')?.trim();
        const input = parseAction(AgencyStartPilotSchema, {
          ...obj,
          idempotencyKey: obj.idempotencyKey ?? headerIdemp ?? undefined,
        });
        const data = await startAgencyPilotCheckout(c.env, input, meta, execOpts);
        return c.json(data, data.idempotentReplay ? 200 : 201);
      }
      case 'submit_onboarding': {
        const input = parseAction(AgencyOnboardingSchema, obj);
        const data = await submitAgencyOnboarding(c.env, input, meta, execOpts);
        return c.json(data, 200);
      }
      case 'get_crm_dashboard': {
        const input = parseAction(AgencyCrmAuthSchema, obj);
        await assertAgencyExecutiveAccess(c.env, input.pin, authHeader, meta);
        const data = await getAgencyCrmDashboard(c.env);
        return c.json(data, 200);
      }
      case 'update_pilot_status': {
        const input = parseAction(AgencyUpdatePilotSchema, obj);
        await assertAgencyExecutiveAccess(c.env, input.pin, authHeader, meta);
        const data = await updateAgencyPilotStatus(c.env, input, meta);
        return c.json(data, 200);
      }
      case 'send_retainer_stk': {
        const input = parseAction(AgencySendRetainerStkSchema, obj);
        await assertAgencyExecutiveAccess(c.env, input.pin, authHeader, meta);
        const data = await sendAgencyRetainerStk(c.env, input, meta, execOpts);
        return c.json(data, 200);
      }
      case 'update_lead_stage': {
        const input = parseAction(AgencyUpdateLeadSchema, obj);
        await assertAgencyExecutiveAccess(c.env, input.pin, authHeader, meta);
        const data = await updateAgencyLead(c.env, input);
        return c.json(data, 200);
      }
      default:
        throw new AppError(400, 'UNKNOWN_AGENCY_ACTION', `Unsupported agency action '${action || '(empty)'}'.`);
    }
  });

  app.post('/v1/agency/leads', async (c) => {
    const body = await parseJsonBody(c, AgencyCaptureLeadSchema);
    const data = await captureAgencyLead(c.env, body, getMeta(c), { ctx: getOptionalCtx(c) });
    return c.json(data, 201);
  });

  app.post('/v1/agency/pilots/checkout', async (c) => {
    const body = await parseJsonBody(c, AgencyStartPilotSchema);
    const headerIdemp = c.req.header('idempotency-key')?.trim();
    const data = await startAgencyPilotCheckout(
      c.env,
      { ...body, idempotencyKey: body.idempotencyKey ?? headerIdemp },
      getMeta(c),
      { ctx: getOptionalCtx(c) }
    );
    return c.json(data, data.idempotentReplay ? 200 : 201);
  });

  app.get('/v1/agency/pilots/:pilotRef/status', async (c) => {
    const data = await getPublicAgencyPilotStatus(c.env, c.req.param('pilotRef'), getMeta(c));
    return c.json(data, 200);
  });

  app.post('/v1/agency/pilots/onboarding', async (c) => {
    const body = await parseJsonBody(c, AgencyOnboardingSchema);
    const data = await submitAgencyOnboarding(c.env, body, getMeta(c), { ctx: getOptionalCtx(c) });
    return c.json(data, 200);
  });

  app.post('/v1/agency/crm/dashboard', async (c) => {
    const body = await parseJsonBody(c, AgencyCrmAuthSchema);
    await assertAgencyExecutiveAccess(c.env, body.pin, c.req.header('authorization'), getMeta(c));
    const data = await getAgencyCrmDashboard(c.env);
    return c.json(data, 200);
  });

  app.patch('/v1/agency/crm/pilots/:pilotRef', async (c) => {
    const body = await parseJsonBody(c, AgencyUpdatePilotSchema.omit({ pilotRef: true }));
    await assertAgencyExecutiveAccess(c.env, body.pin, c.req.header('authorization'), getMeta(c));
    const data = await updateAgencyPilotStatus(
      c.env,
      { ...body, pilotRef: c.req.param('pilotRef').trim().toUpperCase() },
      getMeta(c)
    );
    return c.json(data, 200);
  });

  app.post('/v1/agency/crm/pilots/:pilotRef/retainer-stk', async (c) => {
    const body = await parseJsonBody(c, AgencySendRetainerStkSchema.omit({ pilotRef: true }));
    await assertAgencyExecutiveAccess(c.env, body.pin, c.req.header('authorization'), getMeta(c));
    const data = await sendAgencyRetainerStk(
      c.env,
      { ...body, pilotRef: c.req.param('pilotRef').trim().toUpperCase() },
      getMeta(c),
      { ctx: getOptionalCtx(c) }
    );
    return c.json(data, 200);
  });

  // -------------------------------------------------------------------------
  // Zero-Trust M-Pesa Daraja & WhatsApp Webhooks (Agency + Per-Tenant Token)
  // -------------------------------------------------------------------------
  app.post('/v1/webhooks/mpesa/agency', async (c) => {
    const body = await parseJsonBody(c, DarajaStkCallbackSchema);
    const token = c.req.header('x-webhook-token') ?? c.req.query('token');
    const data = await handleAgencyDarajaCallback(c.env, token, body, getMeta(c), {
      ctx: getOptionalCtx(c),
    });
    return c.json({ ok: true, data });
  });

  app.post('/v1/webhooks/mpesa/:tenantSlug', async (c) => {
    const body = await parseJsonBody(c, DarajaStkCallbackSchema);
    const token = c.req.header('x-webhook-token') ?? c.req.query('token');
    const data = await handleDarajaStkCallback(c.env, c.req.param('tenantSlug'), token, body, getMeta(c));
    if (
      'settled' in data &&
      data.settled &&
      !data.idempotentReplay &&
      'tenantId' in data &&
      data.tenantId &&
      Array.isArray(data.ticketsSpawned) &&
      data.ticketsSpawned.length > 0
    ) {
      runBackground(
        c,
        notifyStaffKdsTickets(c.env, {
          tenantId: data.tenantId,
          orderRef: data.orderRef,
          tableLabel: data.tableLabel || 'Table',
          tickets: data.ticketsSpawned.map((t) => ({
            id: t.id,
            station: t.station,
            itemsSummary: t.itemsSummary,
          })),
        })
      );
    }
    return c.json({ ok: true, data });
  });

  app.post('/v1/webhooks/whatsapp/:tenantSlug', async (c) => {
    const body = await parseJsonBody(c, WhatsAppWebhookSchema);
    const token = c.req.header('x-webhook-token') ?? c.req.query('token');
    const data = await handleWhatsAppIngressWebhook(c.env, c.req.param('tenantSlug'), token, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Authentication & Session Lifecycle
  // -------------------------------------------------------------------------
  app.post('/v1/auth/login', async (c) => {
    const body = await parseJsonBody(c, LoginRequestSchema);
    const data = await loginStaff(c.env, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/2fa/verify-login', async (c) => {
    const body = await parseJsonBody(c, VerifyLogin2faSchema);
    const data = await verifyLogin2fa(c.env, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/auth/2fa/status', requireAuth, async (c) => {
    const data = await get2faStatus(c.env, getPrincipal(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/2fa/setup', requireAuth, async (c) => {
    const data = await setup2fa(c.env, getPrincipal(c), getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/2fa/enable', requireAuth, async (c) => {
    const body = await parseJsonBody(c, Enable2faSchema);
    const data = await enable2fa(c.env, getPrincipal(c), body.code, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/2fa/disable', requireAuth, async (c) => {
    const body = await parseJsonBody(c, Disable2faSchema);
    const data = await disable2fa(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/change-password', requireAuth, async (c) => {
    const body = await parseJsonBody(c, ChangePasswordSchema);
    const data = await changeOwnPassword(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/password-reset/request', async (c) => {
    const body = await parseJsonBody(c, RequestPasswordResetSchema);
    const data = await requestPasswordReset(c.env, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/password-reset/confirm', async (c) => {
    const body = await parseJsonBody(c, ConfirmPasswordResetSchema);
    const data = await confirmPasswordReset(c.env, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.patch('/v1/auth/recovery-contact', requireAuth, async (c) => {
    const body = await parseJsonBody(c, UpdateRecoveryContactSchema);
    const data = await updateOwnRecoveryContact(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/refresh', async (c) => {
    const body = await parseJsonBody(c, RefreshRequestSchema);
    const data = await refreshSession(c.env, body.refreshToken, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/auth/logout', requireAuth, async (c) => {
    const principal = getPrincipal(c);
    await logoutSession(c.env, principal, getMeta(c));
    return c.json({ ok: true, data: { loggedOut: true } });
  });

  app.post('/v1/auth/revoke-all', requireAuth, async (c) => {
    const principal = getPrincipal(c);
    await revokeAllSessionsForStaff(c.env, principal.tenantId, principal.staffId, principal, getMeta(c));
    return c.json({ ok: true, data: { allSessionsRevoked: true } });
  });

  app.get('/v1/auth/me', requireAuth, async (c) => {
    const principal = getPrincipal(c);
    const tenant = await c.env.DB.prepare(
      `SELECT id, slug, custom_hostname, mpesa_shortcode, business_name, location, brand_accent, kitchen_open, currency, timezone
       FROM tenants WHERE id = ? LIMIT 1`
    )
      .bind(principal.tenantId)
      .first();
    return c.json({
      ok: true,
      data: {
        staff: principal,
        tenant,
        permissions: ROLE_PERMISSIONS[principal.role],
      },
    });
  });

  // -------------------------------------------------------------------------
  // Platform Super-Admin: Multi-Tenant Cloning, Fleet Health & Lifecycle
  // -------------------------------------------------------------------------
  app.get('/v1/admin/fleet-overview', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const data = await getPlatformFleetOverview(c.env);
    return c.json({ ok: true, data });
  });

  app.get('/v1/admin/tenants', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const tenants = await listTenants(c.env);
    return c.json({ ok: true, data: { tenants } });
  });

  app.post('/v1/admin/tenants', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const body = await parseJsonBody(c, CreateTenantSchema);
    const created = await provisionTenant(c.env, getPrincipal(c), body, getMeta(c));
    flushTenantOutboxIfWorker(c, created.id);
    return c.json({ ok: true, data: created }, 201);
  });

  const TenantStatusSchema = z.object({
    status: z.enum(['active', 'suspended', 'archived']),
  });

  app.patch('/v1/admin/tenants/:id/status', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const body = await parseJsonBody(c, TenantStatusSchema);
    const targetId = c.req.param('id');
    const data = await updateTenantStatus(c.env, getPrincipal(c), targetId, body.status, getMeta(c));
    flushTenantOutboxIfWorker(c, asTenantId(targetId));
    return c.json({ ok: true, data });
  });

  app.post('/v1/admin/tenants/:id/provision-domain', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const data = await provisionTenantClientSubdomain(c.env, getPrincipal(c), c.req.param('id'), getMeta(c));
    return c.json({ ok: true, data });
  });

  app.patch('/v1/admin/tenants/:id/quota', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const body = await parseJsonBody(c, UpdateTenantQuotaSchema);
    const targetId = c.req.param('id');
    const data = await updateTenantQuota(c.env, getPrincipal(c), targetId, body, getMeta(c));
    flushTenantOutboxIfWorker(c, asTenantId(targetId));
    return c.json({ ok: true, data });
  });

  app.put('/v1/admin/tenants/:id/whatsapp-token', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const body = await parseJsonBody(c, SetTenantWhatsappTokenSchema);
    const data = await setOrClearTenantWhatsAppToken(
      c.env,
      getPrincipal(c),
      c.req.param('id'),
      body.token,
      getMeta(c)
    );
    return c.json({ ok: true, data });
  });

  app.post('/v1/admin/watchdog/run', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const data = await runHealthWatchdog(c.env, { force: true });
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Stage 3: Off-Host Encrypted DR Vault & GCE Cluster Telemetry (Ops-Token Auth)
  // -------------------------------------------------------------------------
  app.put('/v1/ops/dr-snapshot', async (c) => {
    await assertOpsTelemetryAuth(c.env, c.req.header('x-7star-ops-token'));
    const contentLength = Number(c.req.header('content-length') ?? '0');
    if (contentLength > 20 * 1024 * 1024) {
      throw new AppError(413, 'DR_SNAPSHOT_TOO_LARGE', 'Encrypted DR snapshot exceeds 20 MiB KV ceiling.');
    }
    const artifact = c.req.header('x-dr-artifact') ?? c.req.query('artifact') ?? '';
    const stamp = c.req.header('x-dr-stamp') ?? c.req.query('stamp') ?? '';
    const sha256Header = c.req.header('x-dr-sha256') ?? '';
    const cipher = c.req.header('x-dr-cipher') ?? undefined;
    const bytes = await c.req.arrayBuffer();
    const data = await uploadEncryptedDrSnapshot(c.env, {
      artifact,
      stamp,
      sha256Header,
      cipher,
      bytes,
    });
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/ops/dr-snapshot/:artifact', async (c) => {
    await assertOpsTelemetryAuth(c.env, c.req.header('x-7star-ops-token'));
    const { bytes, metadata } = await downloadEncryptedDrSnapshot(c.env, c.req.param('artifact'));
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-DR-Artifact': metadata.artifact,
        'X-DR-Stamp': metadata.stamp,
        'X-DR-Sha256': metadata.sha256,
        'X-DR-Cipher': metadata.cipher,
        'X-DR-Uploaded-At': metadata.uploadedAt,
      },
    });
  });

  app.post('/v1/ops/cluster-heartbeat', async (c) => {
    await assertOpsTelemetryAuth(c.env, c.req.header('x-7star-ops-token'));
    const body = await parseJsonBody(c, ClusterHeartbeatSchema);
    const data = await recordClusterHeartbeat(c.env, body);
    return c.json({ ok: true, data }, 201);
  });

  // -------------------------------------------------------------------------
  // Executive Dashboard & Venue Settings
  // -------------------------------------------------------------------------
  app.get('/v1/dashboard', requireAuth, requirePermission('tenant:dashboard:read'), async (c) => {
    const principal = getPrincipal(c);
    const data = await getDashboardSummary(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  const KitchenToggleSchema = z.object({ kitchenOpen: z.boolean() });
  app.patch('/v1/tenant/kitchen', requireAuth, requirePermission('tenant:settings:write'), async (c) => {
    const body = await parseJsonBody(c, KitchenToggleSchema);
    const data = await updateKitchenStatus(c.env, getPrincipal(c), body.kitchenOpen, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/tenant/integrations', requireAuth, requirePermission('integrations:manage'), async (c) => {
    const data = await getTenantIntegrations(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.patch('/v1/tenant/integrations', requireAuth, requirePermission('integrations:manage'), async (c) => {
    const body = await parseJsonBody(c, UpdateTenantIntegrationsSchema);
    const data = await updateTenantIntegrations(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Staff RBAC Management
  // -------------------------------------------------------------------------
  app.get('/v1/staff', requireAuth, requirePermission('staff:manage'), async (c) => {
    const staff = await listStaff(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { staff } });
  });

  app.post('/v1/staff', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, CreateStaffSchema);
    const created = await createStaffMember(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data: created }, 201);
  });

  app.patch('/v1/staff/:id', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, UpdateStaffSchema);
    const data = await updateStaffMember(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/staff/:id/reset-code', requireAuth, requirePermission('staff:manage'), async (c) => {
    const data = await issueManagerPasswordResetCode(c.env, getPrincipal(c), c.req.param('id'), getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  // -------------------------------------------------------------------------
  // Menu Management (Server-Authoritative Pricing Source)
  // -------------------------------------------------------------------------
  app.get('/v1/menu', requireAuth, requirePermission('menu:read'), async (c) => {
    const items = await listMenu(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { items } });
  });

  app.post('/v1/menu', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, CreateMenuItemSchema);
    const created = await createMenuItem(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data: created }, 201);
  });

  app.patch('/v1/menu/:id', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, UpdateMenuItemSchema);
    const data = await updateMenuItem(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/menu/:id/inventory', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, AdjustInventorySchema);
    const data = await adjustMenuItemInventory(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/inventory/movements', requireAuth, requirePermission('menu:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '80', 10) || 80;
    const movements = await listInventoryMovements(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { movements } });
  });

  // -------------------------------------------------------------------------
  // Pay-First Orders & Append-Only Immutable Payment Ledger
  // -------------------------------------------------------------------------
  app.get('/v1/orders', requireAuth, requirePermission('orders:read'), async (c) => {
    const status = c.req.query('status');
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10) || 50;
    const orders = await listOrders(c.env, getPrincipal(c).tenantId, status, limit);
    return c.json({ ok: true, data: { orders } });
  });

  app.post('/v1/orders', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, CreateOrderSchema);
    const principal = getPrincipal(c);
    if (body.immediatePayment && !ROLE_PERMISSIONS[principal.role].includes('payments:settle')) {
      throw new AppError(403, 'FORBIDDEN', 'Your role cannot settle payments during order creation.');
    }
    const result = await createOrder(c.env, principal, body, getMeta(c));
    if (!result.idempotentReplay && result.tickets.length > 0 && result.order) {
      runBackground(
        c,
        notifyStaffKdsTickets(c.env, {
          tenantId: principal.tenantId,
          orderRef: result.order.order_ref,
          tableLabel: result.order.table_label,
          tickets: result.tickets.map((t) => ({
            id: t.id,
            station: t.station,
            itemsSummary: t.items_summary,
          })),
        })
      );
    }
    return c.json({ ok: true, data: result }, result.idempotentReplay ? 200 : 201);
  });

  app.post('/v1/orders/:id/settle', requireAuth, requirePermission('payments:settle'), async (c) => {
    const body = await parseJsonBody(c, SettlePaymentSchema);
    const principal = getPrincipal(c);
    const result = await settleOrderPayment(c.env, principal, c.req.param('id'), body, getMeta(c));
    if (!result.idempotentReplay && result.tickets.length > 0 && result.order) {
      runBackground(
        c,
        notifyStaffKdsTickets(c.env, {
          tenantId: principal.tenantId,
          orderRef: result.order.order_ref,
          tableLabel: result.order.table_label,
          tickets: result.tickets.map((t) => ({
            id: t.id,
            station: t.station,
            itemsSummary: t.items_summary,
          })),
        })
      );
    }
    return c.json({ ok: true, data: result });
  });

  app.post('/v1/orders/:id/refund-flag', requireAuth, requirePermission('payments:refund_flag'), async (c) => {
    const body = await parseJsonBody(c, FlagRefundSchema);
    const result = await flagOrderRefund(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data: result });
  });

  app.post('/v1/orders/:id/mpesa-stk', requireAuth, requirePermission('payments:settle'), async (c) => {
    const body = await parseJsonBody(c, InitiateMpesaStkSchema);
    const principal = getPrincipal(c);
    const tenant = await resolveTenantBySlugOrHost(c.env, principal.tenantSlug);
    const data = await initiateMpesaStkPush(
      c.env,
      tenant,
      c.req.param('id'),
      body.phone,
      principal.staffId,
      principal.role,
      getMeta(c)
    );
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/payments/attempts', requireAuth, requirePermission('ledger:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10) || 50;
    const attempts = await listPaymentAttempts(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { attempts } });
  });

  app.get('/v1/ledger', requireAuth, requirePermission('ledger:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '100', 10) || 100;
    const entries = await listLedger(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { entries } });
  });

  // -------------------------------------------------------------------------
  // Strict FIFO Station Dispatch KDS (Kitchen / Bar / DJ)
  // -------------------------------------------------------------------------
  app.get('/v1/stations/tickets', requireAuth, requirePermission('stations:read'), async (c) => {
    const rawStation = c.req.query('station');
    let parsedStation: 'kitchen' | 'bar' | 'dj' | undefined;
    if (rawStation) {
      const check = StationEnum.safeParse(rawStation);
      if (!check.success) {
        throw new AppError(400, 'INVALID_STATION', "Station must be 'kitchen', 'bar', or 'dj'.");
      }
      parsedStation = check.data;
    }
    const rawStatus = c.req.query('status');
    const validStatus =
      rawStatus === 'open' || rawStatus === 'preparing' || rawStatus === 'dispatched' || rawStatus === 'active'
        ? rawStatus
        : 'active';

    const tickets = await listStationTickets(c.env, getPrincipal(c), parsedStation, validStatus);
    return c.json({ ok: true, data: { tickets } });
  });

  app.patch('/v1/stations/tickets/:id', requireAuth, requirePermission('stations:dispatch'), async (c) => {
    const body = await parseJsonBody(c, DispatchTicketSchema);
    const data = await updateStationTicket(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Guests CRM & AI Takeover Controls
  // -------------------------------------------------------------------------
  app.get('/v1/guests', requireAuth, requirePermission('guests:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '80', 10) || 80;
    const guests = await listGuests(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { guests } });
  });

  const PauseAiSchema = z.object({ hours: z.number().min(0).max(72).default(2) });
  app.post('/v1/guests/:id/ai-pause', requireAuth, requirePermission('guests:write'), async (c) => {
    const body = await parseJsonBody(c, PauseAiSchema);
    const principal = getPrincipal(c);
    const data = await pauseGuestAi(c.env, principal, c.req.param('id'), body.hours, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Anti-Fraud Door Security (120s Rotating QR + Atomic Single-Use Passes)
  // -------------------------------------------------------------------------
  app.post('/v1/door/verify', requireAuth, requirePermission('door:verify'), async (c) => {
    const body = await parseJsonBody(c, VerifyDoorSchema);
    const result = await verifyDoorEntry(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data: result });
  });

  app.get('/v1/door/scans', requireAuth, requirePermission('door:audit:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '60', 10) || 60;
    const scans = await listDoorScans(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { scans } });
  });

  app.get('/v1/door/passes', requireAuth, requirePermission('door:audit:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '60', 10) || 60;
    const passes = await listDoorPasses(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { passes } });
  });

  app.post('/v1/door/passes', requireAuth, requirePermission('door:passes:issue'), async (c) => {
    const body = await parseJsonBody(c, IssueDoorPassSchema);
    const pass = await issueDoorPass(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data: pass }, 201);
  });

  app.get('/v1/door/rotate-preview/:cardCode', requireAuth, requirePermission('door:verify'), async (c) => {
    const preview = await getRotatingPreview(c.env, getPrincipal(c).tenantId, c.req.param('cardCode'));
    return c.json({ ok: true, data: preview });
  });

  // -------------------------------------------------------------------------
  // Google Wallet Push Studio (Server-Enforced 3/24h Broadcast Quota)
  // -------------------------------------------------------------------------
  app.post('/v1/wallet/push', requireAuth, requirePermission('wallet:push'), async (c) => {
    const body = await parseJsonBody(c, WalletPushSchema);
    const data = await sendWalletPush(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/wallet/pushes', requireAuth, requirePermission('wallet:push'), async (c) => {
    const data = await listWalletPushes(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Observability: Transactional Outbox & Immutable Audit Log
  // -------------------------------------------------------------------------
  app.get('/v1/ops/outbox', requireAuth, requirePermission('outbox:read'), async (c) => {
    const events = await listOutbox(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { events } });
  });

  app.get('/v1/ops/outbox/deliveries', requireAuth, requirePermission('outbox:read'), async (c) => {
    const deliveries = await listOutboxDeliveries(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { deliveries } });
  });

  app.post('/v1/ops/outbox/process', requireAuth, requirePermission('outbox:process'), async (c) => {
    const data = await processDueOutboxEvents(c.env, { tenantId: getPrincipal(c).tenantId, limit: 30 });
    return c.json({ ok: true, data });
  });

  app.post('/v1/ops/outbox/:id/retry', requireAuth, requirePermission('outbox:process'), async (c) => {
    const data = await retryOutboxEvent(c.env, getPrincipal(c), c.req.param('id'), getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/ops/audit', requireAuth, requirePermission('audit:read'), async (c) => {
    const entries = await listAuditLog(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { entries } });
  });

  // -------------------------------------------------------------------------
  // Phase 4: Shift Z-Reports, SHA-256 Chain Verification & CSV Exports
  // -------------------------------------------------------------------------
  app.get('/v1/reports/z-report/preview', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await getShiftPreview(
      c.env,
      getPrincipal(c).tenantId,
      c.req.query('periodStart') || undefined,
      c.req.query('periodEnd') || undefined
    );
    return c.json({ ok: true, data });
  });

  app.post('/v1/reports/z-report/close', requireAuth, requirePermission('reports:close'), async (c) => {
    const body = await parseJsonBody(c, CloseShiftReportSchema);
    const data = await closeShiftZReport(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/reports/z-reports', requireAuth, requirePermission('reports:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10) || 50;
    const reports = await listShiftReports(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { reports } });
  });

  app.get('/v1/reports/integrity', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await verifyShiftCloseChain(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.get('/v1/reports/z-reports/:id/export.csv', requireAuth, requirePermission('reports:read'), async (c) => {
    const out = await exportShiftReportCsv(c.env, getPrincipal(c).tenantId, c.req.param('id'));
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    return c.body(out.csv);
  });

  app.get('/v1/reports/ledger/export.csv', requireAuth, requirePermission('ledger:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '500', 10) || 500;
    const out = await exportLedgerCsv(c.env, getPrincipal(c).tenantId, limit);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    return c.body(out.csv);
  });

  // -------------------------------------------------------------------------
  // Phase 4: VIP Booth Reservations, Live KDS Pulse & Executive Analytics
  // -------------------------------------------------------------------------
  app.get('/v1/reservations', requireAuth, requirePermission('reservations:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '80', 10) || 80;
    const reservations = await listReservations(c.env, getPrincipal(c).tenantId, {
      date: c.req.query('date') || undefined,
      status: c.req.query('status') || undefined,
      limit,
    });
    return c.json({ ok: true, data: { reservations } });
  });

  app.post('/v1/reservations', requireAuth, requirePermission('reservations:write'), async (c) => {
    const body = await parseJsonBody(c, CreateReservationSchema);
    const principal = getPrincipal(c);
    const tenant = await resolveTenantBySlugOrHost(c.env, principal.tenantSlug);
    const data = await createReservation(c.env, tenant, body, principal, getMeta(c));
    runBackground(
      c,
      notifyStaffVipReservation(c.env, {
        tenantId: principal.tenantId,
        guestName: body.guestName,
        zoneName: body.zoneName,
        reservationDate: body.reservationDate,
        timeSlot: body.timeSlot,
        partySize: body.partySize,
      })
    );
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/reservations/:id', requireAuth, requirePermission('reservations:write'), async (c) => {
    const body = await parseJsonBody(c, UpdateReservationSchema);
    const data = await updateReservation(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/ops/pulse', requireAuth, async (c) => {
    const principal = getPrincipal(c);
    const perms = ROLE_PERMISSIONS[principal.role];
    if (!perms.includes('stations:read') && !perms.includes('tenant:dashboard:read')) {
      throw new AppError(403, 'FORBIDDEN', 'Your role does not have operational pulse access.');
    }
    const data = await getOpsPulse(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.get('/v1/analytics/executive', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await getExecutiveAnalytics(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 5 (#1): Zero-SPOF Cloudflare Edge Meta WhatsApp Ingress & Queue
  // -------------------------------------------------------------------------
  app.get('/v1/webhooks/meta/:tenantSlug', async (c) => {
    const mode = c.req.query('hub.mode') ?? '';
    const verifyToken = c.req.query('hub.verify_token') ?? '';
    const challenge = c.req.query('hub.challenge') ?? '';
    const verifiedChallenge = await verifyMetaWebhookChallenge(
      c.env,
      c.req.param('tenantSlug'),
      mode,
      verifyToken,
      challenge
    );
    return c.text(verifiedChallenge, 200);
  });

  app.post('/v1/webhooks/meta/:tenantSlug', async (c) => {
    const contentLength = Number(c.req.header('content-length') ?? '0');
    if (contentLength > 524_288) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Meta webhook payload exceeds 512 KB edge safety limit.');
    }
    const rawBuf = await c.req.arrayBuffer();
    if (rawBuf.byteLength > 524_288) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Meta webhook payload exceeds 512 KB edge safety limit.');
    }
    const rawBytes = new Uint8Array(rawBuf);
    const rawBody = new TextDecoder().decode(rawBytes);
    const signature = c.req.header('x-hub-signature-256') ?? '';
    const data = await handleMetaCloudIngress(c.env, c.req.param('tenantSlug'), rawBody, signature, getMeta(c), {
      ctx: getOptionalCtx(c),
      rawBodyBytes: rawBytes,
    });
    return c.json({ ok: true, data });
  });

  app.post('/v1/webhooks/whatsapp/:tenantSlug/mirror', async (c) => {
    const token = c.req.header('x-webhook-token') ?? c.req.query('token') ?? '';
    const body = await parseJsonBody(c, MirrorWhatsAppMessageSchema);
    const data = await mirrorExternalWhatsAppMessage(c.env, c.req.param('tenantSlug'), token, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/ops/ingress/queue', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10) || 50;
    const data = await getIngressQueueOverview(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data });
  });

  app.post('/v1/ops/ingress/process', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const data = await processDueWhatsAppIngressQueue(c.env, {
      tenantId: getPrincipal(c).tenantId,
      limit: 25,
    });
    return c.json({ ok: true, data });
  });

  app.post('/v1/ops/ingress/:id/retry', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const data = await retryIngressQueueItem(c.env, getPrincipal(c), c.req.param('id'), getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/ops/ingress/retry-dead-letters', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const data = await retryAllDeadLetterIngress(c.env, getPrincipal(c), getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/ops/agent/diagnostics', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const data = await runAgentAccessibilityDiagnostics(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Security Shield: Prompt-Injection Auto-Blocklist & Forensic Telemetry
  // -------------------------------------------------------------------------
  app.get('/v1/security/blocked-numbers', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '100', 10) || 100;
    const data = await listBlockedNumbers(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data });
  });

  app.post('/v1/security/blocked-numbers', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const body = await parseJsonBody(c, ManualBlockPhoneSchema);
    const data = await manualBlockPhone(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/security/blocked-numbers/:phone/unblock', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const rawBody = await c.req.text();
    let note = 'Verified legitimate customer and unblocked by admin';
    if (rawBody.trim()) {
      try {
        const parsed = UnblockPhoneSchema.safeParse(JSON.parse(rawBody));
        if (parsed.success) note = parsed.data.note;
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
      }
    }
    const data = await unblockPhone(c.env, getPrincipal(c), c.req.param('phone'), note, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 5 (#2): Manager Portal Human Takeover Inbox
  // -------------------------------------------------------------------------
  app.get('/v1/inbox/threads', requireAuth, requirePermission('inbox:read'), async (c) => {
    const rawFilter = c.req.query('filter') ?? 'all';
    const filter = rawFilter === 'paused' || rawFilter === 'unread' ? rawFilter : 'all';
    const search = c.req.query('search') ?? '';
    const limit = Number.parseInt(c.req.query('limit') ?? '60', 10) || 60;
    const data = await listInboxThreads(c.env, getPrincipal(c).tenantId, { filter, search, limit });
    return c.json({ ok: true, data });
  });

  app.get('/v1/inbox/threads/:id', requireAuth, requirePermission('inbox:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '100', 10) || 100;
    const data = await getInboxThreadDetail(c.env, getPrincipal(c), c.req.param('id'), limit);
    return c.json({ ok: true, data });
  });

  app.post('/v1/inbox/reply', requireAuth, requirePermission('inbox:write'), async (c) => {
    const body = await parseJsonBody(c, InboxReplySchema);
    const principal = getPrincipal(c);
    const data = await sendHumanInboxReply(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/inbox/threads/:id/takeover', requireAuth, requirePermission('inbox:write'), async (c) => {
    const body = await parseJsonBody(c, InboxTakeoverSchema);
    const principal = getPrincipal(c);
    const data = await toggleThreadAiTakeover(c.env, principal, c.req.param('id'), body.hours, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/inbox/threads/:id/opt-out', requireAuth, requirePermission('inbox:write'), async (c) => {
    const body = await parseJsonBody(c, InboxOptOutSchema);
    const principal = getPrincipal(c);
    const data = await setThreadMarketingOptOut(c.env, principal, c.req.param('id'), body.optedOut, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 5 (#3): VIP Broadcast, Meta Template & Automated Win-Back Engine
  // -------------------------------------------------------------------------
  app.get('/v1/broadcasts/templates', requireAuth, requirePermission('broadcasts:read'), async (c) => {
    const templates = await listTemplates(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { templates } });
  });

  app.post('/v1/broadcasts/templates', requireAuth, requirePermission('broadcasts:send'), async (c) => {
    const body = await parseJsonBody(c, CreateWhatsAppTemplateSchema);
    const data = await createTemplate(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/broadcasts/templates/:id', requireAuth, requirePermission('broadcasts:send'), async (c) => {
    const body = await parseJsonBody(c, UpdateWhatsAppTemplateSchema);
    const data = await updateTemplate(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/broadcasts/preview', requireAuth, requirePermission('broadcasts:read'), async (c) => {
    const body = await parseJsonBody(c, BroadcastPreviewSchema);
    const data = await previewBroadcastCampaign(c.env, getPrincipal(c).tenantId, body);
    return c.json({ ok: true, data });
  });

  app.get('/v1/broadcasts/campaigns', requireAuth, requirePermission('broadcasts:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '40', 10) || 40;
    const data = await listCampaigns(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data });
  });

  app.post('/v1/broadcasts/campaigns', requireAuth, requirePermission('broadcasts:send'), async (c) => {
    const body = await parseJsonBody(c, LaunchBroadcastSchema);
    const data = await launchBroadcastCampaign(c.env, getPrincipal(c), body, getMeta(c), {
      ctx: getOptionalCtx(c),
    });
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/broadcasts/campaigns/:id/cancel', requireAuth, requirePermission('broadcasts:send'), async (c) => {
    const data = await cancelCampaign(c.env, getPrincipal(c), c.req.param('id'), getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/broadcasts/process', requireAuth, requirePermission('broadcasts:send'), async (c) => {
    const data = await processDueBroadcastDispatches(c.env, {
      tenantId: getPrincipal(c).tenantId,
      limit: 25,
    });
    return c.json({ ok: true, data });
  });

  app.get('/v1/broadcasts/automations', requireAuth, requirePermission('broadcasts:read'), async (c) => {
    const rules = await listAutomationRules(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { rules } });
  });

  app.patch('/v1/broadcasts/automations/:ruleType', requireAuth, requirePermission('broadcasts:send'), async (c) => {
    const rawRule = c.req.param('ruleType');
    if (rawRule !== 'birthday_vip' && rawRule !== 'winback_inactive') {
      throw new AppError(400, 'INVALID_RULE_TYPE', 'Automation ruleType must be birthday_vip or winback_inactive.');
    }
    const body = await parseJsonBody(c, UpdateAutomationRuleSchema);
    const data = await updateAutomationRule(c.env, getPrincipal(c), rawRule, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/broadcasts/automations/run', requireAuth, requirePermission('broadcasts:send'), async (c) => {
    const data = await runDueBroadcastAutomations(c.env, {
      tenantId: getPrincipal(c).tenantId,
      forceRun: true,
    });
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 6: Staff VAPID Web Push Lockscreen Alerts (KDS, Live Inbox & VIP)
  // -------------------------------------------------------------------------
  app.get('/v1/push/config', requireAuth, async (c) => {
    const data = await getPushConfigForStaff(c.env, getPrincipal(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/push/subscriptions', requireAuth, async (c) => {
    const body = await parseJsonBody(c, UpsertPushSubscriptionSchema);
    const data = await upsertStaffPushSubscription(
      c.env,
      getPrincipal(c),
      body,
      c.req.header('user-agent') ?? '',
      getMeta(c)
    );
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/push/subscriptions/:id', requireAuth, async (c) => {
    const body = await parseJsonBody(c, UpdatePushSubscriptionSchema);
    const data = await updateStaffPushSubscription(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.delete('/v1/push/subscriptions', requireAuth, async (c) => {
    const body = await parseJsonBody(c, UnsubscribePushSchema);
    const data = await deleteStaffPushSubscription(c.env, getPrincipal(c), { endpoint: body.endpoint }, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.delete('/v1/push/subscriptions/:id', requireAuth, async (c) => {
    const data = await deleteStaffPushSubscription(c.env, getPrincipal(c), { id: c.req.param('id') }, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/push/test', requireAuth, async (c) => {
    const raw = await c.req.text();
    let parsed: { title?: string; body?: string; subscriptionId?: string; delaySeconds?: number } = {};
    if (raw.trim()) {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
      }
      const res = TestPushAlertSchema.safeParse(json);
      if (!res.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid test push payload.', res.error.flatten());
      }
      parsed = res.data;
    }
    const principal = getPrincipal(c);
    const meta = getMeta(c);
    const delaySeconds = parsed.delaySeconds ?? 0;
    if (delaySeconds > 0) {
      // Server-side delay via waitUntil so locking the phone cannot freeze the client timer
      const cfg = await getPushConfigForStaff(c.env, principal);
      const hasActive = cfg.subscriptions.some((s: Record<string, unknown>) => Boolean(s.is_active));
      if (!hasActive) {
        throw new AppError(
          400,
          'NO_ACTIVE_PUSH_DEVICE',
          'Enable Lockscreen Alerts on this device first before sending a test notification.'
        );
      }
      runBackground(
        c,
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, delaySeconds * 1000));
          await sendTestPushToStaff(c.env, principal, parsed, meta);
        })()
      );
      return c.json({
        ok: true,
        data: {
          scheduled: true,
          delaySeconds,
          configured: cfg.configured,
        },
      });
    }
    const data = await sendTestPushToStaff(c.env, principal, parsed, meta);
    return c.json({ ok: true, data });
  });

  return app;
}
