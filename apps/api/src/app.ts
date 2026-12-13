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
  AutopilotBootstrapSchema,
  BatchSyncCatalogSchema,
  CreatePurchaseOrderSchema,
  ExecuteOwnerAiActionSchema,
  GeneratePayrollRunSchema,
  IssueEtimsCreditNoteSchema,
  IssueEtimsInvoiceSchema,
  MarkPayrollPaidSchema,
  OwnerAiCopilotQuerySchema,
  ReceiveGoodsGrnSchema,
  RecordOperatingExpenseSchema,
  RecordStockMovementSchema,
  RecordSupplierPaymentSchema,
  SetMenuRecipeBomSchema,
  StaffClockInSchema,
  StaffClockOutSchema,
  SubmitBlindStockCountSchema,
  SyncMetaCommerceCatalogSchema,
  SyncWhatsAppBusinessProfileSchema,
  UpsertEtimsConfigSchema,
  UpsertStaffCompProfileSchema,
  UpsertStockItemSchema,
  UpsertSupplierSchema,
  CompetitorCatalogImportSchema,
  InitiateCardCheckoutSchema,
  UpsertCardGatewayConfigSchema,
  VerifyCardCheckoutSchema,
  BarcodeCartLookupSchema,
  CreateAssetBookingSchema,
  CreateServiceAppointmentSchema,
  CreateStockLotBatchSchema,
  QuarantineStockLotBatchSchema,
  SeedIndustryTemplateSchema,
  UpdateAssetBookingSchema,
  UpdateIndustryModeSchema,
  UpdateServiceAppointmentSchema,
  UpsertBookableAssetSchema,
  ConfigureBranchGroupSchema,
  ConvertB2bQuoteSchema,
  ConvertCrmDealToQuoteSchema,
  CreateB2bInvoiceSchema,
  CreateBatchProductionRunSchema,
  CreateCrmDealSchema,
  CreateProductVariantSchema,
  CreateStockLocationSchema,
  CreateStockTransferSchema,
  ExecuteB2cPayoutSchema,
  ReconcileStatementCsvSchema,
  RecordB2bInvoicePaymentSchema,
  UpdateCrmDealSchema,
  CreateAgencyAdCampaignSchema,
  UpdateAgencyAdCampaignSchema,
  LaunchFlashBoostSchema,
  OwnerQuickCommandSchema,
  ResolvePrivateReviewSchema,
  SubmitPublicReviewSchema,
  UpdateVisibilitySettingsSchema,
  SelfServeSignupStartSchema,
  SelfServeSignupCompleteSchema,
  GenerateAiCatalogDescriptionsSchema,
  DecideAiCatalogDescriptionSchema,
  UpsertDeliveryZoneSchema,
  CreateDeliveryDispatchSchema,
  AssignDeliveryRiderSchema,
  CompleteDeliveryDispatchSchema,
  CreatePromoRuleSchema,
  CreateGiftVoucherSchema,
  PricingQuoteSchema,
  ApplyVoucherToOrderSchema,
  UpsertApprovalPolicySchema,
  DecidePurchaseApprovalSchema,
  CreateFixedAssetSchema,
  UpdateFixedAssetSchema,
  CreateStaffLeaveSchema,
  DecideStaffLeaveSchema,
  CreateStaffDocumentSchema,
  UpsertTenantSeoProfileSchema,
  GenerateAiSeoDraftsSchema,
  DecideAiSeoDraftSchema,
  UpsertTurntable360Schema,
  UpsertModel3dSchema,
  RequestAi3dBetaJobSchema,
  DecideProductVisualSchema,
  GenerateAiMarketingPackSchema,
  DecideAiMarketingPackSchema,
} from '../../../packages/contracts/src/index.ts';
import { sha256Hex } from './lib/crypto.ts';
import { listCountryProfiles } from './lib/countryProfiles.ts';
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
  assignDeliveryRider,
  calculateServerPricingQuote,
  completeDeliveryDispatch,
  createDeliveryDispatch,
  createFixedAsset,
  createGiftVoucher,
  createPromoRule,
  createStaffDocument,
  decidePurchaseApprovalRequest,
  decideStaffLeaveRequest,
  getApprovalPolicy,
  listDeliveryDispatches,
  listDeliveryZones,
  listFixedAssets,
  listGiftVouchers,
  listPromoRules,
  listPurchaseApprovalRequests,
  listStaffDocuments,
  listStaffLeaveRequests,
  redeemGiftVoucherOnOrder,
  requestStaffLeave,
  updateFixedAsset,
  upsertApprovalPolicy,
  upsertDeliveryZone,
} from './services/practicalGapsService.ts';
import {
  buildStorefrontSeoHeadHtml,
  decideAiSeoDraft,
  draftAiSeoMetadata,
  getTenantSeoProfile,
  listAiSeoDrafts,
  renderGoogleMerchantTsvFeed,
  renderProductSeoPage,
  renderTenantRobotsTxt,
  renderTenantSitemapXml,
  upsertTenantSeoProfile,
} from './services/seoEngineService.ts';
import {
  decideProductVisualAsset,
  listProductVisualAssets,
  requestAi3dBetaAsset,
  upsertModel3dAsset,
  upsertTurntable360Asset,
} from './services/productVisualsService.ts';
import {
  decideAiMarketingPack,
  generateAiMarketingPack,
  getWeeklyMarketingSummary,
  listAiMarketingPacks,
} from './services/aiMarketingPackService.ts';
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
  proxyAuthenticatedWhatsAppMedia,
  retryAllDeadLetterIngress,
  retryIngressQueueItem,
  generateAuthenticatedWhatsAppAiFailover,
  transcribeAuthenticatedWhatsAppVoiceFailover,
  triggerAuthenticatedWhatsAppTyping,
  verifyMetaWebhookChallenge,
} from './services/whatsappEdgeIngressService.ts';
import {
  repairTenantMetaWebhook,
  runAgentAccessibilityDiagnostics,
} from './services/agentDiagnosticsService.ts';
import { getSanitizedWatchdogStatus, runHealthWatchdog } from './services/healthWatchdogService.ts';
import {
  assertOpsTelemetryAuth,
  downloadEncryptedDrSnapshot,
  recordClusterHeartbeat,
  uploadEncryptedDrSnapshot,
} from './services/opsTelemetryService.ts';
import { setOrClearTenantWhatsAppToken } from './services/tenantTokenService.ts';
import {
  createAssetBooking,
  createServiceAppointment,
  createStockLotBatch,
  listBookableAssetsAndBookings,
  listServiceAppointments,
  listStockLotBatches,
  lookupCatalogItemByBarcodeOrSku,
  quarantineStockLotBatch,
  seedIndustryStarterBlueprint,
  updateAssetBookingStatus,
  updateServiceAppointmentStatus,
  updateTenantIndustryMode,
  upsertBookableAsset,
} from './services/verticalErpService.ts';
import {
  configureTenantBranchGroup,
  convertCrmDealToQuote,
  convertQuoteToCreditInvoice,
  createB2bDocument,
  createCrmDeal,
  createProductVariant,
  createStockTransfer,
  executeOwnerB2cPayout,
  exportCpaAccountantPackCsv,
  getCpaAccountantPack,
  getMultiBranchGroupSummary,
  listB2cPayouts,
  listB2bInvoicesAndAging,
  listCrmDeals,
  listStockLocationsAndTransfers,
  listVariantsAndBatchRuns,
  reconcileBankOrMpesaStatementCsv,
  recordB2bInvoicePayment,
  runBatchProduction,
  sendOverdueB2bReminders,
  updateCrmDeal,
  upsertStockLocation,
} from './services/odooKillerErpService.ts';
import {
  createAgencyAdCampaign,
  getUnifiedFounderCommandSummary,
  listAgencyAdCampaigns,
  triggerFounderTenantAutomations,
  updateAgencyAdCampaign,
} from './services/founderCommandService.ts';
import {
  dispatchOwnerWhatsAppMoneyBrief,
  executeOwnerQuickCommand,
  getExtraRevenueAndVisibilityScoreboard,
  launchSlowDayFlashBooster,
  resolveOwnerPrivateReview,
  submitPublicCustomerReview,
  updateTenantVisibilitySettings,
} from './services/revenueVisibilityService.ts';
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
  getOrderById,
  listLedger,
  listOrders,
  listStationTickets,
  settleOrderPayment,
  updateStationTicket,
} from './services/orderLedgerService.ts';
import {
  getBlindStockCountSheet,
  listManagerBlindStockCounts,
  listManagerStockItems,
  listMenuRecipesWithMargins,
  recordStockItemMovement,
  setMenuItemRecipeBom,
  submitBlindStockCount,
  upsertStockItem,
} from './services/stockErpService.ts';
import {
  createPurchaseOrder,
  listGoodsReceivedNotes,
  listPurchaseOrders,
  listSuppliers,
  lookupStockItemByBarcodeOrCode,
  receiveGoodsNoteGrn,
  recordSupplierGrnPayment,
  upsertSupplier,
} from './services/procurementService.ts';
import {
  exportKraVatReturnCsv,
  getEtimsConfig,
  issueEtimsCreditNote,
  issueEtimsFiscalInvoice,
  listEtimsInvoices,
  retryQueuedEtimsInvoices,
  tryAutoFiscalizeSettledOrder,
  upsertEtimsConfig,
} from './services/etimsService.ts';
import {
  clockInStaffShift,
  clockOutStaffShift,
  exportPayrollRunCsv,
  generatePayrollRun,
  getMyAttendanceStatus,
  listPayrollRuns,
  listStaffCompProfiles,
  listVenueAttendanceShifts,
  markPayrollRunPaid,
  upsertStaffCompProfile,
} from './services/hrPayrollService.ts';
import {
  exportExecutivePnlCsv,
  getExecutivePnlStatement,
  listOperatingExpenses,
  recordOperatingExpense,
} from './services/financePnlService.ts';
import {
  autoDraftLowStockPurchaseOrders,
  autopilotBootstrapStockAndRecipes,
  executeOwnerAiAction,
  getAutonomousCockpitSnapshot,
  queryOwnerAiCopilot,
} from './services/ownerAiCopilotService.ts';
import {
  getCardGatewayConfig,
  handlePaystackWebhook,
  handlePesapalWebhook,
  handleStripeWebhook,
  initiateOrderCardCheckout,
  renderSafeVenueQrSvg,
  upsertCardGatewayConfig,
  verifyAndSettleCardPayment,
} from './services/cardCheckoutService.ts';
import {
  getVenueGoLiveReadinessAndRoi,
  importCompetitorCatalogAndBom,
} from './services/onboardingMigrationService.ts';
import {
  checkSlugAvailability,
  completeSelfServeSignup,
  decideAiCatalogDescriptionDraft,
  draftAiCatalogDescriptions,
  listAiCatalogDescriptionDrafts,
  startSelfServeSignup,
} from './services/selfServeOnboardingService.ts';
import { renderSelfServeStartHtml } from './web/selfServeStartRenderer.ts';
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
  renderClientReviewHtml,
} from './web/clientPortalRenderer.ts';
import {
  renderPosManifestJson,
  renderPosServiceWorkerJs,
  renderStaffPosPwaHtml,
} from './web/posPwaRenderer.ts';
import {
  buildCardCanonicalString,
  buildProductCanonicalString,
  buildReceiptCanonicalString,
  loadTenantForVisuals,
  renderMpesaReceiptPng,
  renderProductCardPng,
  renderVipCardPng,
  verifyTenantVisualSignature,
  type ReceiptLineItem,
} from './services/visualRenderService.ts';
import {
  batchUpsertTenantCatalog,
  renderMetaCatalogCsvFeed,
  renderTenantPhotoVcard,
  syncMetaCommerceSettings,
  syncTenantWhatsAppBusinessProfile,
} from './services/whatsappProfileAndCatalogService.ts';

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
      const seoHead = await buildStorefrontSeoHeadHtml(c.env, hostTenant);
      return c.html(renderClientHubHtml(hostTenant, seoHead));
    }
    return c.json({
      ok: true,
      service: '7Star Enterprise Hospitality OS API',
      version: '1.6.0',
      docs: 'https://app.7starlabs.com/os/',
      health: '/v1/health',
    });
  });

  app.get('/robots.txt', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      return c.text('User-agent: *\nDisallow: /v1/\nAllow: /start\n', 200);
    }
    const txt = await renderTenantRobotsTxt(c.env, hostTenant);
    c.header('Content-Type', 'text/plain; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(txt);
  });

  app.get('/sitemap.xml', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      const apiOrigin = (c.env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${apiOrigin}/start</loc></url>\n</urlset>`;
      c.header('Content-Type', 'application/xml; charset=utf-8');
      return c.body(xml);
    }
    const xml = await renderTenantSitemapXml(c.env, hostTenant);
    c.header('Content-Type', 'application/xml; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(xml);
  });

  app.get('/p/:itemSlug', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access product pages via the business domain or /t/:slug/p/:itemSlug.');
    }
    const html = await renderProductSeoPage(c.env, hostTenant, c.req.param('itemSlug'));
    c.header('Cache-Control', 'public, max-age=120');
    return c.html(html);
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

  app.get('/review', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access customer reviews via your business subdomain.');
    }
    return c.html(renderClientReviewHtml(hostTenant));
  });

  app.get('/ops', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access client staff ops via your venue subdomain.');
    }
    return c.html(renderClientOpsHtml(hostTenant));
  });

  app.get('/start', (c) => {
    const apiOrigin = c.env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com';
    return c.html(renderSelfServeStartHtml(apiOrigin));
  });

  // Path-scoped instant access for newly signed-up global tenants before custom subdomain DNS propagates
  app.get('/t/:slug', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    const apiOrigin = (c.env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
    const seoHead = await buildStorefrontSeoHeadHtml(c.env, tenant, `${apiOrigin}/t/${encodeURIComponent(tenant.slug)}`);
    return c.html(renderClientHubHtml(tenant, seoHead));
  });

  app.get('/t/:slug/p/:itemSlug', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    const apiOrigin = (c.env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
    const html = await renderProductSeoPage(c.env, tenant, c.req.param('itemSlug'), {
      basePathPrefix: `/t/${encodeURIComponent(tenant.slug)}`,
      canonicalOrigin: apiOrigin,
    });
    c.header('Cache-Control', 'public, max-age=120');
    return c.html(html);
  });

  app.get('/t/:slug/sitemap.xml', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    const apiOrigin = (c.env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
    const xml = await renderTenantSitemapXml(c.env, tenant, `${apiOrigin}/t/${encodeURIComponent(tenant.slug)}`);
    c.header('Content-Type', 'application/xml; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(xml);
  });

  app.get('/t/:slug/robots.txt', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    const apiOrigin = (c.env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
    const txt = await renderTenantRobotsTxt(c.env, tenant, `${apiOrigin}/t/${encodeURIComponent(tenant.slug)}`);
    c.header('Content-Type', 'text/plain; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(txt);
  });

  app.get('/t/:slug/pos', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    return c.html(renderStaffPosPwaHtml(tenant));
  });

  app.get('/t/:slug/pay', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    return c.html(renderClientPayHtml(tenant));
  });

  app.get('/t/:slug/join', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    return c.html(renderClientJoinHtml(tenant));
  });

  app.get('/t/:slug/review', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('slug'));
    return c.html(renderClientReviewHtml(tenant));
  });

  app.get('/pos', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access Staff Tap-POS via your venue subdomain.');
    }
    return c.html(renderStaffPosPwaHtml(hostTenant));
  });

  app.get('/pos-manifest.webmanifest', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access POS manifest via your venue subdomain.');
    }
    c.header('Content-Type', 'application/manifest+json; charset=utf-8');
    return c.body(renderPosManifestJson(hostTenant));
  });

  app.get('/pos-sw.js', async (c) => {
    const hostTenant = await resolveTenantByHost(c.env, c.req.header('host'));
    if (!hostTenant) {
      throw new AppError(404, 'TENANT_SUBDOMAIN_REQUIRED', 'Access POS service worker via your venue subdomain.');
    }
    c.header('Content-Type', 'application/javascript; charset=utf-8');
    c.header('Service-Worker-Allowed', '/');
    return c.body(renderPosServiceWorkerJs());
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
  // Global onboarding: supported countries with currency, tax defaults and the card rails we actually have.
  app.get('/v1/public/onboarding/countries', (c) => {
    c.header('Cache-Control', 'public, max-age=3600');
    return c.json({
      ok: true,
      data: {
        notice:
          'Tax rates are defaults only - confirm them with your accountant. Card rails shown are the gateways currently connected; an empty list means card checkout for that country is not available yet.',
        countries: listCountryProfiles(),
      },
    });
  });

  app.get('/v1/public/signup/check-slug', async (c) => {
    const data = await checkSlugAvailability(c.env, c.req.query('slug') ?? '');
    return c.json({ ok: true, data });
  });

  app.post('/v1/public/signup/start', async (c) => {
    const body = await parseJsonBody(c, SelfServeSignupStartSchema);
    const data = await startSelfServeSignup(c.env, body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/public/signup/complete', async (c) => {
    const body = await parseJsonBody(c, SelfServeSignupCompleteSchema);
    const data = await completeSelfServeSignup(c.env, body, getMeta(c));
    flushTenantOutboxIfWorker(c, asTenantId(data.tenant.id));
    return c.json({ ok: true, data }, 201);
  });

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

  app.post('/v1/public/reviews', async (c) => {
    const body = await parseJsonBody(c, SubmitPublicReviewSchema);
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const data = await submitPublicCustomerReview(c.env, tenant, body, getMeta(c));
    flushTenantOutboxIfWorker(c, asTenantId(tenant.id));
    return c.json({ ok: true, data }, 201);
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

  app.get('/v1/public/qr.svg', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const svg = renderSafeVenueQrSvg(tenant, c.req.query('data') ?? '');
    c.header('Content-Type', 'image/svg+xml; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=3600');
    return c.body(svg);
  });

  app.post('/v1/public/orders/:id/card-checkout', async (c) => {
    const raw = await c.req.text();
    const parsedJson = raw.trim() ? JSON.parse(raw) : {};
    const check = InitiateCardCheckoutSchema.safeParse(parsedJson);
    if (!check.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid card checkout request.', check.error.flatten());
    }
    const tenant = await resolveTenantBySlugOrHost(
      c.env,
      check.data.tenantSlug ?? c.req.query('tenant'),
      c.req.header('host')
    );
    const data = await initiateOrderCardCheckout(
      c.env,
      tenant,
      c.req.param('id'),
      check.data,
      null,
      'guest_public',
      getMeta(c)
    );
    return c.json({ ok: true, data }, data.mode === 'card_live' ? 201 : 200);
  });

  app.post('/v1/public/orders/:id/card-verify', async (c) => {
    const body = await parseJsonBody(c, VerifyCardCheckoutSchema);
    const tenant = await resolveTenantBySlugOrHost(
      c.env,
      body.tenantSlug ?? c.req.query('tenant'),
      c.req.header('host')
    );
    const data = await verifyAndSettleCardPayment(
      c.env,
      tenant,
      {
        orderId: c.req.param('id'),
        reference: body.reference,
        orderTrackingId: body.orderTrackingId,
      },
      getMeta(c)
    );
    if (data.settled && !data.idempotentReplay) {
      const tenantId = asTenantId(tenant.id);
      if (data.tickets.length > 0 && 'orderRef' in data && data.orderRef) {
        runBackground(
          c,
          notifyStaffKdsTickets(c.env, {
            tenantId,
            orderRef: data.orderRef,
            tableLabel: data.tableLabel ?? 'Table',
            tickets: data.tickets.map((t) => ({ id: t.id, station: t.station, itemsSummary: t.itemsSummary })),
          })
        );
      }
      const workerCtx = getOptionalCtx(c);
      if (workerCtx) {
        workerCtx.waitUntil(tryAutoFiscalizeSettledOrder(c.env, tenantId, data.orderId, getMeta(c)));
      }
      flushTenantOutboxIfWorker(c, tenantId);
    }
    return c.json({ ok: true, data });
  });

  app.post('/v1/webhooks/paystack/:tenantSlug', async (c) => {
    const rawBuf = await c.req.arrayBuffer();
    if (rawBuf.byteLength > 262_144) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Paystack webhook payload exceeds 256 KB safety limit.');
    }
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('tenantSlug'));
    const sig = c.req.header('x-paystack-signature') ?? '';
    const data = await handlePaystackWebhook(c.env, tenant, new Uint8Array(rawBuf), sig, getMeta(c));
    if ('settled' in data && data.settled && !data.idempotentReplay) {
      const tenantId = asTenantId(tenant.id);
      if (data.tickets.length > 0 && 'orderRef' in data && data.orderRef) {
        runBackground(
          c,
          notifyStaffKdsTickets(c.env, {
            tenantId,
            orderRef: data.orderRef,
            tableLabel: data.tableLabel ?? 'Table',
            tickets: data.tickets.map((t) => ({ id: t.id, station: t.station, itemsSummary: t.itemsSummary })),
          })
        );
      }
      const workerCtx = getOptionalCtx(c);
      if (workerCtx) {
        workerCtx.waitUntil(tryAutoFiscalizeSettledOrder(c.env, tenantId, data.orderId, getMeta(c)));
      }
      flushTenantOutboxIfWorker(c, tenantId);
    }
    return c.json({ ok: true, data });
  });

  app.post('/v1/webhooks/stripe/:tenantSlug', async (c) => {
    const rawBuf = await c.req.arrayBuffer();
    if (rawBuf.byteLength > 262_144) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Stripe webhook payload exceeds 256 KB safety limit.');
    }
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('tenantSlug'));
    const sig = c.req.header('stripe-signature') ?? '';
    const data = await handleStripeWebhook(c.env, tenant, new Uint8Array(rawBuf), sig, getMeta(c));
    if ('settled' in data && data.settled && !data.idempotentReplay) {
      const tenantId = asTenantId(tenant.id);
      if (data.tickets.length > 0 && 'orderRef' in data && data.orderRef) {
        runBackground(
          c,
          notifyStaffKdsTickets(c.env, {
            tenantId,
            orderRef: data.orderRef,
            tableLabel: data.tableLabel ?? 'Table',
            tickets: data.tickets.map((t) => ({ id: t.id, station: t.station, itemsSummary: t.itemsSummary })),
          })
        );
      }
      const workerCtx = getOptionalCtx(c);
      if (workerCtx) {
        workerCtx.waitUntil(tryAutoFiscalizeSettledOrder(c.env, tenantId, data.orderId, getMeta(c)));
      }
      flushTenantOutboxIfWorker(c, tenantId);
    }
    return c.json({ ok: true, data });
  });

  const handlePesapalIpnRoute = async (c: Context<AppContextEnv>) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.param('tenantSlug'));
    const bodyObj =
      c.req.method === 'POST' ? ((await c.req.json().catch(() => ({}))) as Record<string, unknown>) : {};
    const trackingId = String(
      c.req.query('OrderTrackingId') ?? bodyObj.OrderTrackingId ?? ''
    ).trim();
    const merchantRef = String(
      c.req.query('OrderMerchantReference') ?? bodyObj.OrderMerchantReference ?? ''
    ).trim();
    const token = String(c.req.query('token') ?? c.req.header('x-webhook-token') ?? '').trim();
    const data = await handlePesapalWebhook(c.env, tenant, token, trackingId, merchantRef, getMeta(c));
    if (data.settled && !data.idempotentReplay) {
      const tenantId = asTenantId(tenant.id);
      if (data.tickets.length > 0 && 'orderRef' in data && data.orderRef) {
        runBackground(
          c,
          notifyStaffKdsTickets(c.env, {
            tenantId,
            orderRef: data.orderRef,
            tableLabel: data.tableLabel ?? 'Table',
            tickets: data.tickets.map((t) => ({ id: t.id, station: t.station, itemsSummary: t.itemsSummary })),
          })
        );
      }
      const workerCtx = getOptionalCtx(c);
      if (workerCtx) {
        workerCtx.waitUntil(tryAutoFiscalizeSettledOrder(c.env, tenantId, data.orderId, getMeta(c)));
      }
      flushTenantOutboxIfWorker(c, tenantId);
    }
    return c.json({
      orderNotificationType: 'IPNCHANGE',
      orderTrackingId: trackingId,
      orderMerchantReference: merchantRef,
      status: 200,
      settled: data.settled,
    });
  };
  app.get('/v1/webhooks/pesapal/:tenantSlug', handlePesapalIpnRoute);
  app.post('/v1/webhooks/pesapal/:tenantSlug', handlePesapalIpnRoute);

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
      const workerCtx = getOptionalCtx(c);
      if (workerCtx && 'orderId' in data && typeof data.orderId === 'string') {
        workerCtx.waitUntil(tryAutoFiscalizeSettledOrder(c.env, data.tenantId, data.orderId, getMeta(c)));
      }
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
      `SELECT id, slug, custom_hostname, mpesa_shortcode, business_name, location, brand_accent, kitchen_open, currency, timezone,
              COALESCE(industry_mode, 'hospitality') AS industry_mode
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
  // Phase 10: Bottle-to-Tot & Kitchen Recipe BOM Stock ERP + Blind Shift Count
  // -------------------------------------------------------------------------
  app.get('/v1/stock/items', requireAuth, requirePermission('inventory:write'), async (c) => {
    const items = await listManagerStockItems(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { items } });
  });

  app.post('/v1/stock/items', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, UpsertStockItemSchema);
    const data = await upsertStockItem(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, data.created ? 201 : 200);
  });

  app.post('/v1/stock/items/:id/movements', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, RecordStockMovementSchema);
    const data = await recordStockItemMovement(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/stock/recipes', requireAuth, requirePermission('menu:write'), async (c) => {
    const recipes = await listMenuRecipesWithMargins(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { recipes } });
  });

  app.put('/v1/menu/:id/recipe', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, SetMenuRecipeBomSchema);
    const data = await setMenuItemRecipeBom(c.env, getPrincipal(c), c.req.param('id'), body.lines, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/stock/blind-sheet', requireAuth, requirePermission('stock:blind_count'), async (c) => {
    const data = await getBlindStockCountSheet(c.env, getPrincipal(c), c.req.query('station'));
    return c.json({ ok: true, data });
  });

  app.post('/v1/stock/blind-counts', requireAuth, requirePermission('stock:blind_count'), async (c) => {
    const body = await parseJsonBody(c, SubmitBlindStockCountSchema);
    const principal = getPrincipal(c);
    const data = await submitBlindStockCount(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.get('/v1/stock/blind-counts', requireAuth, requirePermission('inventory:write'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '20', 10) || 20;
    const counts = await listManagerBlindStockCounts(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { counts } });
  });

  // -------------------------------------------------------------------------
  // Phase 11: Supplier Procurement, Barcode GRNs & KRA eTIMS OSCU Compliance
  // -------------------------------------------------------------------------
  app.get('/v1/erp/suppliers', requireAuth, requirePermission('inventory:write'), async (c) => {
    const suppliers = await listSuppliers(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { suppliers } });
  });

  app.post('/v1/erp/suppliers', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, UpsertSupplierSchema);
    const data = await upsertSupplier(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, data.created ? 201 : 200);
  });

  app.get('/v1/erp/stock-lookup', requireAuth, requirePermission('inventory:write'), async (c) => {
    const item = await lookupStockItemByBarcodeOrCode(
      c.env,
      getPrincipal(c).tenantId,
      c.req.query('q') ?? ''
    );
    return c.json({ ok: true, data: { item } });
  });

  app.get('/v1/erp/purchase-orders', requireAuth, requirePermission('inventory:write'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '30', 10) || 30;
    const purchaseOrders = await listPurchaseOrders(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { purchaseOrders } });
  });

  app.post('/v1/erp/purchase-orders', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CreatePurchaseOrderSchema);
    const data = await createPurchaseOrder(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/grns', requireAuth, requirePermission('inventory:write'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '30', 10) || 30;
    const grns = await listGoodsReceivedNotes(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { grns } });
  });

  app.post('/v1/erp/grns', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, ReceiveGoodsGrnSchema);
    const principal = getPrincipal(c);
    const data = await receiveGoodsNoteGrn(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.post('/v1/erp/grns/:id/payments', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, RecordSupplierPaymentSchema);
    const data = await recordSupplierGrnPayment(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/etims/config', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await getEtimsConfig(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.put('/v1/erp/etims/config', requireAuth, requirePermission('integrations:manage'), async (c) => {
    const body = await parseJsonBody(c, UpsertEtimsConfigSchema);
    const data = await upsertEtimsConfig(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/etims/invoices', requireAuth, requirePermission('reports:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '40', 10) || 40;
    const data = await listEtimsInvoices(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/etims/retry-queued', requireAuth, requirePermission('inventory:write'), async (c) => {
    const data = await retryQueuedEtimsInvoices(c.env, getPrincipal(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/etims/export.csv', requireAuth, requirePermission('reports:read'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '1000', 10) || 1000;
    const out = await exportKraVatReturnCsv(c.env, getPrincipal(c).tenantId, limit);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    return c.body(out.csv);
  });

  // -------------------------------------------------------------------------
  // Phase 12 (ERP Phase 3): Geofenced Shift Attendance, Kenyan Payroll & P&L
  // -------------------------------------------------------------------------
  app.get('/v1/erp/hr/my-status', requireAuth, async (c) => {
    const data = await getMyAttendanceStatus(c.env, getPrincipal(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/hr/clock-in', requireAuth, async (c) => {
    const body = await parseJsonBody(c, StaffClockInSchema);
    const principal = getPrincipal(c);
    const shift = await clockInStaffShift(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data: { shift } }, 201);
  });

  app.post('/v1/erp/hr/clock-out', requireAuth, async (c) => {
    const body = await parseJsonBody(c, StaffClockOutSchema);
    const shift = await clockOutStaffShift(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data: { shift } });
  });

  app.get('/v1/erp/hr/attendance', requireAuth, requirePermission('inventory:write'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10) || 50;
    const data = await listVenueAttendanceShifts(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/hr/comp-profiles', requireAuth, requirePermission('staff:manage'), async (c) => {
    const profiles = await listStaffCompProfiles(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data: { profiles } });
  });

  app.put('/v1/erp/hr/comp-profiles', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, UpsertStaffCompProfileSchema);
    const data = await upsertStaffCompProfile(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/hr/payroll-runs', requireAuth, requirePermission('staff:manage'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '20', 10) || 20;
    const runs = await listPayrollRuns(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { runs } });
  });

  app.post('/v1/erp/hr/payroll-runs', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, GeneratePayrollRunSchema);
    const principal = getPrincipal(c);
    const data = await generatePayrollRun(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.post('/v1/erp/hr/payroll-runs/:id/mark-paid', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, MarkPayrollPaidSchema);
    const data = await markPayrollRunPaid(c.env, getPrincipal(c), c.req.param('id'), body.paymentRef, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/hr/payroll-runs/:id/export.csv', requireAuth, requirePermission('staff:manage'), async (c) => {
    const out = await exportPayrollRunCsv(c.env, getPrincipal(c).tenantId, c.req.param('id'));
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    return c.body(out.csv);
  });

  app.get('/v1/erp/finance/expenses', requireAuth, requirePermission('inventory:write'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10) || 50;
    const expenses = await listOperatingExpenses(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data: { expenses } });
  });

  app.post('/v1/erp/finance/expenses', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, RecordOperatingExpenseSchema);
    const principal = getPrincipal(c);
    const data = await recordOperatingExpense(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.get('/v1/erp/finance/pnl', requireAuth, requirePermission('inventory:write'), async (c) => {
    const data = await getExecutivePnlStatement(
      c.env,
      getPrincipal(c).tenantId,
      c.req.query('periodStart') || undefined,
      c.req.query('periodEnd') || undefined
    );
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/finance/pnl/export.csv', requireAuth, requirePermission('inventory:write'), async (c) => {
    const out = await exportExecutivePnlCsv(
      c.env,
      getPrincipal(c).tenantId,
      c.req.query('periodStart') || undefined,
      c.req.query('periodEnd') || undefined
    );
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    return c.body(out.csv);
  });

  // -------------------------------------------------------------------------
  // Phase 13: Sovereign AI Owner Co-Pilot, Paste-to-Action & Autonomous Engine
  // -------------------------------------------------------------------------
  app.get('/v1/erp/ai/cockpit', requireAuth, requirePermission('inventory:write'), async (c) => {
    const data = await getAutonomousCockpitSnapshot(c.env, getPrincipal(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/ai/copilot', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, OwnerAiCopilotQuerySchema);
    const data = await queryOwnerAiCopilot(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/ai/autopilot-bootstrap', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, AutopilotBootstrapSchema);
    const data = await autopilotBootstrapStockAndRecipes(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, data.alreadyBootstrapped ? 200 : 201);
  });

  app.post('/v1/erp/ai/auto-draft-pos', requireAuth, requirePermission('inventory:write'), async (c) => {
    const data = await autoDraftLowStockPurchaseOrders(c.env, getPrincipal(c), getMeta(c));
    return c.json({ ok: true, data }, data.createdPosCount > 0 ? 201 : 200);
  });

  app.post('/v1/erp/ai/execute-action', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, ExecuteOwnerAiActionSchema);
    const principal = getPrincipal(c);
    const data = await executeOwnerAiAction(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 14: Multi-Rail Card Pay@Table Vault & 5-Min Competitor Migration
  // -------------------------------------------------------------------------
  app.get('/v1/erp/payments/card-config', requireAuth, requirePermission('integrations:manage'), async (c) => {
    const principal = getPrincipal(c);
    const data = await getCardGatewayConfig(c.env, principal.tenantId, principal.tenantSlug);
    return c.json({ ok: true, data });
  });

  app.put('/v1/erp/payments/card-config', requireAuth, requirePermission('integrations:manage'), async (c) => {
    const body = await parseJsonBody(c, UpsertCardGatewayConfigSchema);
    const data = await upsertCardGatewayConfig(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/onboarding/readiness', requireAuth, requirePermission('inventory:write'), async (c) => {
    const data = await getVenueGoLiveReadinessAndRoi(c.env, getPrincipal(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/onboarding/import-catalog', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CompetitorCatalogImportSchema);
    const data = await importCompetitorCatalogAndBom(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/onboarding/ai-descriptions/draft', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, GenerateAiCatalogDescriptionsSchema);
    const data = await draftAiCatalogDescriptions(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/onboarding/ai-descriptions', requireAuth, requirePermission('menu:write'), async (c) => {
    const data = await listAiCatalogDescriptionDrafts(c.env, getPrincipal(c), c.req.query('status'));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/onboarding/ai-descriptions/:id/decide', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, DecideAiCatalogDescriptionSchema);
    const data = await decideAiCatalogDescriptionDraft(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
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

  app.get('/v1/orders/:id', requireAuth, requirePermission('orders:read'), async (c) => {
    const data = await getOrderById(c.env, getPrincipal(c).tenantId, c.req.param('id'));
    return c.json({ ok: true, data });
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
      const workerCtx = getOptionalCtx(c);
      if (workerCtx) {
        workerCtx.waitUntil(tryAutoFiscalizeSettledOrder(c.env, principal.tenantId, result.order.id, getMeta(c)));
      }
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
      const workerCtx = getOptionalCtx(c);
      if (workerCtx) {
        workerCtx.waitUntil(tryAutoFiscalizeSettledOrder(c.env, principal.tenantId, result.order.id, getMeta(c)));
      }
    }
    return c.json({ ok: true, data: result });
  });

  app.post('/v1/orders/:id/etims', requireAuth, requirePermission('payments:settle'), async (c) => {
    const body = await parseJsonBody(c, IssueEtimsInvoiceSchema);
    const principal = getPrincipal(c);
    const data = await issueEtimsFiscalInvoice(c.env, principal, c.req.param('id'), body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.post('/v1/orders/:id/etims-credit-note', requireAuth, requirePermission('payments:refund_flag'), async (c) => {
    const body = await parseJsonBody(c, IssueEtimsCreditNoteSchema);
    const principal = getPrincipal(c);
    const data = await issueEtimsCreditNote(c.env, principal, c.req.param('id'), body.reason, getMeta(c));
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.post('/v1/orders/:id/refund-flag', requireAuth, requirePermission('payments:refund_flag'), async (c) => {
    const body = await parseJsonBody(c, FlagRefundSchema);
    const result = await flagOrderRefund(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data: result });
  });

  app.post('/v1/orders/:id/mpesa-stk', requireAuth, requirePermission('orders:create'), async (c) => {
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

  app.post('/v1/orders/:id/card-checkout', requireAuth, requirePermission('orders:create'), async (c) => {
    const raw = await c.req.text();
    const parsedJson = raw.trim() ? JSON.parse(raw) : {};
    const check = InitiateCardCheckoutSchema.safeParse(parsedJson);
    if (!check.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid card checkout payload.', check.error.flatten());
    }
    const principal = getPrincipal(c);
    const tenant = await resolveTenantBySlugOrHost(c.env, principal.tenantSlug);
    const data = await initiateOrderCardCheckout(
      c.env,
      tenant,
      c.req.param('id'),
      check.data,
      principal.staffId,
      principal.role,
      getMeta(c)
    );
    return c.json({ ok: true, data }, data.mode === 'card_live' ? 201 : 200);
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

  app.get('/v1/shifts/preview', requireAuth, requirePermission('reports:read'), async (c) => {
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

  app.post('/v1/webhooks/whatsapp-typing/:tenantOrPhoneId', async (c) => {
    const token = c.req.header('x-webhook-token') ?? c.req.query('token') ?? '';
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const messageId = typeof raw.messageId === 'string' ? raw.messageId : '';
    const senderPhone = typeof raw.senderPhone === 'string' ? raw.senderPhone : undefined;
    const data = await triggerAuthenticatedWhatsAppTyping(
      c.env,
      c.req.param('tenantOrPhoneId'),
      token,
      { messageId, senderPhone }
    );
    return c.json({ ok: true, data });
  });

  app.get('/v1/webhooks/whatsapp-media/:tenantOrPhoneId/:mediaId', async (c) => {
    const token = c.req.header('x-webhook-token') ?? c.req.query('token') ?? '';
    const rawKind = (c.req.query('kind') ?? '').trim().toLowerCase();
    const expectedKind = rawKind === 'audio' || rawKind === 'image' ? rawKind : undefined;
    return proxyAuthenticatedWhatsAppMedia(
      c.env,
      c.req.param('tenantOrPhoneId'),
      c.req.param('mediaId'),
      token,
      expectedKind
    );
  });

  app.post('/v1/webhooks/whatsapp-ai-transcribe/:tenantOrPhoneId/:mediaId', async (c) => {
    const token = c.req.header('x-webhook-token') ?? c.req.query('token') ?? '';
    const data = await transcribeAuthenticatedWhatsAppVoiceFailover(
      c.env,
      c.req.param('tenantOrPhoneId'),
      c.req.param('mediaId'),
      token
    );
    return c.json(data);
  });

  app.post('/v1/webhooks/whatsapp-ai-failover/:tenantOrPhoneId', async (c) => {
    const token = c.req.header('x-webhook-token') ?? c.req.query('token') ?? '';
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const str = (k: string): string | undefined => (typeof raw[k] === 'string' ? (raw[k] as string) : undefined);
    const data = await generateAuthenticatedWhatsAppAiFailover(c.env, c.req.param('tenantOrPhoneId'), token, {
      tenantName: str('tenantName'),
      location: str('location'),
      tagline: str('tagline'),
      hours: str('hours'),
      dressCode: str('dressCode'),
      actorName: str('actorName'),
      actorRole: str('actorRole'),
      savedTable: str('savedTable'),
      effectiveMpesa: str('effectiveMpesa'),
      messageText: str('messageText') ?? '',
      wasVoiceNote: Boolean(raw.wasVoiceNote),
      detectedLanguage: str('detectedLanguage'),
      voiceEnglishMeaning: str('voiceEnglishMeaning'),
      catalogText: str('catalogText'),
      zonesText: str('zonesText'),
      knowledgeText: str('knowledgeText'),
      recentHistoryText: str('recentHistoryText'),
    });
    return c.json(data);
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

  app.post('/v1/ops/agent/repair-webhook', requireAuth, requirePermission('ingress:manage'), async (c) => {
    const data = await repairTenantMetaWebhook(c.env, getPrincipal(c).tenantId);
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

  // -------------------------------------------------------------------------
  // Phase 8: Retina PNG Visual Engine, WhatsApp Profile Avatar & Meta Catalog
  // -------------------------------------------------------------------------
  const toPngResponse = (pngBytes: Uint8Array, cacheControl: string): Response => {
    const bodyBuf = new ArrayBuffer(pngBytes.byteLength);
    new Uint8Array(bodyBuf).set(pngBytes);
    return new Response(bodyBuf, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(pngBytes.byteLength),
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  const getEdgeDefaultCache = (): Cache | null => {
    const g = globalThis as unknown as { caches?: { default?: Cache } };
    return g.caches?.default ?? null;
  };

  type WaitUntilContext = { waitUntil(promise: Promise<unknown>): void };

  const withEdgePngCache = async (
    rawReq: Request,
    executionCtx: WaitUntilContext | undefined,
    cacheControl: string,
    renderFn: () => Promise<Uint8Array>
  ): Promise<Response> => {
    const edgeCache = getEdgeDefaultCache();
    const cacheKey = edgeCache ? new Request(rawReq.url, { method: 'GET' }) : null;
    if (edgeCache && cacheKey) {
      const hit = await edgeCache.match(cacheKey);
      if (hit) return hit;
    }
    const png = await renderFn();
    const res = toPngResponse(png, cacheControl);
    if (edgeCache && cacheKey) {
      const putPromise = edgeCache.put(cacheKey, res.clone());
      try {
        if (executionCtx && typeof executionCtx.waitUntil === 'function') {
          executionCtx.waitUntil(putPromise);
        } else {
          await putPromise;
        }
      } catch {
        // Ignore non-Worker executionCtx errors in local/test harnesses
      }
    }
    return res;
  };

  const safeExecCtx = (c: { executionCtx: WaitUntilContext }): WaitUntilContext | undefined => {
    try {
      return c.executionCtx;
    } catch {
      return undefined;
    }
  };

  app.get('/v1/public/card/:code/card.png', async (c) => {
    const tenant = await resolveTenantBySlugOrHost(c.env, c.req.query('tenant'), c.req.header('host'));
    const cardView = await getPublicVipCardView(c.env, tenant, c.req.param('code'));
    const png = await renderVipCardPng({
      venueName: cardView.venue.businessName,
      venueLocation: cardView.venue.location,
      venueMotto: cardView.venue.motto,
      memberName: cardView.guest.fullName,
      cardCode: cardView.guest.cardCode,
      vipTier: cardView.guest.vipTier,
      points: cardView.guest.loyaltyPoints,
      stamps: cardView.guest.loyaltyStamps,
      qrPayloadUrl: cardView.rotatingQr.verifyUrl,
    });
    return toPngResponse(png, 'no-store');
  });

  app.get('/v1/visuals/card.png', async (c) => {
    const tenantParam = c.req.query('tenant') ?? '';
    const tenant = await loadTenantForVisuals(c.env, tenantParam);
    const cardCode = (c.req.query('code') ?? '').trim().toUpperCase();
    const memberName = (c.req.query('name') ?? 'VIP Member').trim().slice(0, 60);
    const tier = (c.req.query('tier') ?? 'regular').trim().toLowerCase();
    const points = Math.max(0, Number.parseInt(c.req.query('pts') ?? '0', 10) || 0);
    const stamps = Math.max(0, Number.parseInt(c.req.query('stamps') ?? '0', 10) || 0);
    const sig = (c.req.query('sig') ?? '').trim();

    if (!cardCode) {
      throw new AppError(400, 'MISSING_CARD_CODE', 'Card code is required.');
    }

    const canonical = buildCardCanonicalString({
      tenantSlug: tenant.slug,
      cardCode,
      tier,
      points,
      stamps,
      memberName,
    });
    if (!(await verifyTenantVisualSignature(tenant, canonical, sig))) {
      throw new AppError(403, 'INVALID_VISUAL_SIGNATURE', 'Invalid or forged VIP card visual signature.');
    }

    const clientHost = tenant.custom_hostname || `${tenant.slug.replace(/_/g, '-')}.7starlabs.com`;
    const qrPayloadUrl =
      (c.req.query('qr') ?? '').trim() || `https://${clientHost}/door?code=${encodeURIComponent(cardCode)}`;
    const passSubtitle = (c.req.query('sub') ?? '').trim() || undefined;

    return withEdgePngCache(c.req.raw, safeExecCtx(c), 'public, max-age=300', () =>
      renderVipCardPng({
        venueName: tenant.business_name,
        venueLocation: tenant.location,
        venueMotto: tenant.motto,
        memberName,
        cardCode,
        vipTier: tier,
        points,
        stamps,
        qrPayloadUrl,
        passSubtitle,
      })
    );
  });

  app.get('/v1/visuals/receipt.png', async (c) => {
    const tenantParam = c.req.query('tenant') ?? '';
    const tenant = await loadTenantForVisuals(c.env, tenantParam);
    const orderRef = (c.req.query('ref') ?? '').trim().toUpperCase();
    const mpesaReceipt = (c.req.query('rcpt') ?? '').trim().toUpperCase();
    const totalKes = Math.max(0, Number.parseInt(c.req.query('total') ?? '0', 10) || 0);
    const paidKes = Math.max(0, Number.parseInt(c.req.query('paid') ?? String(totalKes), 10) || 0);
    const sig = (c.req.query('sig') ?? '').trim();

    if (!orderRef || !mpesaReceipt || paidKes <= 0) {
      throw new AppError(
        400,
        'INVALID_RECEIPT_PARAMS',
        'Verified receipt requires order reference, M-Pesa receipt code, and positive paid amount.'
      );
    }

    const canonical = buildReceiptCanonicalString({
      tenantSlug: tenant.slug,
      orderRef,
      mpesaReceipt,
      totalKes,
      paidKes,
    });
    if (!(await verifyTenantVisualSignature(tenant, canonical, sig))) {
      throw new AppError(403, 'INVALID_VISUAL_SIGNATURE', 'Invalid or forged M-Pesa receipt signature.');
    }

    const rawItems = (c.req.query('items') ?? '').trim();
    const parsedItems: ReceiptLineItem[] = [];
    if (rawItems) {
      if (rawItems.startsWith('[')) {
        try {
          const arr = JSON.parse(rawItems) as Array<Record<string, unknown>>;
          if (Array.isArray(arr)) {
            for (const entry of arr.slice(0, 12)) {
              const qty = Math.max(1, Number(entry.qty ?? entry.quantity ?? 1) || 1);
              const name = String(entry.name ?? entry.sku ?? 'Item').trim();
              const lineTotalKes = Math.max(
                0,
                Number(entry.line_total_kes ?? entry.lineTotalKes ?? Number(entry.unit_price_kes ?? 0) * qty) || 0
              );
              parsedItems.push({ qty, name, lineTotalKes });
            }
          }
        } catch {
          // Fallback to compact parser below
        }
      }
      if (parsedItems.length === 0) {
        for (const seg of rawItems.split(';').slice(0, 12)) {
          const [qStr, nStr, amtStr] = seg.split('~');
          if (nStr) {
            parsedItems.push({
              qty: Math.max(1, Number.parseInt(qStr || '1', 10) || 1),
              name: nStr.trim(),
              lineTotalKes: Math.max(0, Number.parseInt(amtStr || '0', 10) || 0),
            });
          }
        }
      }
    }
    if (parsedItems.length === 0) {
      parsedItems.push({ qty: 1, name: `Verified Order (${orderRef})`, lineTotalKes: paidKes });
    }

    const eatFormatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Nairobi',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const defaultEat = `${eatFormatter.format(new Date())} EAT`;
    const clientHost = tenant.custom_hostname || `${tenant.slug.replace(/_/g, '-')}.7starlabs.com`;
    const auditHashShort = (await sha256Hex(`${canonical}|${tenant.id}`)).slice(0, 16).toUpperCase();

    return withEdgePngCache(c.req.raw, safeExecCtx(c), 'public, max-age=86400, immutable', () =>
      renderMpesaReceiptPng({
        venueName: tenant.business_name,
        venueLocation: tenant.location,
        orderRef,
        mpesaReceipt,
        guestName: (c.req.query('guest') ?? 'VIP Guest').trim(),
        tableLabel: (c.req.query('table') ?? 'Main Floor').trim(),
        stationBadge: (c.req.query('stn') ?? 'BAR / KITCHEN DISPATCHED').trim(),
        items: parsedItems,
        totalKes: totalKes || paidKes,
        paidKes,
        pointsEarned: Math.max(0, Number.parseInt(c.req.query('pts_add') ?? '0', 10) || 0),
        totalPoints: Math.max(0, Number.parseInt(c.req.query('pts_bal') ?? '0', 10) || 0),
        stampsCycle: Math.max(0, Number.parseInt(c.req.query('stamps') ?? '0', 10) || 0),
        vipTier: (c.req.query('tier') ?? 'regular').trim(),
        paidAtEat: (c.req.query('ts') ?? defaultEat).trim(),
        isSplit: c.req.query('split') === '1',
        splitLabel: (c.req.query('split_lbl') ?? '').trim() || undefined,
        verifyUrl: `https://${clientHost}/pay?ref=${encodeURIComponent(orderRef)}&rcpt=${encodeURIComponent(mpesaReceipt)}`,
        auditHashShort,
      })
    );
  });

  app.get('/v1/visuals/product.png', async (c) => {
    const tenantParam = c.req.query('tenant') ?? '';
    const tenant = await loadTenantForVisuals(c.env, tenantParam);
    const sku = (c.req.query('sku') ?? '').trim().toUpperCase();
    const name = (c.req.query('name') ?? '').trim();
    const category = (c.req.query('cat') ?? 'Menu').trim();
    const priceKes = Math.max(0, Number.parseInt(c.req.query('price') ?? '0', 10) || 0);
    const sig = (c.req.query('sig') ?? '').trim();

    if (!sku || !name || priceKes <= 0) {
      throw new AppError(400, 'INVALID_PRODUCT_VISUAL_PARAMS', 'SKU, item name, and price are required.');
    }

    const canonical = buildProductCanonicalString({
      tenantSlug: tenant.slug,
      sku,
      priceKes,
      name,
    });
    if (!(await verifyTenantVisualSignature(tenant, canonical, sig))) {
      throw new AppError(403, 'INVALID_VISUAL_SIGNATURE', 'Invalid or forged product visual signature.');
    }

    return withEdgePngCache(c.req.raw, safeExecCtx(c), 'public, max-age=3600', () =>
      renderProductCardPng({
        venueName: tenant.business_name,
        sku,
        name,
        category,
        description: (c.req.query('desc') ?? '').trim() || undefined,
        priceKes,
        station: (c.req.query('stn') ?? 'bar').trim(),
        available: c.req.query('avail') !== '0',
      })
    );
  });

  app.get('/v1/visuals/product/:tenantSlug/:skuFile', async (c) => {
    const tenant = await loadTenantForVisuals(c.env, c.req.param('tenantSlug'));
    const rawSku = c.req.param('skuFile').replace(/\.png$/i, '').trim().toUpperCase();
    const item = await c.env.DB.prepare(
      `SELECT sku, category, name, description, image_url, price_kes, station, available
       FROM menu_items WHERE tenant_id = ? AND UPPER(sku) = ? LIMIT 1`
    )
      .bind(tenant.id, rawSku)
      .first<{
        sku: string;
        category: string;
        name: string;
        description: string;
        image_url: string;
        price_kes: number;
        station: string;
        available: number;
      }>();

    if (!item) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', `Catalog item '${rawSku}' was not found.`);
    }

    if (item.image_url && /^https:\/\//i.test(item.image_url) && c.req.query('studio') !== '1') {
      return c.redirect(item.image_url.trim(), 302);
    }

    return withEdgePngCache(c.req.raw, safeExecCtx(c), 'public, max-age=3600', () =>
      renderProductCardPng({
        venueName: tenant.business_name,
        sku: item.sku,
        name: item.name,
        category: item.category,
        description: item.description || undefined,
        priceKes: item.price_kes,
        station: item.station,
        available: item.available === 1,
      })
    );
  });

  app.get('/v1/public/vcard/:slugFile', async (c) => {
    const out = await renderTenantPhotoVcard(c.env, c.req.param('slugFile'));
    c.header('Content-Type', 'text/vcard; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(out.vcf);
  });

  app.get('/v1/public/catalog-feed/:slugFile', async (c) => {
    const out = await renderMetaCatalogCsvFeed(c.env, c.req.param('slugFile'));
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `inline; filename="${out.filename}"`);
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(out.csv);
  });

  app.post('/v1/tenant/whatsapp-profile/sync', requireAuth, requirePermission('integrations:manage'), async (c) => {
    const body = await parseJsonBody(c, SyncWhatsAppBusinessProfileSchema);
    const data = await syncTenantWhatsAppBusinessProfile(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/tenant/catalog/batch-sync', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, BatchSyncCatalogSchema);
    const data = await batchUpsertTenantCatalog(c.env, getPrincipal(c), body.items, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/tenant/catalog/meta-sync', requireAuth, requirePermission('integrations:manage'), async (c) => {
    const body = await parseJsonBody(c, SyncMetaCommerceCatalogSchema);
    const data = await syncMetaCommerceSettings(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 15: Multi-Industry Autonomous Business OS (Retail/Pharmacy, Salon/Clinic, Fleet/Property)
  // -------------------------------------------------------------------------
  app.patch('/v1/tenant/industry-mode', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, UpdateIndustryModeSchema);
    const principal = getPrincipal(c);
    const data = await updateTenantIndustryMode(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/verticals/seed-template', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, SeedIndustryTemplateSchema);
    const principal = getPrincipal(c);
    const data = await seedIndustryStarterBlueprint(c.env, principal, body.industryMode, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/verticals/barcode-lookup', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, BarcodeCartLookupSchema);
    const principal = getPrincipal(c);
    const data = await lookupCatalogItemByBarcodeOrSku(c.env, principal.tenantId, body.code);
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/verticals/lot-batches', requireAuth, requirePermission('orders:create'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listStockLotBatches(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/verticals/lot-batches', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CreateStockLotBatchSchema);
    const principal = getPrincipal(c);
    const data = await createStockLotBatch(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/verticals/lot-batches/:id/quarantine', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, QuarantineStockLotBatchSchema);
    const principal = getPrincipal(c);
    const data = await quarantineStockLotBatch(c.env, principal, c.req.param('id'), body.reason, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/verticals/appointments', requireAuth, requirePermission('orders:create'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listServiceAppointments(c.env, principal.tenantId, c.req.query('date'));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/verticals/appointments', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, CreateServiceAppointmentSchema);
    const principal = getPrincipal(c);
    const data = await createServiceAppointment(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/erp/verticals/appointments/:id', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, UpdateServiceAppointmentSchema);
    const principal = getPrincipal(c);
    const data = await updateServiceAppointmentStatus(c.env, principal, c.req.param('id'), body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/verticals/assets', requireAuth, requirePermission('orders:create'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listBookableAssetsAndBookings(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/verticals/assets', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, UpsertBookableAssetSchema);
    const principal = getPrincipal(c);
    const data = await upsertBookableAsset(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/verticals/asset-bookings', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, CreateAssetBookingSchema);
    const principal = getPrincipal(c);
    const data = await createAssetBooking(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/erp/verticals/asset-bookings/:id', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, UpdateAssetBookingSchema);
    const principal = getPrincipal(c);
    const data = await updateAssetBookingStatus(c.env, principal, c.req.param('id'), body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 16: 7Star Odoo-Killer Master Suite ("Invisible ERP")
  //   B2B Quotes & AR | Client CRM | Multi-Branch & Transfers | Variants & Batch Prep | CPA Pack & Recon | Owner B2C Payouts
  // -------------------------------------------------------------------------
  app.get('/v1/erp/b2b/invoices', requireAuth, requirePermission('orders:create'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listB2bInvoicesAndAging(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/b2b/invoices', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, CreateB2bInvoiceSchema);
    const principal = getPrincipal(c);
    const data = await createB2bDocument(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/b2b/invoices/remind-overdue', requireAuth, requirePermission('reports:read'), async (c) => {
    const principal = getPrincipal(c);
    const data = await sendOverdueB2bReminders(c.env, principal, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/b2b/invoices/:id/convert', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, ConvertB2bQuoteSchema);
    const principal = getPrincipal(c);
    const data = await convertQuoteToCreditInvoice(c.env, principal, c.req.param('id'), body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/b2b/invoices/:id/payments', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, RecordB2bInvoicePaymentSchema);
    const principal = getPrincipal(c);
    const data = await recordB2bInvoicePayment(c.env, principal, c.req.param('id'), body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  app.get('/v1/erp/crm/deals', requireAuth, requirePermission('orders:create'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listCrmDeals(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/crm/deals', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, CreateCrmDealSchema);
    const principal = getPrincipal(c);
    const data = await createCrmDeal(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/erp/crm/deals/:id', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, UpdateCrmDealSchema);
    const principal = getPrincipal(c);
    const data = await updateCrmDeal(c.env, principal, c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/crm/deals/:id/convert-quote', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, ConvertCrmDealToQuoteSchema);
    const principal = getPrincipal(c);
    const data = await convertCrmDealToQuote(c.env, principal, c.req.param('id'), body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/branches/group', requireAuth, requirePermission('reports:read'), async (c) => {
    const principal = getPrincipal(c);
    const data = await getMultiBranchGroupSummary(c.env, principal);
    return c.json({ ok: true, data });
  });

  app.put('/v1/erp/branches/group', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, ConfigureBranchGroupSchema);
    const principal = getPrincipal(c);
    const data = await configureTenantBranchGroup(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/branches/locations', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CreateStockLocationSchema);
    const principal = getPrincipal(c);
    const data = await upsertStockLocation(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/branches/transfers', requireAuth, requirePermission('reports:read'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listStockLocationsAndTransfers(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/branches/transfers', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CreateStockTransferSchema);
    const principal = getPrincipal(c);
    const data = await createStockTransfer(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/variants', requireAuth, requirePermission('orders:create'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listVariantsAndBatchRuns(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/variants', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CreateProductVariantSchema);
    const principal = getPrincipal(c);
    const data = await createProductVariant(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/batch-runs', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CreateBatchProductionRunSchema);
    const principal = getPrincipal(c);
    const data = await runBatchProduction(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/accounting/cpa-pack', requireAuth, requirePermission('reports:read'), async (c) => {
    const principal = getPrincipal(c);
    const data = await getCpaAccountantPack(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/accounting/cpa-pack.csv', requireAuth, requirePermission('reports:read'), async (c) => {
    const principal = getPrincipal(c);
    const out = await exportCpaAccountantPackCsv(c.env, principal.tenantId);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${out.filename}"`);
    return c.body(out.csv);
  });

  app.post('/v1/erp/accounting/reconcile-statement', requireAuth, requirePermission('reports:read'), async (c) => {
    const body = await parseJsonBody(c, ReconcileStatementCsvSchema);
    const principal = getPrincipal(c);
    const data = await reconcileBankOrMpesaStatementCsv(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/payouts/b2c', requireAuth, requirePermission('staff:manage'), async (c) => {
    const principal = getPrincipal(c);
    const data = await listB2cPayouts(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/payouts/b2c', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, ExecuteB2cPayoutSchema);
    const principal = getPrincipal(c);
    const data = await executeOwnerB2cPayout(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, data.idempotentReplay ? 200 : 201);
  });

  // -------------------------------------------------------------------------
  // Phase 17: Central 7starlabs.com Founder Command Center & Client Ads Desk
  // -------------------------------------------------------------------------
  app.get('/v1/admin/command-summary', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const data = await getUnifiedFounderCommandSummary(c.env);
    return c.json({ ok: true, data });
  });

  app.get('/v1/admin/ads/campaigns', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const data = await listAgencyAdCampaigns(c.env);
    return c.json({ ok: true, data });
  });

  app.post('/v1/admin/ads/campaigns', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const body = await parseJsonBody(c, CreateAgencyAdCampaignSchema);
    const data = await createAgencyAdCampaign(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/admin/ads/campaigns/:id', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const body = await parseJsonBody(c, UpdateAgencyAdCampaignSchema);
    const data = await updateAgencyAdCampaign(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/admin/tenants/:id/run-automations', requireAuth, requirePermission('platform:tenants:manage'), async (c) => {
    const data = await triggerFounderTenantAutomations(c.env, c.req.param('id'));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 18: 4 Revenue & Visibility Superpowers (Extra Revenue Scoreboard,
  // Ad-to-M-Pesa Attribution, Daily Owner Brief, Google 5★ Funnel & Flash Boost)
  // -------------------------------------------------------------------------
  app.get('/v1/erp/growth/scoreboard', requireAuth, requirePermission('reports:read'), async (c) => {
    const principal = getPrincipal(c);
    const data = await getExtraRevenueAndVisibilityScoreboard(c.env, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.put('/v1/erp/growth/settings', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, UpdateVisibilitySettingsSchema);
    const principal = getPrincipal(c);
    const data = await updateTenantVisibilitySettings(c.env, principal, body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/growth/flash-boost', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, LaunchFlashBoostSchema);
    const principal = getPrincipal(c);
    const data = await launchSlowDayFlashBooster(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/growth/owner-brief', requireAuth, requirePermission('reports:read'), async (c) => {
    const principal = getPrincipal(c);
    const data = await dispatchOwnerWhatsAppMoneyBrief(c.env, principal.tenantId, { manualPulse: true });
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/growth/quick-command', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, OwnerQuickCommandSchema);
    const principal = getPrincipal(c);
    const data = await executeOwnerQuickCommand(c.env, principal, body.commandText, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.patch('/v1/erp/growth/reviews/:id', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, ResolvePrivateReviewSchema);
    const principal = getPrincipal(c);
    const data = await resolveOwnerPrivateReview(c.env, principal, c.req.param('id'), body.resolved, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 20 (B1-B4): 4 Practical Odoo Gaps
  //   B1: Delivery Zones, Rider Dispatch & 4-Digit Drop-Off PIN
  //   B2: Promo Codes, Scheduled Happy-Hour / Tier Pricing & Gift Vouchers
  //   B3: Owner Purchase Approval Limits (Maker-Checker) & Fixed Assets
  //   B4: Staff Leave Requests & Employment Contract / Compliance Documents
  // -------------------------------------------------------------------------
  app.get('/v1/erp/delivery/zones', requireAuth, requirePermission('orders:create'), async (c) => {
    const data = await listDeliveryZones(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/delivery/zones', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, UpsertDeliveryZoneSchema);
    const data = await upsertDeliveryZone(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.get('/v1/erp/delivery/dispatches', requireAuth, requirePermission('orders:create'), async (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10) || 50;
    const data = await listDeliveryDispatches(c.env, getPrincipal(c).tenantId, limit);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/delivery/dispatches', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, CreateDeliveryDispatchSchema);
    const principal = getPrincipal(c);
    const data = await createDeliveryDispatch(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/erp/delivery/dispatches/:id/assign', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, AssignDeliveryRiderSchema);
    const data = await assignDeliveryRider(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/delivery/dispatches/:id/complete', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, CompleteDeliveryDispatchSchema);
    const data = await completeDeliveryDispatch(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/pricing/promos', requireAuth, requirePermission('orders:create'), async (c) => {
    const data = await listPromoRules(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/pricing/promos', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, CreatePromoRuleSchema);
    const data = await createPromoRule(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/pricing/quote', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, PricingQuoteSchema);
    const data = await calculateServerPricingQuote(c.env, getPrincipal(c).tenantId, body);
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/pricing/vouchers', requireAuth, requirePermission('orders:create'), async (c) => {
    const data = await listGiftVouchers(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/pricing/vouchers', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, CreateGiftVoucherSchema);
    const data = await createGiftVoucher(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/pricing/vouchers/redeem', requireAuth, requirePermission('orders:create'), async (c) => {
    const body = await parseJsonBody(c, ApplyVoucherToOrderSchema);
    const principal = getPrincipal(c);
    const data = await redeemGiftVoucherOnOrder(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/approvals/policy', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await getApprovalPolicy(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.put('/v1/erp/approvals/policy', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, UpsertApprovalPolicySchema);
    const data = await upsertApprovalPolicy(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/approvals/requests', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await listPurchaseApprovalRequests(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/approvals/requests/:id/decide', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, DecidePurchaseApprovalSchema);
    const data = await decidePurchaseApprovalRequest(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/assets/fixed', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await listFixedAssets(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/assets/fixed', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, CreateFixedAssetSchema);
    const data = await createFixedAsset(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.patch('/v1/erp/assets/fixed/:id', requireAuth, requirePermission('inventory:write'), async (c) => {
    const body = await parseJsonBody(c, UpdateFixedAssetSchema);
    const data = await updateFixedAsset(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/hr/leave', requireAuth, async (c) => {
    const data = await listStaffLeaveRequests(c.env, getPrincipal(c));
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/hr/leave', requireAuth, async (c) => {
    const body = await parseJsonBody(c, CreateStaffLeaveSchema);
    const data = await requestStaffLeave(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/hr/leave/:id/decide', requireAuth, async (c) => {
    const body = await parseJsonBody(c, DecideStaffLeaveSchema);
    const data = await decideStaffLeaveRequest(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/hr/documents', requireAuth, requirePermission('staff:manage'), async (c) => {
    const data = await listStaffDocuments(c.env, getPrincipal(c).tenantId, c.req.query('staffId') || undefined);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/hr/documents', requireAuth, requirePermission('staff:manage'), async (c) => {
    const body = await parseJsonBody(c, CreateStaffDocumentSchema);
    const data = await createStaffDocument(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  // -------------------------------------------------------------------------
  // Phase 21 (C): AI SEO Foundations (Profile, Owner-Approved Drafts, Google Merchant TSV Feed)
  // -------------------------------------------------------------------------
  app.get('/v1/public/feeds/google-merchant/:slugFile', async (c) => {
    const cleanSlug = c.req.param('slugFile').replace(/\.(tsv|txt)$/i, '').trim().toLowerCase();
    const tenant = await resolveTenantBySlugOrHost(c.env, cleanSlug);
    const out = await renderGoogleMerchantTsvFeed(c.env, tenant);
    c.header('Content-Type', 'text/tab-separated-values; charset=utf-8');
    c.header('Content-Disposition', `inline; filename="${out.filename}"`);
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(out.tsv);
  });

  app.get('/v1/erp/seo/profile', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await getTenantSeoProfile(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.put('/v1/erp/seo/profile', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, UpsertTenantSeoProfileSchema);
    const data = await upsertTenantSeoProfile(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/seo/drafts', requireAuth, requirePermission('menu:write'), async (c) => {
    const data = await listAiSeoDrafts(c.env, getPrincipal(c).tenantId, c.req.query('status') || undefined);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/seo/drafts/generate', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, GenerateAiSeoDraftsSchema);
    const data = await draftAiSeoMetadata(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/seo/drafts/:id/decide', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, DecideAiSeoDraftSchema);
    const data = await decideAiSeoDraft(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 22 (D): Product Visuals — 360° Turntable, .glb/.usdz 3D/AR & AI 3D (Beta)
  // -------------------------------------------------------------------------
  app.get('/v1/erp/visuals', requireAuth, requirePermission('orders:create'), async (c) => {
    const data = await listProductVisualAssets(c.env, getPrincipal(c).tenantId, c.req.query('menuItemId') || undefined);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/visuals/turntable-360', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, UpsertTurntable360Schema);
    const data = await upsertTurntable360Asset(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/visuals/model-3d', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, UpsertModel3dSchema);
    const data = await upsertModel3dAsset(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/visuals/ai-3d-beta', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, RequestAi3dBetaJobSchema);
    const principal = getPrincipal(c);
    const data = await requestAi3dBetaAsset(c.env, principal, body, getMeta(c));
    flushTenantOutboxIfWorker(c, principal.tenantId);
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/visuals/:id/decide', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, DecideProductVisualSchema);
    const data = await decideProductVisualAsset(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  // -------------------------------------------------------------------------
  // Phase 23 (E): AI Marketing Pack — Copy, 9:16 Scripts, Tracked Links & Weekly Attribution
  // -------------------------------------------------------------------------
  app.get('/v1/erp/marketing/packs', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await listAiMarketingPacks(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  app.post('/v1/erp/marketing/packs/generate', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, GenerateAiMarketingPackSchema);
    const data = await generateAiMarketingPack(c.env, getPrincipal(c), body, getMeta(c));
    return c.json({ ok: true, data }, 201);
  });

  app.post('/v1/erp/marketing/packs/:id/decide', requireAuth, requirePermission('menu:write'), async (c) => {
    const body = await parseJsonBody(c, DecideAiMarketingPackSchema);
    const data = await decideAiMarketingPack(c.env, getPrincipal(c), c.req.param('id'), body, getMeta(c));
    return c.json({ ok: true, data });
  });

  app.get('/v1/erp/marketing/weekly-summary', requireAuth, requirePermission('reports:read'), async (c) => {
    const data = await getWeeklyMarketingSummary(c.env, getPrincipal(c).tenantId);
    return c.json({ ok: true, data });
  });

  return app;
}
