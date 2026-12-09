import {
  normalizePhoneE164,
  type AgencyLeadStage,
  type AgencyOnboardingStatus,
  type AgencyPilotPaymentStatus,
  type AgencyTier,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { hmacSha256Hex, randomHex, timingSafeEqualStr, verifyJwt } from '../lib/crypto.ts';
import {
  getDarajaAccessToken,
  invalidateDarajaAccessToken,
  isDarajaTokenExpiredResponse,
} from '../lib/darajaAuth.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import type { RequestMeta } from './authService.ts';
import { notifySuperAdminsAgencyEvent } from './webPushService.ts';

// ---------------------------------------------------------------------------
// Authoritative Server-Side Pricing Catalog (Never trust client prices!)
// ---------------------------------------------------------------------------
export const AGENCY_PILOT_DEPOSIT_KES = 7_500;

export const AGENCY_TIER_CATALOG: Readonly<
  Record<AgencyTier, { setupKes: number; monthlyRetainerKes: number }>
> = {
  'Starter SME': { setupKes: 15_000, monthlyRetainerKes: 10_000 },
  Essential: { setupKes: 25_000, monthlyRetainerKes: 19_500 },
  'Signature Hero': { setupKes: 45_000, monthlyRetainerKes: 34_500 },
  'Royal Enterprise': { setupKes: 120_000, monthlyRetainerKes: 65_000 },
};

const INDUSTRY_ESTIMATED_DEAL_KES: Readonly<Record<string, number>> = {
  lounge: 45_000,
  clinic_dental: 45_000,
  real_estate: 45_000,
  salon_spa: 25_000,
  car_hire_safari: 45_000,
  retail_pharmacy: 25_000,
  other: 25_000,
};

interface AgencyLeadRow {
  id: string;
  lead_ref: string;
  full_name: string;
  phone_e164: string;
  business_name: string;
  industry: string;
  stage: AgencyLeadStage;
  estimated_deal_kes: number;
  follow_up_step: number;
  last_message: string;
  source: string;
  created_at: string;
  updated_at: string;
}

interface AgencyPilotRow {
  id: string;
  pilot_ref: string;
  idempotency_key: string | null;
  owner_name: string;
  business_name: string;
  owner_phone_e164: string;
  owner_email: string;
  industry: string;
  selected_tier: AgencyTier;
  pilot_deposit_kes: number;
  setup_fee_kes: number;
  monthly_retainer_kes: number;
  payment_status: AgencyPilotPaymentStatus;
  mpesa_receipt: string | null;
  paid_amount_kes: number;
  paid_at: string | null;
  onboarding_status: AgencyOnboardingStatus;
  next_billing_date: string;
  lead_id: string | null;
  created_at: string;
  updated_at: string;
}

interface AgencyPaymentAttemptRow {
  id: string;
  pilot_id: string;
  pilot_ref: string;
  charge_type: 'pilot_deposit' | 'monthly_retainer';
  provider: string;
  mode: 'daraja_live' | 'awaiting_daraja_config';
  checkout_request_id: string;
  merchant_request_id: string;
  phone_e164: string;
  expected_amount_kes: number;
  paid_amount_kes: number;
  mpesa_receipt: string;
  status: 'initiated' | 'settled' | 'failed' | 'cancelled' | 'underpaid';
  result_code: number | null;
  result_desc: string;
  created_at: string;
  updated_at: string;
}

export interface AgencyExecOpts {
  fetchImpl?: typeof fetch;
  ctx?: { waitUntil(promise: Promise<unknown>): void };
}

function runDeferred(opts: AgencyExecOpts | undefined, task: Promise<unknown>): void {
  const safe = task.catch((err) => {
    logEvent('warn', 'agency_deferred_task_failed', {
      error: err instanceof Error ? err.message : 'unknown_error',
    });
  });
  if (opts?.ctx) {
    opts.ctx.waitUntil(safe);
  } else {
    void safe;
  }
}

function formatEatDatePart(date = new Date()): string {
  const eat = new Date(date.getTime() + 3 * 3600 * 1000);
  const yy = String(eat.getUTCFullYear()).slice(-2);
  const mm = String(eat.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(eat.getUTCDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}

function addDaysYmd(days: number, from = new Date()): string {
  const target = new Date(from.getTime() + (days * 86400 + 3 * 3600) * 1000);
  const yyyy = String(target.getUTCFullYear());
  const mm = String(target.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(target.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function generateAgencyRef(prefix: 'LD' | 'PLT'): string {
  const rand = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 1000) % 9000) + 1000;
  return `${prefix}-${formatEatDatePart()}-${rand}`;
}

function formatDarajaTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const eat = new Date(date.getTime() + 3 * 3600 * 1000);
  return (
    String(eat.getUTCFullYear()) +
    pad(eat.getUTCMonth() + 1) +
    pad(eat.getUTCDate()) +
    pad(eat.getUTCHours()) +
    pad(eat.getUTCMinutes()) +
    pad(eat.getUTCSeconds())
  );
}

export function isAgencyDarajaConfigured(env: AppEnv): boolean {
  return Boolean(
    env.DARAJA_CONSUMER_KEY?.trim() &&
      env.DARAJA_CONSUMER_SECRET?.trim() &&
      env.DARAJA_PASSKEY?.trim() &&
      env.AGENCY_MPESA_SHORTCODE?.trim() &&
      env.AGENCY_MPESA_WEBHOOK_SECRET?.trim()
  );
}

async function mirrorAgencyEventOptional(
  env: AppEnv,
  eventType: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const target = env.AGENCY_NOTIFY_WEBHOOK_URL?.trim();
  if (!target || !target.startsWith('https://')) return;

  const bodyStr = JSON.stringify({
    event: eventType,
    timestamp: new Date().toISOString(),
    data: payload,
  });
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-7Star-Event': eventType,
  };
  if (env.INTERNAL_WEBHOOK_SECRET) {
    headers['X-7Star-Signature'] = await hmacSha256Hex(env.INTERNAL_WEBHOOK_SECRET, bodyStr);
  }
  await fetchImpl(target, {
    method: 'POST',
    headers,
    body: bodyStr,
    signal: AbortSignal.timeout(5000),
  });
}

async function dispatchDarajaStkPush(
  env: AppEnv,
  params: {
    phoneE164: string;
    amountKes: number;
    accountRef: string;
    description: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<{
  checkoutRequestId: string;
  merchantRequestId: string;
  customerMessage: string;
}> {
  const consumerKey = env.DARAJA_CONSUMER_KEY?.trim();
  const consumerSecret = env.DARAJA_CONSUMER_SECRET?.trim();
  const passkey = env.DARAJA_PASSKEY?.trim();
  const shortCode = env.AGENCY_MPESA_SHORTCODE?.trim();
  const webhookSecret = env.AGENCY_MPESA_WEBHOOK_SECRET?.trim();

  if (!consumerKey || !consumerSecret || !passkey || !shortCode || !webhookSecret) {
    throw new AppError(
      503,
      'DARAJA_NOT_CONFIGURED',
      'Safaricom Daraja agency credentials are not configured on the Worker yet.'
    );
  }

  const partyB = env.AGENCY_MPESA_PARTY_B?.trim() || shortCode;
  const transactionType =
    env.AGENCY_MPESA_TRANSACTION_TYPE?.trim() === 'CustomerBuyGoodsOnline'
      ? 'CustomerBuyGoodsOnline'
      : 'CustomerPayBillOnline';
  const base = 'https://api.safaricom.co.ke';
  const tokenInfo = await getDarajaAccessToken(env, {
    scopeKey: `agency:${shortCode}`,
    consumerKey,
    consumerSecret,
    baseUrl: base,
    fetchImpl,
    logContext: 'agency_daraja_auth_failed',
  });

  const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
  const callbackUrl = `${apiOrigin}/v1/webhooks/mpesa/agency?token=${encodeURIComponent(webhookSecret)}`;
  const timestamp = formatDarajaTimestamp();
  const password = btoa(`${shortCode}${passkey}${timestamp}`);
  const stkBody = JSON.stringify({
    BusinessShortCode: shortCode,
    Password: password,
    Timestamp: timestamp,
    TransactionType: transactionType,
    Amount: params.amountKes,
    PartyA: params.phoneE164,
    PartyB: partyB,
    PhoneNumber: params.phoneE164,
    CallBackURL: callbackUrl,
    AccountReference: params.accountRef.slice(0, 18),
    TransactionDesc: params.description.slice(0, 32),
  });

  const sendStk = async (accessToken: string) => {
    const res = await fetchImpl(`${base}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: stkBody,
      signal: AbortSignal.timeout(10000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      CheckoutRequestID?: string;
      MerchantRequestID?: string;
      CustomerMessage?: string;
      errorCode?: string;
      errorMessage?: string;
    };
    return { res, data };
  };

  let attempt = await sendStk(tokenInfo.accessToken);
  if (tokenInfo.cacheHit && isDarajaTokenExpiredResponse(attempt.res.status, attempt.data)) {
    await invalidateDarajaAccessToken(env, tokenInfo.cacheKey);
    const refreshed = await getDarajaAccessToken(env, {
      scopeKey: `agency:${shortCode}`,
      consumerKey,
      consumerSecret,
      baseUrl: base,
      forceRefresh: true,
      fetchImpl,
      logContext: 'agency_daraja_auth_refresh_failed',
    });
    attempt = await sendStk(refreshed.accessToken);
  }

  const { res: stkRes, data: stkData } = attempt;
  if (!stkRes.ok || !stkData.CheckoutRequestID) {
    logEvent('error', 'agency_daraja_stk_failed', {
      httpStatus: stkRes.status,
      errorCode: stkData.errorCode ?? '',
      errorMessage: stkData.errorMessage ?? '',
      transactionType,
    });
    throw new AppError(
      502,
      'DARAJA_STK_FAILED',
      stkData.errorMessage || `Safaricom M-Pesa STK prompt could not be dispatched (HTTP ${stkRes.status}).`
    );
  }

  return {
    checkoutRequestId: stkData.CheckoutRequestID,
    merchantRequestId: stkData.MerchantRequestID ?? `MR_${randomHex(6).toUpperCase()}`,
    customerMessage:
      stkData.CustomerMessage || 'M-Pesa STK prompt sent to your phone. Enter your PIN to pay.',
  };
}

// ---------------------------------------------------------------------------
// 1. Executive Authentication (Super Admin JWT OR Timing-Safe Executive PIN)
// ---------------------------------------------------------------------------
export async function assertAgencyExecutiveAccess(
  env: AppEnv,
  providedPin: string | undefined,
  authHeader: string | undefined,
  meta: RequestMeta
): Promise<{ actor: string }> {
  // Path A: Valid super_admin Bearer JWT (from app.7starlabs.com/os/)
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const claims = await verifyJwt(token, env.JWT_SIGNING_SECRET);
    if (claims && claims.role === 'super_admin') {
      let revoked = false;
      if (env.RATE_LIMIT_KV) {
        const [sidRevoked, staffRevokedAt] = await Promise.all([
          env.RATE_LIMIT_KV.get(`revoked:sid:${claims.sid}`),
          env.RATE_LIMIT_KV.get(`revoked:staff:${claims.sub}`),
        ]);
        if (sidRevoked) revoked = true;
        if (!revoked && staffRevokedAt) {
          const revokedEpoch = Number.parseInt(staffRevokedAt, 10);
          if (Number.isFinite(revokedEpoch) && claims.iat <= revokedEpoch) {
            revoked = true;
          }
        }
      }
      if (!revoked) {
        const session = await env.DB.prepare(
          `SELECT id FROM auth_sessions WHERE id = ? AND staff_id = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1`
        )
          .bind(claims.sid, claims.sub, new Date().toISOString())
          .first<{ id: string }>();
        if (session) {
          return { actor: `jwt:${claims.usr}` };
        }
      }
    }
  }

  // Path B: Executive PIN with brute-force lockout (max 5 failures / 15 min per IP)
  const failKey = `agency_pin_fail:${meta.ipHash}`;
  const pin = (providedPin ?? '').trim();
  const configuredPin = (env.AGENCY_EXECUTIVE_PIN ?? '').trim();

  if (!configuredPin) {
    throw new AppError(
      503,
      'EXECUTIVE_PIN_UNCONFIGURED',
      'Executive CRM PIN is not configured on Cloudflare Workers yet. Bind AGENCY_EXECUTIVE_PIN secret or authenticate with a super_admin JWT.'
    );
  }

  // Read current failure count before testing PIN (never count successful refreshes)
  const rawFails = env.RATE_LIMIT_KV ? await env.RATE_LIMIT_KV.get(failKey) : null;
  const priorFails = rawFails ? Number.parseInt(rawFails, 10) || 0 : 0;
  if (priorFails >= 5) {
    throw new AppError(
      429,
      'PIN_LOCKED',
      'Too many failed Executive PIN attempts. Please wait 15 minutes before retrying.'
    );
  }

  if (!pin || !(await timingSafeEqualStr(pin, configuredPin))) {
    if (env.RATE_LIMIT_KV) {
      await env.RATE_LIMIT_KV.put(failKey, String(priorFails + 1), { expirationTtl: 900 });
    }
    throw new AppError(401, 'INVALID_EXECUTIVE_PIN', 'Invalid Executive PIN.');
  }

  // Clear failure counter on valid PIN login (only if previous failures existed)
  if (priorFails > 0 && env.RATE_LIMIT_KV) {
    try {
      await env.RATE_LIMIT_KV.delete(failKey);
    } catch {
      // Non-fatal
    }
  }

  return { actor: 'executive_pin' };
}

// ---------------------------------------------------------------------------
// 2. Blueprint Lead Capture (POST /v1/agency action='capture_lead')
// ---------------------------------------------------------------------------
export async function captureAgencyLead(
  env: AppEnv,
  input: {
    fullName: string;
    phone: string;
    businessName: string;
    industry: string;
    message: string;
    source?: string;
  },
  meta: RequestMeta,
  opts?: AgencyExecOpts
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `agency_lead:${meta.ipHash}`, 10, 600);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many blueprint requests from this network. Please wait a few minutes.');
  }

  const phoneE164 = normalizePhoneE164(input.phone);
  if (phoneE164.length < 9 || phoneE164.length > 15) {
    throw new AppError(400, 'INVALID_PHONE', 'Enter a valid WhatsApp or mobile number (e.g. 0712345678).');
  }

  const id = `ald_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const leadRef = generateAgencyRef('LD');
  const estimatedDealKes = INDUSTRY_ESTIMATED_DEAL_KES[input.industry] ?? 25_000;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO agency_leads (
       id, lead_ref, full_name, phone_e164, business_name, industry, stage,
       estimated_deal_kes, follow_up_step, last_message, source, ip_hash, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'new', ?, 0, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      leadRef,
      input.fullName,
      phoneE164,
      input.businessName,
      input.industry,
      estimatedDealKes,
      input.message,
      input.source ?? 'website_blueprint',
      meta.ipHash,
      nowIso,
      nowIso
    )
    .run();

  logEvent('info', 'agency_lead_captured', {
    requestId: meta.requestId,
    leadRef,
    industry: input.industry,
    estimatedDealKes,
  });

  runDeferred(
    opts,
    Promise.allSettled([
      notifySuperAdminsAgencyEvent(
        env,
        {
          title: `New 7Star Blueprint Lead • ${input.businessName}`,
          body: `${input.fullName} (${input.industry}) • +${phoneE164} • Ref ${leadRef}`,
          tag: `agency-lead-${leadRef}`,
          url: 'https://7starlabs.com/pilot/?tab=crm',
          urgency: 'high',
        },
        opts?.fetchImpl
      ),
      mirrorAgencyEventOptional(
        env,
        'agency.lead_captured',
        {
          leadRef,
          fullName: input.fullName,
          phone: phoneE164,
          businessName: input.businessName,
          industry: input.industry,
          estimatedDealKes,
          message: input.message,
        },
        opts?.fetchImpl
      ),
    ])
  );

  return {
    ok: true as const,
    leadId: id,
    leadRef,
    estimatedDealKes,
    message: `Blueprint request logged under ${leadRef}.`,
  };
}

// ---------------------------------------------------------------------------
// 3. 14-Day Paid Pilot Checkout (KES 7,500 M-Pesa STK Push on Cloudflare Edge)
// ---------------------------------------------------------------------------
export async function startAgencyPilotCheckout(
  env: AppEnv,
  input: {
    ownerName: string;
    businessName: string;
    ownerPhone: string;
    ownerEmail: string;
    industry: string;
    selectedTier: AgencyTier;
    idempotencyKey?: string;
  },
  meta: RequestMeta,
  opts?: AgencyExecOpts
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `agency_pilot:${meta.ipHash}`, 8, 600);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many pilot checkout attempts. Please wait a few minutes.');
  }

  const ownerPhoneE164 = normalizePhoneE164(input.ownerPhone);
  if (!/^254[17]\d{8}$/.test(ownerPhoneE164)) {
    throw new AppError(
      400,
      'INVALID_MPESA_PHONE',
      'Provide a valid Kenyan M-Pesa mobile number (07XXXXXXXX, 01XXXXXXXX, or 2547XXXXXXXX).'
    );
  }

  // Idempotent replay protection on double-click / client retry
  if (input.idempotencyKey) {
    const existing = await env.DB.prepare(
      `SELECT * FROM agency_pilots WHERE idempotency_key = ? LIMIT 1`
    )
      .bind(input.idempotencyKey)
      .first<AgencyPilotRow>();

    if (existing) {
      const latestAttempt = await env.DB.prepare(
        `SELECT * FROM agency_payment_attempts WHERE pilot_id = ? ORDER BY created_at DESC LIMIT 1`
      )
        .bind(existing.id)
        .first<AgencyPaymentAttemptRow>();

      return {
        ok: true as const,
        idempotentReplay: true,
        pilotId: existing.id,
        pilotRef: existing.pilot_ref,
        selectedTier: existing.selected_tier,
        amountKes: existing.pilot_deposit_kes,
        monthlyRetainerKes: existing.monthly_retainer_kes,
        paymentStatus: existing.payment_status,
        stkDispatched: latestAttempt?.mode === 'daraja_live',
        mode: latestAttempt?.mode ?? 'awaiting_daraja_config',
        checkoutRequestId: latestAttempt?.checkout_request_id ?? null,
        nextBillingDate: existing.next_billing_date,
        message:
          latestAttempt?.result_desc ||
          `Pilot ${existing.pilot_ref} is already initialized.`,
      };
    }
  }

  const tierPricing = AGENCY_TIER_CATALOG[input.selectedTier];
  const pilotId = `apl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const pilotRef = generateAgencyRef('PLT');
  const attemptId = `apa_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const leadId = `ald_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const leadRef = generateAgencyRef('LD');
  const nextBillingDate = addDaysYmd(14);
  const nowIso = new Date().toISOString();

  let checkoutRequestId = `AG_CO_${Date.now()}_${randomHex(4).toUpperCase()}`;
  let merchantRequestId = `AG_MR_${randomHex(6).toUpperCase()}`;
  let mode: 'daraja_live' | 'awaiting_daraja_config' = 'awaiting_daraja_config';
  let paymentStatus: AgencyPilotPaymentStatus = 'pending_stk';
  let stkDispatched = false;
  let customerMessage =
    `Pilot ${pilotRef} reserved in 7Star Labs Cloud. Direct Safaricom STK Push is awaiting shortcode activation — proceed to 48-Hour Onboarding Intake or settle directly via Executive Desk (+254 758 667 974).`;

  if (isAgencyDarajaConfigured(env)) {
    const stk = await dispatchDarajaStkPush(
      env,
      {
        phoneE164: ownerPhoneE164,
        amountKes: AGENCY_PILOT_DEPOSIT_KES,
        accountRef: pilotRef,
        description: `7Star Labs Pilot ${input.selectedTier}`.slice(0, 32),
      },
      opts?.fetchImpl
    );
    checkoutRequestId = stk.checkoutRequestId;
    merchantRequestId = stk.merchantRequestId;
    mode = 'daraja_live';
    paymentStatus = 'stk_sent';
    stkDispatched = true;
    customerMessage = stk.customerMessage;
  }

  // Atomic D1 batch: create CRM lead record + Pilot record + Payment Attempt
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO agency_leads (
         id, lead_ref, full_name, phone_e164, business_name, industry, stage,
         estimated_deal_kes, follow_up_step, last_message, source, ip_hash, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'pilot_started', ?, 0, ?, 'paid_pilot_checkout', ?, ?, ?)`
    ).bind(
      leadId,
      leadRef,
      input.ownerName,
      ownerPhoneE164,
      input.businessName,
      input.industry,
      tierPricing.setupKes,
      `Initiated KES ${AGENCY_PILOT_DEPOSIT_KES.toLocaleString('en-KE')} 14-Day Paid Pilot (${input.selectedTier}) • Ref ${pilotRef}`,
      meta.ipHash,
      nowIso,
      nowIso
    ),
    env.DB.prepare(
      `INSERT INTO agency_pilots (
         id, pilot_ref, idempotency_key, owner_name, business_name, owner_phone_e164, owner_email,
         industry, selected_tier, pilot_deposit_kes, setup_fee_kes, monthly_retainer_kes,
         payment_status, paid_amount_kes, onboarding_status, next_billing_date, lead_id, ip_hash,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'awaiting_intake', ?, ?, ?, ?, ?)`
    ).bind(
      pilotId,
      pilotRef,
      input.idempotencyKey ?? null,
      input.ownerName,
      input.businessName,
      ownerPhoneE164,
      input.ownerEmail,
      input.industry,
      input.selectedTier,
      AGENCY_PILOT_DEPOSIT_KES,
      tierPricing.setupKes,
      tierPricing.monthlyRetainerKes,
      paymentStatus,
      nextBillingDate,
      leadId,
      meta.ipHash,
      nowIso,
      nowIso
    ),
    env.DB.prepare(
      `INSERT INTO agency_payment_attempts (
         id, pilot_id, pilot_ref, charge_type, provider, mode, checkout_request_id, merchant_request_id,
         phone_e164, expected_amount_kes, paid_amount_kes, mpesa_receipt, status, result_desc,
         created_at, updated_at
       ) VALUES (?, ?, ?, 'pilot_deposit', 'mpesa_daraja', ?, ?, ?, ?, ?, 0, '', 'initiated', ?, ?, ?)`
    ).bind(
      attemptId,
      pilotId,
      pilotRef,
      mode,
      checkoutRequestId,
      merchantRequestId,
      ownerPhoneE164,
      AGENCY_PILOT_DEPOSIT_KES,
      customerMessage,
      nowIso,
      nowIso
    ),
  ]);

  logEvent('info', 'agency_pilot_checkout_created', {
    requestId: meta.requestId,
    pilotRef,
    selectedTier: input.selectedTier,
    mode,
    stkDispatched,
  });

  runDeferred(
    opts,
    Promise.allSettled([
      notifySuperAdminsAgencyEvent(
        env,
        {
          title: `New KES ${AGENCY_PILOT_DEPOSIT_KES.toLocaleString('en-KE')} Pilot • ${input.businessName}`,
          body: `${input.ownerName} (${input.selectedTier}) • ${stkDispatched ? 'STK Sent' : 'Reserved'} • ${pilotRef}`,
          tag: `agency-pilot-${pilotRef}`,
          url: 'https://7starlabs.com/pilot/?tab=crm',
          urgency: 'high',
        },
        opts?.fetchImpl
      ),
      mirrorAgencyEventOptional(
        env,
        'agency.pilot_initiated',
        {
          pilotRef,
          ownerName: input.ownerName,
          businessName: input.businessName,
          ownerPhone: ownerPhoneE164,
          ownerEmail: input.ownerEmail,
          industry: input.industry,
          selectedTier: input.selectedTier,
          amountKes: AGENCY_PILOT_DEPOSIT_KES,
          mode,
          stkDispatched,
        },
        opts?.fetchImpl
      ),
    ])
  );

  return {
    ok: true as const,
    idempotentReplay: false,
    pilotId,
    pilotRef,
    selectedTier: input.selectedTier,
    amountKes: AGENCY_PILOT_DEPOSIT_KES,
    monthlyRetainerKes: tierPricing.monthlyRetainerKes,
    paymentStatus,
    stkDispatched,
    mode,
    checkoutRequestId,
    nextBillingDate,
    message: customerMessage,
  };
}

// ---------------------------------------------------------------------------
// 4. Public Non-PII Pilot Payment Status Poller (GET /v1/agency/pilots/:ref/status)
// ---------------------------------------------------------------------------
export async function getPublicAgencyPilotStatus(
  env: AppEnv,
  rawPilotRef: string,
  meta: RequestMeta
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `agency_status:${meta.ipHash}`, 60, 60);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many status polls. Please slow down.');
  }

  const pilotRef = rawPilotRef.trim().toUpperCase();
  if (!/^PLT-[A-Z0-9-]{4,32}$/.test(pilotRef)) {
    throw new AppError(400, 'INVALID_PILOT_REF', 'Invalid Pilot Reference format.');
  }

  const pilot = await env.DB.prepare(
    `SELECT id, pilot_ref, selected_tier, pilot_deposit_kes, monthly_retainer_kes,
            payment_status, mpesa_receipt, paid_amount_kes, paid_at, onboarding_status, next_billing_date
     FROM agency_pilots
     WHERE pilot_ref = ? LIMIT 1`
  )
    .bind(pilotRef)
    .first<Partial<AgencyPilotRow>>();

  if (!pilot || !pilot.id) {
    throw new AppError(404, 'PILOT_NOT_FOUND', `Pilot reference '${pilotRef}' was not found.`);
  }

  const latestAttempt = await env.DB.prepare(
    `SELECT mode, status, result_code, result_desc, mpesa_receipt, updated_at
     FROM agency_payment_attempts
     WHERE pilot_id = ?
     ORDER BY created_at DESC LIMIT 1`
  )
    .bind(pilot.id)
    .first<{
      mode: string;
      status: string;
      result_code: number | null;
      result_desc: string;
      mpesa_receipt: string;
      updated_at: string;
    }>();

  return {
    ok: true as const,
    pilotRef: pilot.pilot_ref,
    selectedTier: pilot.selected_tier,
    pilotDepositKes: pilot.pilot_deposit_kes,
    monthlyRetainerKes: pilot.monthly_retainer_kes,
    paymentStatus: pilot.payment_status,
    mpesaReceipt: pilot.mpesa_receipt ?? null,
    paidAmountKes: pilot.paid_amount_kes ?? 0,
    paidAt: pilot.paid_at ?? null,
    onboardingStatus: pilot.onboarding_status,
    nextBillingDate: pilot.next_billing_date,
    latestAttempt: latestAttempt ?? null,
  };
}

// ---------------------------------------------------------------------------
// 5. 48-Hour Client Onboarding Launch Kit (POST /v1/agency action='submit_onboarding')
// ---------------------------------------------------------------------------
export async function submitAgencyOnboarding(
  env: AppEnv,
  input: {
    pilotRef: string;
    businessWhatsapp: string;
    mpesaTillOrPaybill: string;
    hoursAndLocation: string;
    servicesCatalog: string;
    brandNotes: string;
  },
  meta: RequestMeta,
  opts?: AgencyExecOpts
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `agency_onboard:${meta.ipHash}`, 10, 600);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many onboarding submissions. Please wait a few minutes.');
  }

  const pilot = await env.DB.prepare(
    `SELECT id, pilot_ref, business_name, owner_name, onboarding_status FROM agency_pilots WHERE pilot_ref = ? LIMIT 1`
  )
    .bind(input.pilotRef)
    .first<Pick<AgencyPilotRow, 'id' | 'pilot_ref' | 'business_name' | 'owner_name' | 'onboarding_status'>>();

  if (!pilot) {
    throw new AppError(
      404,
      'PILOT_NOT_FOUND',
      `Pilot Reference '${input.pilotRef}' was not found. Complete Tab 1 first to generate your Pilot Ref.`
    );
  }

  const kitId = `aob_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();
  const nextStatus: AgencyOnboardingStatus =
    pilot.onboarding_status === 'awaiting_intake' ? 'intake_submitted' : pilot.onboarding_status;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO agency_onboarding_kits (
         id, pilot_id, pilot_ref, business_whatsapp, mpesa_till_or_paybill,
         hours_and_location, services_catalog, brand_notes, submitted_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pilot_id) DO UPDATE SET
         business_whatsapp = excluded.business_whatsapp,
         mpesa_till_or_paybill = excluded.mpesa_till_or_paybill,
         hours_and_location = excluded.hours_and_location,
         services_catalog = excluded.services_catalog,
         brand_notes = excluded.brand_notes,
         updated_at = excluded.updated_at`
    ).bind(
      kitId,
      pilot.id,
      pilot.pilot_ref,
      input.businessWhatsapp,
      input.mpesaTillOrPaybill,
      input.hoursAndLocation,
      input.servicesCatalog,
      input.brandNotes,
      nowIso,
      nowIso
    ),
    env.DB.prepare(
      `UPDATE agency_pilots SET onboarding_status = ?, updated_at = ? WHERE id = ?`
    ).bind(nextStatus, nowIso, pilot.id),
  ]);

  logEvent('info', 'agency_onboarding_submitted', {
    requestId: meta.requestId,
    pilotRef: pilot.pilot_ref,
    businessName: pilot.business_name,
  });

  runDeferred(
    opts,
    Promise.allSettled([
      notifySuperAdminsAgencyEvent(
        env,
        {
          title: `48h Launch Kit Ready • ${pilot.business_name}`,
          body: `Pilot ${pilot.pilot_ref} submitted WhatsApp (${input.businessWhatsapp}) & M-Pesa (${input.mpesaTillOrPaybill}).`,
          tag: `agency-onboard-${pilot.pilot_ref}`,
          url: 'https://7starlabs.com/pilot/?tab=crm',
          urgency: 'high',
        },
        opts?.fetchImpl
      ),
      mirrorAgencyEventOptional(
        env,
        'agency.onboarding_submitted',
        {
          pilotRef: pilot.pilot_ref,
          businessName: pilot.business_name,
          businessWhatsapp: input.businessWhatsapp,
          mpesaTillOrPaybill: input.mpesaTillOrPaybill,
          hoursAndLocation: input.hoursAndLocation,
        },
        opts?.fetchImpl
      ),
    ])
  );

  return {
    ok: true as const,
    pilotRef: pilot.pilot_ref,
    onboardingStatus: nextStatus,
    message: `48-Hour Launch Kit saved for ${pilot.pilot_ref}.`,
  };
}

// ---------------------------------------------------------------------------
// 6. Executive CRM Dashboard, Pilot Updates & 1-Click Retainer STK
// ---------------------------------------------------------------------------
export async function getAgencyCrmDashboard(env: AppEnv) {
  const [pilotsRes, leadsRes, kpiLeads, kpiPilots] = await Promise.all([
    env.DB.prepare(
      `SELECT p.*, k.business_whatsapp, k.mpesa_till_or_paybill, k.hours_and_location
       FROM agency_pilots p
       LEFT JOIN agency_onboarding_kits k ON k.pilot_id = p.id
       ORDER BY p.created_at DESC
       LIMIT 100`
    ).all<
      AgencyPilotRow & {
        business_whatsapp: string | null;
        mpesa_till_or_paybill: string | null;
        hours_and_location: string | null;
      }
    >(),
    env.DB.prepare(
      `SELECT * FROM agency_leads ORDER BY created_at DESC LIMIT 100`
    ).all<AgencyLeadRow>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS total_leads,
              COALESCE(SUM(CASE WHEN stage != 'lost' THEN estimated_deal_kes ELSE 0 END), 0) AS pipeline_kes
       FROM agency_leads`
    ).first<{ total_leads: number; pipeline_kes: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS total_pilots,
              COALESCE(SUM(CASE WHEN payment_status IN ('paid', 'active_retainer') THEN 1 ELSE 0 END), 0) AS paid_pilots,
              COALESCE(SUM(CASE WHEN payment_status IN ('paid', 'active_retainer') THEN monthly_retainer_kes ELSE 0 END), 0) AS monthly_retainer_kes,
              COALESCE(SUM(paid_amount_kes), 0) AS collected_kes
       FROM agency_pilots`
    ).first<{
      total_pilots: number;
      paid_pilots: number;
      monthly_retainer_kes: number;
      collected_kes: number;
    }>(),
  ]);

  return {
    ok: true as const,
    darajaConfigured: isAgencyDarajaConfigured(env),
    kpis: {
      totalLeads: kpiLeads?.total_leads ?? 0,
      pipelineKes: kpiLeads?.pipeline_kes ?? 0,
      totalPilots: kpiPilots?.total_pilots ?? 0,
      paidPilots: kpiPilots?.paid_pilots ?? 0,
      monthlyRetainerKes: kpiPilots?.monthly_retainer_kes ?? 0,
      collectedKes: kpiPilots?.collected_kes ?? 0,
    },
    pilots: pilotsRes.results.map((p) => ({
      id: p.id,
      pilotRef: p.pilot_ref,
      ownerName: p.owner_name,
      businessName: p.business_name,
      ownerPhone: p.owner_phone_e164,
      ownerEmail: p.owner_email,
      industry: p.industry,
      selectedTier: p.selected_tier,
      pilotDepositKes: p.pilot_deposit_kes,
      setupFeeKes: p.setup_fee_kes,
      monthlyRetainerKes: p.monthly_retainer_kes,
      paymentStatus: p.payment_status,
      mpesaReceipt: p.mpesa_receipt,
      paidAmountKes: p.paid_amount_kes,
      paidAt: p.paid_at,
      onboardingStatus: p.onboarding_status,
      nextBillingDate: p.next_billing_date,
      businessWhatsapp: p.business_whatsapp,
      mpesaTillOrPaybill: p.mpesa_till_or_paybill,
      hoursAndLocation: p.hours_and_location,
      createdAt: p.created_at,
    })),
    leads: leadsRes.results.map((l) => ({
      id: l.id,
      leadRef: l.lead_ref,
      fullName: l.full_name,
      phone: l.phone_e164,
      businessName: l.business_name,
      industry: l.industry,
      stage: l.stage,
      estimatedDealKes: l.estimated_deal_kes,
      followUpStep: l.follow_up_step,
      lastMessage: l.last_message,
      source: l.source,
      createdAt: l.created_at,
    })),
  };
}

export async function updateAgencyPilotStatus(
  env: AppEnv,
  input: {
    pilotRef: string;
    paymentStatus?: AgencyPilotPaymentStatus;
    onboardingStatus?: AgencyOnboardingStatus;
    mpesaReceipt?: string;
  },
  meta: RequestMeta
) {
  const pilot = await env.DB.prepare(`SELECT * FROM agency_pilots WHERE pilot_ref = ? LIMIT 1`)
    .bind(input.pilotRef)
    .first<AgencyPilotRow>();

  if (!pilot) {
    throw new AppError(404, 'PILOT_NOT_FOUND', `Pilot '${input.pilotRef}' was not found.`);
  }

  const nowIso = new Date().toISOString();
  const nextPaymentStatus = input.paymentStatus ?? pilot.payment_status;
  const nextOnboardingStatus = input.onboardingStatus ?? pilot.onboarding_status;
  const nextReceipt = input.mpesaReceipt ?? pilot.mpesa_receipt;

  let nextPaidAmount = pilot.paid_amount_kes;
  let nextPaidAt = pilot.paid_at;
  let nextBillingDate = pilot.next_billing_date;

  if ((nextPaymentStatus === 'paid' || nextPaymentStatus === 'active_retainer') && nextPaidAmount === 0) {
    nextPaidAmount = pilot.pilot_deposit_kes;
    nextPaidAt = nowIso;
    nextBillingDate = addDaysYmd(14);
  }

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE agency_pilots
       SET payment_status = ?, onboarding_status = ?, mpesa_receipt = ?,
           paid_amount_kes = ?, paid_at = ?, next_billing_date = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      nextPaymentStatus,
      nextOnboardingStatus,
      nextReceipt,
      nextPaidAmount,
      nextPaidAt,
      nextBillingDate,
      nowIso,
      pilot.id
    ),
  ];

  if (pilot.lead_id && nextPaymentStatus === 'active_retainer') {
    stmts.push(
      env.DB.prepare(`UPDATE agency_leads SET stage = 'won', updated_at = ? WHERE id = ?`).bind(
        nowIso,
        pilot.lead_id
      )
    );
  }

  await env.DB.batch(stmts);

  logEvent('info', 'agency_pilot_status_updated', {
    requestId: meta.requestId,
    pilotRef: pilot.pilot_ref,
    paymentStatus: nextPaymentStatus,
    onboardingStatus: nextOnboardingStatus,
  });

  return {
    ok: true as const,
    pilotRef: pilot.pilot_ref,
    paymentStatus: nextPaymentStatus,
    onboardingStatus: nextOnboardingStatus,
    mpesaReceipt: nextReceipt,
    paidAmountKes: nextPaidAmount,
    nextBillingDate,
  };
}

export async function sendAgencyRetainerStk(
  env: AppEnv,
  input: {
    pilotRef: string;
    phoneOverride?: string;
  },
  meta: RequestMeta,
  opts?: AgencyExecOpts
) {
  const pilot = await env.DB.prepare(`SELECT * FROM agency_pilots WHERE pilot_ref = ? LIMIT 1`)
    .bind(input.pilotRef)
    .first<AgencyPilotRow>();

  if (!pilot) {
    throw new AppError(404, 'PILOT_NOT_FOUND', `Pilot '${input.pilotRef}' was not found.`);
  }

  const targetPhone = normalizePhoneE164(input.phoneOverride || pilot.owner_phone_e164);
  if (!/^254[17]\d{8}$/.test(targetPhone)) {
    throw new AppError(400, 'INVALID_MPESA_PHONE', 'Pilot phone is not a valid Kenyan M-Pesa number.');
  }

  // Server-authoritative monthly retainer amount
  const amountKes = pilot.monthly_retainer_kes;
  const stk = await dispatchDarajaStkPush(
    env,
    {
      phoneE164: targetPhone,
      amountKes,
      accountRef: pilot.pilot_ref,
      description: `7Star Retainer ${pilot.selected_tier}`.slice(0, 32),
    },
    opts?.fetchImpl
  );

  const attemptId = `apa_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO agency_payment_attempts (
       id, pilot_id, pilot_ref, charge_type, provider, mode, checkout_request_id, merchant_request_id,
       phone_e164, expected_amount_kes, paid_amount_kes, mpesa_receipt, status, result_desc,
       created_at, updated_at
     ) VALUES (?, ?, ?, 'monthly_retainer', 'mpesa_daraja', 'daraja_live', ?, ?, ?, ?, 0, '', 'initiated', ?, ?, ?)`
  )
    .bind(
      attemptId,
      pilot.id,
      pilot.pilot_ref,
      stk.checkoutRequestId,
      stk.merchantRequestId,
      targetPhone,
      amountKes,
      stk.customerMessage,
      nowIso,
      nowIso
    )
    .run();

  logEvent('info', 'agency_retainer_stk_sent', {
    requestId: meta.requestId,
    pilotRef: pilot.pilot_ref,
    amountKes,
    checkoutRequestId: stk.checkoutRequestId,
  });

  return {
    ok: true as const,
    pilotRef: pilot.pilot_ref,
    phone: targetPhone,
    amount: amountKes,
    checkoutRequestId: stk.checkoutRequestId,
    message: stk.customerMessage,
  };
}

export async function updateAgencyLead(
  env: AppEnv,
  input: {
    leadRef: string;
    stage?: AgencyLeadStage;
    followUpStep?: number;
    estimatedDealKes?: number;
  }
) {
  const lead = await env.DB.prepare(`SELECT * FROM agency_leads WHERE lead_ref = ? LIMIT 1`)
    .bind(input.leadRef)
    .first<AgencyLeadRow>();
  if (!lead) {
    throw new AppError(404, 'LEAD_NOT_FOUND', `Lead '${input.leadRef}' was not found.`);
  }

  const nowIso = new Date().toISOString();
  const stage = input.stage ?? lead.stage;
  const followUpStep = input.followUpStep ?? lead.follow_up_step;
  const estimatedDealKes = input.estimatedDealKes ?? lead.estimated_deal_kes;

  await env.DB.prepare(
    `UPDATE agency_leads SET stage = ?, follow_up_step = ?, estimated_deal_kes = ?, updated_at = ? WHERE id = ?`
  )
    .bind(stage, followUpStep, estimatedDealKes, nowIso, lead.id)
    .run();

  return { ok: true as const, leadRef: lead.lead_ref, stage, followUpStep, estimatedDealKes };
}

// ---------------------------------------------------------------------------
// 7. Safaricom Daraja STK Callback Webhook (Zero-Trust, Pay-First, Idempotent)
// ---------------------------------------------------------------------------
export async function handleAgencyDarajaCallback(
  env: AppEnv,
  providedToken: string | undefined,
  payload: {
    Body: {
      stkCallback: {
        MerchantRequestID: string;
        CheckoutRequestID: string;
        ResultCode: number;
        ResultDesc: string;
        CallbackMetadata?: { Item: Array<{ Name: string; Value?: string | number }> };
      };
    };
  },
  meta: RequestMeta,
  opts?: AgencyExecOpts
) {
  const expectedToken = (env.AGENCY_MPESA_WEBHOOK_SECRET ?? '').trim();
  if (!expectedToken) {
    throw new AppError(503, 'WEBHOOK_SECRET_UNCONFIGURED', 'Agency M-Pesa webhook secret is not configured.');
  }
  if (!providedToken || !(await timingSafeEqualStr(providedToken, expectedToken))) {
    throw new AppError(401, 'INVALID_WEBHOOK_TOKEN', 'Invalid agency M-Pesa webhook token.');
  }

  const cb = payload.Body.stkCallback;
  const rawJson = JSON.stringify(payload).slice(0, 4000);
  const nowIso = new Date().toISOString();

  const attempt = await env.DB.prepare(
    `SELECT * FROM agency_payment_attempts WHERE checkout_request_id = ? LIMIT 1`
  )
    .bind(cb.CheckoutRequestID)
    .first<AgencyPaymentAttemptRow>();

  if (!attempt) {
    throw new AppError(
      404,
      'PAYMENT_ATTEMPT_NOT_FOUND',
      `CheckoutRequestID '${cb.CheckoutRequestID}' not found in agency payment attempts.`
    );
  }

  // Idempotent replay protection
  if (attempt.status === 'settled') {
    return {
      ResultCode: 0,
      ResultDesc: 'Accepted (idempotent replay)',
      idempotentReplay: true,
      pilotRef: attempt.pilot_ref,
      mpesaReceipt: attempt.mpesa_receipt,
    };
  }

  // Non-zero ResultCode -> cancelled or failed -> NEVER mark pilot paid!
  if (cb.ResultCode !== 0) {
    const failStatus = cb.ResultCode === 1032 ? 'cancelled' : 'failed';
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE agency_payment_attempts
         SET status = ?, result_code = ?, result_desc = ?, raw_callback_json = ?, updated_at = ?
         WHERE id = ?`
      ).bind(failStatus, cb.ResultCode, cb.ResultDesc, rawJson, nowIso, attempt.id),
    ];

    if (attempt.charge_type === 'pilot_deposit') {
      stmts.push(
        env.DB.prepare(
          `UPDATE agency_pilots
           SET payment_status = ?, updated_at = ?
           WHERE id = ? AND payment_status IN ('pending_stk', 'stk_sent')`
        ).bind(failStatus, nowIso, attempt.pilot_id)
      );
    }

    await env.DB.batch(stmts);

    return {
      ResultCode: 0,
      ResultDesc: `Recorded non-success callback (${failStatus})`,
      settled: false,
      status: failStatus,
      pilotRef: attempt.pilot_ref,
    };
  }

  const metaMap = new Map<string, string | number | undefined>();
  for (const it of cb.CallbackMetadata?.Item ?? []) {
    metaMap.set(it.Name, it.Value);
  }
  const paidAmountKes = Math.round(Number(metaMap.get('Amount') ?? 0));
  const mpesaReceipt = String(metaMap.get('MpesaReceiptNumber') ?? '')
    .trim()
    .toUpperCase();

  if (!mpesaReceipt || mpesaReceipt.length < 4) {
    throw new AppError(400, 'MISSING_MPESA_RECEIPT', 'Daraja success callback is missing MpesaReceiptNumber.');
  }

  // Server-side pay-first amount verification (paid >= expected)
  if (paidAmountKes < attempt.expected_amount_kes) {
    await env.DB.prepare(
      `UPDATE agency_payment_attempts
       SET status = 'underpaid', paid_amount_kes = ?, mpesa_receipt = '', result_code = 0,
           result_desc = ?, raw_callback_json = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(
        paidAmountKes,
        `Underpayment rejected: received KES ${paidAmountKes}, expected KES ${attempt.expected_amount_kes} (ref ${mpesaReceipt})`,
        rawJson,
        nowIso,
        attempt.id
      )
      .run();

    throw new AppError(
      422,
      'UNDERPAYMENT_REJECTED',
      `Pay-first rule violated: paid KES ${paidAmountKes} < expected KES ${attempt.expected_amount_kes}.`,
      { expectedAmountKes: attempt.expected_amount_kes, paidAmountKes, mpesaReceipt }
    );
  }

  // Duplicate receipt replay check across all attempts
  const dupReceipt = await env.DB.prepare(
    `SELECT id, pilot_id, pilot_ref FROM agency_payment_attempts WHERE mpesa_receipt = ? LIMIT 1`
  )
    .bind(mpesaReceipt)
    .first<{ id: string; pilot_id: string; pilot_ref: string }>();

  if (dupReceipt) {
    if (dupReceipt.id === attempt.id) {
      return {
        ResultCode: 0,
        ResultDesc: 'Accepted (idempotent replay)',
        idempotentReplay: true,
        pilotRef: attempt.pilot_ref,
        mpesaReceipt,
      };
    }
    throw new AppError(
      409,
      'DUPLICATE_RECEIPT',
      `M-Pesa receipt '${mpesaReceipt}' was already reconciled on pilot '${dupReceipt.pilot_ref}'.`
    );
  }

  const pilot = await env.DB.prepare(`SELECT * FROM agency_pilots WHERE id = ? LIMIT 1`)
    .bind(attempt.pilot_id)
    .first<AgencyPilotRow>();

  if (!pilot) {
    throw new AppError(404, 'PILOT_NOT_FOUND', 'Pilot linked to payment attempt no longer exists.');
  }

  const nextPaymentStatus: AgencyPilotPaymentStatus =
    attempt.charge_type === 'monthly_retainer' ? 'active_retainer' : 'paid';
  const nextBillingDate =
    attempt.charge_type === 'monthly_retainer' ? addDaysYmd(30) : addDaysYmd(14);
  const nextLeadStage: AgencyLeadStage =
    attempt.charge_type === 'monthly_retainer' ? 'won' : 'pilot_started';

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE agency_payment_attempts
       SET status = 'settled', paid_amount_kes = ?, mpesa_receipt = ?, result_code = 0,
           result_desc = ?, raw_callback_json = ?, updated_at = ?
       WHERE id = ?`
    ).bind(paidAmountKes, mpesaReceipt, cb.ResultDesc || 'Success', rawJson, nowIso, attempt.id),
    env.DB.prepare(
      `UPDATE agency_pilots
       SET payment_status = ?, mpesa_receipt = ?, paid_amount_kes = paid_amount_kes + ?,
           paid_at = COALESCE(paid_at, ?), next_billing_date = ?, updated_at = ?
       WHERE id = ?`
    ).bind(nextPaymentStatus, mpesaReceipt, paidAmountKes, nowIso, nextBillingDate, nowIso, pilot.id),
  ];

  if (pilot.lead_id) {
    stmts.push(
      env.DB.prepare(`UPDATE agency_leads SET stage = ?, updated_at = ? WHERE id = ?`).bind(
        nextLeadStage,
        nowIso,
        pilot.lead_id
      )
    );
  }

  await env.DB.batch(stmts);

  logEvent('info', 'agency_mpesa_callback_settled', {
    requestId: meta.requestId,
    pilotRef: pilot.pilot_ref,
    chargeType: attempt.charge_type,
    paidAmountKes,
    mpesaReceipt,
  });

  runDeferred(
    opts,
    Promise.allSettled([
      notifySuperAdminsAgencyEvent(
        env,
        {
          title: `M-Pesa CONFIRMED • KES ${paidAmountKes.toLocaleString('en-KE')}`,
          body: `${pilot.business_name} (${pilot.pilot_ref}) • Receipt ${mpesaReceipt} • ${
            attempt.charge_type === 'monthly_retainer' ? 'Monthly Retainer' : '14-Day Paid Pilot'
          }`,
          tag: `agency-paid-${mpesaReceipt}`,
          url: 'https://7starlabs.com/pilot/?tab=crm',
          urgency: 'high',
        },
        opts?.fetchImpl
      ),
      mirrorAgencyEventOptional(
        env,
        'agency.payment_settled',
        {
          pilotRef: pilot.pilot_ref,
          businessName: pilot.business_name,
          chargeType: attempt.charge_type,
          paidAmountKes,
          mpesaReceipt,
          paymentStatus: nextPaymentStatus,
        },
        opts?.fetchImpl
      ),
    ])
  );

  return {
    ResultCode: 0,
    ResultDesc: 'Accepted',
    settled: true,
    pilotRef: pilot.pilot_ref,
    paymentStatus: nextPaymentStatus,
    paidAmountKes,
    mpesaReceipt,
    nextBillingDate,
  };
}
