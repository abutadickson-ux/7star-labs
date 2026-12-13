import { z } from 'zod';

// ---------------------------------------------------------------------------
// 1. Branded Identifiers & Structured Domain Errors
// ---------------------------------------------------------------------------
export type Brand<T, B extends string> = T & { readonly __brand: B };

export type ClientId = Brand<string, 'ClientId'>;
export type TenantId = Brand<string, 'TenantId'>;
export type PrincipalId = Brand<string, 'PrincipalId'>;
export type SubscriptionId = Brand<string, 'SubscriptionId'>;
export type OrderId = Brand<string, 'OrderId'>;

export const asClientId = (id: string): ClientId => id.trim() as ClientId;
export const asTenantId = (id: string): TenantId => id.trim() as TenantId;
export const asPrincipalId = (id: string): PrincipalId => id.trim() as PrincipalId;
export const asSubscriptionId = (id: string): SubscriptionId => id.trim() as SubscriptionId;
export const asOrderId = (id: string): OrderId => id.trim() as OrderId;

export class DomainError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'DomainError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const ApiErrorEnvelopeSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    requestId: z.string().optional(),
  }),
});

// ---------------------------------------------------------------------------
// 2. 7Star Labs Parent Company HQ — Multi-Product Portfolio & Billing
// ---------------------------------------------------------------------------
export const ProductSlugEnum = z.enum([
  'hospitality_os',
  'kadi_loyalty',
  'marketing_os',
  'media_studio',
]);
export type ProductSlug = z.infer<typeof ProductSlugEnum>;

export interface ProductDefinition {
  readonly slug: ProductSlug;
  readonly displayName: string;
  readonly category: 'vertical_saas' | 'loyalty_fintech' | 'ai_growth' | 'creative_ai';
  readonly defaultSetupFeeKes: number;
  readonly monthlyRetainerByTierKes: Readonly<Record<PlanTier, number>>;
}

export const PlanTierEnum = z.enum(['starter', 'growth', 'enterprise']);
export type PlanTier = z.infer<typeof PlanTierEnum>;

export interface PlanQuotaSpec {
  readonly maxAiTurnsPerMin: number;
  readonly maxAiTurnsPerDay: number;
  readonly dailyBroadcastLimit: number;
  readonly maxActiveStaff: number;
}

export const PLAN_TIER_QUOTAS: Readonly<Record<PlanTier, PlanQuotaSpec>> = {
  starter: {
    maxAiTurnsPerMin: 30,
    maxAiTurnsPerDay: 3_000,
    dailyBroadcastLimit: 2,
    maxActiveStaff: 10,
  },
  growth: {
    maxAiTurnsPerMin: 60,
    maxAiTurnsPerDay: 10_000,
    dailyBroadcastLimit: 5,
    maxActiveStaff: 35,
  },
  enterprise: {
    maxAiTurnsPerMin: 180,
    maxAiTurnsPerDay: 50_000,
    dailyBroadcastLimit: 20,
    maxActiveStaff: 200,
  },
} as const;

export const PRODUCT_CATALOG: Readonly<Record<ProductSlug, ProductDefinition>> = {
  hospitality_os: {
    slug: 'hospitality_os',
    displayName: '7Star Hospitality & WhatsApp Concierge OS',
    category: 'vertical_saas',
    defaultSetupFeeKes: 35_000,
    monthlyRetainerByTierKes: { starter: 15_000, growth: 30_000, enterprise: 65_000 },
  },
  kadi_loyalty: {
    slug: 'kadi_loyalty',
    displayName: 'Kadi Digital Wallet & Loyalty OS',
    category: 'loyalty_fintech',
    defaultSetupFeeKes: 15_000,
    monthlyRetainerByTierKes: { starter: 7_500, growth: 15_000, enterprise: 35_000 },
  },
  marketing_os: {
    slug: 'marketing_os',
    displayName: '7Star Autonomous AI Marketing OS',
    category: 'ai_growth',
    defaultSetupFeeKes: 25_000,
    monthlyRetainerByTierKes: { starter: 20_000, growth: 45_000, enterprise: 95_000 },
  },
  media_studio: {
    slug: 'media_studio',
    displayName: '7Star Hookforge & AI Film Studio',
    category: 'creative_ai',
    defaultSetupFeeKes: 20_000,
    monthlyRetainerByTierKes: { starter: 12_000, growth: 25_000, enterprise: 60_000 },
  },
} as const;

// ---------------------------------------------------------------------------
// 3. Strict Platform vs. Client Hostname Isolation (Zero Brand Bleed)
// ---------------------------------------------------------------------------
export const RESERVED_PLATFORM_HOSTNAMES = new Set<string>([
  '7starlabs.com',
  'www.7starlabs.com',
  'hq.7starlabs.com',
  'app.7starlabs.com',
  'kadi.7starlabs.com',
  'marketing.7starlabs.com',
  'studio.7starlabs.com',
  'vip.7starlabs.com',
  'api.7starlabs.com',
  'n8n.7starlabs.com',
  'auth.7starlabs.com',
  'docs.7starlabs.com',
  'status.7starlabs.com',
]);

export const RESERVED_TENANT_SLUGS = new Set<string>([
  '7star',
  '7starlabs',
  '7star_platform',
  'hq',
  'www',
  'app',
  'api',
  'admin',
  'n8n',
  'auth',
  'status',
]);

export function normalizeHostname(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
}

export function isReservedPlatformHostname(hostname: string): boolean {
  return RESERVED_PLATFORM_HOSTNAMES.has(normalizeHostname(hostname));
}

export function buildClientSubdomain(slug: string, baseDomain = '7starlabs.com'): string {
  const cleanLabel = slug
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+|-+$/g, '');
  if (!cleanLabel || RESERVED_TENANT_SLUGS.has(cleanLabel) || RESERVED_TENANT_SLUGS.has(slug.trim().toLowerCase())) {
    throw new DomainError(422, 'RESERVED_TENANT_SLUG', `Tenant slug '${slug}' is reserved for 7Star Labs HQ.`);
  }
  return `${cleanLabel}.${normalizeHostname(baseDomain)}`;
}

export function assertValidClientHostname(rawHostname: string): string {
  const host = normalizeHostname(rawHostname);
  if (!host || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    throw new DomainError(400, 'INVALID_CLIENT_HOSTNAME', `Hostname '${rawHostname}' is not a valid DNS hostname.`);
  }
  if (isReservedPlatformHostname(host)) {
    throw new DomainError(
      422,
      'RESERVED_PLATFORM_HOSTNAME',
      `Hostname '${host}' belongs exclusively to 7Star Labs HQ and cannot be assigned to a client tenant.`
    );
  }
  return host;
}

export function normalizePhoneE164(raw: string, defaultCountryPrefix = '254'): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) {
    throw new DomainError(400, 'INVALID_PHONE', 'Phone number must contain digits.');
  }
  if (digits.startsWith('0') && digits.length === 10) {
    return `${defaultCountryPrefix}${digits.slice(1)}`;
  }
  if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) {
    return `${defaultCountryPrefix}${digits}`;
  }
  if (digits.length < 10 || digits.length > 15) {
    throw new DomainError(400, 'INVALID_PHONE', `Phone number '${raw}' is outside E.164 length bounds.`);
  }
  return digits;
}

// ---------------------------------------------------------------------------
// 4. HQ Company Schemas (Leads, Clients, Subscriptions, Retainers, Provisioning)
// ---------------------------------------------------------------------------
export const CreateLeadDealSchema = z.object({
  companyName: z.string().trim().min(2).max(120),
  contactName: z.string().trim().min(2).max(100),
  contactPhone: z.string().trim().min(9).max(20).transform((v) => normalizePhoneE164(v)),
  contactEmail: z.string().trim().email().max(160).optional(),
  interestedProduct: ProductSlugEnum,
  targetTier: PlanTierEnum.default('growth'),
  estimatedMonthlyValueKes: z.number().int().min(0).max(10_000_000).default(30_000),
  notes: z.string().trim().max(1000).default(''),
});
export type CreateLeadDealInput = z.infer<typeof CreateLeadDealSchema>;

export const ProvisionProductTenantSchema = z.object({
  clientLegalName: z.string().trim().min(2).max(140),
  productSlug: ProductSlugEnum,
  tenantSlug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,38}[a-z0-9]$/, 'Slug must be 3-40 lowercase alphanumeric, hyphen, or underscore chars')
    .refine((s) => !RESERVED_TENANT_SLUGS.has(s), 'Tenant slug is reserved for 7Star Labs HQ'),
  businessDisplayName: z.string().trim().min(2).max(120),
  location: z.string().trim().min(2).max(160),
  customHostname: z.string().trim().optional(),
  planTier: PlanTierEnum.default('growth'),
  ownerUsername: z.string().trim().toLowerCase().min(3).max(40).default('owner'),
  ownerFullName: z.string().trim().min(2).max(100),
  ownerPhone: z.string().trim().min(9).max(20).transform((v) => normalizePhoneE164(v)),
  ownerPassword: z.string().min(12).max(128),
  mpesaShortcode: z.string().trim().regex(/^[0-9]{5,10}$/).optional(),
  whatsappPhoneNumberId: z.string().trim().regex(/^[0-9]{10,24}$/).optional(),
});
export type ProvisionProductTenantInput = z.infer<typeof ProvisionProductTenantSchema>;

export const UpdateTenantQuotaGovernanceSchema = z.object({
  planTier: PlanTierEnum.optional(),
  maxAiTurnsPerMin: z.number().int().min(5).max(2_000).optional(),
  maxAiTurnsPerDay: z.number().int().min(100).max(500_000).optional(),
  dailyBroadcastLimit: z.number().int().min(0).max(100).optional(),
  isThrottled: z.boolean().optional(),
  throttleReason: z.string().trim().max(240).optional(),
});
export type UpdateTenantQuotaGovernanceInput = z.infer<typeof UpdateTenantQuotaGovernanceSchema>;

export const UpdateTenantStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'archived']),
  reason: z.string().trim().max(240).default(''),
});
export type UpdateTenantStatusInput = z.infer<typeof UpdateTenantStatusSchema>;

export const VaultSecretKindEnum = z.enum([
  'meta_whatsapp_token',
  'meta_app_secret',
  'daraja_consumer_key',
  'daraja_consumer_secret',
  'daraja_passkey',
  'stripe_secret_key',
  'stripe_webhook_secret',
  'paypal_client_id',
  'paypal_client_secret',
  'paypal_webhook_id',
  'google_wallet_service_account_json',
  'gemini_api_key',
]);
export type VaultSecretKindContract = z.infer<typeof VaultSecretKindEnum>;

export const SealTenantCredentialSchema = z.object({
  productSlug: ProductSlugEnum,
  secretKind: VaultSecretKindEnum,
  plaintextSecret: z.string().trim().min(8).max(2_048),
});
export type SealTenantCredentialInput = z.infer<typeof SealTenantCredentialSchema>;

export const IssueHqInvoiceSchema = z.object({
  clientId: z.string().trim().min(4).max(64),
  subscriptionId: z.string().trim().min(4).max(64).optional(),
  invoiceKind: z.enum(['setup_pilot', 'monthly_retainer', 'addon']),
  totalAmountKes: z.number().int().min(100).max(50_000_000),
  dueInDays: z.number().int().min(0).max(90).default(7),
});
export type IssueHqInvoiceInput = z.infer<typeof IssueHqInvoiceSchema>;

export const SettleHqInvoiceSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(96),
  paymentMethod: z.enum([
    'mpesa_stk',
    'mpesa_c2b',
    'stripe_card',
    'paypal_order',
    'visa_card_pdq',
    'card',
    'bank_transfer',
  ]),
  paidAmountKes: z.number().int().positive(),
  currency: z.enum(['KES', 'USD', 'EUR', 'GBP']).default('KES'),
  paidMinorUnits: z.number().int().positive().optional(),
  cardBrand: z.string().trim().min(2).max(32).optional(),
  cardLast4: z.string().trim().regex(/^\d{4}$/).optional(),
  providerReceipt: z.string().trim().min(4).max(64),
  providerResultCode: z.literal(0),
});
export type SettleHqInvoiceInput = z.infer<typeof SettleHqInvoiceSchema>;

export const InitiateHqInvoiceCheckoutSchema = z.object({
  paymentMethod: z.enum(['mpesa_stk', 'stripe_card', 'paypal_order']),
  currency: z.enum(['KES', 'USD', 'EUR', 'GBP']).default('KES'),
  customerPhone: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? normalizePhoneE164(v) : undefined)),
  customerEmail: z.string().trim().email().max(160).optional(),
  successReturnUrl: z.string().trim().url().max(400).optional(),
  cancelReturnUrl: z.string().trim().url().max(400).optional(),
  stripeMode: z.enum(['checkout_session', 'payment_intent']).default('checkout_session'),
});
export type InitiateHqInvoiceCheckoutInput = z.infer<typeof InitiateHqInvoiceCheckoutSchema>;

// ---------------------------------------------------------------------------
// 4B. Day 2 Authentication, TOTP 2FA & Self-Service Password Recovery Schemas
// ---------------------------------------------------------------------------
export const LoginRequestSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(160).optional(),
    tenantSlug: z.string().trim().toLowerCase().min(2).max(40).optional(),
    username: z.string().trim().toLowerCase().min(2).max(40).optional(),
    password: z.string().min(1).max(128),
    deviceLabel: z.string().trim().max(100).default('Web Console'),
  })
  .refine((d) => Boolean(d.email) || Boolean(d.tenantSlug && d.username), {
    message: 'Provide either email (for HQ login) or tenantSlug + username (for product tenant login).',
  });
export type LoginRequestInput = z.infer<typeof LoginRequestSchema>;

export const VerifyMfaLoginSchema = z.object({
  mfaChallengeToken: z.string().trim().min(20).max(2_048),
  code: z.string().trim().min(6).max(16),
  deviceLabel: z.string().trim().max(100).default('Web Console'),
});
export type VerifyMfaLoginInput = z.infer<typeof VerifyMfaLoginSchema>;

export const RefreshTokenRequestSchema = z.object({
  refreshToken: z.string().trim().min(32).max(256),
});
export type RefreshTokenRequestInput = z.infer<typeof RefreshTokenRequestSchema>;

export const ActivateTotpRequestSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit authenticator code.'),
});

export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(10).max(128),
});
export type ChangePasswordRequestInput = z.infer<typeof ChangePasswordRequestSchema>;

export const PasswordResetRequestSchema = z.object({
  identifier: z.string().trim().min(3).max(160),
});
export type PasswordResetRequestInput = z.infer<typeof PasswordResetRequestSchema>;

export const PasswordResetConfirmSchema = z.object({
  identifier: z.string().trim().min(3).max(160),
  otpCode: z.string().trim().regex(/^\d{6}$/, 'OTP must be a 6-digit code.'),
  newPassword: z.string().min(10).max(128),
});
export type PasswordResetConfirmInput = z.infer<typeof PasswordResetConfirmSchema>;

// ---------------------------------------------------------------------------
// 5. Hospitality OS (Product #1) RBAC, Pay-First Orders, KDS & WhatsApp AI
// ---------------------------------------------------------------------------
export const StaffRoleEnum = z.enum([
  'founder_super_admin',
  'company_ops',
  'venue_owner',
  'manager',
  'cashier',
  'bartender',
  'kitchen',
  'dj',
  'host',
]);
export type StaffRole = z.infer<typeof StaffRoleEnum>;

export const StationEnum = z.enum(['kitchen', 'bar', 'dj']);
export type StationType = z.infer<typeof StationEnum>;

export const PaymentCurrencyEnum = z.enum(['KES', 'USD', 'EUR', 'GBP']);
export type PaymentCurrency = z.infer<typeof PaymentCurrencyEnum>;

export const PaymentProviderEnum = z.enum(['daraja', 'stripe', 'paypal', 'manual_pos']);
export type PaymentProvider = z.infer<typeof PaymentProviderEnum>;

export const PaymentMethodEnum = z.enum([
  'mpesa_stk',
  'mpesa_c2b',
  'stripe_card',
  'paypal_order',
  'visa_card_pdq',
  'card_pdq',
  'cash',
]);
export type PaymentMethod = z.infer<typeof PaymentMethodEnum>;

export const VenueStaffRoleEnum = z.enum([
  'venue_owner',
  'manager',
  'cashier',
  'bartender',
  'kitchen',
  'dj',
  'host',
]);
export type VenueStaffRole = z.infer<typeof VenueStaffRoleEnum>;

export const CreateVenueStaffSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{1,38}[a-z0-9]$/, 'Username must be 3-40 lowercase alphanumeric characters.'),
  fullName: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(9).max(20).transform((v) => normalizePhoneE164(v)),
  password: z.string().min(10).max(128),
  role: VenueStaffRoleEnum,
  stationScope: StationEnum.nullable().optional(),
});
export type CreateVenueStaffInput = z.infer<typeof CreateVenueStaffSchema>;

export const UpsertCatalogItemSchema = z.object({
  sku: z.string().trim().toUpperCase().min(2).max(40),
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(60),
  station: StationEnum,
  priceKes: z.number().int().min(1).max(5_000_000),
  stockQty: z.number().int().min(0).max(100_000).nullable().optional(),
  available: z.boolean().default(true),
});
export type UpsertCatalogItemInput = z.infer<typeof UpsertCatalogItemSchema>;

export const UpdateCatalogInventorySchema = z.object({
  available: z.boolean().optional(),
  stockQty: z.number().int().min(0).max(100_000).nullable().optional(),
});
export type UpdateCatalogInventoryInput = z.infer<typeof UpdateCatalogInventorySchema>;

export const InitiateOrderCheckoutSchema = z.object({
  paymentMethod: z.enum(['mpesa_stk', 'stripe_card', 'paypal_order']),
  currency: PaymentCurrencyEnum.default('KES'),
  customerPhone: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? normalizePhoneE164(v) : undefined)),
  customerEmail: z.string().trim().email().max(160).optional(),
  successReturnUrl: z.string().trim().url().max(400).optional(),
  cancelReturnUrl: z.string().trim().url().max(400).optional(),
  stripeMode: z.enum(['checkout_session', 'payment_intent']).default('checkout_session'),
});
export type InitiateOrderCheckoutInput = z.infer<typeof InitiateOrderCheckoutSchema>;

export const CounterPosSettleOrderSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(96),
  paymentMethod: z.enum(['visa_card_pdq', 'cash', 'mpesa_c2b']),
  paidAmountKes: z.number().int().positive(),
  providerReceipt: z.string().trim().min(4).max(64),
  cardBrand: z.enum(['visa', 'mastercard', 'amex', 'other']).optional(),
  cardLast4: z.string().trim().regex(/^\d{4}$/).optional(),
});
export type CounterPosSettleOrderInput = z.infer<typeof CounterPosSettleOrderSchema>;

export const AdvanceStationTicketSchema = z.object({
  nextStatus: z.enum(['preparing', 'ready', 'dispatched']),
  managerOverrideFifo: z.boolean().default(false),
});
export type AdvanceStationTicketInput = z.infer<typeof AdvanceStationTicketSchema>;

export const CreateReservationSchema = z.object({
  zoneId: z.string().trim().min(4).max(64),
  guestName: z.string().trim().min(2).max(100),
  guestPhone: z.string().trim().min(9).max(20).transform((v) => normalizePhoneE164(v)),
  partySize: z.number().int().min(1).max(50),
  reservationDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.'),
  timeSlot: z.string().trim().regex(/^\d{2}:\d{2}$/, 'Use HH:MM 24h time format.'),
});
export type CreateReservationInput = z.infer<typeof CreateReservationSchema>;

export const CreateOrderLineSchema = z.object({
  catalogItemId: z.string().trim().min(3).max(64),
  quantity: z.number().int().min(1).max(50),
  notes: z.string().trim().max(160).optional(),
});

export const CreatePayFirstOrderSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(96),
  tableLabel: z.string().trim().min(1).max(32),
  guestName: z.string().trim().min(1).max(100).default('Walk-In Guest'),
  guestPhone: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? normalizePhoneE164(v) : undefined)),
  items: z.array(CreateOrderLineSchema).min(1).max(40),
});
export type CreatePayFirstOrderInput = z.infer<typeof CreatePayFirstOrderSchema>;

export const VerifyPaymentSettlementSchema = z
  .object({
    orderId: z.string().trim().min(4).max(64),
    expectedAmountKes: z.number().int().positive(),
    paidAmountKes: z.number().int().positive(),
    paymentMethod: PaymentMethodEnum,
    providerReceipt: z.string().trim().min(4).max(64),
    providerCheckoutId: z.string().trim().min(4).max(96).optional(),
    providerResultCode: z.literal(0),
  })
  .refine((d) => d.paidAmountKes >= d.expectedAmountKes, {
    message: 'PAY_FIRST_VIOLATION: Paid amount is less than expected order total; order cannot be settled or routed to KDS.',
    path: ['paidAmountKes'],
  });
export type VerifyPaymentSettlementInput = z.infer<typeof VerifyPaymentSettlementSchema>;

export const AiConciergeToolNameEnum = z.enum([
  'browse_menu',
  'create_pay_first_stk_order',
  'check_order_payment_status',
  'reserve_vip_booth',
  'lookup_guest_vip_tier',
  'escalate_to_human_manager',
]);
export type AiConciergeToolName = z.infer<typeof AiConciergeToolNameEnum>;

// ---------------------------------------------------------------------------
// 5B. Day 4 Zero-Trust WhatsApp Webhook, Human Takeover Inbox & VIP Broadcasts
// ---------------------------------------------------------------------------
export const HumanTakeoverToggleSchema = z.object({
  pausedMinutes: z.number().int().min(0).max(1_440).default(120),
  reason: z.string().trim().max(240).default('Manager takeover'),
});
export type HumanTakeoverToggleInput = z.infer<typeof HumanTakeoverToggleSchema>;

export const SendHumanInboxReplySchema = z
  .object({
    text: z.string().trim().min(1).max(1_500).optional(),
    templateName: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{2,64}$/)
      .optional(),
    languageCode: z.string().trim().min(2).max(10).default('en'),
    templateBodyParams: z.array(z.string().trim().max(160)).max(10).default([]),
    pauseAiMinutes: z.number().int().min(0).max(1_440).default(60),
  })
  .refine((d) => Boolean(d.text) || Boolean(d.templateName), {
    message: 'Provide either text (within 24h customer window) or an approved templateName.',
  });
export type SendHumanInboxReplyInput = z.infer<typeof SendHumanInboxReplySchema>;

export const VipBroadcastSegmentEnum = z.enum([
  'all_opted_in',
  'gold_plus_vip',
  'birthday_month',
  'winback_21d',
]);
export type VipBroadcastSegment = z.infer<typeof VipBroadcastSegmentEnum>;

export const CreateVipBroadcastCampaignSchema = z.object({
  name: z.string().trim().min(3).max(120),
  templateId: z.string().trim().min(4).max(64),
  segment: VipBroadcastSegmentEnum,
  birthdayMonthMm: z
    .string()
    .trim()
    .regex(/^(0[1-9]|1[0-2])$/)
    .optional(),
  dryRun: z.boolean().default(false),
});
export type CreateVipBroadcastCampaignInput = z.infer<typeof CreateVipBroadcastCampaignSchema>;

// ---------------------------------------------------------------------------
// 5C. Day 6 Ops Telemetry Heartbeats, Off-Host Encrypted DR & VAPID Push Schemas
// ---------------------------------------------------------------------------
export const ALLOWED_WEB_PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
] as const;

export const ClusterHeartbeatIngestSchema = z.object({
  nodeId: z.string().trim().min(2).max(80),
  environment: z.enum(['development', 'staging', 'production']).default('production'),
  postgresOk: z.boolean(),
  pgbouncerOk: z.boolean(),
  coreApiOk: z.boolean(),
  diskUsedPct: z.number().int().min(0).max(100),
  memUsedPct: z.number().int().min(0).max(100),
  activeDbConnections: z.number().int().min(0).max(10_000).default(0),
  edgeBufferedWebhooks: z.number().int().min(0).max(1_000_000).default(0),
  notes: z.string().trim().max(400).default(''),
});
export type ClusterHeartbeatIngestInput = z.infer<typeof ClusterHeartbeatIngestSchema>;

export const DrBackupRunReportSchema = z.object({
  stamp: z.string().trim().regex(/^[0-9]{8}-[0-9]{6}Z$/, 'Use YYYYMMDD-HHMMSSZ UTC stamp.'),
  primaryDbBytes: z.number().int().min(0),
  primaryDbSha256: z.string().trim().regex(/^[0-9a-f]{64}$/i),
  cipher: z.string().trim().min(8).max(64).default('aes-256-gcm-hkdf-sha256'),
  offhostProvider: z.string().trim().min(3).max(64).default('cloudflare_dr_kv'),
  offhostOk: z.boolean(),
  restoreVerified: z.boolean(),
  restoredTablesCount: z.number().int().min(0).default(0),
  restoredRowsCount: z.number().int().min(0).default(0),
  notes: z.string().trim().max(400).default(''),
});
export type DrBackupRunReportInput = z.infer<typeof DrBackupRunReportSchema>;

export const RegisterVapidSubscriptionSchema = z.object({
  endpointUrl: z
    .string()
    .trim()
    .url()
    .max(600)
    .refine((raw) => {
      try {
        const u = new URL(raw);
        if (u.protocol !== 'https:') return false;
        const host = u.hostname.toLowerCase();
        // Anti-SSRF whitelist: only official browser push vendor domains accepted!
        return ALLOWED_WEB_PUSH_HOST_SUFFIXES.some(
          (suffix) => host === suffix || host.endsWith(`.${suffix}`)
        );
      } catch {
        return false;
      }
    }, 'Web Push endpoint must be an HTTPS URL on an approved browser push vendor domain (FCM, Mozilla, Apple, WNS).'),
  p256dhBase64Url: z.string().trim().regex(/^[A-Za-z0-9_-]{40,160}$/),
  authBase64Url: z.string().trim().regex(/^[A-Za-z0-9_-]{16,64}$/),
  userAgentLabel: z.string().trim().max(100).default('Staff PWA'),
});
export type RegisterVapidSubscriptionInput = z.infer<typeof RegisterVapidSubscriptionSchema>;

// ---------------------------------------------------------------------------
// 5D. Day 7 Idempotent Split-Brain Cutover & Shilling-Exact Reconciliation Schemas
// ---------------------------------------------------------------------------
export const LegacyImportedVenueTenantSchema = z.object({
  legacyTenantKey: z.string().trim().min(3).max(64),
  clientLegalName: z.string().trim().min(2).max(140),
  tenantSlug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,38}[a-z0-9]$/)
    .refine((s) => !RESERVED_TENANT_SLUGS.has(s), 'Tenant slug is reserved for 7Star Labs HQ'),
  businessDisplayName: z.string().trim().min(2).max(120),
  location: z.string().trim().min(2).max(160),
  customHostname: z.string().trim().optional(),
  planTier: PlanTierEnum.default('growth'),
  ownerUsername: z.string().trim().toLowerCase().min(3).max(40).default('owner'),
  ownerFullName: z.string().trim().min(2).max(100),
  ownerPhone: z.string().trim().min(9).max(20).transform((v) => normalizePhoneE164(v)),
  ownerPassword: z.string().min(12).max(128),
  mpesaShortcode: z.string().trim().max(16).default(''),
  whatsappPhoneNumberId: z.string().trim().regex(/^[0-9]{8,24}$/).optional(),
  hqSettledRetainers: z
    .array(
      z.object({
        legacyInvoiceKey: z.string().trim().min(3).max(64),
        invoiceKind: z.enum(['setup_pilot', 'monthly_retainer', 'addon']),
        amountKes: z.number().int().positive(),
        paymentMethod: z.enum([
          'mpesa_stk',
          'mpesa_c2b',
          'stripe_card',
          'paypal_order',
          'visa_card_pdq',
          'bank_transfer',
        ]),
        providerReceipt: z.string().trim().min(4).max(64),
      })
    )
    .max(500)
    .default([]),
  catalogItems: z
    .array(
      z.object({
        sku: z.string().trim().toUpperCase().min(2).max(40),
        name: z.string().trim().min(2).max(120),
        category: z.string().trim().min(2).max(60),
        station: StationEnum,
        priceKes: z.number().int().positive(),
        stockQty: z.number().int().min(0).nullable().default(null),
        available: z.boolean().default(true),
      })
    )
    .max(1_000)
    .default([]),
  guests: z
    .array(
      z.object({
        phone: z.string().trim().min(9).max(20).transform((v) => normalizePhoneE164(v)),
        fullName: z.string().trim().min(1).max(100),
        vipTier: z.enum(['silver', 'gold', 'platinum', 'diamond']).default('silver'),
        loyaltyPoints: z.number().int().min(0).default(0),
        lifetimeSpendKes: z.number().int().min(0).default(0),
        visitCount: z.number().int().min(0).default(0),
        marketingOptOut: z.boolean().default(false),
      })
    )
    .max(20_000)
    .default([]),
  settledOrders: z
    .array(
      z.object({
        legacyOrderKey: z.string().trim().min(3).max(64),
        orderRef: z.string().trim().min(3).max(32),
        tableLabel: z.string().trim().min(1).max(32),
        guestName: z.string().trim().min(1).max(100),
        guestPhone: z
          .string()
          .trim()
          .optional()
          .transform((v) => (v ? normalizePhoneE164(v) : undefined)),
        totalKes: z.number().int().positive(),
        paymentMethod: PaymentMethodEnum,
        currency: PaymentCurrencyEnum.default('KES'),
        paidMinorUnits: z.number().int().positive().optional(),
        providerReceipt: z.string().trim().min(4).max(64),
        items: z
          .array(
            z.object({
              sku: z.string().trim().toUpperCase().min(2).max(40),
              quantity: z.number().int().positive(),
              unitPriceKes: z.number().int().positive(),
            })
          )
          .min(1)
          .max(40),
      })
    )
    .max(20_000)
    .default([]),
});

export const LegacySplitBrainImportBundleSchema = z.object({
  migrationKey: z.string().trim().regex(/^[a-zA-Z0-9._-]{6,80}$/),
  sourceLabel: z.string().trim().min(3).max(120).default('legacy-d1-and-lounge-os-stage3'),
  dryRun: z.boolean().default(true),
  declaredHqLedgerTotalKes: z.number().int().min(0),
  declaredVenueLedgerTotalKes: z.number().int().min(0),
  venues: z.array(LegacyImportedVenueTenantSchema).min(1).max(200),
});
export type LegacySplitBrainImportBundleInput = z.infer<typeof LegacySplitBrainImportBundleSchema>;

// ---------------------------------------------------------------------------
// 6. Official Google Gemini API Skill Standards (gemini-api-dev)
//    Strictly enforces @google/genai >= 3.5.0 Interactions & Decisions APIs
//    and forbids deprecated gemini-1.5 / gemini-2.0 / gemini-2.5 models.
// ---------------------------------------------------------------------------
export const ApprovedGeminiModelEnum = z.enum([
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-decision-1',
  'gemini-3.5-transcribe',
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-nano-banana-2.1',
  'gemini-3-pro-image',
  'gemini-omni-1.2-flash',
  'lyria-3.5',
  'gemini-embedding-2',
]);
export type ApprovedGeminiModel = z.infer<typeof ApprovedGeminiModelEnum>;

export const GEMINI_PRODUCT_MODEL_ROUTING = {
  hospitality_os: {
    conciergeChatAndTools: 'gemini-4-hydrogen',
    guardrailAndIntentDecision: 'gemini-decision-1',
    voiceNoteTranscription: 'gemini-3.5-transcribe',
    vipVoiceReplyTts: 'gemini-3.8-flash-lite-tts',
  },
  kadi_loyalty: {
    rewardTriggerClassifier: 'gemini-3.5-flash-lite',
  },
  marketing_os: {
    strategyAndCopy: 'gemini-4-argon',
    campaignVisuals: 'gemini-nano-banana-2.1',
  },
  media_studio: {
    videoGeneration: 'gemini-omni-1.2-flash',
    heroVisuals: 'gemini-3-pro-image',
    voiceoverTts: 'gemini-3.8-flash-tts',
    musicScore: 'lyria-3.5',
  },
} as const;

export function assertApprovedGeminiModel(modelId: string): ApprovedGeminiModel {
  if (/^gemini-(1\.0|1\.5|2\.0|2\.5)/i.test(modelId.trim())) {
    throw new DomainError(
      422,
      'DEPRECATED_GEMINI_MODEL_FORBIDDEN',
      `Model '${modelId}' is deprecated per Google gemini-api-dev standards. Use 'gemini-4-hydrogen' or an approved current Gemini 3.5+/4 model.`
    );
  }
  const parsed = ApprovedGeminiModelEnum.safeParse(modelId.trim());
  if (!parsed.success) {
    throw new DomainError(422, 'UNAPPROVED_GEMINI_MODEL', `Model '${modelId}' is not in the approved 7Star Gemini catalog.`);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// 7. Phase 4 Film Studio Control Plane Contracts (PostgreSQL + R2 + SKIP LOCKED)
// ---------------------------------------------------------------------------
export const CreateStudioFilmProjectSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{2,60}$/, 'Slug must be 3–61 lowercase alphanumeric, hyphen, or underscore characters.'),
  title: z.string().trim().min(3).max(120),
  genre: z.string().trim().min(2).max(80).default('Sci-Fi / Survival Feature'),
  visualStyle: z.enum(['Realistic Cinematic', '3D Cartoon Animation']).default('Realistic Cinematic'),
  logline: z.string().trim().max(600).default(''),
  targetSequences: z.number().int().min(1).max(100).default(21),
  resolution: z.enum(['1080p', '4k']).default('1080p'),
  maxInFlightPostCanary: z.number().int().min(1).max(5).default(3),
});
export type CreateStudioFilmProjectInput = z.infer<typeof CreateStudioFilmProjectSchema>;

export const SeedStudioFilmShotsSchema = z.object({
  shots: z
    .array(
      z.object({
        shotNo: z.number().int().min(1).max(2000),
        seqNo: z.number().int().min(1).max(100).default(1),
        seqTitle: z.string().trim().max(120).default(''),
        videoPrompt: z.string().trim().min(10).max(2000),
      })
    )
    .min(1)
    .max(500),
});
export type SeedStudioFilmShotsInput = z.infer<typeof SeedStudioFilmShotsSchema>;

export const UpdateStudioShotPromptSchema = z.object({
  videoPrompt: z.string().trim().min(10).max(2000),
  requeue: z.boolean().default(true),
});
export type UpdateStudioShotPromptInput = z.infer<typeof UpdateStudioShotPromptSchema>;

export const LeaseNextStudioShotSchema = z.object({
  workerId: z.string().trim().min(2).max(80).default('n8n-wf3-worker'),
  staleLeaseMinutes: z.number().int().min(1).max(120).default(15),
});
export type LeaseNextStudioShotInput = z.infer<typeof LeaseNextStudioShotSchema>;

export const CompleteStudioShotSchema = z.object({
  outcome: z.enum(['done', 'failed', 'qc_retry']),
  operationName: z.string().trim().max(300).optional(),
  r2ObjectKey: z.string().trim().max(400).optional(),
  driveFileId: z.string().trim().max(200).optional(),
  qcVerdict: z.string().trim().max(240).optional(),
  errorNote: z.string().trim().max(800).optional(),
});
export type CompleteStudioShotInput = z.infer<typeof CompleteStudioShotSchema>;

