/**
 * Kadi Sprint 4 — Named Per-Cashier Staff PINs (Shift Accountability) &
 * Automated Pay-First M-Pesa STK Push / Ratiba / C2B Paybill / Pesapal KES SaaS Subscription Billing.
 */

import {
  KadiSaasBillingWebhookSchema,
  normalizePhoneMatchKey,
  type KadiSaasBillingCycle,
  type KadiSaasBillingRail,
  type KadiSaasPaidPlan,
  type KadiStaffRole,
} from './contracts.ts';
import type { FetchLike } from './fifoExpiryPipeline.ts';
import { withOutboundTimeout } from './webPushDelivery.ts';
import type { KadiD1DatabaseLike } from './workerApi.ts';

const DAY_SEC = 86_400;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface SaasPlanSpec {
  readonly tier: KadiSaasPaidPlan;
  readonly label: string;
  readonly monthlyKes: number;
  readonly annualKes: number;
  readonly msgQuotaLimit: number;
  readonly maxNamedStaff: number;
}

export const KADI_SAAS_PLANS: Readonly<Record<KadiSaasPaidPlan, SaasPlanSpec>> = {
  duka: {
    tier: 'duka',
    label: 'Duka Starter',
    monthlyKes: 1_500,
    annualKes: 15_000,
    msgQuotaLimit: 50,
    maxNamedStaff: 3,
  },
  biashara: {
    tier: 'biashara',
    label: 'Biashara Growth',
    monthlyKes: 4_500,
    annualKes: 45_000,
    msgQuotaLimit: 250,
    maxNamedStaff: 10,
  },
  enterprise: {
    tier: 'enterprise',
    label: 'Enterprise & Multi-Branch',
    monthlyKes: 9_500,
    annualKes: 95_000,
    msgQuotaLimit: 600,
    maxNamedStaff: 9_999,
  },
};

export function maxNamedStaffForPlanTier(planTier: string | undefined | null): number {
  const clean = (planTier ?? 'trial_paylock').toLowerCase();
  if (clean === 'enterprise') return KADI_SAAS_PLANS.enterprise.maxNamedStaff;
  if (clean === 'biashara') return KADI_SAAS_PLANS.biashara.maxNamedStaff;
  return KADI_SAAS_PLANS.duka.maxNamedStaff; // trial_paylock & duka allow up to 3 named staff + Owner PIN
}

export interface SaasBillingEnvLike {
  readonly DB: KadiD1DatabaseLike;
  readonly PAYMENT_WEBHOOK_SECRET?: string | undefined;
  readonly SAAS_BILLING_WEBHOOK_SECRET?: string | undefined;
  readonly N8N_DARAJA_STK_WEBHOOK_URL?: string | undefined;
  readonly N8N_PAYSTACK_CARD_WEBHOOK_URL?: string | undefined;
  readonly SAAS_MPESA_TILL?: string | undefined;
  readonly DARAJA_CONSUMER_KEY?: string | undefined;
  readonly DARAJA_CONSUMER_SECRET?: string | undefined;
  readonly DARAJA_SHORTCODE?: string | undefined;
  readonly DARAJA_PASSKEY?: string | undefined;
  readonly DARAJA_PARTY_B?: string | undefined;
  readonly DARAJA_TX_TYPE?: string | undefined;
  readonly DARAJA_ENV?: string | undefined;
  readonly SAAS_MPESA_PAYBILL?: string | undefined;
  readonly SAAS_PESAPAL_CHECKOUT_URL?: string | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}

function randomShortCode(len: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of buf) s += ALPHABET[b % ALPHABET.length]!;
  return s;
}

function safeEqualAscii(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function capitalizeWord(w: string): string {
  return w ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : '';
}

// ---------------------------------------------------------------------------
// Pillar A: Named Per-Cashier Staff PINs & Shift Accountability
// ---------------------------------------------------------------------------

export interface StaffMemberSummaryRow {
  readonly id: number;
  readonly name: string;
  readonly role: KadiStaffRole;
  readonly active: boolean;
  readonly last_login_at: number | null;
  readonly created_at: number;
  readonly stamps_and_bills: number;
  readonly redemptions: number;
  readonly undos: number;
}

export async function listProgramStaffWithShiftMetrics(
  db: KadiD1DatabaseLike,
  programId: number
): Promise<{
  readonly staff: StaffMemberSummaryRow[];
  readonly masterPinActivity: {
    readonly stamps_and_bills: number;
    readonly redemptions: number;
    readonly undos: number;
  };
}> {
  const { results } = await db
    .prepare(
      `SELECT sm.id, sm.name, sm.role, sm.active, sm.last_login_at, sm.created_at,
              COALESCE(SUM(CASE WHEN t.type IN ('stamp','bill','prepaid_spend','punch_pass','verify_membership') AND t.undone=0 THEN 1 ELSE 0 END), 0) AS stamps_and_bills,
              COALESCE(SUM(CASE WHEN t.type IN ('redeem','redeem_points') AND t.undone=0 THEN 1 ELSE 0 END), 0) AS redemptions,
              COALESCE(SUM(CASE WHEN t.undone=1 THEN 1 ELSE 0 END), 0) AS undos
       FROM staff_members sm
       LEFT JOIN transactions t ON t.program_id = sm.program_id AND t.staff_member_id = sm.id
       WHERE sm.program_id = ?
       GROUP BY sm.id
       ORDER BY sm.active DESC, sm.id ASC`
    )
    .bind(programId)
    .all<{
      id: number;
      name: string;
      role: KadiStaffRole;
      active: number;
      last_login_at: number | null;
      created_at: number;
      stamps_and_bills: number;
      redemptions: number;
      undos: number;
    }>();

  const masterAgg = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN type IN ('stamp','bill','prepaid_spend','punch_pass','verify_membership') AND undone=0 THEN 1 ELSE 0 END), 0) AS stamps_and_bills,
         COALESCE(SUM(CASE WHEN type IN ('redeem','redeem_points') AND undone=0 THEN 1 ELSE 0 END), 0) AS redemptions,
         COALESCE(SUM(CASE WHEN undone=1 THEN 1 ELSE 0 END), 0) AS undos
       FROM transactions
       WHERE program_id = ? AND staff_member_id IS NULL AND type NOT LIKE 'breakage_%'`
    )
    .bind(programId)
    .first<{ stamps_and_bills: number; redemptions: number; undos: number }>();

  return {
    staff: results.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      active: Boolean(r.active),
      last_login_at: r.last_login_at,
      created_at: r.created_at,
      stamps_and_bills: Number(r.stamps_and_bills ?? 0),
      redemptions: Number(r.redemptions ?? 0),
      undos: Number(r.undos ?? 0),
    })),
    masterPinActivity: {
      stamps_and_bills: Number(masterAgg?.stamps_and_bills ?? 0),
      redemptions: Number(masterAgg?.redemptions ?? 0),
      undos: Number(masterAgg?.undos ?? 0),
    },
  };
}

export async function assertPinUniqueWithinProgram(params: {
  readonly db: KadiD1DatabaseLike;
  readonly programId: number;
  readonly masterPinHash: string;
  readonly masterPinSalt: string;
  readonly candidatePin: string;
  readonly pbkdf2Fn: (pin: string, salt: string) => Promise<string>;
  readonly excludeStaffId?: number | undefined;
}): Promise<void> {
  const vsMaster = await params.pbkdf2Fn(params.candidatePin, params.masterPinSalt);
  if (safeEqualAscii(vsMaster, params.masterPinHash)) {
    throw Object.assign(
      new Error('That PIN matches the venue Master Owner PIN — assign each staff member their own unique 4–8 digit PIN'),
      { status: 409 }
    );
  }

  const { results: peers } = await params.db
    .prepare('SELECT id, name, pin_hash, pin_salt FROM staff_members WHERE program_id=? AND active=1')
    .bind(params.programId)
    .all<{ id: number; name: string; pin_hash: string; pin_salt: string }>();

  for (const peer of peers) {
    if (params.excludeStaffId !== undefined && peer.id === params.excludeStaffId) continue;
    const h = await params.pbkdf2Fn(params.candidatePin, peer.pin_salt);
    if (safeEqualAscii(h, peer.pin_hash)) {
      throw Object.assign(
        new Error(`That PIN is already assigned to ${peer.name} — give each cashier/waiter a unique 4–8 digit PIN`),
        { status: 409 }
      );
    }
  }
}

export async function authenticateVenueStaffPin(params: {
  readonly db: KadiD1DatabaseLike;
  readonly programId: number;
  readonly masterPinHash: string;
  readonly masterPinSalt: string;
  readonly submittedPin: string;
  readonly pbkdf2Fn: (pin: string, salt: string) => Promise<string>;
  readonly nowUnixSec: number;
}): Promise<{
  readonly matched: boolean;
  readonly staffMemberId: number | null;
  readonly staffName: string;
  readonly staffRole: KadiStaffRole;
}> {
  // 1. Check active named staff members first
  const { results: staffRows } = await params.db
    .prepare('SELECT id, name, role, pin_hash, pin_salt FROM staff_members WHERE program_id=? AND active=1 ORDER BY id ASC')
    .bind(params.programId)
    .all<{ id: number; name: string; role: KadiStaffRole; pin_hash: string; pin_salt: string }>();

  for (const sm of staffRows) {
    const attempt = await params.pbkdf2Fn(params.submittedPin, sm.pin_salt);
    if (safeEqualAscii(attempt, sm.pin_hash)) {
      await params.db
        .prepare('UPDATE staff_members SET last_login_at=? WHERE id=?')
        .bind(params.nowUnixSec, sm.id)
        .run();
      return {
        matched: true,
        staffMemberId: sm.id,
        staffName: `${sm.name} (${capitalizeWord(sm.role)})`,
        staffRole: sm.role,
      };
    }
  }

  // 2. Fall back to Master Venue Owner PIN
  const masterAttempt = await params.pbkdf2Fn(params.submittedPin, params.masterPinSalt);
  if (safeEqualAscii(masterAttempt, params.masterPinHash)) {
    return {
      matched: true,
      staffMemberId: null,
      staffName: 'Owner / Master PIN',
      staffRole: 'manager',
    };
  }

  return {
    matched: false,
    staffMemberId: null,
    staffName: '',
    staffRole: 'cashier',
  };
}

// ---------------------------------------------------------------------------
// Pillar B: Automated Pay-First M-Pesa STK / Ratiba / Paybill / Pesapal KES Billing
// ---------------------------------------------------------------------------

function formatDarajaNairobiTimestamp(unixSec: number): string {
  const eatMs = unixSec * 1000 + 3 * 3600 * 1000;
  const iso = new Date(eatMs).toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ in EAT
  return iso.slice(0, 19).replace(/[-:T]/g, '');
}

export async function computeSaasStkIntentSig(
  hmacFn: (secret: string, msg: string) => Promise<string>,
  secret: string,
  invoiceId: string
): Promise<string> {
  return (await hmacFn(secret, `kadi_stk_intent:v1:${invoiceId}`)).toLowerCase();
}

export async function computeSaasCardIntentSig(
  hmacFn: (secret: string, msg: string) => Promise<string>,
  secret: string,
  invoiceId: string
): Promise<string> {
  return (await hmacFn(secret, `kadi_card_intent:v1:${invoiceId}`)).toLowerCase();
}

export async function computeSaasCardVerifySig(
  hmacFn: (secret: string, msg: string) => Promise<string>,
  secret: string,
  invoiceId: string
): Promise<string> {
  return (await hmacFn(secret, `kadi_card_verify:v1:${invoiceId}`)).toLowerCase();
}

/**
 * Zero-Trust Handshake called by the n8n "Process Kadi SaaS Paystack KSh Card Payments" workflow
 * (`GET /api/webhooks/verify-card-intent?mode=initialize|verify&invoice=<id>&sig=<hex64>`):
 * - Ensures Paystack Secret Key stays exclusively in n8n's encrypted credential vault.
 * - Supplies authoritative D1-backed KES amount (`amountSubunits = amountKes * 100`), merchant email,
 *   accountRef (`KADI-XXXXXX`), and `/dashboard` return URL without trusting incoming webhook bodies.
 */
export async function verifySaasCardIntentHandshake(params: {
  readonly env: SaasBillingEnvLike;
  readonly mode: string;
  readonly invoiceId: string;
  readonly submittedSig: string;
  readonly origin: string;
  readonly hmacFn: (secret: string, msg: string) => Promise<string>;
  readonly nowUnixSec?: number | undefined;
}): Promise<{
  readonly ok: boolean;
  readonly verified: boolean;
  readonly mode?: 'initialize' | 'verify';
  readonly reason?: string;
  readonly invoiceId?: string;
  readonly accountRef?: string;
  readonly email?: string;
  readonly amountKes?: number;
  readonly amountSubunits?: number;
  readonly currency?: 'KES';
  readonly planTier?: KadiSaasPaidPlan;
  readonly planLabel?: string;
  readonly billingCycle?: KadiSaasBillingCycle;
  readonly returnUrl?: string;
}> {
  const whSecret = (params.env.SAAS_BILLING_WEBHOOK_SECRET || params.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!whSecret) {
    return { ok: false, verified: false, reason: 'webhook_secret_unconfigured' };
  }

  const cleanMode = params.mode.trim().toLowerCase() === 'verify' ? 'verify' : 'initialize';
  const cleanId = params.invoiceId.trim();
  const cleanSig = params.submittedSig.trim().toLowerCase();
  if (!/^inv_[a-z0-9]{6,24}$/.test(cleanId) || !/^[a-f0-9]{64}$/.test(cleanSig)) {
    return { ok: false, verified: false, reason: 'malformed_intent_parameters' };
  }

  const expectedSig =
    cleanMode === 'verify'
      ? await computeSaasCardVerifySig(params.hmacFn, whSecret, cleanId)
      : await computeSaasCardIntentSig(params.hmacFn, whSecret, cleanId);
  if (!safeEqualAscii(cleanSig, expectedSig)) {
    return { ok: false, verified: false, reason: 'invalid_intent_signature' };
  }

  const inv = await params.env.DB.prepare(
    `SELECT id, account_ref, merchant_id, target_plan, billing_cycle, rail, expected_amount_kes, status, checkout_request_id, created_at
     FROM saas_billing_invoices
     WHERE id=?`
  )
    .bind(cleanId)
    .first<{
      id: string;
      account_ref: string;
      merchant_id: number;
      target_plan: KadiSaasPaidPlan;
      billing_cycle: KadiSaasBillingCycle;
      rail: KadiSaasBillingRail;
      expected_amount_kes: number;
      status: string;
      checkout_request_id: string;
      created_at: number;
    }>();

  if (!inv) {
    return { ok: false, verified: false, reason: 'invoice_not_found' };
  }
  if (inv.rail !== 'paystack_card' && inv.rail !== 'pesapal_card') {
    return { ok: false, verified: false, reason: 'not_a_card_invoice' };
  }

  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const spec = KADI_SAAS_PLANS[inv.target_plan];

  if (cleanMode === 'verify') {
    if (now - inv.created_at > 3 * DAY_SEC) {
      return { ok: false, verified: false, reason: 'verify_window_expired' };
    }
    return {
      ok: true,
      verified: true,
      mode: 'verify',
      invoiceId: inv.id,
      accountRef: inv.account_ref,
      amountKes: inv.expected_amount_kes,
      amountSubunits: inv.expected_amount_kes * 100,
      currency: 'KES',
      planTier: inv.target_plan,
      planLabel: spec.label,
      billingCycle: inv.billing_cycle,
    };
  }

  // mode === 'initialize'
  if (inv.status !== 'pending') {
    return { ok: false, verified: false, reason: 'invoice_not_pending' };
  }
  if ((inv.checkout_request_id ?? '').trim().length > 0) {
    return { ok: false, verified: false, reason: 'card_checkout_already_initialized' };
  }
  if (now - inv.created_at > 300) {
    return { ok: false, verified: false, reason: 'intent_expired' };
  }

  const merch = await params.env.DB.prepare('SELECT email, phone FROM merchants WHERE id=?')
    .bind(inv.merchant_id)
    .first<{ email?: string; phone?: string }>();
  const rawEmail = String(merch?.email ?? '').trim();
  const safeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)
    ? rawEmail
    : `merchant-${inv.merchant_id}@kadi.7starlabs.com`;

  const returnUrl = `${params.origin.replace(/\/+$/, '')}/dashboard?tab=account&card_invoice=${encodeURIComponent(inv.id)}`;
  return {
    ok: true,
    verified: true,
    mode: 'initialize',
    invoiceId: inv.id,
    accountRef: inv.account_ref,
    email: safeEmail,
    amountKes: inv.expected_amount_kes,
    amountSubunits: inv.expected_amount_kes * 100,
    currency: 'KES',
    planTier: inv.target_plan,
    planLabel: spec.label,
    billingCycle: inv.billing_cycle,
    returnUrl,
  };
}

function isAllowedPaystackCheckoutUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return false;
    return (
      parsed.hostname === 'checkout.paystack.com' ||
      parsed.hostname === 'standard.paystack.co'
    );
  } catch {
    return false;
  }
}

/**
 * Zero-Trust Handshake called by the n8n "Initiate Kadi SaaS M-Pesa STK Push" workflow
 * (`GET /api/webhooks/verify-stk-intent?invoice=<id>&sig=<hex64>`):
 * - Always returns a structured verification envelope so tampered/expired requests fail closed (401 in n8n)
 *   without triggering network retry delays or leaking secrets outside n8n's credential vault.
 * - Supplies authoritative D1-backed KES amount, 254 phone, accountRef, and HMAC-signed Daraja CallBackURL.
 */
export async function verifySaasStkIntentHandshake(params: {
  readonly env: SaasBillingEnvLike;
  readonly invoiceId: string;
  readonly submittedSig: string;
  readonly origin: string;
  readonly hmacFn: (secret: string, msg: string) => Promise<string>;
  readonly nowUnixSec?: number | undefined;
}): Promise<{
  readonly ok: boolean;
  readonly verified: boolean;
  readonly reason?: string;
  readonly invoiceId?: string;
  readonly phoneNumber?: string;
  readonly amountKes?: number;
  readonly accountRef?: string;
  readonly transactionDesc?: string;
  readonly callbackUrl?: string;
}> {
  const whSecret = (params.env.SAAS_BILLING_WEBHOOK_SECRET || params.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!whSecret) {
    return { ok: false, verified: false, reason: 'webhook_secret_unconfigured' };
  }

  const cleanId = params.invoiceId.trim();
  const cleanSig = params.submittedSig.trim().toLowerCase();
  if (!/^inv_[a-z0-9]{6,24}$/.test(cleanId) || !/^[a-f0-9]{64}$/.test(cleanSig)) {
    return { ok: false, verified: false, reason: 'malformed_intent_parameters' };
  }

  const expectedSig = await computeSaasStkIntentSig(params.hmacFn, whSecret, cleanId);
  if (!safeEqualAscii(cleanSig, expectedSig)) {
    return { ok: false, verified: false, reason: 'invalid_intent_signature' };
  }

  const inv = await params.env.DB.prepare(
    `SELECT id, account_ref, target_plan, payer_phone_norm, expected_amount_kes, status, checkout_request_id, created_at
     FROM saas_billing_invoices
     WHERE id=?`
  )
    .bind(cleanId)
    .first<{
      id: string;
      account_ref: string;
      target_plan: KadiSaasPaidPlan;
      payer_phone_norm: string;
      expected_amount_kes: number;
      status: string;
      checkout_request_id: string;
      created_at: number;
    }>();

  if (!inv) {
    return { ok: false, verified: false, reason: 'invoice_not_found' };
  }
  if (inv.status !== 'pending') {
    return { ok: false, verified: false, reason: 'invoice_not_pending' };
  }
  if ((inv.checkout_request_id ?? '').trim().length > 0) {
    return { ok: false, verified: false, reason: 'stk_already_dispatched' };
  }

  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  if (now - inv.created_at > 300) {
    return { ok: false, verified: false, reason: 'intent_expired' };
  }
  if (!/^[17]\d{8}$/.test(inv.payer_phone_norm)) {
    return { ok: false, verified: false, reason: 'invalid_kenyan_msisdn' };
  }

  const cbSig = await params.hmacFn(whSecret, `daraja_cb:${inv.id}`);
  const callbackUrl = `${params.origin.replace(/\/+$/, '')}/api/webhooks/saas-billing?invoice=${encodeURIComponent(inv.id)}&cb_sig=${cbSig}`;
  const planName = inv.target_plan[0]!.toUpperCase() + inv.target_plan.slice(1);

  return {
    ok: true,
    verified: true,
    invoiceId: inv.id,
    phoneNumber: `254${inv.payer_phone_norm}`,
    amountKes: inv.expected_amount_kes,
    accountRef: inv.account_ref.slice(0, 12),
    transactionDesc: `Kadi ${planName}`.slice(0, 13),
    callbackUrl,
  };
}

async function triggerDarajaStkPush(params: {
  readonly env: SaasBillingEnvLike;
  readonly invoiceId: string;
  readonly whSecret: string;
  readonly hmacFn: (secret: string, msg: string) => Promise<string>;
  readonly phoneNorm9: string;
  readonly amountKes: number;
  readonly accountRef: string;
  readonly description: string;
  readonly callbackUrl: string;
  readonly nowUnixSec: number;
  readonly fetchFn: FetchLike;
}): Promise<{
  readonly dispatched: boolean;
  readonly checkoutRequestId: string;
  readonly customerMessage: string;
  readonly tillNumber?: string | undefined;
}> {
  // Path 1 (Primary): Authenticated n8n Daraja Production Vault Bridge (Zero secrets outside n8n)
  const n8nStkUrl = params.env.N8N_DARAJA_STK_WEBHOOK_URL?.trim();
  if (n8nStkUrl && params.whSecret) {
    try {
      const intentSig = await computeSaasStkIntentSig(params.hmacFn, params.whSecret, params.invoiceId);
      const initReq: RequestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceId: params.invoiceId,
          intentSig,
        }),
      };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        initReq.signal = AbortSignal.timeout(25_000);
      }
      const bridgeRes = await params.fetchFn(n8nStkUrl, initReq);
      if (bridgeRes.ok) {
        const bridgeJson = (await bridgeRes.json()) as {
          ok?: boolean;
          ResponseCode?: string;
          CheckoutRequestID?: string;
          CustomerMessage?: string;
          tillNumber?: string;
        };
        if (bridgeJson.ResponseCode === '0' && bridgeJson.CheckoutRequestID) {
          return {
            dispatched: true,
            checkoutRequestId: bridgeJson.CheckoutRequestID,
            customerMessage:
              bridgeJson.CustomerMessage ?? 'Enter your M-Pesa PIN on your phone to complete upgrade.',
            tillNumber: bridgeJson.tillNumber,
          };
        }
      }
    } catch {
      // Fall through cleanly to direct env Daraja or manual Till/Paybill instructions
    }
  }

  // Path 2 (Fallback): Direct Daraja Worker Env Secrets
  const key = params.env.DARAJA_CONSUMER_KEY?.trim();
  const secret = params.env.DARAJA_CONSUMER_SECRET?.trim();
  const shortcode = params.env.DARAJA_SHORTCODE?.trim();
  const passkey = params.env.DARAJA_PASSKEY?.trim();
  if (!key || !secret || !shortcode || !passkey) {
    return { dispatched: false, checkoutRequestId: '', customerMessage: '' };
  }

  const baseUrl =
    (params.env.DARAJA_ENV ?? 'production').toLowerCase() === 'sandbox'
      ? 'https://sandbox.safaricom.co.ke'
      : 'https://api.safaricom.co.ke';

  try {
    const basic = btoa(`${key}:${secret}`);
    const tokRes = await params.fetchFn(
      `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      withOutboundTimeout(
        {
          method: 'GET',
          headers: { Authorization: `Basic ${basic}` },
        },
        15_000
      )
    );
    if (!tokRes.ok) {
      return { dispatched: false, checkoutRequestId: '', customerMessage: '' };
    }
    const tokJson = (await tokRes.json()) as { access_token?: string };
    if (!tokJson.access_token) {
      return { dispatched: false, checkoutRequestId: '', customerMessage: '' };
    }

    const timestamp = formatDarajaNairobiTimestamp(params.nowUnixSec);
    const password = btoa(`${shortcode}${passkey}${timestamp}`);
    const partyB = params.env.DARAJA_PARTY_B?.trim() || shortcode;
    const txType = params.env.DARAJA_TX_TYPE?.trim() || 'CustomerBuyGoodsOnline';
    const msisdn = `254${params.phoneNorm9}`;

    const stkRes = await params.fetchFn(
      `${baseUrl}/mpesa/stkpush/v1/processrequest`,
      withOutboundTimeout(
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokJson.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            BusinessShortCode: shortcode,
            Password: password,
            Timestamp: timestamp,
            TransactionType: txType,
            Amount: params.amountKes,
            PartyA: msisdn,
            PartyB: partyB,
            PhoneNumber: msisdn,
            CallBackURL: params.callbackUrl,
            AccountReference: params.accountRef.slice(0, 12),
            TransactionDesc: params.description.slice(0, 13),
          }),
        },
        15_000
      )
    );

    if (!stkRes.ok) {
      return { dispatched: false, checkoutRequestId: '', customerMessage: '' };
    }
    const stkJson = (await stkRes.json()) as {
      ResponseCode?: string;
      CheckoutRequestID?: string;
      CustomerMessage?: string;
    };
    if (stkJson.ResponseCode === '0' && stkJson.CheckoutRequestID) {
      return {
        dispatched: true,
        checkoutRequestId: stkJson.CheckoutRequestID,
        customerMessage: stkJson.CustomerMessage ?? 'Enter your M-Pesa PIN on your phone to complete upgrade.',
        tillNumber: partyB,
      };
    }
  } catch {
    // Fall back gracefully to manual Buy Goods Till / C2B Paybill instructions
  }

  return { dispatched: false, checkoutRequestId: '', customerMessage: '' };
}

export async function initiateSaasPlanUpgradeCheckout(params: {
  readonly env: SaasBillingEnvLike;
  readonly merchantId: number;
  readonly planTier: KadiSaasPaidPlan;
  readonly billingCycle: KadiSaasBillingCycle;
  readonly rail: KadiSaasBillingRail;
  readonly phone: string;
  readonly origin: string;
  readonly hmacFn: (secret: string, msg: string) => Promise<string>;
  readonly nowUnixSec?: number | undefined;
}) {
  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const spec = KADI_SAAS_PLANS[params.planTier];
  const expectedAmountKes = params.billingCycle === 'annual' ? spec.annualKes : spec.monthlyKes;
  const phone9 = normalizePhoneMatchKey(params.phone);
  const phoneE164 = phone9.length === 9 ? `+254${phone9}` : '';

  const invoiceId = `inv_${randomShortCode(10).toLowerCase()}`;
  const accountRef = `KADI-${randomShortCode(6)}`;
  const persistedRail = params.rail === 'paystack_card' ? 'pesapal_card' : params.rail;

  await params.env.DB.prepare(
    `INSERT INTO saas_billing_invoices(
      id,account_ref,merchant_id,target_plan,billing_cycle,rail,payer_phone_e164,payer_phone_norm,
      currency,expected_amount_kes,paid_amount_kes,status,checkout_request_id,created_at
    ) VALUES(?,?,?,?,?,?,?,?,'KES',?,0,'pending','',?)`
  )
    .bind(
      invoiceId,
      accountRef,
      params.merchantId,
      params.planTier,
      params.billingCycle,
      persistedRail,
      phoneE164,
      phone9,
      expectedAmountKes,
      now
    )
    .run();

  const fetchFn: FetchLike = params.env.fetchImpl ?? ((input, init) => fetch(input, init));
  const whSecret = (params.env.SAAS_BILLING_WEBHOOK_SECRET || params.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  let stkDispatched = false;
  let checkoutRequestId = '';
  let stkPromptMessage = '';
  let resolvedTillNumber = params.env.SAAS_MPESA_TILL?.trim() || '6956726';

  if ((params.rail === 'mpesa_stk' || params.rail === 'mpesa_ratiba') && phone9.length === 9 && whSecret) {
    const cbSig = await params.hmacFn(whSecret, `daraja_cb:${invoiceId}`);
    const callbackUrl = `${params.origin.replace(/\/+$/, '')}/api/webhooks/saas-billing?invoice=${encodeURIComponent(invoiceId)}&cb_sig=${cbSig}`;
    const stk = await triggerDarajaStkPush({
      env: params.env,
      invoiceId,
      whSecret,
      hmacFn: params.hmacFn,
      phoneNorm9: phone9,
      amountKes: expectedAmountKes,
      accountRef,
      description: `Kadi ${spec.label}`,
      callbackUrl,
      nowUnixSec: now,
      fetchFn,
    });
    if (stk.dispatched) {
      stkDispatched = true;
      checkoutRequestId = stk.checkoutRequestId;
      stkPromptMessage = stk.customerMessage;
      if (stk.tillNumber) resolvedTillNumber = stk.tillNumber;
      await params.env.DB.prepare('UPDATE saas_billing_invoices SET checkout_request_id=? WHERE id=?')
        .bind(checkoutRequestId, invoiceId)
        .run();
    }
  }

  const isCardRail = params.rail === 'paystack_card' || params.rail === 'pesapal_card';
  let cardCheckoutDispatched = false;
  let cardAccessCode = '';
  let redirectUrl: string | null = null;

  const n8nCardUrl = params.env.N8N_PAYSTACK_CARD_WEBHOOK_URL?.trim();
  if (isCardRail && n8nCardUrl && whSecret) {
    try {
      const intentSig = await computeSaasCardIntentSig(params.hmacFn, whSecret, invoiceId);
      const bridgeRes = await fetchFn(
        n8nCardUrl,
        withOutboundTimeout(
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'initialize',
              invoiceId,
              intentSig,
            }),
          },
          20_000
        )
      );
      if (bridgeRes.ok) {
        const bridgeJson = (await bridgeRes.json()) as {
          ok?: boolean;
          authorizationUrl?: string;
          accessCode?: string;
          reference?: string;
        };
        const candidateUrl = String(bridgeJson.authorizationUrl ?? '').trim();
        if (bridgeJson.ok && isAllowedPaystackCheckoutUrl(candidateUrl)) {
          redirectUrl = candidateUrl;
          cardCheckoutDispatched = true;
          cardAccessCode = String(bridgeJson.accessCode || bridgeJson.reference || accountRef).trim();
          await params.env.DB.prepare('UPDATE saas_billing_invoices SET checkout_request_id=? WHERE id=?')
            .bind(cardAccessCode, invoiceId)
            .run();
        }
      }
    } catch {
      // Fall through cleanly to static checkout URL or M-Pesa Till fallback
    }
  }

  const pesapalBase = params.env.SAAS_PESAPAL_CHECKOUT_URL?.trim() || '';
  if (!redirectUrl && isCardRail && pesapalBase) {
    redirectUrl = `${pesapalBase}${pesapalBase.includes('?') ? '&' : '?'}reference=${encodeURIComponent(accountRef)}&invoice=${encodeURIComponent(invoiceId)}&amount=${expectedAmountKes}&currency=KES`;
  }

  const explicitPaybill = params.env.SAAS_MPESA_PAYBILL?.trim() || '';
  const paybillNumber = explicitPaybill || resolvedTillNumber;
  const targetLabel = explicitPaybill ? `Paybill ${explicitPaybill} (Account ${accountRef})` : `Buy Goods Till ${resolvedTillNumber} (Ref ${accountRef})`;

  return {
    ok: true,
    invoiceId,
    accountRef,
    planTier: params.planTier,
    planLabel: spec.label,
    billingCycle: params.billingCycle,
    rail: params.rail,
    currency: 'KES',
    expectedAmountKes,
    stkPushDispatched: stkDispatched,
    cardCheckoutDispatched,
    checkoutRequestId: checkoutRequestId || cardAccessCode,
    tillNumber: resolvedTillNumber,
    paybillNumber,
    redirectUrl,
    instructions: stkDispatched
      ? `📱 M-Pesa STK Push sent to ${phoneE164} for KSh ${expectedAmountKes.toLocaleString('en-KE')} (Till ${resolvedTillNumber} · ${accountRef}). ${stkPromptMessage}`
      : cardCheckoutDispatched
        ? `💳 Secure Visa & Mastercard (KSh) checkout opened for KSh ${expectedAmountKes.toLocaleString('en-KE')} (${accountRef}). Complete 3D-Secure card verification — your ${spec.label} plan activates automatically on return.`
        : params.rail === 'mpesa_ratiba'
          ? `🔁 M-Pesa Ratiba Standing Order: Open M-Pesa → Ratiba → ${targetLabel} → KSh ${expectedAmountKes.toLocaleString('en-KE')} (${params.billingCycle}). Your ${spec.label} plan unlocks automatically once confirmed.`
          : isCardRail && !redirectUrl
            ? `💳 Card gateway key is pending activation — pay instantly via M-Pesa STK Push or Lipa na M-Pesa ${targetLabel} for KSh ${expectedAmountKes.toLocaleString('en-KE')}.`
            : `⚡ Pay via Lipa na M-Pesa ${targetLabel}, Exact Amount KSh ${expectedAmountKes.toLocaleString('en-KE')}. Your ${spec.label} plan activates automatically once M-Pesa confirms settlement.`,
  };
}

export type ParsedSaasWebhookEvent =
  | {
      readonly kind: 'failed_stk';
      readonly invoiceId: string;
      readonly checkoutRequestId: string;
      readonly reason: string;
    }
  | {
      readonly kind: 'settlement';
      readonly invoiceId: string;
      readonly accountRef: string;
      readonly checkoutRequestId: string;
      readonly providerReceipt: string;
      readonly paidAmountKes: number;
      readonly ratibaActivated: boolean;
    };

export function parseIncomingSaasBillingWebhook(
  rawObj: Record<string, unknown>,
  queryInvoiceId = ''
): ParsedSaasWebhookEvent {
  // Format 1: Safaricom Daraja STK Push Callback (`Body.stkCallback`)
  const bodyObj = rawObj.Body as { stkCallback?: Record<string, unknown> } | undefined;
  if (bodyObj?.stkCallback && typeof bodyObj.stkCallback === 'object') {
    const cb = bodyObj.stkCallback;
    const checkoutRequestId = String(cb.CheckoutRequestID ?? '').trim();
    const resultCode = Number(cb.ResultCode ?? -1);
    if (resultCode !== 0) {
      return {
        kind: 'failed_stk',
        invoiceId: queryInvoiceId,
        checkoutRequestId,
        reason: String(cb.ResultDesc ?? 'M-Pesa STK prompt cancelled or failed'),
      };
    }
    const metaItems = Array.isArray((cb.CallbackMetadata as { Item?: unknown[] })?.Item)
      ? ((cb.CallbackMetadata as { Item: Array<{ Name?: string; Value?: unknown }> }).Item)
      : [];
    let amount = 0;
    let receipt = '';
    for (const it of metaItems) {
      if (it.Name === 'Amount') amount = Math.round(Number(it.Value ?? 0));
      if (it.Name === 'MpesaReceiptNumber') receipt = String(it.Value ?? '').trim();
    }
    return {
      kind: 'settlement',
      invoiceId: queryInvoiceId,
      accountRef: '',
      checkoutRequestId,
      providerReceipt: receipt,
      paidAmountKes: amount,
      ratibaActivated: false,
    };
  }

  // Format 2: Safaricom Daraja C2B Paybill / Ratiba Confirmation (`TransID`, `TransAmount`, `BillRefNumber`)
  if (rawObj.TransID && rawObj.TransAmount !== undefined && rawObj.BillRefNumber) {
    return {
      kind: 'settlement',
      invoiceId: queryInvoiceId,
      accountRef: String(rawObj.BillRefNumber).trim().toUpperCase(),
      checkoutRequestId: '',
      providerReceipt: String(rawObj.TransID).trim().toUpperCase(),
      paidAmountKes: Math.round(Number(rawObj.TransAmount)),
      ratibaActivated: Boolean(rawObj.IsRatiba ?? false),
    };
  }

  // Format 3: Canonical Signed 7Star / Pesapal / Paystack JSON
  const parsed = KadiSaasBillingWebhookSchema.safeParse({
    ...rawObj,
    invoiceId: rawObj.invoiceId ?? queryInvoiceId,
  });
  if (!parsed.success) {
    throw Object.assign(new Error(parsed.error.issues[0]?.message ?? 'Invalid SaaS billing webhook payload'), {
      status: 400,
    });
  }
  return {
    kind: 'settlement',
    invoiceId: parsed.data.invoiceId,
    accountRef: parsed.data.accountRef.toUpperCase(),
    checkoutRequestId: parsed.data.checkoutRequestId,
    providerReceipt: parsed.data.providerReceipt.toUpperCase(),
    paidAmountKes: parsed.data.paidAmountKes,
    ratibaActivated: Boolean(parsed.data.ratibaActivated ?? false),
  };
}

/**
 * Strict Pay-First SaaS Plan Settlement Engine:
 * - Never upgrades `plan_tier` unless `paidAmountKes >= expected_amount_kes`.
 * - Enforces idempotent replay handling + globally unique `provider_receipt`.
 * - Atomically activates `duka` / `biashara` / `enterprise`, expands monthly Utility quota (`50 / 250 / 600`),
 *   and sets `plan_expires_at` (+30d or +365d).
 */
export async function settleVerifiedSaasBillingEvent(params: {
  readonly env: SaasBillingEnvLike;
  readonly event: ParsedSaasWebhookEvent;
  readonly nowUnixSec?: number | undefined;
}) {
  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const ev = params.event;

  if (ev.kind === 'failed_stk') {
    if (ev.invoiceId) {
      await params.env.DB.prepare("UPDATE saas_billing_invoices SET status='failed' WHERE id=? AND status='pending'")
        .bind(ev.invoiceId)
        .run();
    } else if (ev.checkoutRequestId) {
      await params.env.DB.prepare(
        "UPDATE saas_billing_invoices SET status='failed' WHERE checkout_request_id=? AND status='pending'"
      )
        .bind(ev.checkoutRequestId)
        .run();
    }
    return {
      ok: true,
      upgraded: false,
      status: 'failed',
      reason: ev.reason,
    };
  }

  if (!ev.providerReceipt || ev.paidAmountKes < 1) {
    throw Object.assign(new Error('Missing M-Pesa receipt or valid KES amount'), { status: 400 });
  }

  let inv = null as {
    id: string;
    account_ref: string;
    merchant_id: number;
    target_plan: KadiSaasPaidPlan;
    billing_cycle: KadiSaasBillingCycle;
    rail: KadiSaasBillingRail;
    payer_phone_e164: string;
    expected_amount_kes: number;
    paid_amount_kes: number;
    status: string;
    provider_receipt: string | null;
    period_end_at: number | null;
  } | null;

  if (ev.invoiceId) {
    inv = await params.env.DB.prepare('SELECT * FROM saas_billing_invoices WHERE id=?')
      .bind(ev.invoiceId)
      .first();
  }
  if (!inv && ev.accountRef) {
    inv = await params.env.DB.prepare('SELECT * FROM saas_billing_invoices WHERE account_ref=?')
      .bind(ev.accountRef)
      .first();
  }
  if (!inv && ev.checkoutRequestId) {
    inv = await params.env.DB.prepare('SELECT * FROM saas_billing_invoices WHERE checkout_request_id=?')
      .bind(ev.checkoutRequestId)
      .first();
  }

  if (!inv) {
    throw Object.assign(new Error('Subscription invoice not found'), { status: 404 });
  }

  // 1. Idempotent replay check
  if (inv.status === 'paid') {
    if (inv.provider_receipt === ev.providerReceipt) {
      return {
        ok: true,
        idempotentReplay: true,
        upgraded: false,
        invoiceId: inv.id,
        planTier: inv.target_plan,
        periodEndAt: inv.period_end_at,
      };
    }
    throw Object.assign(new Error('Subscription invoice has already been settled'), { status: 409 });
  }

  // 2. Duplicate provider_receipt across different invoices check
  const dupReceipt = await params.env.DB.prepare(
    'SELECT id FROM saas_billing_invoices WHERE provider_receipt=?'
  )
    .bind(ev.providerReceipt)
    .first<{ id: string }>();
  if (dupReceipt && dupReceipt.id !== inv.id) {
    throw Object.assign(new Error('Duplicate payment receipt reference rejected'), { status: 409 });
  }

  // 3. STRICT PAY-FIRST INVARIANT: paidAmountKes MUST be >= expected_amount_kes
  if (ev.paidAmountKes < inv.expected_amount_kes) {
    await params.env.DB.prepare(
      "UPDATE saas_billing_invoices SET status='underpaid', paid_amount_kes=? WHERE id=?"
    )
      .bind(ev.paidAmountKes, inv.id)
      .run();
    throw Object.assign(
      new Error(
        `Underpaid subscription payment rejected: paid KSh ${ev.paidAmountKes}, expected at least KSh ${inv.expected_amount_kes}`
      ),
      { status: 422 }
    );
  }

  const merch = await params.env.DB.prepare(
    'SELECT id, plan_tier, plan_expires_at, ratiba_active, billing_phone FROM merchants WHERE id=?'
  )
    .bind(inv.merchant_id)
    .first<{
      id: number;
      plan_tier?: string;
      plan_expires_at?: number;
      ratiba_active?: number;
      billing_phone?: string;
    }>();

  if (!merch) {
    throw Object.assign(new Error('Merchant account missing'), { status: 404 });
  }

  const spec = KADI_SAAS_PLANS[inv.target_plan];
  const periodDays = inv.billing_cycle === 'annual' ? 365 : 30;
  const isAlreadyPaidPlan =
    merch.plan_tier === 'duka' || merch.plan_tier === 'biashara' || merch.plan_tier === 'enterprise';
  const baseEpoch = isAlreadyPaidPlan ? Math.max(now, merch.plan_expires_at ?? 0) : now;
  const periodEndAt = baseEpoch + periodDays * DAY_SEC;
  const nextRatiba =
    inv.rail === 'mpesa_ratiba' || ev.ratibaActivated ? 1 : (merch.ratiba_active ?? 0);
  const nextPhone = inv.payer_phone_e164 || merch.billing_phone || '';

  await params.env.DB.prepare(
    `UPDATE saas_billing_invoices
     SET status='paid', paid_amount_kes=?, provider_receipt=?, paid_at=?, period_end_at=?
     WHERE id=?`
  )
    .bind(ev.paidAmountKes, ev.providerReceipt, now, periodEndAt, inv.id)
    .run();

  await params.env.DB.prepare(
    `UPDATE merchants
     SET plan_tier=?,
         billing_cycle=?,
         plan_expires_at=?,
         trial_ends_at=?,
         msg_quota_limit=?,
         ratiba_active=?,
         billing_phone=?
     WHERE id=?`
  )
    .bind(
      inv.target_plan,
      inv.billing_cycle,
      periodEndAt,
      periodEndAt,
      spec.msgQuotaLimit,
      nextRatiba,
      nextPhone,
      inv.merchant_id
    )
    .run();

  return {
    ok: true,
    idempotentReplay: false,
    upgraded: true,
    invoiceId: inv.id,
    accountRef: inv.account_ref,
    merchantId: inv.merchant_id,
    planTier: inv.target_plan,
    billingCycle: inv.billing_cycle,
    msgQuotaLimit: spec.msgQuotaLimit,
    maxNamedStaff: spec.maxNamedStaff,
    ratibaActive: Boolean(nextRatiba),
    periodEndAt,
  };
}

/**
 * Pay-First Server-to-Server Paystack KES Card Verification (`POST /api/billing/verify-card`):
 * - Never trusts client browser redirect parameters (`?trxref=...`).
 * - Queries Paystack's authoritative `/transaction/verify/{reference}` via the zero-trust n8n vault bridge.
 * - Upgrades the merchant plan ONLY when Paystack confirms `status === 'success'`, `currency === 'KES'`,
 *   matching `reference === inv.account_ref`, and `Math.floor(amountSubunits / 100) >= inv.expected_amount_kes`.
 */
export async function verifyAndSettleSaasCardInvoice(params: {
  readonly env: SaasBillingEnvLike;
  readonly merchantId: number;
  readonly invoiceId: string;
  readonly hmacFn: (secret: string, msg: string) => Promise<string>;
  readonly nowUnixSec?: number | undefined;
}) {
  const cleanId = params.invoiceId.trim();
  const inv = await params.env.DB.prepare(
    `SELECT id, account_ref, merchant_id, target_plan, billing_cycle, rail, expected_amount_kes, status, provider_receipt, period_end_at
     FROM saas_billing_invoices
     WHERE id=? AND merchant_id=?`
  )
    .bind(cleanId, params.merchantId)
    .first<{
      id: string;
      account_ref: string;
      merchant_id: number;
      target_plan: KadiSaasPaidPlan;
      billing_cycle: KadiSaasBillingCycle;
      rail: KadiSaasBillingRail;
      expected_amount_kes: number;
      status: string;
      provider_receipt: string | null;
      period_end_at: number | null;
    }>();

  if (!inv) {
    throw Object.assign(new Error('Subscription invoice not found for this account'), { status: 404 });
  }

  if (inv.status === 'paid') {
    return {
      ok: true,
      status: 'paid',
      idempotentReplay: true,
      upgraded: false,
      invoiceId: inv.id,
      accountRef: inv.account_ref,
      planTier: inv.target_plan,
      periodEndAt: inv.period_end_at,
    };
  }

  const n8nCardUrl = params.env.N8N_PAYSTACK_CARD_WEBHOOK_URL?.trim();
  const whSecret = (params.env.SAAS_BILLING_WEBHOOK_SECRET || params.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!n8nCardUrl || !whSecret) {
    return {
      ok: true,
      status: inv.status,
      upgraded: false,
      reason: 'card_bridge_unconfigured',
    };
  }

  const fetchFn: FetchLike = params.env.fetchImpl ?? ((input, init) => fetch(input, init));
  const verifySig = await computeSaasCardVerifySig(params.hmacFn, whSecret, inv.id);

  let bridgeRes: Response;
  try {
    bridgeRes = await fetchFn(
      n8nCardUrl,
      withOutboundTimeout(
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'verify',
            invoiceId: inv.id,
            verifySig,
          }),
        },
        20_000
      )
    );
  } catch {
    return {
      ok: true,
      status: inv.status,
      upgraded: false,
      reason: 'card_bridge_unreachable',
    };
  }

  if (!bridgeRes.ok) {
    return {
      ok: true,
      status: inv.status,
      upgraded: false,
      reason: `card_bridge_http_${bridgeRes.status}`,
    };
  }

  const verified = (await bridgeRes.json()) as {
    ok?: boolean;
    txStatus?: string;
    currency?: string;
    reference?: string;
    amountSubunits?: number;
    transactionId?: string | number;
  };

  const txStatus = String(verified.txStatus ?? '').trim().toLowerCase();
  if (!verified.ok || txStatus !== 'success') {
    if (txStatus === 'failed' || txStatus === 'abandoned') {
      await params.env.DB.prepare("UPDATE saas_billing_invoices SET status='failed' WHERE id=? AND status='pending'")
        .bind(inv.id)
        .run();
      return { ok: true, status: 'failed', upgraded: false, reason: `paystack_${txStatus}` };
    }
    return { ok: true, status: 'pending', upgraded: false, reason: txStatus || 'awaiting_card_payment' };
  }

  if (String(verified.currency ?? '').trim().toUpperCase() !== 'KES') {
    throw Object.assign(new Error('Card transaction currency mismatch: strictly KES required'), { status: 422 });
  }
  if (String(verified.reference ?? '').trim().toUpperCase() !== inv.account_ref.toUpperCase()) {
    throw Object.assign(new Error('Card transaction reference mismatch'), { status: 422 });
  }

  const amountSubunits = Math.floor(Number(verified.amountSubunits ?? 0));
  const paidAmountKes = Math.floor(amountSubunits / 100);
  const rawTxId = String(verified.transactionId ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '');
  const providerReceipt = (rawTxId ? `PSK-${rawTxId}` : `PSK-${inv.account_ref}`).toUpperCase();

  return settleVerifiedSaasBillingEvent({
    env: params.env,
    nowUnixSec: params.nowUnixSec,
    event: {
      kind: 'settlement',
      invoiceId: inv.id,
      accountRef: inv.account_ref,
      checkoutRequestId: '',
      providerReceipt,
      paidAmountKes,
      ratibaActivated: false,
    },
  });
}
