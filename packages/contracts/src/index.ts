import { z } from 'zod';

// Branded primitive types to prevent cross-tenant or ID mix-ups at compile time
export type TenantId = string & { readonly __brand: 'TenantId' };
export type StaffId = string & { readonly __brand: 'StaffId' };
export type OrderId = string & { readonly __brand: 'OrderId' };

export const asTenantId = (id: string): TenantId => id as TenantId;
export const asStaffId = (id: string): StaffId => id as StaffId;
export const asOrderId = (id: string): OrderId => id as OrderId;

// ---------------------------------------------------------------------------
// RBAC Roles & Granular Permissions
// ---------------------------------------------------------------------------
export const STAFF_ROLES = [
  'super_admin',
  'venue_owner',
  'manager',
  'cashier',
  'kitchen',
  'bar',
  'dj',
  'bouncer',
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

export const PERMISSIONS = [
  'platform:tenants:manage',
  'tenant:dashboard:read',
  'tenant:settings:write',
  'staff:manage',
  'menu:read',
  'menu:write',
  'orders:read',
  'orders:create',
  'payments:settle',
  'payments:refund_flag',
  'ledger:read',
  'stations:read',
  'stations:dispatch',
  'guests:read',
  'guests:write',
  'door:verify',
  'door:passes:issue',
  'door:audit:read',
  'wallet:push',
  'outbox:read',
  'outbox:process',
  'integrations:manage',
  'audit:read',
  'reports:read',
  'reports:close',
  'inventory:write',
  'stock:blind_count',
  'reservations:read',
  'reservations:write',
  'inbox:read',
  'inbox:write',
  'broadcasts:read',
  'broadcasts:send',
  'ingress:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Readonly<Record<StaffRole, readonly Permission[]>> = {
  super_admin: PERMISSIONS,
  venue_owner: [
    'tenant:dashboard:read',
    'tenant:settings:write',
    'staff:manage',
    'menu:read',
    'menu:write',
    'orders:read',
    'orders:create',
    'payments:settle',
    'payments:refund_flag',
    'ledger:read',
    'stations:read',
    'stations:dispatch',
    'guests:read',
    'guests:write',
    'door:verify',
    'door:passes:issue',
    'door:audit:read',
    'wallet:push',
    'outbox:read',
    'outbox:process',
    'integrations:manage',
    'audit:read',
    'reports:read',
    'reports:close',
    'inventory:write',
    'stock:blind_count',
    'reservations:read',
    'reservations:write',
    'inbox:read',
    'inbox:write',
    'broadcasts:read',
    'broadcasts:send',
    'ingress:manage',
  ],
  manager: [
    'tenant:dashboard:read',
    'menu:read',
    'menu:write',
    'orders:read',
    'orders:create',
    'payments:settle',
    'payments:refund_flag',
    'ledger:read',
    'stations:read',
    'stations:dispatch',
    'guests:read',
    'guests:write',
    'door:verify',
    'door:passes:issue',
    'door:audit:read',
    'wallet:push',
    'outbox:read',
    'outbox:process',
    'reports:read',
    'reports:close',
    'inventory:write',
    'stock:blind_count',
    'reservations:read',
    'reservations:write',
    'inbox:read',
    'inbox:write',
    'broadcasts:read',
    'broadcasts:send',
    'ingress:manage',
  ],
  cashier: [
    'tenant:dashboard:read',
    'menu:read',
    'orders:read',
    'orders:create',
    'payments:settle',
    'ledger:read',
    'guests:read',
    'reports:read',
    'reports:close',
    'stock:blind_count',
    'reservations:read',
    'inbox:read',
    'inbox:write',
  ],
  kitchen: ['stations:read', 'stations:dispatch', 'menu:read', 'stock:blind_count'],
  bar: ['stations:read', 'stations:dispatch', 'menu:read', 'stock:blind_count', 'orders:read', 'orders:create'],
  dj: ['stations:read', 'stations:dispatch', 'menu:read'],
  bouncer: ['door:verify', 'door:audit:read', 'guests:read', 'reservations:read'],
};

export function hasPermission(role: StaffRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

// ---------------------------------------------------------------------------
// Phone Normalization (Kenya E.164 default + general E.164 support)
// ---------------------------------------------------------------------------
export function normalizePhoneE164(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  return digits;
}

// Meta Cloud API v26+ Business-Scoped User ID (BSUID) support for WhatsApp Usernames / phone-privacy guests
export const WHATSAPP_BSUID_RE = /^[A-Z]{2}\.[A-Za-z0-9._-]{6,120}$/;

export function isWhatsAppBsuid(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 9 || trimmed.length > 128) return false;
  if (trimmed.indexOf('.') !== 2) return false;
  const normalized = `${trimmed.slice(0, 2).toUpperCase()}${trimmed.slice(2)}`;
  return WHATSAPP_BSUID_RE.test(normalized);
}

export function normalizeWhatsAppSenderId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isWhatsAppBsuid(trimmed)) {
    return `${trimmed.slice(0, 2).toUpperCase()}${trimmed.slice(2)}`;
  }
  return normalizePhoneE164(trimmed);
}

export function isValidWhatsAppSenderId(raw: string): boolean {
  const id = normalizeWhatsAppSenderId(raw);
  if (!id) return false;
  if (isWhatsAppBsuid(id)) return true;
  return /^\d{9,15}$/.test(id);
}

export const StationEnum = z.enum(['kitchen', 'bar', 'dj']);
export type StationType = z.infer<typeof StationEnum>;

export const IndustryModeEnum = z.enum(['hospitality', 'retail_pharmacy', 'salon_clinic', 'fleet_property']);
export type IndustryMode = z.infer<typeof IndustryModeEnum>;

export const PaymentMethodEnum = z.enum(['mpesa_stk', 'cash', 'card_pdq', 'manual_till']);
export type PaymentMethod = z.infer<typeof PaymentMethodEnum>;

export const VipTierEnum = z.enum(['bronze', 'silver', 'gold', 'diamond']);
export type VipTier = z.infer<typeof VipTierEnum>;

// ---------------------------------------------------------------------------
// Auth & Staff Contracts
// ---------------------------------------------------------------------------
export const LoginRequestSchema = z.object({
  tenantSlug: z.string().trim().min(2).max(96).regex(/^[a-z0-9.:/_ -]+$/i),
  username: z.string().trim().min(2).max(80),
  password: z.string().min(4).max(128),
  deviceLabel: z.string().trim().max(80).optional(),
});

export const RefreshRequestSchema = z.object({
  refreshToken: z.string().min(24).max(256),
});

export const CreateStaffSchema = z.object({
  username: z.string().trim().min(2).max(64).regex(/^[a-z0-9._-]+$/i),
  fullName: z.string().trim().min(2).max(100),
  role: z.enum(['venue_owner', 'manager', 'cashier', 'kitchen', 'bar', 'dj', 'bouncer']),
  password: z.string().min(8).max(128),
  stationScope: StationEnum.optional(),
  recoveryPhone: z.string().trim().max(32).optional(),
  recoveryEmail: z.string().trim().email().max(120).optional().or(z.literal('')),
});

export const UpdateStaffSchema = z.object({
  active: z.boolean().optional(),
  unlock: z.boolean().optional(),
  role: z.enum(['venue_owner', 'manager', 'cashier', 'kitchen', 'bar', 'dj', 'bouncer']).optional(),
  newPassword: z.string().min(8).max(128).optional(),
  recoveryPhone: z.string().trim().max(32).optional(),
  recoveryEmail: z.string().trim().email().max(120).optional().or(z.literal('')),
});

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(4).max(128),
  newPassword: z.string().min(10).max(128),
});

export const UpdateRecoveryContactSchema = z.object({
  currentPassword: z.string().min(4).max(128),
  recoveryPhone: z.string().trim().max(32).optional(),
  recoveryEmail: z.string().trim().email().max(120).optional().or(z.literal('')),
});

export const RequestPasswordResetSchema = z.object({
  tenantSlug: z.string().trim().min(2).max(96).regex(/^[a-z0-9.:/_ -]+$/i),
  identifier: z.string().trim().min(2).max(120),
});

export const ConfirmPasswordResetSchema = z.object({
  tenantSlug: z.string().trim().min(2).max(96).regex(/^[a-z0-9.:/_ -]+$/i),
  identifier: z.string().trim().min(2).max(120),
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit password reset code.'),
  newPassword: z.string().min(10).max(128),
});

export const VerifyLogin2faSchema = z.object({
  mfaChallengeToken: z.string().min(20).max(1024),
  code: z.string().trim().min(6).max(20),
});

export const Enable2faSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your Authenticator app.'),
});

export const Disable2faSchema = z.object({
  currentPassword: z.string().min(4).max(128),
  code: z.string().trim().min(6).max(20),
});

export const ManualBlockPhoneSchema = z.object({
  phone: z.string().trim().min(9).max(128),
  reason: z.string().trim().max(220).optional(),
});

export const UnblockPhoneSchema = z.object({
  note: z.string().trim().max(220).default('Verified legitimate customer and unblocked by admin'),
});

// ---------------------------------------------------------------------------
// Multi-Tenant Provisioning Contracts
// ---------------------------------------------------------------------------
export const CreateTenantSchema = z.object({
  slug: z.string().trim().toLowerCase().min(2).max(48).regex(/^[a-z0-9_-]+$/),
  businessName: z.string().trim().min(2).max(120),
  location: z.string().trim().min(2).max(160),
  motto: z.string().trim().max(160).default('RELAX. EAT. DRINK. REPEAT'),
  brandAccent: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#DC2626'),
  latitude: z.number().min(-90).max(90).default(-1.2921),
  longitude: z.number().min(-180).max(180).default(36.8219),
  geofenceRadiusM: z.number().int().min(30).max(500).default(120),
  timezone: z.string().trim().min(3).max(64).default('Africa/Nairobi'),
  currency: z.string().trim().length(3).default('KES'),
  countryCode: z.string().trim().toUpperCase().length(2).optional(),
  walletClassId: z.string().trim().max(128).default(''),
  ownerUsername: z.string().trim().min(2).max(64).default('owner'),
  ownerFullName: z.string().trim().min(2).max(100).default('Venue Owner'),
  ownerPassword: z.string().min(8).max(128),
  cloneFromSlug: z.string().trim().toLowerCase().max(48).optional(),
  customHostname: z.string().trim().toLowerCase().max(128).optional(),
  mpesaShortcode: z.string().trim().max(24).optional(),
  whatsappPhoneNumberId: z.string().trim().max(64).optional(),
  ownerPhone: z.string().trim().max(24).optional(),
  googleReviewUrl: z.string().trim().url().max(300).optional().or(z.literal('')),
  planTier: z.enum(['starter', 'growth', 'enterprise']).default('growth'),
  industryMode: IndustryModeEnum.default('hospitality'),
  autoProvisionDomain: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Menu & Inventory Contracts
// ---------------------------------------------------------------------------
export const CreateMenuItemSchema = z.object({
  sku: z.string().trim().min(2).max(48).regex(/^[A-Z0-9_-]+$/i),
  category: z.string().trim().min(2).max(64),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(400).optional(),
  imageUrl: z.string().trim().url().max(512).optional().or(z.literal('')),
  priceKes: z.number().int().min(50).max(5_000_000),
  station: StationEnum,
  available: z.boolean().default(true),
  stockQty: z.number().int().min(0).max(100_000).nullable().optional(),
  lowStockThreshold: z.number().int().min(0).max(1000).default(3),
});

export const UpdateMenuItemSchema = z.object({
  priceKes: z.number().int().min(50).max(5_000_000).optional(),
  available: z.boolean().optional(),
  station: StationEnum.optional(),
  name: z.string().trim().min(2).max(120).optional(),
  category: z.string().trim().min(2).max(64).optional(),
  description: z.string().trim().max(400).optional(),
  imageUrl: z.string().trim().url().max(512).optional().or(z.literal('')),
  stockQty: z.number().int().min(0).max(100_000).nullable().optional(),
  lowStockThreshold: z.number().int().min(0).max(1000).optional(),
});

// ---------------------------------------------------------------------------
// Pay-First Orders & Immutable Ledger Contracts
// ---------------------------------------------------------------------------
export const OrderItemInputSchema = z.object({
  menuItemId: z.string().trim().min(2).max(64),
  quantity: z.number().int().min(1).max(50),
  notes: z.string().trim().max(140).optional(),
});

export const OrderAttributionChannelEnum = z.enum([
  'paid_ads',
  'flash_booster',
  'whatsapp_ai',
  'qr_self_serve',
  'loyalty_repeat',
  'direct',
]);
export type OrderAttributionChannel = z.infer<typeof OrderAttributionChannelEnum>;

export const CreateOrderSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  tableLabel: z.string().trim().min(1).max(48),
  guestName: z.string().trim().min(1).max(100).default('Walk-In Guest'),
  guestPhone: z.string().trim().max(32).optional(),
  items: z.array(OrderItemInputSchema).min(1).max(40),
  adCampaignRef: z.string().trim().max(64).optional().or(z.literal('')),
  attributionChannel: OrderAttributionChannelEnum.optional(),
  // Optional immediate settlement (for Cash / PDQ / Manual Till at counter)
  immediatePayment: z
    .object({
      paymentMethod: PaymentMethodEnum,
      paidAmountKes: z.number().int().min(1),
      providerReceipt: z.string().trim().min(3).max(80),
    })
    .optional(),
});

export const SettlePaymentSchema = z.object({
  paymentMethod: PaymentMethodEnum,
  paidAmountKes: z.number().int().min(1),
  providerReceipt: z.string().trim().min(3).max(80),
  checkoutRequestId: z.string().trim().max(128).optional(),
});

export const FlagRefundSchema = z.object({
  reason: z.string().trim().min(5).max(300),
  idempotencyKey: z.string().trim().min(8).max(128),
});

// ---------------------------------------------------------------------------
// Station FIFO Dispatch Contracts
// ---------------------------------------------------------------------------
export const DispatchTicketSchema = z.object({
  status: z.enum(['preparing', 'dispatched']),
  note: z.string().trim().max(160).optional(),
});

// ---------------------------------------------------------------------------
// Guest & Public Registration Contracts
// ---------------------------------------------------------------------------
export const RegisterGuestSchema = z.object({
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48),
  fullName: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(9).max(24),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  tableLabel: z.string().trim().max(48).optional(),
  referredBy: z.string().trim().max(48).optional(),
});

// ---------------------------------------------------------------------------
// Anti-Fraud Door Security Contracts
// ---------------------------------------------------------------------------
export const IssueDoorPassSchema = z.object({
  guestName: z.string().trim().min(2).max(100),
  guestPhone: z.string().trim().max(24).optional(),
  eventName: z.string().trim().min(2).max(120).default('VIP Door Pass'),
  partySize: z.number().int().min(1).max(30).default(1),
  boothCode: z.string().trim().max(32).optional(),
  expiresInHours: z.number().int().min(1).max(720).default(24),
});

export const VerifyDoorSchema = z.object({
  raw: z.string().trim().max(512).optional(),
  code: z.string().trim().max(512).optional(),
  bouncerLabel: z.string().trim().min(1).max(64).default('Main Gate'),
});

// ---------------------------------------------------------------------------
// Wallet Push Studio Contracts (Server-Enforced 3/24h Broadcast Quota)
// ---------------------------------------------------------------------------
export const WalletPushSchema = z.object({
  pushScope: z.enum(['test_guest', 'broadcast']),
  header: z.string().trim().min(2).max(60),
  body: z.string().trim().min(2).max(260),
  targetPhone: z.string().trim().max(24).optional(),
  triggerType: z.string().trim().max(64).default('portal_manual'),
  dryRun: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// Phase 3: Client Subdomain Guardrails, M-Pesa Daraja, WhatsApp & Integrations
// ---------------------------------------------------------------------------
export const RESERVED_PLATFORM_HOSTNAMES = new Set<string>([
  '7starlabs.com',
  'www.7starlabs.com',
  'api.7starlabs.com',
  'app.7starlabs.com',
  'hq.7starlabs.com',
  'kadi.7starlabs.com',
  'marketing.7starlabs.com',
  'studio.7starlabs.com',
  'n8n.7starlabs.com',
  'admin.7starlabs.com',
  'mail.7starlabs.com',
  'docs.7starlabs.com',
  'status.7starlabs.com',
  'vip.7starlabs.com',
]);

export function sanitizeHostnameInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
}

export function isReservedPlatformHostname(hostname: string): boolean {
  const clean = sanitizeHostnameInput(hostname);
  return RESERVED_PLATFORM_HOSTNAMES.has(clean);
}

export function isValidClientHostname(hostname: string): boolean {
  const clean = sanitizeHostnameInput(hostname);
  if (!clean || clean.length > 128) return false;
  if (isReservedPlatformHostname(clean)) return false;
  // Must be a valid DNS hostname with at least 2 labels (and for 7starlabs.com, must be a subdomain!)
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(clean)) {
    return false;
  }
  return true;
}

export function buildDefaultClientHostname(slug: string, baseDomain = '7starlabs.com'): string {
  const label = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'venue';
  const candidate = `${label}.${baseDomain}`;
  if (isReservedPlatformHostname(candidate)) {
    return `client-${label}.${baseDomain}`;
  }
  return candidate;
}

export const PublicOrderSchema = z.object({
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
  tableLabel: z.string().trim().min(1).max(48),
  guestName: z.string().trim().min(2).max(100),
  guestPhone: z.string().trim().min(9).max(24),
  items: z.array(OrderItemInputSchema).min(1).max(40),
  adCampaignRef: z.string().trim().max(64).optional().or(z.literal('')),
  attributionChannel: OrderAttributionChannelEnum.optional(),
});

export const InitiateMpesaStkSchema = z.object({
  phone: z.string().trim().min(9).max(24),
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
});

export const DarajaCallbackItemSchema = z.object({
  Name: z.string(),
  Value: z.union([z.string(), z.number()]).optional(),
});

export const DarajaStkCallbackSchema = z.object({
  Body: z.object({
    stkCallback: z.object({
      MerchantRequestID: z.string().min(1).max(128),
      CheckoutRequestID: z.string().min(1).max(128),
      ResultCode: z.number().int(),
      ResultDesc: z.string().max(300).default(''),
      CallbackMetadata: z
        .object({
          Item: z.array(DarajaCallbackItemSchema),
        })
        .optional(),
    }),
  }),
});

export const WhatsAppWebhookSchema = z.object({
  event: z.string().trim().max(80).default('messages.upsert'),
  status: z.string().trim().max(64).optional(),
  fromMe: z.boolean().optional(),
  messageId: z.string().trim().max(128).optional(),
  senderPhone: z.string().trim().max(128).optional(),
  text: z.string().trim().max(4000).optional(),
  error: z.unknown().optional(),
});

export const PublicAgentChatSchema = z.object({
  message: z.string().trim().min(1, 'Enter a message for the concierge.').max(600),
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
  sessionId: z.string().trim().max(80).optional(),
  tableLabel: z.string().trim().max(48).optional(),
});

export const UpdateTenantIntegrationsSchema = z.object({
  customHostname: z.string().trim().toLowerCase().max(128).optional(),
  mpesaShortcode: z.string().trim().max(24).optional(),
  outboxWebhookUrl: z.string().trim().max(300).optional(),
  walletClassId: z.string().trim().max(128).optional(),
  walletIssuerId: z.string().trim().max(64).optional(),
  rotateMpesaSecret: z.boolean().optional(),
  rotateWhatsappSecret: z.boolean().optional(),
  whatsappPhoneNumberId: z.string().trim().max(64).optional(),
  whatsappWabaId: z.string().trim().max(64).optional(),
  whatsappUpstreamUrl: z.string().trim().max(300).optional(),
  rotateWhatsappVerifyToken: z.boolean().optional(),
  dailyBroadcastLimit: z.number().int().min(1).max(50).optional(),
});

// ---------------------------------------------------------------------------
// Phase 4: Shift Z-Reports, Inventory Auto-86 & VIP Table Reservations
// ---------------------------------------------------------------------------
export const CloseShiftReportSchema = z.object({
  shiftLabel: z.string().trim().min(2).max(80).default('Night Shift Close'),
  declaredCashKes: z.number().int().min(0).max(500_000_000),
  declaredPdqKes: z.number().int().min(0).max(500_000_000).default(0),
  notes: z.string().trim().max(400).default(''),
  periodStart: z.string().datetime().optional(),
  periodEnd: z.string().datetime().optional(),
});

export const AdjustInventorySchema = z.object({
  movementType: z.enum(['restock', 'wastage', 'adjustment']),
  deltaQty: z.number().int().min(-10_000).max(10_000).optional(),
  setAbsoluteQty: z.number().int().min(0).max(100_000).nullable().optional(),
  lowStockThreshold: z.number().int().min(0).max(1000).optional(),
  note: z.string().trim().max(240).default(''),
});

export const ReservationStatusEnum = z.enum([
  'pending',
  'confirmed',
  'seated',
  'completed',
  'cancelled',
  'no_show',
]);
export type ReservationStatus = z.infer<typeof ReservationStatusEnum>;

export const CreateReservationSchema = z.object({
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
  guestName: z.string().trim().min(2).max(100),
  guestPhone: z.string().trim().min(9).max(24),
  zoneName: z.string().trim().min(2).max(80),
  tableLabel: z.string().trim().max(48).default(''),
  reservationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timeSlot: z.string().trim().min(3).max(24),
  partySize: z.number().int().min(1).max(40),
  bottlePackage: z.string().trim().max(140).default(''),
  depositRequiredKes: z.number().int().min(0).max(5_000_000).default(0),
  specialRequests: z.string().trim().max(300).default(''),
});

export const UpdateReservationSchema = z.object({
  status: ReservationStatusEnum.optional(),
  tableLabel: z.string().trim().max(48).optional(),
  depositPaidKes: z.number().int().min(0).max(5_000_000).optional(),
  issueDoorPass: z.boolean().optional(),
  specialRequests: z.string().trim().max(300).optional(),
});

// ---------------------------------------------------------------------------
// Phase 5: Edge Ingress, Human Takeover Inbox & VIP Broadcast Contracts
// ---------------------------------------------------------------------------
export const InboxReplySchema = z.object({
  phone: z.string().trim().min(9).max(128),
  body: z.string().trim().min(1).max(2000),
  autoPauseHours: z.number().min(0).max(72).default(4),
  templateName: z
    .string()
    .trim()
    .toLowerCase()
    .max(80)
    .regex(/^[a-z0-9_]*$/, 'Meta template names must use lowercase letters, numbers, and underscores only.')
    .optional(),
  templateLanguage: z.string().trim().min(2).max(12).optional(),
  templateVariables: z.array(z.string().trim().max(180)).max(10).optional(),
});

export const InboxTakeoverSchema = z.object({
  hours: z.number().min(0).max(72),
});

export const InboxOptOutSchema = z.object({
  optedOut: z.boolean(),
});

export const MirrorWhatsAppMessageSchema = z.object({
  phone: z.string().trim().min(9).max(128),
  direction: z.enum(['inbound', 'outbound']).default('outbound'),
  senderType: z.enum(['guest', 'ai_concierge', 'human_staff', 'broadcast', 'system']).default('ai_concierge'),
  body: z.string().trim().min(1).max(4000),
  externalMessageId: z.string().trim().max(160).optional(),
  messageType: z.string().trim().max(40).default('text'),
  templateName: z.string().trim().max(120).default(''),
  deliveryStatus: z.enum(['received', 'queued', 'sent', 'delivered', 'read', 'failed']).default('sent'),
  guestName: z.string().trim().max(100).optional(),
  errorMessage: z.string().trim().max(300).optional(),
  metaErrorCode: z.number().int().min(0).max(9_999_999).optional(),
  httpStatus: z.number().int().min(0).max(999).optional(),
});

export const BroadcastSegmentEnum = z.enum([
  'all_opted_in',
  'vip_gold_diamond',
  'high_spenders',
  'inactive_winback',
  'upcoming_birthdays',
  'active_today',
]);
export type BroadcastSegmentType = z.infer<typeof BroadcastSegmentEnum>;

export const CreateWhatsAppTemplateSchema = z.object({
  templateName: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9_]+$/, 'Meta template names must use lowercase letters, numbers, and underscores only.'),
  languageCode: z.string().trim().min(2).max(12).default('en'),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']).default('MARKETING'),
  headerText: z.string().trim().max(80).default(''),
  bodyText: z.string().trim().min(5).max(1024),
  footerText: z.string().trim().max(80).default('Reply STOP to opt out'),
  variables: z.array(z.string().trim().min(1).max(40)).max(6).default(['guest_name']),
  metaStatus: z.enum(['approved', 'pending', 'rejected', 'draft']).default('approved'),
});

export const UpdateWhatsAppTemplateSchema = z.object({
  headerText: z.string().trim().max(80).optional(),
  bodyText: z.string().trim().min(5).max(1024).optional(),
  footerText: z.string().trim().max(80).optional(),
  variables: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
  metaStatus: z.enum(['approved', 'pending', 'rejected', 'draft']).optional(),
});

export const BroadcastSegmentParamsSchema = z.object({
  minSpendKes: z.number().int().min(0).max(50_000_000).default(15_000),
  inactiveDays: z.number().int().min(1).max(365).default(21),
  birthdayWindowDays: z.number().int().min(0).max(31).default(7),
  cooldownHours: z.number().int().min(0).max(720).default(24),
  customVariable1: z.string().trim().max(120).optional(),
});

export const BroadcastPreviewSchema = z.object({
  templateId: z.string().trim().min(2).max(80),
  segmentType: BroadcastSegmentEnum,
  segmentParams: BroadcastSegmentParamsSchema.optional(),
});

export const LaunchBroadcastSchema = z.object({
  name: z.string().trim().min(2).max(120),
  templateId: z.string().trim().min(2).max(80),
  segmentType: BroadcastSegmentEnum,
  segmentParams: BroadcastSegmentParamsSchema.optional(),
});

export const UpdateAutomationRuleSchema = z.object({
  enabled: z.boolean(),
  templateName: z.string().trim().min(2).max(80).optional(),
  triggerDays: z.number().int().min(1).max(90).optional(),
  cooldownDays: z.number().int().min(1).max(365).optional(),
});

// ---------------------------------------------------------------------------
// Phase 6: Staff VAPID Web Push Lockscreen Alerts Contracts
// ---------------------------------------------------------------------------
export const UpsertPushSubscriptionSchema = z.object({
  endpoint: z.string().trim().url().min(20).max(1024),
  keys: z.object({
    p256dh: z.string().trim().min(60).max(160),
    auth: z.string().trim().min(16).max(64),
  }),
  deviceLabel: z.string().trim().max(100).default(''),
  notifyKds: z.boolean().default(true),
  notifyInbox: z.boolean().default(true),
  notifyVip: z.boolean().default(true),
  stationFilter: StationEnum.nullable().optional(),
});

export const UpdatePushSubscriptionSchema = z.object({
  deviceLabel: z.string().trim().max(100).optional(),
  notifyKds: z.boolean().optional(),
  notifyInbox: z.boolean().optional(),
  notifyVip: z.boolean().optional(),
  stationFilter: StationEnum.nullable().optional(),
  isActive: z.boolean().optional(),
});

export const UnsubscribePushSchema = z.object({
  endpoint: z.string().trim().url().min(20).max(1024),
});

export const TestPushAlertSchema = z.object({
  title: z.string().trim().min(2).max(90).optional(),
  body: z.string().trim().min(2).max(220).optional(),
  subscriptionId: z.string().trim().max(80).optional(),
  delaySeconds: z.number().int().min(0).max(15).optional(),
});

// ---------------------------------------------------------------------------
// Phase 7: Sovereign Agency Revenue Funnel Contracts (7starlabs.com & /pilot/)
// ---------------------------------------------------------------------------
export const AgencyTierEnum = z.enum([
  'Starter SME',
  'Essential',
  'Signature Hero',
  'Royal Enterprise',
]);
export type AgencyTier = z.infer<typeof AgencyTierEnum>;

export const AgencyLeadStageEnum = z.enum([
  'new',
  'contacted',
  'demo_booked',
  'pilot_started',
  'won',
  'lost',
]);
export type AgencyLeadStage = z.infer<typeof AgencyLeadStageEnum>;

export const AgencyPilotPaymentStatusEnum = z.enum([
  'pending_stk',
  'stk_sent',
  'paid',
  'active_retainer',
  'failed',
  'cancelled',
  'refunded',
]);
export type AgencyPilotPaymentStatus = z.infer<typeof AgencyPilotPaymentStatusEnum>;

export const AgencyOnboardingStatusEnum = z.enum([
  'awaiting_intake',
  'intake_submitted',
  'provisioning',
  'live',
]);
export type AgencyOnboardingStatus = z.infer<typeof AgencyOnboardingStatusEnum>;

export const AgencyCaptureLeadSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name.').max(120),
  phone: z.string().trim().min(9, 'Enter a valid WhatsApp or mobile number.').max(24),
  businessName: z.string().trim().min(2, 'Enter your business name.').max(140),
  industry: z.string().trim().min(2).max(60).default('other'),
  message: z.string().trim().max(1500).default('Requested custom blueprint from 7Star Labs Flagship Website'),
  source: z.string().trim().max(60).optional(),
});

export const AgencyStartPilotSchema = z.object({
  ownerName: z.string().trim().min(2, 'Enter the owner or director name.').max(120),
  businessName: z.string().trim().min(2, 'Enter your business name.').max(140),
  ownerPhone: z.string().trim().min(9, 'Enter a valid Kenyan M-Pesa phone number.').max(24),
  ownerEmail: z.string().trim().email('Enter a valid business email address.').max(160),
  industry: z.string().trim().min(2).max(60).default('lounge'),
  selectedTier: AgencyTierEnum.default('Signature Hero'),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
});

export const AgencyOnboardingSchema = z.object({
  pilotRef: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^PLT-[A-Z0-9-]{4,32}$/, 'Enter a valid Pilot Reference ID (e.g. PLT-261208-4821).'),
  businessWhatsapp: z.string().trim().min(9, 'Enter the WhatsApp Business number to automate.').max(30),
  mpesaTillOrPaybill: z.string().trim().min(3, 'Enter your M-Pesa Till or Paybill details.').max(120),
  hoursAndLocation: z.string().trim().min(3, 'Enter your operating hours and location.').max(240),
  servicesCatalog: z.string().trim().min(5, 'Paste at least one service/product and KES price.').max(6000),
  brandNotes: z.string().trim().max(2000).default(''),
});

export const AgencyCrmAuthSchema = z.object({
  pin: z.string().trim().min(4).max(64).optional(),
});

export const AgencyUpdatePilotSchema = z.object({
  pin: z.string().trim().min(4).max(64).optional(),
  pilotRef: z.string().trim().toUpperCase().min(4).max(40),
  paymentStatus: AgencyPilotPaymentStatusEnum.optional(),
  onboardingStatus: AgencyOnboardingStatusEnum.optional(),
  mpesaReceipt: z.string().trim().toUpperCase().min(4).max(32).optional(),
});

export const AgencySendRetainerStkSchema = z.object({
  pin: z.string().trim().min(4).max(64).optional(),
  pilotRef: z.string().trim().toUpperCase().min(4).max(40),
  phoneOverride: z.string().trim().min(9).max(24).optional(),
});

export const AgencyUpdateLeadSchema = z.object({
  pin: z.string().trim().min(4).max(64).optional(),
  leadRef: z.string().trim().toUpperCase().min(4).max(40),
  stage: AgencyLeadStageEnum.optional(),
  followUpStep: z.number().int().min(0).max(3).optional(),
  estimatedDealKes: z.number().int().min(0).max(50_000_000).optional(),
});

// ---------------------------------------------------------------------------
// Stage 3: Plan Quotas, Per-Tenant Credential Vault & Cluster/DR Telemetry
// ---------------------------------------------------------------------------
export const PlanTierEnum = z.enum(['starter', 'growth', 'enterprise']);
export type PlanTier = z.infer<typeof PlanTierEnum>;

export const PLAN_TIER_DEFAULTS: Readonly<
  Record<PlanTier, { maxAiTurnsPerMin: number; maxAiTurnsPerDay: number; dailyBroadcastLimit: number }>
> = {
  starter: { maxAiTurnsPerMin: 30, maxAiTurnsPerDay: 2_500, dailyBroadcastLimit: 3 },
  growth: { maxAiTurnsPerMin: 60, maxAiTurnsPerDay: 8_000, dailyBroadcastLimit: 5 },
  enterprise: { maxAiTurnsPerMin: 180, maxAiTurnsPerDay: 50_000, dailyBroadcastLimit: 20 },
};

export const UpdateTenantQuotaSchema = z
  .object({
    planTier: PlanTierEnum.optional(),
    maxAiTurnsPerMin: z.number().int().min(5).max(5_000).optional(),
    maxAiTurnsPerDay: z.number().int().min(100).max(500_000).optional(),
    dailyBroadcastLimit: z.number().int().min(1).max(50).optional(),
    isThrottled: z.boolean().optional(),
    throttleReason: z.string().trim().max(240).optional(),
  })
  .refine(
    (v) =>
      v.planTier !== undefined ||
      v.maxAiTurnsPerMin !== undefined ||
      v.maxAiTurnsPerDay !== undefined ||
      v.dailyBroadcastLimit !== undefined ||
      v.isThrottled !== undefined ||
      v.throttleReason !== undefined,
    { message: 'Provide at least one quota or throttle field to update.' }
  );

export const SetTenantWhatsappTokenSchema = z.object({
  token: z
    .string()
    .trim()
    .refine((v) => v === '' || (v.length >= 20 && v.length <= 1024 && !/\s/.test(v)), {
      message:
        'Provide a valid Meta WhatsApp permanent token (20-1024 chars, no whitespace) or an empty string to clear.',
    }),
});

export const ClusterContainerHealthSchema = z.object({
  name: z.string().trim().min(1).max(80),
  status: z.string().trim().min(1).max(80),
  healthy: z.boolean(),
});

export const ClusterHeartbeatSchema = z.object({
  host: z.string().trim().min(1).max(120),
  timestamp: z.string().datetime(),
  diskUsedPct: z.number().min(0).max(100),
  memUsedPct: z.number().min(0).max(100),
  loadAvg1m: z.number().min(0).max(200),
  pgActiveConnections: z.number().int().min(0).max(10_000),
  pgMaxConnections: z.number().int().min(1).max(10_000),
  pgDbSizeMb: z.number().min(0).max(10_000_000),
  redisQueueWait: z.number().int().min(0).max(10_000_000),
  redisMemoryMb: z.number().min(0).max(1_000_000),
  containers: z.array(ClusterContainerHealthSchema).max(40),
  latestBackupStamp: z.string().trim().max(40).optional(),
  latestBackupAgeHours: z.number().min(0).max(10_000).optional(),
});

// ---------------------------------------------------------------------------
// Phase 8: Retina Visual Engine, WhatsApp Business Profile & Meta Catalog Sync
// ---------------------------------------------------------------------------
export const SyncWhatsAppBusinessProfileSchema = z.object({
  avatarBase64: z.string().trim().max(7_500_000).optional(),
  avatarMimeType: z.enum(['image/jpeg', 'image/png']).default('image/jpeg'),
  about: z.string().trim().min(2).max(139).optional(),
  description: z.string().trim().max(512).optional(),
  address: z.string().trim().max(256).optional(),
  email: z.string().trim().email().max(128).optional().or(z.literal('')),
  websites: z.array(z.string().trim().url().max(256)).max(2).optional(),
  vertical: z
    .enum(['RESTAURANT', 'HOTEL', 'ENTERTAIN', 'RETAIL', 'EVENT_PLAN', 'OTHER'])
    .default('RESTAURANT'),
  displayPhone: z.string().trim().max(24).optional(),
  whatsappSavedName: z.string().trim().min(2).max(80).optional(),
  onlyUpdateSavedName: z.boolean().default(false),
  syncConversationalAutomation: z.boolean().default(true),
});

export const BatchSyncCatalogItemSchema = z.object({
  sku: z.string().trim().min(2).max(64).regex(/^[A-Z0-9._-]+$/i),
  category: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(140),
  description: z.string().trim().max(400).default(''),
  priceKes: z.number().int().min(50).max(5_000_000),
  station: z.string().trim().max(32).default('bar'),
  available: z.boolean().default(true),
  imageUrl: z.string().trim().url().max(512).optional().or(z.literal('')),
});

export const BatchSyncCatalogSchema = z.object({
  items: z.array(BatchSyncCatalogItemSchema).min(1).max(600),
});

export const SyncMetaCommerceCatalogSchema = z.object({
  catalogId: z.string().trim().max(64).optional(),
  enableCart: z.boolean().default(true),
  enableCatalogVisible: z.boolean().default(true),
  pushItemsToMetaCatalog: z.boolean().default(true),
});

// ---------------------------------------------------------------------------
// Phase 10: Zero-Hardware Staff Tap-POS, Bottle-to-Tot Recipe BOM & Blind Count
// ---------------------------------------------------------------------------
export const StockBaseUnitEnum = z.enum(['ml', 'g', 'unit']);
export type StockBaseUnit = z.infer<typeof StockBaseUnitEnum>;

export const UpsertStockItemSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .min(2)
    .max(48)
    .regex(/^[A-Z0-9._-]+$/, 'Stock code may only contain letters, digits, dots, underscores, and hyphens.'),
  name: z.string().trim().min(2).max(120),
  barcode: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9._-]*$/, 'Barcode may only contain alphanumeric characters, dots, underscores, and hyphens.')
    .default(''),
  station: StationEnum.default('bar'),
  baseUnit: StockBaseUnitEnum.default('ml'),
  packSize: z.number().int().min(1).max(1_000_000).default(750),
  packCostKes: z.number().int().min(0).max(5_000_000).default(0),
  retailValuePerPackKes: z.number().int().min(0).max(10_000_000).default(0),
  initialQty: z.number().int().min(0).max(100_000_000).optional(),
  parLevelQty: z.number().int().min(0).max(100_000_000).default(0),
});

export const RecordStockMovementSchema = z.object({
  movementType: z.enum(['restock', 'wastage', 'adjustment']),
  deltaQty: z.number().int().min(-100_000_000).max(100_000_000).optional(),
  packCount: z.number().int().min(1).max(100_000).optional(),
  setAbsoluteQty: z.number().int().min(0).max(100_000_000).optional(),
  packCostKes: z.number().int().min(0).max(5_000_000).optional(),
  note: z.string().trim().min(2).max(240),
});

export const RecipeBomLineInputSchema = z.object({
  stockItemId: z.string().trim().min(3).max(64),
  qtyPerSale: z.number().int().min(1).max(1_000_000),
});

export const SetMenuRecipeBomSchema = z.object({
  lines: z.array(RecipeBomLineInputSchema).max(25),
});

export const BlindStockCountLineInputSchema = z.object({
  stockItemId: z.string().trim().min(3).max(64),
  fullPacks: z.number().int().min(0).max(100_000).optional(),
  looseUnits: z.number().int().min(0).max(1_000_000).optional(),
  countedQty: z.number().int().min(0).max(100_000_000).optional(),
});

export const SubmitBlindStockCountSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  station: z.enum(['bar', 'kitchen', 'dj', 'all']).default('bar'),
  shiftLabel: z.string().trim().min(2).max(80).default('Closing Blind Shift Count'),
  reconcileStock: z.boolean().default(true),
  notes: z.string().trim().max(300).default(''),
  lines: z.array(BlindStockCountLineInputSchema).min(1).max(300),
});

export const StaffPosOrderStkSchema = z.object({
  phone: z.string().trim().min(9).max(24),
});

// ---------------------------------------------------------------------------
// Phase 11: Supplier PO, Barcode Goods Received Notes (GRN) & KRA eTIMS OSCU
// ---------------------------------------------------------------------------
export const KRA_PIN_REGEX = /^[AP]\d{9}[A-Z]$/;

export const OptionalKraPinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => v === '' || KRA_PIN_REGEX.test(v), {
    message: 'Enter a valid 11-character Kenyan KRA PIN (e.g. P051234567X) or leave empty.',
  });

export const RequiredKraPinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(KRA_PIN_REGEX, 'Enter a valid 11-character Kenyan KRA PIN (e.g. P051234567X).');

export const UpsertSupplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  kraPin: OptionalKraPinSchema.default(''),
  contactName: z.string().trim().max(100).default(''),
  phone: z.string().trim().max(32).default(''),
  email: z.string().trim().email().max(140).optional().or(z.literal('')).default(''),
  paymentTermsDays: z.number().int().min(0).max(180).default(0),
});

export const PurchaseOrderLineInputSchema = z.object({
  stockItemId: z.string().trim().min(3).max(64),
  orderedPacks: z.number().int().min(1).max(100_000),
  agreedPackCostKes: z.number().int().min(0).max(5_000_000),
});

export const CreatePurchaseOrderSchema = z.object({
  supplierId: z.string().trim().min(3).max(64),
  notes: z.string().trim().max(300).default(''),
  lines: z.array(PurchaseOrderLineInputSchema).min(1).max(150),
});

export const GrnLineInputSchema = z
  .object({
    stockItemId: z.string().trim().max(64).optional(),
    barcode: z.string().trim().max(64).optional(),
    stockCode: z.string().trim().toUpperCase().max(48).optional(),
    receivedPacks: z.number().int().min(0).max(100_000).default(0),
    looseUnits: z.number().int().min(0).max(1_000_000).default(0),
    receivedPackCostKes: z.number().int().min(0).max(5_000_000),
  })
  .refine(
    (v) => Boolean((v.stockItemId && v.stockItemId.length >= 3) || (v.barcode && v.barcode.length >= 2) || (v.stockCode && v.stockCode.length >= 2)),
    { message: 'Each GRN line requires stockItemId, scanned barcode, or stockCode.' }
  )
  .refine((v) => v.receivedPacks > 0 || v.looseUnits > 0, {
    message: 'Each GRN line must receive at least 1 pack or 1 loose unit.',
  });

export const ReceiveGoodsGrnSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  supplierId: z.string().trim().min(3).max(64),
  poId: z.string().trim().max(64).optional().or(z.literal('')),
  supplierInvoiceRef: z.string().trim().max(80).default(''),
  supplierEtimsCuNo: z.string().trim().max(80).default(''),
  paidAmountKes: z.number().int().min(0).max(500_000_000).default(0),
  notes: z.string().trim().max(300).default(''),
  lines: z.array(GrnLineInputSchema).min(1).max(150),
});

export const RecordSupplierPaymentSchema = z.object({
  amountKes: z.number().int().min(1).max(500_000_000),
  paymentRef: z.string().trim().min(2).max(80),
  note: z.string().trim().max(240).default(''),
});

export const EtimsTaxTypeEnum = z.enum(['A', 'B', 'C', 'D', 'E']);
export type EtimsTaxType = z.infer<typeof EtimsTaxTypeEnum>;

export const UpsertEtimsConfigSchema = z.object({
  kraPin: RequiredKraPinSchema,
  bhfId: z.string().trim().regex(/^\d{2}$/, 'KRA Branch ID (bhfId) must be a 2-digit code such as 00 or 01.').default('00'),
  deviceSerial: z.string().trim().max(80).default(''),
  cmcKey: z.string().trim().max(256).optional(),
  environment: z.enum(['sandbox', 'production']).default('sandbox'),
  oscuBaseUrl: z.string().trim().url().max(260).optional().or(z.literal('')).default(''),
  defaultTaxType: EtimsTaxTypeEnum.default('B'),
  autoFiscalizePaidOrders: z.boolean().default(true),
});

export const IssueEtimsInvoiceSchema = z.object({
  buyerKraPin: OptionalKraPinSchema.default(''),
  buyerName: z.string().trim().max(120).optional(),
});

export const IssueEtimsCreditNoteSchema = z.object({
  reason: z.string().trim().min(4).max(240).default('Customer approved refund credit note'),
});

// ---------------------------------------------------------------------------
// Phase 12 (ERP Phase 3): Geofenced Attendance, Kenyan Statutory Payroll & OPEX/P&L
// ---------------------------------------------------------------------------
export const StaffClockInSchema = z.object({
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  strictGeofence: z.boolean().default(false),
  deviceLabel: z.string().trim().max(100).default('Staff-POS-PWA'),
  notes: z.string().trim().max(240).default(''),
});

export const StaffClockOutSchema = z.object({
  notes: z.string().trim().max(240).default(''),
});

export const UpsertStaffCompProfileSchema = z.object({
  staffId: z.string().trim().min(3).max(64),
  employmentType: z.enum(['monthly_salaried', 'casual_daily']).default('monthly_salaried'),
  baseRateKes: z.number().int().min(0).max(50_000_000),
  commissionBps: z.number().int().min(0).max(5000).default(0),
  mpesaPayoutPhone: z.string().trim().max(24).default(''),
  kraPin: OptionalKraPinSchema.default(''),
});

export const PayrollAdjustmentItemSchema = z.object({
  staffId: z.string().trim().min(3).max(64),
  bonusKes: z.number().int().min(0).max(10_000_000).default(0),
  advanceDeductionKes: z.number().int().min(0).max(10_000_000).default(0),
  overrideDaysWorked: z.number().int().min(0).max(62).optional(),
});

export const GeneratePayrollRunSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  periodLabel: z.string().trim().min(3).max(80),
  periodStart: z.string().datetime(),
  periodEnd: z.string().datetime(),
  adjustments: z.array(PayrollAdjustmentItemSchema).max(300).default([]),
});

export const MarkPayrollPaidSchema = z.object({
  paymentRef: z.string().trim().min(3).max(100),
});

export const OpexCategoryEnum = z.enum([
  'rent',
  'utilities_power',
  'entertainment_dj',
  'security',
  'licenses_permits',
  'marketing',
  'repairs_maintenance',
  'cleaning_supplies',
  'transport_logistics',
  'other',
]);
export type OpexCategory = z.infer<typeof OpexCategoryEnum>;

export const RecordOperatingExpenseSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  category: OpexCategoryEnum,
  vendorName: z.string().trim().min(2).max(120),
  vendorKraPin: OptionalKraPinSchema.default(''),
  vendorEtimsCuNo: z.string().trim().max(80).default(''),
  description: z.string().trim().max(260).default(''),
  amountKes: z.number().int().min(1).max(500_000_000),
  paidAmountKes: z.number().int().min(0).max(500_000_000).optional(),
  paymentMethod: PaymentMethodEnum.default('mpesa_stk'),
  paymentRef: z.string().trim().max(80).default(''),
  incurredAt: z.string().datetime().optional(),
});

// ---------------------------------------------------------------------------
// Phase 13: Autonomous Zero-POS Autopilot & Owner AI CFO Co-Pilot Contracts
// ---------------------------------------------------------------------------
export const AutopilotBootstrapSchema = z.object({
  defaultOpeningPacks: z.number().int().min(0).max(500).default(6),
  defaultParPacks: z.number().int().min(1).max(200).default(2),
});

export const OwnerAiCopilotQuerySchema = z.object({
  prompt: z.string().trim().min(2, 'Enter or speak a question, command, or M-Pesa SMS.').max(2000),
});

export const AiActionTypeEnum = z.enum([
  'record_opex',
  'autopilot_bootstrap_stock',
  'auto_draft_restock_pos',
  'flush_queued_etims',
  'update_menu_item',
  'quick_restock_packs',
  'quarantine_expired_batch',
  'send_overdue_invoice_reminders',
  'launch_slow_day_flash_booster',
  'send_owner_whatsapp_brief',
]);
export type AiActionType = z.infer<typeof AiActionTypeEnum>;

export const ExecuteOwnerAiActionSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  actionType: AiActionTypeEnum,
  params: z
    .object({
      // record_opex
      category: OpexCategoryEnum.optional(),
      vendorName: z.string().trim().max(120).optional(),
      vendorKraPin: OptionalKraPinSchema.optional(),
      vendorEtimsCuNo: z.string().trim().max(80).optional(),
      description: z.string().trim().max(260).optional(),
      amountKes: z.number().int().min(1).max(500_000_000).optional(),
      paymentMethod: PaymentMethodEnum.optional(),
      paymentRef: z.string().trim().max(80).optional(),
      // autopilot_bootstrap_stock
      defaultOpeningPacks: z.number().int().min(0).max(500).optional(),
      defaultParPacks: z.number().int().min(1).max(200).optional(),
      // update_menu_item
      menuItemId: z.string().trim().max(64).optional(),
      priceKes: z.number().int().min(50).max(5_000_000).optional(),
      available: z.boolean().optional(),
      // quick_restock_packs
      stockItemId: z.string().trim().max(64).optional(),
      packCount: z.number().int().min(1).max(10_000).optional(),
      // quarantine_expired_batch
      batchId: z.string().trim().max(64).optional(),
      reason: z.string().trim().max(200).optional(),
      // launch_slow_day_flash_booster
      offerHeadline: z.string().trim().max(180).optional(),
      validHours: z.number().int().min(1).max(48).optional(),
    })
    .default({}),
});

// ---------------------------------------------------------------------------
// Phase 14: Multi-Rail Card Pay@Table, Competitor POS Migration & Thermal Hub
// ---------------------------------------------------------------------------
export const CardGatewayProviderEnum = z.enum(['paystack', 'pesapal', 'stripe']);
export type CardGatewayProvider = z.infer<typeof CardGatewayProviderEnum>;

export const UpsertCardGatewayConfigSchema = z.object({
  activeProvider: CardGatewayProviderEnum.default('paystack'),
  environment: z.enum(['sandbox', 'production']).default('production'),
  cardEnabled: z.boolean().default(true),
  paystackPublicKey: z.string().trim().max(180).default(''),
  paystackSecretKey: z.string().trim().max(240).optional(),
  pesapalConsumerKey: z.string().trim().max(180).default(''),
  pesapalConsumerSecret: z.string().trim().max(240).optional(),
  pesapalIpnId: z.string().trim().max(120).default(''),
  stripePublishableKey: z.string().trim().max(180).default(''),
  stripeSecretKey: z.string().trim().max(240).optional(),
  stripeWebhookSecret: z.string().trim().max(240).optional(),
});

export const InitiateCardCheckoutSchema = z.object({
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
  customerEmail: z.string().trim().email().max(140).optional().or(z.literal('')),
  provider: CardGatewayProviderEnum.optional(),
});

export const VerifyCardCheckoutSchema = z.object({
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
  reference: z.string().trim().min(3).max(140),
  orderTrackingId: z.string().trim().max(140).optional(),
});

export const CompetitorSourceEnum = z.enum([
  'auto',
  'simbapos',
  'uzapoint',
  'loyverse',
  'micros',
  'shopify',
  'woocommerce',
  'square',
  'csv',
]);
export type CompetitorSource = z.infer<typeof CompetitorSourceEnum>;

export const CompetitorCatalogImportSchema = z.object({
  rawText: z.string().trim().min(4, 'Paste CSV or menu rows from SimbaPOS, Uzapoint, Excel, or Loyverse.').max(250_000),
  sourceSystem: CompetitorSourceEnum.default('auto'),
  autoBuildBom: z.boolean().default(true),
  defaultOpeningPacks: z.number().int().min(0).max(500).default(6),
  defaultParPacks: z.number().int().min(1).max(200).default(2),
});

// ---------------------------------------------------------------------------
// Phase 15: Multi-Industry Autonomous Business OS Contracts
//   (Retail & Pharmacy | Salon, Spa & Clinic | Car Hire, Safari & Real Estate)
// ---------------------------------------------------------------------------
export const UpdateIndustryModeSchema = z.object({
  industryMode: IndustryModeEnum,
  seedStarterCatalogIfEmpty: z.boolean().default(false),
});

export const BarcodeCartLookupSchema = z.object({
  code: z.string().trim().min(2).max(80),
});

export const CreateStockLotBatchSchema = z.object({
  stockItemId: z.string().trim().min(3).max(64),
  batchNumber: z.string().trim().min(2).max(64),
  expiryDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expiry date must be YYYY-MM-DD.'),
  quantity: z.number().int().min(1).max(1_000_000),
  supplierRef: z.string().trim().max(80).default(''),
  notes: z.string().trim().max(240).default(''),
  addRestockMovement: z.boolean().default(true),
});

export const QuarantineStockLotBatchSchema = z.object({
  reason: z.string().trim().max(200).default('Expired or recalled batch quarantined'),
});

export const CreateServiceAppointmentSchema = z.object({
  clientName: z.string().trim().min(2).max(100),
  clientPhone: z.string().trim().min(9).max(32),
  serviceMenuItemId: z.string().trim().max(64).optional(),
  serviceName: z.string().trim().min(2).max(120).optional(),
  priceKes: z.number().int().min(50).max(5_000_000).optional(),
  specialistStaffId: z.string().trim().max(64).optional(),
  specialistName: z.string().trim().min(2).max(100),
  roomOrChair: z.string().trim().min(1).max(64).default('Chair 1'),
  appointmentDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD.'),
  startTime: z.string().trim().regex(/^\d{2}:\d{2}$/, 'Start time must be HH:MM (24h).'),
  durationMins: z.number().int().min(10).max(600).default(45),
  notes: z.string().trim().max(260).default(''),
  createPayFirstOrder: z.boolean().default(true),
});

export const UpdateServiceAppointmentSchema = z.object({
  status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled', 'no_show']),
  notes: z.string().trim().max(260).optional(),
});

export const UpsertBookableAssetSchema = z.object({
  assetCode: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(120),
  assetCategory: z.enum(['vehicle', 'safari_package', 'property_unit', 'equipment']).default('vehicle'),
  rateKes: z.number().int().min(50).max(50_000_000),
  rateUnit: z.enum(['per_day', 'per_night', 'per_month', 'fixed']).default('per_day'),
  status: z.enum(['available', 'booked', 'maintenance', 'inactive']).default('available'),
  serviceDueDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(''),
  specsSummary: z.string().trim().max(260).default(''),
});

export const CreateAssetBookingSchema = z.object({
  assetId: z.string().trim().min(3).max(64),
  clientName: z.string().trim().min(2).max(100),
  clientPhone: z.string().trim().min(9).max(32),
  clientIdNumber: z.string().trim().max(64).default(''),
  startDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Start date must be YYYY-MM-DD.'),
  endDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'End date must be YYYY-MM-DD.'),
  notes: z.string().trim().max(260).default(''),
  createPayFirstOrder: z.boolean().default(true),
});

export const UpdateAssetBookingSchema = z.object({
  status: z.enum(['reserved', 'active_checked_out', 'returned_closed', 'cancelled']),
  notes: z.string().trim().max(260).optional(),
});

export const SeedIndustryTemplateSchema = z.object({
  industryMode: IndustryModeEnum,
});

// ---------------------------------------------------------------------------
// Phase 16: 7Star Odoo-Killer Master Suite Contracts ("Invisible ERP")
//   1. B2B Quotes, Proformas, Credit Invoices, Deposits & Debt Chaser (AR)
//   2. Built-In Client Sales Deals & Follow-Up Pipeline (CRM)
//   3. Multi-Branch Group Rollup & Store-to-Counter / Inter-Branch Transfers
//   4. Product Variants / Pack-Breaking (Box -> Strip -> Single) & Batch Prep
//   5. CPA Double-Entry Pack & Bank / M-Pesa Statement Auto-Reconciliation
//   6. Owner-Approved 1-Tap M-Pesa B2C Payouts (Salaries & Suppliers)
// ---------------------------------------------------------------------------
export const B2bDocTypeEnum = z.enum(['quote', 'proforma', 'credit_invoice']);
export type B2bDocType = z.infer<typeof B2bDocTypeEnum>;

export const B2bInvoiceLineInputSchema = z.object({
  menuItemId: z.string().trim().max(64).optional().or(z.literal('')),
  description: z.string().trim().min(2).max(180),
  quantity: z.number().int().min(1).max(1_000_000),
  unitPriceKes: z.number().int().min(1).max(50_000_000),
});

export const CreateB2bInvoiceSchema = z.object({
  docType: B2bDocTypeEnum.default('quote'),
  clientName: z.string().trim().min(2).max(140),
  clientPhone: z.string().trim().max(32).default(''),
  clientEmail: z.string().trim().email().max(140).optional().or(z.literal('')).default(''),
  clientKraPin: OptionalKraPinSchema.default(''),
  lpoReference: z.string().trim().max(80).default(''),
  dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Due date must be YYYY-MM-DD.'),
  includeVat16: z.boolean().default(true),
  notes: z.string().trim().max(300).default(''),
  lines: z.array(B2bInvoiceLineInputSchema).min(1).max(100),
});

export const ConvertB2bQuoteSchema = z.object({
  targetDocType: z.enum(['proforma', 'credit_invoice']).default('credit_invoice'),
  lpoReference: z.string().trim().max(80).optional(),
  dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Due date must be YYYY-MM-DD.').optional(),
});

export const RecordB2bInvoicePaymentSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  amountKes: z.number().int().min(1).max(500_000_000),
  paymentMethod: z.enum(['mpesa_till', 'mpesa_paybill', 'bank_transfer', 'cheque', 'card', 'cash']).default('mpesa_till'),
  paymentRef: z.string().trim().min(2).max(80),
});

export const CrmDealStageEnum = z.enum([
  'new_inquiry',
  'quote_sent',
  'negotiation',
  'deposit_paid',
  'won',
  'lost',
]);
export type CrmDealStage = z.infer<typeof CrmDealStageEnum>;

export const CreateCrmDealSchema = z.object({
  clientName: z.string().trim().min(2).max(140),
  clientPhone: z.string().trim().min(9).max(32),
  title: z.string().trim().min(2).max(160),
  expectedValueKes: z.number().int().min(0).max(500_000_000),
  stage: CrmDealStageEnum.default('new_inquiry'),
  followUpDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(''),
  notes: z.string().trim().max(300).default(''),
});

export const UpdateCrmDealSchema = z.object({
  stage: CrmDealStageEnum.optional(),
  expectedValueKes: z.number().int().min(0).max(500_000_000).optional(),
  followUpDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional(),
  notes: z.string().trim().max(300).optional(),
});

export const ConvertCrmDealToQuoteSchema = z.object({
  docType: B2bDocTypeEnum.default('quote'),
  dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Due date must be YYYY-MM-DD.').optional(),
  includeVat16: z.boolean().default(true),
});

export const ConfigureBranchGroupSchema = z.object({
  groupCode: z
    .string()
    .trim()
    .toUpperCase()
    .min(2)
    .max(48)
    .regex(/^[A-Z0-9_-]+$/, 'Group code may only use letters, numbers, hyphens, and underscores.'),
  branchLabel: z.string().trim().min(2).max(80),
  linkSiblingSlug: z.string().trim().toLowerCase().max(64).optional().or(z.literal('')),
  siblingOwnerUsername: z.string().trim().max(64).optional().or(z.literal('')),
  siblingOwnerPassword: z.string().max(128).optional().or(z.literal('')),
  siblingBranchLabel: z.string().trim().max(80).optional().or(z.literal('')),
});

export const CreateStockLocationSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .min(2)
    .max(32)
    .regex(/^[A-Z0-9_-]+$/, 'Location code may only use letters, numbers, hyphens, and underscores.'),
  name: z.string().trim().min(2).max(80),
  locationType: z.enum(['storeroom', 'counter', 'kitchen', 'dispensary']).default('storeroom'),
});

export const CreateStockTransferSchema = z.object({
  transferScope: z.enum(['internal_store', 'inter_branch']).default('internal_store'),
  fromLocationLabel: z.string().trim().min(2).max(80).default('Main Storeroom'),
  toLocationLabel: z.string().trim().min(2).max(80).default('Front Counter'),
  targetTenantSlug: z.string().trim().toLowerCase().max(64).optional().or(z.literal('')),
  stockItemId: z.string().trim().min(3).max(64),
  transferQty: z.number().int().min(1).max(10_000_000),
  notes: z.string().trim().max(240).default(''),
});

export const CreateProductVariantSchema = z.object({
  stockItemId: z.string().trim().min(3).max(64),
  variantLabel: z.string().trim().min(2).max(120),
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .min(2)
    .max(64)
    .regex(/^[A-Z0-9._-]+$/, 'Variant SKU may only use letters, numbers, dots, hyphens, and underscores.'),
  barcode: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9._-]*$/, 'Barcode may only use alphanumeric characters, dots, hyphens, and underscores.')
    .default(''),
  category: z.string().trim().min(2).max(64).default('Retail & Variants'),
  depleteStockQty: z.number().int().min(1).max(1_000_000),
  priceKes: z.number().int().min(50).max(50_000_000),
});

export const CreateBatchProductionRunSchema = z.object({
  inputStockItemId: z.string().trim().min(3).max(64),
  consumedQty: z.number().int().min(1).max(10_000_000),
  outputStockItemId: z.string().trim().min(3).max(64),
  producedQty: z.number().int().min(1).max(10_000_000),
  notes: z.string().trim().max(240).default(''),
});

export const ReconcileStatementCsvSchema = z.object({
  statementSource: z.enum(['mpesa_till', 'bank_account']).default('mpesa_till'),
  rawCsvText: z.string().trim().min(4, 'Paste at least one M-Pesa or bank statement line (Receipt, Amount, Details).').max(250_000),
});

export const ExecuteB2cPayoutSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  payoutType: z.enum(['payroll_run', 'supplier_bill', 'adhoc_vendor']),
  sourceRecordId: z.string().trim().max(64).default(''),
  recipientName: z.string().trim().min(2).max(120),
  recipientPhone: z.string().trim().min(9).max(32),
  amountKes: z.number().int().min(10).max(50_000_000),
  notes: z.string().trim().max(240).default(''),
});

// ---------------------------------------------------------------------------
// Phase 17: Central 7starlabs.com Founder Command Center & Client Ads Desk
// ---------------------------------------------------------------------------
export const AdPlatformEnum = z.enum([
  'meta_ig_fb',
  'tiktok_ads',
  'google_search_maps',
  'whatsapp_click_to_chat',
]);
export type AdPlatform = z.infer<typeof AdPlatformEnum>;

export const AdObjectiveEnum = z.enum([
  'whatsapp_sales',
  'bookings_leads',
  'store_visits',
  'brand_reach',
]);
export type AdObjective = z.infer<typeof AdObjectiveEnum>;

export const AdCampaignStatusEnum = z.enum(['draft', 'active', 'paused', 'completed']);
export type AdCampaignStatus = z.infer<typeof AdCampaignStatusEnum>;

export const CreateAgencyAdCampaignSchema = z.object({
  tenantId: z.string().trim().max(64).optional().or(z.literal('')).default(''),
  clientName: z.string().trim().min(2).max(140),
  adPlatform: AdPlatformEnum.default('meta_ig_fb'),
  objective: AdObjectiveEnum.default('whatsapp_sales'),
  offerHeadline: z.string().trim().min(4).max(180),
  adBudgetKes: z.number().int().min(0).max(500_000_000).default(15_000),
  managementRetainerKes: z.number().int().min(0).max(500_000_000).default(20_000),
  whatsappPhone: z.string().trim().max(32).default(''),
  destinationUrl: z.string().trim().max(320).default(''),
  hookScript: z.string().trim().max(2500).default(''),
  status: AdCampaignStatusEnum.default('active'),
  notes: z.string().trim().max(300).default(''),
});

export const UpdateAgencyAdCampaignSchema = z.object({
  status: AdCampaignStatusEnum.optional(),
  adBudgetKes: z.number().int().min(0).max(500_000_000).optional(),
  managementRetainerKes: z.number().int().min(0).max(500_000_000).optional(),
  leadsGenerated: z.number().int().min(0).max(100_000_000).optional(),
  revenueAttributedKes: z.number().int().min(0).max(5_000_000_000).optional(),
  offerHeadline: z.string().trim().min(4).max(180).optional(),
  destinationUrl: z.string().trim().max(320).optional(),
  hookScript: z.string().trim().max(2500).optional(),
  notes: z.string().trim().max(300).optional(),
});

// ---------------------------------------------------------------------------
// Phase 18: 4 Revenue & Visibility Superpowers
//   1. Live "Extra Revenue Made by 7Star" ROI Scoreboard
//   2. Closed-Loop "Ad Shilling -> M-Pesa Shilling" Attribution
//   3. Daily 8:00 AM Owner WhatsApp Money Brief + 1-Word Action Commands
//   4. Google Maps 5-Star Review Engine + 1-Tap Slow-Day Instant Cash Booster
// ---------------------------------------------------------------------------
export const LaunchFlashBoostSchema = z.object({
  offerHeadline: z.string().trim().min(5).max(180),
  validHours: z.number().int().min(1).max(48).default(3),
  targetSegment: z.enum(['top_regulars', 'all_opted_in', 'vip_gold_diamond']).default('top_regulars'),
});

export const SubmitPublicReviewSchema = z.object({
  tenantSlug: z.string().trim().toLowerCase().min(2).max(48).optional(),
  orderRef: z.string().trim().max(48).default(''),
  guestName: z.string().trim().min(2).max(100).default('Valued Customer'),
  guestPhone: z.string().trim().max(32).default(''),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(600).default(''),
});

export const ResolvePrivateReviewSchema = z.object({
  resolved: z.boolean().default(true),
});

export const UpdateVisibilitySettingsSchema = z.object({
  ownerPhone: z.string().trim().max(32).optional(),
  googleReviewUrl: z.string().trim().url().max(320).optional().or(z.literal('')),
});

export const OwnerQuickCommandSchema = z.object({
  commandText: z.string().trim().min(2).max(160),
});

// ---------------------------------------------------------------------------
// Phase 19 (A3): Global Self-Serve Business Signup & AI Product Descriptions
// ---------------------------------------------------------------------------
export const SelfServeSignupStartSchema = z.object({
  email: z.string().trim().email().max(140),
  phone: z.string().trim().max(32).default(''),
  businessName: z.string().trim().min(2).max(100),
  requestedSlug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(36)
    .regex(/^[a-z0-9][a-z0-9_-]{1,34}[a-z0-9]$/, 'Business handle must use lowercase letters, numbers, hyphens, or underscores.'),
  countryCode: z.string().trim().toUpperCase().length(2),
  industryMode: IndustryModeEnum.default('hospitality'),
  ownerFullName: z.string().trim().min(2).max(100),
  ownerUsername: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(40)
    .regex(/^[a-z0-9._-]+$/)
    .default('owner'),
  location: z.string().trim().max(120).default(''),
});

export const SelfServeSignupCompleteSchema = z.object({
  signupId: z.string().trim().min(6).max(64),
  otpCode: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
  ownerPassword: z.string().min(10).max(128),
  seedStarterCatalog: z.boolean().default(true),
});

export const GenerateAiCatalogDescriptionsSchema = z.object({
  menuItemIds: z.array(z.string().trim().min(3).max(64)).max(25).optional(),
  onlyMissing: z.boolean().default(true),
  tone: z.enum(['clear_and_direct', 'warm_hospitality', 'luxury_boutique']).default('clear_and_direct'),
  limit: z.number().int().min(1).max(25).default(15),
});

export const DecideAiCatalogDescriptionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  editedDescription: z.string().trim().max(500).optional(),
});

// ---------------------------------------------------------------------------
// Phase 20 (B1-B4): 4 Practical Odoo Gaps
//   B1: Delivery Zones, Rider Dispatch & 4-Digit Drop-Off PIN
//   B2: Promo Codes, Scheduled Happy-Hour / Tier Pricing & Gift Vouchers
//   B3: Owner Purchase Approval Limits (Maker-Checker) & Fixed Asset Register
//   B4: Staff Leave Requests & Employment Contract / Compliance Documents
// ---------------------------------------------------------------------------
export const UpsertDeliveryZoneSchema = z.object({
  zoneName: z.string().trim().min(2).max(80),
  deliveryFeeKes: z.number().int().min(0).max(5_000_000),
  estMinutes: z.number().int().min(5).max(1440).default(35),
  active: z.boolean().default(true),
});

export const CreateDeliveryDispatchSchema = z.object({
  orderId: z.string().trim().min(3).max(64),
  zoneId: z.string().trim().max(64).optional().or(z.literal('')),
  customerName: z.string().trim().min(2).max(100),
  customerPhone: z.string().trim().max(32).default(''),
  dropoffAddress: z.string().trim().min(4).max(240),
  riderName: z.string().trim().max(100).default(''),
  riderPhone: z.string().trim().max(32).default(''),
});

export const AssignDeliveryRiderSchema = z.object({
  riderName: z.string().trim().min(2).max(100),
  riderPhone: z.string().trim().min(6).max(32),
  status: z.enum(['assigned', 'picked_up']).default('assigned'),
});

export const CompleteDeliveryDispatchSchema = z.object({
  dropoffPin: z.string().trim().regex(/^\d{4}$/, 'Drop-off PIN must be 4 digits.').optional(),
  managerOverride: z.boolean().default(false),
  overrideReason: z.string().trim().max(240).default(''),
  markFailed: z.boolean().default(false),
  failureReason: z.string().trim().max(240).default(''),
});

export const CreatePromoRuleSchema = z.object({
  code: z.string().trim().toUpperCase().max(32).default(''),
  title: z.string().trim().min(2).max(120),
  ruleType: z.enum(['promo_code', 'happy_hour', 'tier_discount']),
  discountType: z.enum(['percent_bps', 'fixed_minor']),
  discountValue: z.number().int().min(1).max(10_000_000),
  minOrderKes: z.number().int().min(0).max(500_000_000).default(0),
  maxDiscountKes: z.number().int().min(0).max(500_000_000).default(0),
  daysOfWeekCsv: z
    .string()
    .trim()
    .regex(/^[0-6](,[0-6])*$/, 'Days of week must be comma-separated digits 0-6 (0=Sun).')
    .default('0,1,2,3,4,5,6'),
  startHourUtc: z.number().int().min(0).max(23).default(0),
  endHourUtc: z.number().int().min(0).max(23).default(23),
  startsAt: z.string().trim().max(40).optional().or(z.literal('')),
  endsAt: z.string().trim().max(40).optional().or(z.literal('')),
  maxUses: z.number().int().min(0).max(1_000_000).default(0),
  active: z.boolean().default(true),
});

export const CreateGiftVoucherSchema = z.object({
  code: z.string().trim().toUpperCase().min(4).max(32).optional(),
  recipientName: z.string().trim().max(120).default(''),
  recipientPhone: z.string().trim().max(32).default(''),
  initialBalanceKes: z.number().int().min(1).max(500_000_000),
  expiresAt: z.string().trim().max(40).optional().or(z.literal('')),
});

export const PricingQuoteSchema = z.object({
  subtotalKes: z.number().int().min(1).max(500_000_000),
  promoCode: z.string().trim().toUpperCase().max(32).default(''),
  deliveryZoneId: z.string().trim().max(64).optional().or(z.literal('')),
  atUtcIso: z.string().trim().max(40).optional(),
});

export const ApplyVoucherToOrderSchema = z.object({
  orderId: z.string().trim().min(3).max(64),
  voucherCode: z.string().trim().toUpperCase().min(4).max(32),
  amountKes: z.number().int().min(1).max(500_000_000).optional(),
});

export const UpsertApprovalPolicySchema = z.object({
  poMakerCheckerThresholdKes: z.number().int().min(0).max(500_000_000),
  expenseApprovalThresholdKes: z.number().int().min(0).max(500_000_000).default(0),
});

export const DecidePurchaseApprovalSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  decisionNote: z.string().trim().max(240).default(''),
});

export const CreateFixedAssetSchema = z.object({
  assetTag: z.string().trim().toUpperCase().min(2).max(40),
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(64).default('Equipment'),
  serialNumber: z.string().trim().max(80).default(''),
  location: z.string().trim().max(100).default(''),
  purchaseDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Purchase date must be YYYY-MM-DD.'),
  purchaseCostKes: z.number().int().min(0).max(5_000_000_000),
  salvageValueKes: z.number().int().min(0).max(5_000_000_000).default(0),
  usefulLifeMonths: z.number().int().min(1).max(600).default(60),
  status: z.enum(['active', 'maintenance', 'disposed']).default('active'),
  nextMaintenanceDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(''),
  warrantyExpiryDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(''),
  notes: z.string().trim().max(300).default(''),
});

export const UpdateFixedAssetSchema = z.object({
  location: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'maintenance', 'disposed']).optional(),
  nextMaintenanceDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional(),
  warrantyExpiryDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional(),
  notes: z.string().trim().max(300).optional(),
});

export const CreateStaffLeaveSchema = z.object({
  staffId: z.string().trim().max(64).optional(),
  leaveType: z.enum(['annual', 'sick', 'compassionate', 'maternity', 'paternity', 'unpaid']),
  startDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Start date must be YYYY-MM-DD.'),
  endDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'End date must be YYYY-MM-DD.'),
  daysCount: z.number().int().min(1).max(365),
  reason: z.string().trim().max(300).default(''),
});

export const DecideStaffLeaveSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'cancelled']),
  reviewNote: z.string().trim().max(240).default(''),
});

export const CreateStaffDocumentSchema = z.object({
  staffId: z.string().trim().min(3).max(64),
  docType: z.enum(['employment_contract', 'national_id', 'tax_pin', 'food_handler_cert', 'license', 'other']),
  title: z.string().trim().min(2).max(140),
  documentRef: z.string().trim().max(80).default(''),
  issuedDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(''),
  expiryDate: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(''),
  fileUrl: z.string().trim().url().max(400).optional().or(z.literal('')).default(''),
  notes: z.string().trim().max(300).default(''),
});

// ---------------------------------------------------------------------------
// Phase 21 (C): AI SEO Foundations (Indexable Storefront & Product Pages,
//   Sitemap, Robots, JSON-LD, Google Merchant Feed & Owner-Approved AI Drafts)
// ---------------------------------------------------------------------------
export const UpsertTenantSeoProfileSchema = z.object({
  seoTitle: z.string().trim().max(90).default(''),
  metaDescription: z.string().trim().max(180).default(''),
  businessCategory: z.string().trim().max(80).default(''),
  city: z.string().trim().max(80).default(''),
  streetAddress: z.string().trim().max(160).default(''),
  phonePublic: z.string().trim().max(32).default(''),
  openingHoursText: z.string().trim().max(120).default(''),
  ogImageUrl: z.string().trim().url().max(400).optional().or(z.literal('')).default(''),
  indexingEnabled: z.boolean().default(true),
});

export const GenerateAiSeoDraftsSchema = z.object({
  targetType: z.enum(['business_profile', 'menu_item']).default('menu_item'),
  menuItemIds: z.array(z.string().trim().min(3).max(64)).max(20).optional(),
  onlyMissing: z.boolean().default(true),
  limit: z.number().int().min(1).max(20).default(10),
});

export const DecideAiSeoDraftSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  editedSlug: z.string().trim().max(72).optional(),
  editedTitle: z.string().trim().max(90).optional(),
  editedMetaDescription: z.string().trim().max(180).optional(),
});

// ---------------------------------------------------------------------------
// Phase 22 (D): Product Visuals (360° Turntable, .glb/.usdz 3D/AR, AI 3D Beta)
// ---------------------------------------------------------------------------
export const UpsertTurntable360Schema = z.object({
  menuItemId: z.string().trim().min(3).max(64),
  frameUrls: z.array(z.string().trim().url().max(500)).min(4, 'Upload at least 4 angle photos for a 360° spin.').max(36),
  posterUrl: z.string().trim().url().max(500).optional().or(z.literal('')).default(''),
});

export const UpsertModel3dSchema = z.object({
  menuItemId: z.string().trim().min(3).max(64),
  glbUrl: z.string().trim().url().max(500),
  usdzUrl: z.string().trim().url().max(500).optional().or(z.literal('')).default(''),
  posterUrl: z.string().trim().url().max(500).optional().or(z.literal('')).default(''),
});

export const RequestAi3dBetaJobSchema = z.object({
  menuItemId: z.string().trim().min(3).max(64),
  sourcePhotoUrls: z.array(z.string().trim().url().max(500)).min(1).max(4),
  notes: z.string().trim().max(240).default(''),
});

export const DecideProductVisualSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  glbUrl: z.string().trim().url().max(500).optional().or(z.literal('')),
  usdzUrl: z.string().trim().url().max(500).optional().or(z.literal('')),
  posterUrl: z.string().trim().url().max(500).optional().or(z.literal('')),
  reviewNote: z.string().trim().max(240).default(''),
});

// ---------------------------------------------------------------------------
// Phase 23 (E): AI Marketing Pack (Owner-Approved Copy, 9:16 Scripts,
//   Tracked Attribution Links & Weekly Performance Summary)
// ---------------------------------------------------------------------------
export const GenerateAiMarketingPackSchema = z.object({
  channel: z.enum(['meta_ig_fb', 'tiktok_ads', 'google_search_maps', 'whatsapp_broadcast']).default('meta_ig_fb'),
  objective: z.enum(['store_sales', 'bookings_leads', 'slow_day_offer', 'new_product_launch']).default('store_sales'),
  offerSummary: z.string().trim().min(5).max(200),
  targetAudience: z.string().trim().max(140).default('Local buyers within 10km'),
  menuItemId: z.string().trim().max(64).optional().or(z.literal('')),
  budgetMinor: z.number().int().min(0).max(500_000_000).default(0),
  tone: z.enum(['direct_response', 'warm_local', 'premium_minimal']).default('direct_response'),
});

export const DecideAiMarketingPackSchema = z.object({
  decision: z.enum(['approve', 'pause', 'archive']),
  headlines: z.array(z.string().trim().min(3).max(120)).min(1).max(5).optional(),
  primaryCopies: z.array(z.string().trim().min(10).max(600)).min(1).max(5).optional(),
  videoScript9x16: z.string().trim().max(3000).optional(),
  visualBrief: z.string().trim().max(1500).optional(),
  budgetMinor: z.number().int().min(0).max(500_000_000).optional(),
});

// ---------------------------------------------------------------------------
// Structured Error Contract
// ---------------------------------------------------------------------------
export interface ApiErrorEnvelope {
  ok: false;
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: unknown;
  };
}

export interface AuthPrincipal {
  staffId: StaffId;
  tenantId: TenantId;
  tenantSlug: string;
  username: string;
  fullName: string;
  role: StaffRole;
  stationScope: StationType | null;
  sessionId: string;
  mfaVerified?: boolean;
}
