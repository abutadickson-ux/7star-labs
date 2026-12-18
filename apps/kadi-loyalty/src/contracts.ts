import { z } from 'zod';

/**
 * All 7 TryTappi-UK Digital Loyalty Card Formats:
 * 1. `stamp`      — Classic digital stamp card (e.g. 9 coffees, 10th free)
 * 2. `points`     — Spend-to-points progress bar
 * 3. `tier`       — Bronze / Silver (1.5x) / Gold (2x) VIP club
 * 4. `prepaid`    — Prepaid balance / coffee wallet with bonus % credit
 * 5. `membership` — Paid 30-day VIP recurring membership perk card
 * 6. `multivisit` — Multi-visit punch pass (e.g. 10-session salon / gym / coffee bundle)
 * 7. `coupon`     — Instant single-use welcome / campaign offer pass
 */
export const KadiCardKindEnum = z.enum([
  'stamp',
  'points',
  'tier',
  'prepaid',
  'membership',
  'multivisit',
  'coupon',
]);
export type KadiCardKind = z.infer<typeof KadiCardKindEnum>;

/**
 * Extracts canonical 9-digit subscriber tail so local (`0722...`, `07700...`) and
 * international (`+254722...`, `254722...`, `+447700...`) phone formats match 100% reliably
 * when M-Pesa Daraja C2B, Stripe, or 7Star Hospitality OS webhooks arrive.
 */
export function normalizePhoneMatchKey(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 9) return '';
  return digits.slice(-9);
}

export function sanitizeTableLabel(rawTable: unknown): string {
  return String(rawTable ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9 _#-]/g, '')
    .slice(0, 24);
}

const HexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a 6-digit hex code')
  .transform((s) => s.toLowerCase());

const OptionalSafeHttpsUrlSchema = z
  .string()
  .trim()
  .max(300)
  .default('')
  .refine((v) => v === '' || /^https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/|$)/.test(v), {
    message: 'External links must start with https://',
  });

export const KadiMerchantAuthSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(120),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

export const KadiPasswordResetSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(120),
  recoveryKey: z.string().trim().min(12).max(40),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(200),
});

const KenyanShillingCurrencySchema = z
  .string()
  .trim()
  .default('KSh ')
  .refine((v) => /^(?:ksh|kes)\.?\s*$/i.test(v) || v === '', {
    message: 'Strictly Kenyan Shillings (KSh / KES) is supported',
  })
  .transform(() => 'KSh ');

export const KadiPaymentRailEnum = z.enum([
  'mpesa_stk',
  'mpesa_paybill',
  'airtel_money',
  'pesapal_card',
  'stripe_card',
  'till_verified',
]);
export type KadiPaymentRail = z.infer<typeof KadiPaymentRailEnum>;

export const KadiIndustryEnum = z.enum(['salon', 'cafe', 'lounge', 'carwash', 'retail']);
export type KadiIndustry = z.infer<typeof KadiIndustryEnum>;

export const KadiPlanTierEnum = z.enum(['trial_paylock', 'duka', 'biashara', 'enterprise']);
export type KadiPlanTier = z.infer<typeof KadiPlanTierEnum>;

export const KadiProgramUpsertSchema = z
  .object({
    name: z.string().trim().min(1, 'Business name is required').max(48),
    tagline: z.string().trim().max(80).default(''),
    reward: z.string().trim().min(1, 'Reward description is required').max(80),
    c1: HexColorSchema.default('#214660'),
    c2: HexColorSchema.default('#e275a0'),
    fg: HexColorSchema.default('#faf5ed'),
    kind: KadiCardKindEnum.default('stamp'),
    industry: KadiIndustryEnum.default('cafe'),
    logo_monogram: z
      .string()
      .trim()
      .max(6)
      .default('')
      .transform((s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3)),
    point_ttl_days: z.coerce.number().int().min(30).max(1095).default(365),
    ksh_per_point: z.coerce.number().int().min(1).max(10_000).default(1),
    currency: KenyanShillingCurrencySchema,
    stamp_goal: z.coerce.number().int().min(3).max(20).default(10),
    stamp_min_spend: z.coerce.number().int().min(0).max(1_000_000).default(500),
    spend_per_point: z.coerce.number().int().min(1).max(1_000_000).default(100),
    point_goal: z.coerce.number().int().min(5).max(100_000).default(100),
    silver_at: z.coerce.number().int().min(1).max(1_000_000).default(500),
    gold_at: z.coerce.number().int().min(2).max(1_000_000).default(1500),
    welcome_stamps: z.coerce.number().int().min(0).max(5).default(1),
    prepaid_topup_price: z.coerce.number().int().min(1).max(1_000_000).default(2500),
    prepaid_bonus_pct: z.coerce.number().int().min(0).max(100).default(10),
    membership_price: z.coerce.number().int().min(1).max(1_000_000).default(3000),
    membership_days: z.coerce.number().int().min(7).max(365).default(30),
    pass_visits: z.coerce.number().int().min(2).max(100).default(10),
    pass_price: z.coerce.number().int().min(1).max(1_000_000).default(4500),
    auto_stamp_enabled: z.coerce.boolean().default(true),
    auto_stamp_cooldown_min: z.coerce.number().int().min(0).max(1440).default(30),
    require_phone_on_join: z.coerce.boolean().default(true),
    google_review_url: OptionalSafeHttpsUrlSchema,
    tripadvisor_url: OptionalSafeHttpsUrlSchema,
    review_bonus_points: z.coerce.number().int().min(0).max(500).default(0),
    latitude: z
      .union([z.number().min(-90).max(90), z.string().trim(), z.null(), z.undefined()])
      .transform((v) => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= -90 && n <= 90 ? n : null;
      }),
    longitude: z
      .union([z.number().min(-180).max(180), z.string().trim(), z.null(), z.undefined()])
      .transform((v) => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= -180 && n <= 180 ? n : null;
      }),
    geofence_radius_m: z.coerce.number().int().min(50).max(2000).default(150),
    geofence_message: z
      .string()
      .trim()
      .max(160)
      .default('Welcome back! Pop in today and scan your loyalty card.'),
    auto_birthday_enabled: z.coerce.boolean().default(true),
    birthday_message: z
      .string()
      .trim()
      .max(160)
      .default('Happy birthday! Show your loyalty card this week for a birthday treat on us.'),
    auto_winback_enabled: z.coerce.boolean().default(true),
    winback_days: z.coerce.number().int().min(7).max(180).default(30),
    winback_message: z
      .string()
      .trim()
      .max(160)
      .default('We miss you! Visit this week and keep earning toward your next reward.'),
    stripe_checkout_url: OptionalSafeHttpsUrlSchema,
    paypal_checkout_url: OptionalSafeHttpsUrlSchema,
    mpesa_till: z.string().trim().max(32).default(''),
    staffPin: z.string().trim().default(''),
  })
  .superRefine((val, ctx) => {
    if (val.kind === 'tier' && val.gold_at <= val.silver_at) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Gold threshold must be higher than Silver threshold',
        path: ['gold_at'],
      });
    }
    if (val.staffPin !== '' && !/^\d{4,8}$/.test(val.staffPin)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Staff PIN must be 4–8 digits',
        path: ['staffPin'],
      });
    }
  });

export type KadiProgramUpsertInput = z.infer<typeof KadiProgramUpsertSchema>;

export const KadiCustomerJoinSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(60),
  phone: z.string().trim().max(24).default(''),
  tableLabel: z
    .string()
    .trim()
    .max(24)
    .default('')
    .transform((t) => sanitizeTableLabel(t)),
  birthday: z
    .string()
    .trim()
    .default('')
    .transform((s) => (/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s) ? s : '')),
});

export const KadiTableCheckinSchema = z.object({
  tableLabel: z
    .string()
    .trim()
    .min(1)
    .max(24)
    .transform((t) => sanitizeTableLabel(t)),
});

export const KadiStaffActSchema = z.object({
  code: z.string().trim().min(4).max(20),
  action: z.enum([
    'stamp',
    'bill',
    'redeem',
    'redeem_points',
    'prepaid_spend',
    'punch_pass',
    'verify_membership',
    'settle_checkout',
    'undo',
  ]),
  amount: z.coerce.number().int().min(1).max(10_000_000).optional(),
  checkoutId: z.string().trim().max(64).optional(),
  providerRef: z.string().trim().max(80).optional(),
  paidAmount: z.coerce.number().int().min(1).max(10_000_000).optional(),
  totpCode: z.string().trim().max(64).optional(),
  clientId: z
    .string()
    .trim()
    .regex(/^[\w-]{8,48}$/)
    .optional(),
  force: z.coerce.boolean().optional(),
});

export const KadiOtpRequestSchema = z.object({
  businessName: z.string().trim().max(48).default('Kadi Merchant'),
  phone: z
    .string()
    .trim()
    .min(9, 'Enter a valid Kenyan mobile number (e.g. 0712 345 678)')
    .max(20)
    .refine((p) => normalizePhoneMatchKey(p).length === 9, {
      message: 'Enter a valid 9+ digit mobile number (e.g. 0712 345 678)',
    }),
});

export const KadiOtpVerifySchema = z.object({
  businessName: z.string().trim().max(48).default('Kadi Merchant'),
  phone: z
    .string()
    .trim()
    .min(9)
    .max(20)
    .refine((p) => normalizePhoneMatchKey(p).length === 9, {
      message: 'Enter a valid mobile number',
    }),
  otp: z
    .string()
    .trim()
    .regex(/^[0-9]{4,6}$/, 'Enter the 4-digit verification code'),
});

export const KadiCustomerAlertsPrefSchema = z.object({
  muteAlerts: z.coerce.boolean(),
});

export const KadiExpiryCronRequestSchema = z.object({
  programId: z.coerce.number().int().min(1).optional(),
  nowUnixSec: z.coerce.number().int().min(1_000_000_000).optional(),
  maxMessagesPerRun: z.coerce.number().int().min(1).max(500).default(100),
  origin: z.string().trim().max(120).default('https://kadi.7starlabs.com'),
});

/**
 * Staff PWA Single-Scan ("Scans Once") Reward Redemption Contract:
 * Accepts either an opaque Staff-Only signed token (`KADI-RWD1:<code8>:<nonce>:<sig16>`)
 * OR a zero-camera 6-character Single-Use Claim Token (`claimCode`) shown only when a reward is unlocked.
 */
export const KadiStaffRedeemOnceSchema = z
  .object({
    tokenOrCode: z.string().trim().min(6, 'Scan a reward token or enter the 6-character claim code').max(140),
    clientId: z
      .string()
      .trim()
      .regex(/^[\w-]{8,48}$/)
      .optional(),
  });

export const KadiTapReviewSubmitSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  guestName: z.string().trim().min(1, 'Enter your name').max(60),
  guestContact: z.string().trim().max(80).default(''),
  customerCode: z.string().trim().max(20).default(''),
  preferredPlatform: z.enum(['google', 'tripadvisor']).default('google'),
  comment: z.string().trim().max(500).default(''),
});

export const KadiResolveReviewSchema = z.object({
  resolved: z.coerce.boolean().default(true),
  managerNote: z.string().trim().max(240).default(''),
});

export const KadiInitiateCheckoutSchema = z.object({
  purchaseKind: z.enum(['prepaid_topup', 'membership', 'multivisit_pass', 'bill_auto_stamp']),
  rail: KadiPaymentRailEnum,
  payerPhone: z.string().trim().max(24).optional(),
  billAmount: z.coerce.number().int().min(1).max(10_000_000).optional(),
  tableLabel: z
    .string()
    .trim()
    .max(24)
    .default('')
    .transform((t) => sanitizeTableLabel(t)),
});

export const KadiVerifyCheckoutWebhookSchema = z.object({
  checkoutId: z.string().trim().min(6).max(64),
  providerRef: z.string().trim().min(4).max(80),
  paidAmount: z.coerce.number().int().min(1).max(10_000_000),
});

/**
 * Signed Server-to-Server / Daraja C2B / Stripe / 7Star Hospitality OS Auto-Stamp Webhook:
 * Matches the customer who scanned the table QR by either `customerCode` OR their
 * mandatory registered `phone` number, then auto-ticks their stamp/points upon verified payment!
 */
export const KadiExternalAutoStampWebhookSchema = z
  .object({
    slug: z.string().trim().toLowerCase().min(2).max(64),
    providerRef: z.string().trim().min(4).max(80),
    paidAmount: z.coerce.number().int().min(1).max(10_000_000),
    rail: KadiPaymentRailEnum.default('mpesa_stk'),
    phone: z.string().trim().max(32).default(''),
    customerCode: z.string().trim().max(20).default(''),
    tableLabel: z
      .string()
      .trim()
      .max(24)
      .default('')
      .transform((t) => sanitizeTableLabel(t)),
  })
  .refine((v) => Boolean(v.customerCode.trim() || normalizePhoneMatchKey(v.phone)), {
    message: 'Either customerCode or a valid customer phone number is required to match the loyalty card',
  });

const ALLOWED_PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
  '.push.apple.com',
  '.notify.windows.com',
] as const;

export function isTrustedWebPushEndpoint(endpointUrl: string): boolean {
  try {
    const parsed = new URL(endpointUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_PUSH_HOST_SUFFIXES.some((s) =>
      s.startsWith('.') ? host.endsWith(s) : host === s
    );
  } catch {
    return false;
  }
}

export const KadiPushSubscribeSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .url()
    .max(600)
    .refine(isTrustedWebPushEndpoint, 'Untrusted Web Push vendor endpoint'),
  p256dh: z.string().trim().min(16).max(256),
  auth: z.string().trim().min(8).max(128),
});

export const KadiSendPushCampaignSchema = z.object({
  title: z.string().trim().min(2).max(80),
  body: z.string().trim().min(2).max(180),
  targetSegment: z.enum(['all', 'rewards_ready', 'lapsed_winback', 'vip_gold']).default('all'),
});

export const KadiGeofenceCheckSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

// ---------------------------------------------------------------------------
// Sprint 4A: Named Per-Cashier Staff PINs & Shift Accountability Contracts
// ---------------------------------------------------------------------------
export const KadiStaffRoleEnum = z.enum(['cashier', 'waiter', 'barista', 'supervisor', 'manager']);
export type KadiStaffRole = z.infer<typeof KadiStaffRoleEnum>;

export const KadiStaffMemberCreateSchema = z.object({
  name: z.string().trim().min(2, 'Enter staff member full or first name').max(48),
  role: KadiStaffRoleEnum.default('cashier'),
  pin: z
    .string()
    .trim()
    .regex(/^[0-9]{4,8}$/, 'Staff PIN must be 4 to 8 numbers (0–9)'),
});

export const KadiStaffMemberUpdateSchema = z
  .object({
    active: z.boolean().optional(),
    role: KadiStaffRoleEnum.optional(),
    newPin: z
      .string()
      .trim()
      .default('')
      .refine((v) => v === '' || /^[0-9]{4,8}$/.test(v), {
        message: 'New PIN must be 4 to 8 numbers (0–9)',
      }),
  })
  .refine((v) => v.active !== undefined || v.role !== undefined || v.newPin !== '', {
    message: 'Provide active status, role, or a new 4–8 digit PIN to update',
  });

// ---------------------------------------------------------------------------
// Sprint 4B: Automated M-Pesa STK / Ratiba / C2B / Pesapal KES SaaS Billing Contracts
// ---------------------------------------------------------------------------
export const KadiSaasPaidPlanEnum = z.enum(['duka', 'biashara', 'enterprise']);
export type KadiSaasPaidPlan = z.infer<typeof KadiSaasPaidPlanEnum>;

export const KadiSaasBillingCycleEnum = z.enum(['monthly', 'annual']);
export type KadiSaasBillingCycle = z.infer<typeof KadiSaasBillingCycleEnum>;

export const KadiSaasBillingRailEnum = z.enum([
  'mpesa_stk',
  'mpesa_ratiba',
  'mpesa_paybill',
  'paystack_card',
  'pesapal_card',
]);
export type KadiSaasBillingRail = z.infer<typeof KadiSaasBillingRailEnum>;

export const KadiSaasCardVerifySchema = z.object({
  invoiceId: z
    .string()
    .trim()
    .regex(/^inv_[a-z0-9]{6,24}$/, 'Invalid subscription invoice ID'),
});
export type KadiSaasCardVerifyInput = z.infer<typeof KadiSaasCardVerifySchema>;

export const KadiSaasCheckoutInitiateSchema = z
  .object({
    planTier: KadiSaasPaidPlanEnum,
    billingCycle: KadiSaasBillingCycleEnum.default('monthly'),
    rail: KadiSaasBillingRailEnum.default('mpesa_stk'),
    phone: z.string().trim().max(24).default(''),
  })
  .superRefine((val, ctx) => {
    if (
      (val.rail === 'mpesa_stk' || val.rail === 'mpesa_ratiba') &&
      normalizePhoneMatchKey(val.phone).length !== 9
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Enter a valid Safaricom M-Pesa mobile number (e.g. 0712 345 678) for STK Push / Ratiba',
        path: ['phone'],
      });
    }
  });

export const KadiSaasBillingWebhookSchema = z
  .object({
    invoiceId: z.string().trim().max(64).default(''),
    accountRef: z.string().trim().max(32).default(''),
    checkoutRequestId: z.string().trim().max(80).default(''),
    providerReceipt: z.string().trim().min(4, 'Missing M-Pesa / payment receipt reference').max(80),
    paidAmountKes: z.coerce.number().int().min(1, 'Paid amount must be positive').max(50_000_000),
    ratibaActivated: z.coerce.boolean().optional(),
  })
  .refine(
    (v) => Boolean(v.invoiceId || v.accountRef || v.checkoutRequestId),
    'One of invoiceId, accountRef, or checkoutRequestId is required to match subscription invoice'
  );

export const KadiTillProviderEnum = z.enum(['daraja_c2b', 'paystack_webhook', 'pesapal_ipn']);
export type KadiTillProvider = z.infer<typeof KadiTillProviderEnum>;

export const KadiTillWizardSaveSchema = z.object({
  provider: KadiTillProviderEnum.default('daraja_c2b'),
  mpesaTill: z.string().trim().max(32).default(''),
});

export const KadiTillWizardTestPingSchema = z.object({
  provider: KadiTillProviderEnum.default('daraja_c2b'),
  mpesaTill: z.string().trim().max(32).default(''),
  samplePhone: z.string().trim().max(24).default(''),
});

export const KadiSupportTicketSchema = z.object({
  sourceApp: z.enum(['manager', 'staff', 'builder', 'public']).default('public'),
  name: z.string().trim().min(2, 'Enter your name').max(80),
  contact: z.string().trim().min(5, 'Enter your phone number or email').max(120),
  topic: z.enum(['card_setup', 'mpesa_till', 'staff_app', 'billing', 'general']).default('card_setup'),
  message: z.string().trim().min(8, 'Briefly describe how we can help (8+ characters)').max(1000),
});

export const KadiGovernancePolicyUpdateSchema = z.object({
  aiSupportGuardrails: z.boolean().optional(),
  fraudVelocityGuard: z.boolean().optional(),
  maxStampsPerMemberDay: z.number().int().min(1).max(50).optional(),
  autoPiiRedaction: z.boolean().optional(),
  kdpaConsentEnforced: z.boolean().optional(),
  dataRetentionDays: z.number().int().min(30).max(1095).optional(),
  humanApprovalAboveKes: z.number().int().min(500).max(500_000).optional(),
  sessionIdleTimeoutMins: z.number().int().min(15).max(1440).optional(),
});

export const KadiKdpaEraseMemberSchema = z.object({
  phone: z.string().trim().min(7).max(32),
  reason: z.string().trim().min(3).max(200).optional().default('Member KDPA Right-to-Erasure request'),
});

export const KadiDarajaRegisterUrlSchema = z.object({
  shortCode: z.string().trim().regex(/^[0-9]{5,12}$/, 'Enter a valid 5–12 digit M-Pesa Shortcode / Till / Paybill'),
  consumerKey: z.string().trim().min(10).max(200),
  consumerSecret: z.string().trim().min(10).max(200),
  environment: z.enum(['production', 'sandbox']).optional().default('production'),
});

export function computeHaversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}
