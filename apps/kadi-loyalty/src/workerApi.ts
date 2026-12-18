import { signGoogleWalletVipPass } from '@7star/payments';
import {
  buildNativeApplePkpassBundle,
  deriveApplePassAuthToken,
  dispatchWhatsAppViaN8nBridge,
  isApplePkpassCertConfigured,
  notifyAppleWalletPassUpdated,
  signGoogleWalletSaveUrlViaN8nBridge,
  verifyAndConsumeBridgeOperation,
} from './appleWalletAndBridge.ts';
import {
  deliverVapidWebPushBroadcast,
  withOutboundTimeout,
  type PushSubscriptionRecord,
} from './webPushDelivery.ts';
import {
  computeHaversineMeters,
  KadiCustomerAlertsPrefSchema,
  KadiCustomerJoinSchema,
  KadiDarajaRegisterUrlSchema,
  KadiExpiryCronRequestSchema,
  KadiExternalAutoStampWebhookSchema,
  KadiGeofenceCheckSchema,
  KadiGovernancePolicyUpdateSchema,
  KadiInitiateCheckoutSchema,
  KadiKdpaEraseMemberSchema,
  KadiMerchantAuthSchema,
  KadiOtpRequestSchema,
  KadiOtpVerifySchema,
  KadiPasswordResetSchema,
  KadiProgramUpsertSchema,
  KadiPushSubscribeSchema,
  KadiResolveReviewSchema,
  KadiSaasCardVerifySchema,
  KadiSaasCheckoutInitiateSchema,
  KadiSendPushCampaignSchema,
  KadiStaffActSchema,
  KadiStaffMemberCreateSchema,
  KadiStaffMemberUpdateSchema,
  KadiStaffRedeemOnceSchema,
  KadiSupportTicketSchema,
  KadiTableCheckinSchema,
  KadiTapReviewSubmitSchema,
  KadiTillWizardSaveSchema,
  KadiTillWizardTestPingSchema,
  KadiVerifyCheckoutWebhookSchema,
  normalizePhoneMatchKey,
  type KadiCardKind,
  type KadiIndustry,
} from './contracts.ts';
import {
  executeFifoPointsBurn,
  processMetaWhatsappWebhookEvents,
  runDailyFifoExpiryAndWarningSweep,
} from './fifoExpiryPipeline.ts';
import {
  assertPinUniqueWithinProgram,
  authenticateVenueStaffPin,
  initiateSaasPlanUpgradeCheckout,
  KADI_SAAS_PLANS,
  listProgramStaffWithShiftMetrics,
  maxNamedStaffForPlanTier,
  parseIncomingSaasBillingWebhook,
  settleVerifiedSaasBillingEvent,
  verifyAndSettleSaasCardInvoice,
  verifySaasCardIntentHandshake,
  verifySaasStkIntentHandshake,
} from './staffAndSaasBilling.ts';
import {
  ensureProgramTillWebhookConfig,
  findCustomerIdByRawOrHashedMsisdn,
  parseMultiProviderTillWebhookPayload,
  registerDarajaC2bUrls,
  rotateProgramTillWebhookToken,
  runSelfServeTillKsh1TestPing,
  verifyProgramTillWebhookAuth,
} from './tillSelfLinkingWizard.ts';
import {
  buildCompactKadiTotpQr,
  currentTotpStep,
  deriveWalletTotpSeedHex,
  generateTotp8FromSeedHex,
  parseSubmittedTotpPayload,
  TOTP_TIME_STEP_SECONDS,
  verifyRedemptionTotp,
} from './totp120.ts';
import {
  appendGovernanceAuditLog,
  checkMemberStampVelocity,
  computeMerchantGovernanceOverview,
  executeKdpaMemberErasure,
  getMerchantGovernancePolicy,
  revokeAllMerchantAndStaffSessions,
  scanGovernanceInput,
  updateMerchantGovernancePolicy,
  verifyMerchantAuditChain,
} from './governanceSecurity.ts';

// ---------------------------------------------------------------------------
// Minimal Cloudflare D1 Binding Interface (compatible with Workers D1 & Node SQLite test harness)
// ---------------------------------------------------------------------------
export interface KadiD1PreparedStatement {
  bind(...values: unknown[]): KadiD1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { last_row_id: number; changes: number } }>;
}

export interface KadiD1DatabaseLike {
  prepare(sql: string): KadiD1PreparedStatement;
}

export interface KadiWorkerEnv {
  readonly DB: KadiD1DatabaseLike;
  readonly PBKDF2_ITERATIONS?: string | undefined;
  readonly KADI_MASTER_KMS_KEY?: string | undefined;
  readonly PAYMENT_WEBHOOK_SECRET?: string | undefined;
  readonly SAAS_BILLING_WEBHOOK_SECRET?: string | undefined;
  readonly N8N_DARAJA_STK_WEBHOOK_URL?: string | undefined;
  readonly N8N_PAYSTACK_CARD_WEBHOOK_URL?: string | undefined;
  readonly N8N_MESSAGING_WALLET_WEBHOOK_URL?: string | undefined;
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
  readonly WHATSAPP_ACCESS_TOKEN?: string | undefined;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string | undefined;
  readonly WHATSAPP_OTP_TEMPLATE_NAME?: string | undefined;
  readonly META_APP_SECRET?: string | undefined;
  readonly META_WEBHOOK_VERIFY_TOKEN?: string | undefined;
  readonly SMS_WEBHOOK_URL?: string | undefined;
  readonly AT_SMS_API_KEY?: string | undefined;
  readonly AT_SMS_USERNAME?: string | undefined;
  readonly AT_SMS_SENDER_ID?: string | undefined;
  readonly fetchImpl?: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;
  readonly GOOGLE_WALLET_ISSUER_EMAIL?: string | undefined;
  readonly GOOGLE_WALLET_PRIVATE_KEY_PEM?: string | undefined;
  readonly GOOGLE_WALLET_ISSUER_ID?: string | undefined;
  readonly APPLE_PASS_TYPE_ID?: string | undefined;
  readonly APPLE_TEAM_ID?: string | undefined;
  readonly APPLE_PASS_CERT_PEM?: string | undefined;
  readonly APPLE_PASS_KEY_PEM?: string | undefined;
  readonly APPLE_WWDR_CERT_PEM?: string | undefined;
  readonly APPLE_APNS_BRIDGE_URL?: string | undefined;
  readonly VAPID_PUBLIC_KEY?: string | undefined;
  readonly VAPID_PRIVATE_JWK_JSON?: string | undefined;
  readonly VAPID_SUBJECT?: string | undefined;
}

class KadiHttpError extends Error {
  public readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const DAY_SEC = 86_400;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const nowSec = (): number => Math.floor(Date.now() / 1_000);

function jsonResp(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (const b of arr) out += b.toString(16).padStart(2, '0');
  return out;
}

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(len = 24): string {
  return b64url(crypto.getRandomValues(new Uint8Array(len)));
}

function randomCode(len = 8): string {
  const buf = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of buf) s += ALPHABET[b % ALPHABET.length]!;
  return s;
}

async function sha256Hex(text: string): Promise<string> {
  return bytesToHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return bytesToHex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

async function pbkdf2Hex(secret: string, saltHex: string, iterations: number): Promise<string> {
  const pairs = saltHex.match(/.{1,2}/g) ?? [];
  const salt = Uint8Array.from(pairs, (h) => Number.parseInt(h, 16));
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256
  );
  return bytesToHex(bits);
}

const newSalt = (): string => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
const newRecoveryKey = (): string => randomCode(16).replace(/(.{4})(?=.)/g, '$1-');
const normRecoveryKey = (k: unknown): string =>
  String(k ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
const last9Digits = (s: unknown): string => String(s ?? '').replace(/\D/g, '').slice(-9);

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getCookie(req: Request, name: string): string | null {
  const raw = req.headers.get('cookie') ?? '';
  const match = raw.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match?.[1] ?? null;
}

function makeCookie(name: string, value: string, maxAgeSec: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

async function readBoundedText(req: Request, maxBytes = 32_768): Promise<string> {
  const len = Number.parseInt(req.headers.get('content-length') ?? '0', 10);
  if (Number.isFinite(len) && len > maxBytes) {
    throw new KadiHttpError(413, 'Request payload too large');
  }
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new KadiHttpError(413, 'Request payload too large');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return dec.decode(merged);
}

async function readBoundedJson(req: Request, maxBytes = 32_768): Promise<Record<string, unknown>> {
  const raw = await readBoundedText(req, maxBytes);
  if (!raw) throw new KadiHttpError(400, 'Missing JSON body');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new KadiHttpError(400, 'Invalid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new KadiHttpError(400, 'JSON payload must be an object');
  }
  return parsed as Record<string, unknown>;
}

function parseZod<T>(
  schema: {
    safeParse: (
      v: unknown
    ) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } };
  },
  raw: unknown
): T {
  const res = schema.safeParse(raw);
  if (!res.success) {
    throw new KadiHttpError(400, res.error.issues[0]?.message ?? 'Validation failed');
  }
  return res.data;
}

export interface ProgramRow {
  id: number;
  merchant_id: number;
  slug: string;
  name: string;
  tagline: string;
  c1: string;
  c2: string;
  fg: string;
  kind: KadiCardKind;
  currency: string;
  stamp_goal: number;
  stamp_min_spend: number;
  spend_per_point: number;
  point_goal: number;
  silver_at: number;
  gold_at: number;
  reward: string;
  welcome_stamps: number;
  staff_pin_hash: string;
  staff_pin_salt: string;
  created_at: number;
  prepaid_topup_price?: number;
  prepaid_bonus_pct?: number;
  membership_price?: number;
  membership_days?: number;
  pass_visits?: number;
  pass_price?: number;
  google_review_url?: string;
  tripadvisor_url?: string;
  review_bonus_points?: number;
  latitude?: number | null;
  longitude?: number | null;
  geofence_radius_m?: number;
  geofence_message?: string;
  auto_birthday_enabled?: number;
  birthday_message?: string;
  auto_winback_enabled?: number;
  winback_days?: number;
  winback_message?: string;
  stripe_checkout_url?: string;
  paypal_checkout_url?: string;
  mpesa_till?: string;
  auto_stamp_enabled?: number;
  auto_stamp_cooldown_min?: number;
  require_phone_on_join?: number;
  join_code?: string;
  industry?: KadiIndustry;
  logo_monogram?: string;
  point_ttl_days?: number;
  ksh_per_point?: number;
  till_webhook_token?: string;
  till_provider?: 'daraja_c2b' | 'paystack_webhook' | 'pesapal_ipn';
  till_verified?: number;
  till_last_ping_at?: number;
  till_last_ping_ref?: string;
  members?: number;
}

interface CustomerRow {
  id: number;
  program_id: number;
  token: string;
  code: string;
  name: string;
  phone: string;
  birthday: string;
  stamps: number;
  points: number;
  lifetime_points: number;
  rewards_available: number;
  rewards_redeemed: number;
  visits: number;
  last_visit: number | null;
  created_at: number;
  prepaid_balance?: number;
  pass_remaining?: number;
  membership_until?: number;
  last_review_bonus_at?: number;
  last_birthday_year?: number;
  last_winback_at?: number;
  phone_norm?: string;
  active_table?: string;
  last_auto_stamp_at?: number;
  reward_nonce?: string;
  qr_secret_version?: number;
  last_redeemed_step?: number;
  marketing_opt_out?: number;
  pass_updated_at?: number;
}

const getIter = (env: KadiWorkerEnv): number =>
  Math.min(100_000, Math.max(1_000, Number(env.PBKDF2_ITERATIONS) || 100_000));

const clientIp = (req: Request): string => req.headers.get('cf-connecting-ip') ?? 'local';

async function throttle(env: KadiWorkerEnv, key: string, limit: number, windowSec: number): Promise<void> {
  const t = nowSec();
  const row = await env.DB.prepare('SELECT count, window_start FROM attempts WHERE key=?')
    .bind(key)
    .first<{ count: number; window_start: number }>();
  if (!row || t - row.window_start > windowSec) {
    await env.DB.prepare('INSERT OR REPLACE INTO attempts(key,count,window_start) VALUES(?,?,?)')
      .bind(key, 1, t)
      .run();
    return;
  }
  if (row.count >= limit) {
    throw new KadiHttpError(429, 'Too many attempts. Try again later.');
  }
  await env.DB.prepare('UPDATE attempts SET count=count+1 WHERE key=?').bind(key).run();
}

async function clearThrottle(env: KadiWorkerEnv, key: string): Promise<void> {
  await env.DB.prepare('DELETE FROM attempts WHERE key=?').bind(key).run();
}

async function createSession(
  env: KadiWorkerEnv,
  kind: 'merchant' | 'staff',
  refId: number,
  days: number,
  staffMeta?: { readonly staffMemberId: number | null; readonly staffName: string }
): Promise<string> {
  const token = randomToken(32);
  await env.DB.prepare(
    'INSERT INTO sessions(token_hash,kind,ref_id,expires_at,staff_member_id,staff_name) VALUES(?,?,?,?,?,?)'
  )
    .bind(
      await sha256Hex(token),
      kind,
      refId,
      nowSec() + days * DAY_SEC,
      staffMeta?.staffMemberId ?? null,
      staffMeta?.staffName ?? ''
    )
    .run();
  return token;
}

async function getSession(
  env: KadiWorkerEnv,
  req: Request,
  kind: 'merchant' | 'staff',
  cookieName: string
): Promise<number | null> {
  const token = getCookie(req, cookieName);
  if (!token) return null;
  const row = await env.DB.prepare('SELECT ref_id, expires_at FROM sessions WHERE token_hash=? AND kind=?')
    .bind(await sha256Hex(token), kind)
    .first<{ ref_id: number; expires_at: number }>();
  if (!row || row.expires_at < nowSec()) return null;
  return row.ref_id;
}

async function requireMerchant(env: KadiWorkerEnv, req: Request): Promise<number> {
  const id = await getSession(env, req, 'merchant', 'kadi_m');
  if (!id) throw new KadiHttpError(401, 'Please log in');
  return id;
}

interface StaffSessionContext {
  readonly programId: number;
  readonly staffMemberId: number | null;
  readonly staffName: string;
}

async function requireStaffContext(env: KadiWorkerEnv, req: Request): Promise<StaffSessionContext> {
  const token = getCookie(req, 'kadi_s');
  if (!token) throw new KadiHttpError(401, 'Staff PIN login required');
  const row = await env.DB.prepare(
    'SELECT ref_id, expires_at, staff_member_id, COALESCE(staff_name, \'\') AS staff_name FROM sessions WHERE token_hash=? AND kind=\'staff\''
  )
    .bind(await sha256Hex(token))
    .first<{ ref_id: number; expires_at: number; staff_member_id: number | null; staff_name: string }>();
  if (!row || row.expires_at < nowSec()) {
    throw new KadiHttpError(401, 'Staff PIN login required');
  }
  if (row.staff_member_id !== null && row.staff_member_id !== undefined) {
    const sm = await env.DB.prepare('SELECT active, name, role FROM staff_members WHERE id=? AND program_id=?')
      .bind(row.staff_member_id, row.ref_id)
      .first<{ active: number; name: string; role: string }>();
    if (!sm || !sm.active) {
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256Hex(token)).run();
      throw new KadiHttpError(401, 'Your staff PIN has been suspended by the venue manager');
    }
    const label = row.staff_name || `${sm.name} (${sm.role[0]!.toUpperCase()}${sm.role.slice(1)})`;
    return { programId: row.ref_id, staffMemberId: row.staff_member_id, staffName: label };
  }
  return {
    programId: row.ref_id,
    staffMemberId: null,
    staffName: row.staff_name || 'Owner / Master PIN',
  };
}

async function ownedProgram(env: KadiWorkerEnv, merchantId: number, programId: number): Promise<ProgramRow> {
  const p = await env.DB.prepare('SELECT * FROM programs WHERE id=? AND merchant_id=?')
    .bind(programId, merchantId)
    .first<ProgramRow>();
  if (!p) throw new KadiHttpError(404, 'Programme not found');
  return p;
}

async function allocateUniqueJoinCode(env: KadiWorkerEnv, businessName: string): Promise<string> {
  let prefix = businessName
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 4);
  if (/^(?:TRIB|SONN)/.test(prefix)) {
    prefix = 'KADI';
  }
  while (prefix.length < 4) {
    prefix += ALPHABET[crypto.getRandomValues(new Uint8Array(1))[0]! % 20]!;
  }
  for (let attempt = 0; attempt < 12; attempt++) {
    const suffix = randomCode(2);
    const candidate = `${prefix}${suffix}`.slice(0, 6);
    const hit = await env.DB.prepare('SELECT id FROM programs WHERE join_code=?')
      .bind(candidate)
      .first<{ id: number }>();
    if (!hit) return candidate;
  }
  return randomCode(6);
}

async function ensureProgramJoinCode(env: KadiWorkerEnv, p: ProgramRow): Promise<ProgramRow> {
  if (p.join_code && p.join_code.trim().length >= 5) return p;
  const code = await allocateUniqueJoinCode(env, p.name);
  await env.DB.prepare('UPDATE programs SET join_code=? WHERE id=?').bind(code, p.id).run();
  return { ...p, join_code: code };
}

function getMasterTotpSecret(env: KadiWorkerEnv, p: ProgramRow): string {
  const base = (env.KADI_MASTER_KMS_KEY || env.PAYMENT_WEBHOOK_SECRET || 'kadi-7star-kms-dev-seed').trim();
  return `${base}:${p.staff_pin_salt}`;
}

function customerHasRedeemableValue(p: ProgramRow, c: CustomerRow): boolean {
  if (c.rewards_available > 0) return true;
  if ((c.prepaid_balance ?? 0) > 0) return true;
  if ((c.pass_remaining ?? 0) > 0) return true;
  if ((p.kind === 'points' || p.kind === 'tier') && c.points > 0) return true;
  return false;
}

async function recordEarnedPointsBatch(
  env: KadiWorkerEnv,
  p: ProgramRow,
  customerId: number,
  pointsEarned: number,
  providerRef: string,
  now: number
): Promise<void> {
  if (pointsEarned < 1 || (p.kind !== 'points' && p.kind !== 'tier')) return;
  const ttlDays = Math.max(30, p.point_ttl_days ?? 365);
  const expiresAt = now + ttlDays * DAY_SEC;
  await env.DB.prepare(
    `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
     VALUES(?,?,?,?,?,'ACTIVE',?,?)`
  )
    .bind(p.id, customerId, providerRef.slice(0, 64), pointsEarned, pointsEarned, now, expiresAt)
    .run();
}

async function consumePointsFifo(
  env: KadiWorkerEnv,
  p: ProgramRow,
  c: CustomerRow,
  pointsToBurn: number,
  transactionId: number,
  now: number
): Promise<void> {
  if (pointsToBurn < 1) return;
  const activeSum = await env.DB.prepare(
    "SELECT COALESCE(SUM(points_remaining),0) AS rem FROM loyalty_point_batches WHERE program_id=? AND customer_id=? AND status='ACTIVE' AND expires_at>?"
  )
    .bind(p.id, c.id, now)
    .first<{ rem: number }>();
  const currentRem = Number(activeSum?.rem ?? 0);
  if (currentRem < pointsToBurn) {
    const gap = pointsToBurn - currentRem;
    const ttlDays = Math.max(30, p.point_ttl_days ?? 365);
    await env.DB.prepare(
      `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
       VALUES(?,?,'LEGACY_BACKFILL',?,?,'ACTIVE',?,?)`
    )
      .bind(p.id, c.id, gap, gap, now, now + ttlDays * DAY_SEC)
      .run();
  }

  const { results: batches } = await env.DB.prepare(
    `SELECT id, points_remaining FROM loyalty_point_batches
     WHERE program_id=? AND customer_id=? AND status='ACTIVE' AND points_remaining>0 AND expires_at>?
     ORDER BY expires_at ASC, earned_at ASC, id ASC`
  )
    .bind(p.id, c.id, now)
    .all<{ id: number; points_remaining: number }>();

  let left = pointsToBurn;
  for (const b of batches) {
    if (left <= 0) break;
    const deduct = Math.min(b.points_remaining, left);
    const nextRem = b.points_remaining - deduct;
    await env.DB.prepare(
      "UPDATE loyalty_point_batches SET points_remaining=?, status=CASE WHEN ?=0 THEN 'DEPLETED' ELSE 'ACTIVE' END WHERE id=?"
    )
      .bind(nextRem, nextRem, b.id)
      .run();
    await env.DB.prepare(
      'INSERT INTO point_batch_consumptions(transaction_id,batch_id,points_deducted,created_at) VALUES(?,?,?,?)'
    )
      .bind(transactionId, b.id, deduct, now)
      .run();
    left -= deduct;
  }
}

async function restoreFifoBatchesOnUndo(
  env: KadiWorkerEnv,
  transactionId: number,
  clientId?: string | null
): Promise<void> {
  const { results } = await env.DB.prepare(
    'SELECT batch_id, points_deducted FROM point_batch_consumptions WHERE transaction_id=?'
  )
    .bind(transactionId)
    .all<{ batch_id: number; points_deducted: number }>();
  for (const r of results) {
    await env.DB.prepare(
      "UPDATE loyalty_point_batches SET points_remaining=points_remaining+?, status='ACTIVE' WHERE id=?"
    )
      .bind(r.points_deducted, r.batch_id)
      .run();
  }
  await env.DB.prepare('DELETE FROM point_batch_consumptions WHERE transaction_id=?')
    .bind(transactionId)
    .run();

  // Also retire any points batch created by this undone earn transaction
  await env.DB.prepare('DELETE FROM loyalty_point_batches WHERE provider_ref=?')
    .bind(`TILL_${transactionId}`)
    .run();
  if (clientId && clientId.startsWith('autostamp_')) {
    const chkId = clientId.slice('autostamp_'.length);
    const chk = await env.DB.prepare('SELECT provider_ref FROM payment_checkouts WHERE id=?')
      .bind(chkId)
      .first<{ provider_ref: string | null }>();
    if (chk?.provider_ref) {
      await env.DB.prepare('DELETE FROM loyalty_point_batches WHERE provider_ref=?')
        .bind(chk.provider_ref)
        .run();
    }
  }
}

async function verifyAndLockCustomerTotp(
  env: KadiWorkerEnv,
  p: ProgramRow,
  c: CustomerRow,
  rawSubmittedTotp: string,
  nowUnixSec = nowSec()
): Promise<number> {
  const parsed = parseSubmittedTotpPayload(rawSubmittedTotp);
  const digits =
    parsed.kind === 'kadi1_qr' || parsed.kind === 'code_and_totp' || parsed.kind === 'totp_only'
      ? parsed.totp8
      : rawSubmittedTotp.replace(/[\s-]/g, '');

  if (
    (parsed.kind === 'kadi1_qr' || parsed.kind === 'code_and_totp') &&
    parsed.memberCode !== c.code.toUpperCase()
  ) {
    throw new KadiHttpError(400, 'Pass code belongs to a different member card');
  }

  const check = await verifyRedemptionTotp({
    masterSecret: getMasterTotpSecret(env, p),
    programId: p.id,
    customerId: c.id,
    customerCode: c.code,
    secretVersion: Math.max(1, c.qr_secret_version ?? 1),
    submittedTotp: digits,
    lastRedeemedStep: c.last_redeemed_step ?? 0,
    nowUnixSec,
  });

  if (!check.valid || check.matchedStep === undefined) {
    if (check.reason === 'REPLAY_BLOCKED') {
      throw new KadiHttpError(
        409,
        '⛔ QR_REPLAY_DETECTED — This 2-minute rotating pass was already scanned once. Wait for the next 2-minute rotation.'
      );
    }
    if (check.reason === 'MALFORMED_CODE') {
      throw new KadiHttpError(400, 'Enter the live 8-digit 2-minute rotating pass code from the customer card');
    }
    throw new KadiHttpError(
      401,
      '⛔ EXPIRED_SCREENSHOT_OR_INVALID — Screenshot or expired 2-minute pass rejected. Ask guest to show their live rotating pass.'
    );
  }

  const upd = await env.DB.prepare(
    'UPDATE customers SET last_redeemed_step=? WHERE id=? AND COALESCE(last_redeemed_step,0) < ?'
  )
    .bind(check.matchedStep, c.id, check.matchedStep)
    .run();
  if (upd.meta.changes < 1) {
    throw new KadiHttpError(409, '⛔ QR_REPLAY_DETECTED — Concurrent double-scan blocked.');
  }
  return check.matchedStep;
}

async function assertMerchantTrialActiveForExportsAndCampaigns(
  env: KadiWorkerEnv,
  merchantId: number
): Promise<void> {
  const m = await env.DB.prepare('SELECT plan_tier, trial_ends_at, plan_expires_at FROM merchants WHERE id=?')
    .bind(merchantId)
    .first<{ plan_tier?: string; trial_ends_at?: number; plan_expires_at?: number }>();
  if (!m) return;
  const tier = m.plan_tier ?? 'trial_paylock';
  const t = nowSec();
  if (tier === 'trial_paylock') {
    const ends = m.trial_ends_at ?? 0;
    if (ends > 0 && t > ends) {
      throw new KadiHttpError(
        402,
        'Your 14-day Free Trial has ended — activate Duka (KSh 1,500/mo), Biashara (KSh 4,500/mo), or Enterprise (KSh 9,500/mo) via M-Pesa in the KSh Plan tab to unlock campaigns & CSV exports. Customer stamp earning remains active.'
      );
    }
    return;
  }
  const paidEnds = m.plan_expires_at ?? 0;
  if (paidEnds > 0 && t > paidEnds) {
    throw new KadiHttpError(
      402,
      `Your ${tier.toUpperCase()} subscription period has expired — renew via M-Pesa STK Push or Ratiba in the KSh Plan tab to unlock campaigns & CSV exports. Customer stamp earning remains active.`
    );
  }
}

export function serializePublicProgram(p: ProgramRow) {
  const monogram =
    (p.logo_monogram && p.logo_monogram.trim()) ||
    p.name
      .split(/\s+/)
      .map((w) => w.replace(/[^A-Za-z0-9]/g, '')[0] ?? '')
      .join('')
      .toUpperCase()
      .slice(0, 2) ||
    'K';
  return {
    slug: p.slug,
    join_code: p.join_code ?? '',
    industry: p.industry ?? 'cafe',
    logo_monogram: monogram,
    point_ttl_days: p.point_ttl_days ?? 365,
    ksh_per_point: p.ksh_per_point ?? 1,
    name: p.name,
    tagline: p.tagline,
    c1: p.c1,
    c2: p.c2,
    fg: p.fg,
    kind: p.kind,
    currency: 'KSh ',
    stamp_goal: p.stamp_goal,
    stamp_min_spend: p.stamp_min_spend,
    spend_per_point: p.spend_per_point,
    point_goal: p.point_goal,
    silver_at: p.silver_at,
    gold_at: p.gold_at,
    reward: p.reward,
    welcome_stamps: p.welcome_stamps,
    prepaid_topup_price: p.prepaid_topup_price ?? 2500,
    prepaid_bonus_pct: p.prepaid_bonus_pct ?? 10,
    membership_price: p.membership_price ?? 3000,
    membership_days: p.membership_days ?? 30,
    pass_visits: p.pass_visits ?? 10,
    pass_price: p.pass_price ?? 4500,
    google_review_url: p.google_review_url ?? '',
    tripadvisor_url: p.tripadvisor_url ?? '',
    review_bonus_points: p.review_bonus_points ?? 0,
    geofence_enabled: p.latitude !== null && p.latitude !== undefined && p.longitude !== null && p.longitude !== undefined,
    geofence_radius_m: p.geofence_radius_m ?? 150,
    geofence_message: p.geofence_message ?? '',
    stripe_enabled: Boolean(p.stripe_checkout_url),
    pesapal_enabled: Boolean(p.paypal_checkout_url),
    paypal_enabled: Boolean(p.paypal_checkout_url),
    mpesa_till: p.mpesa_till ?? '',
    till_verified: Boolean(p.till_verified ?? 0),
    auto_stamp_enabled: Boolean(p.auto_stamp_enabled ?? 1),
    auto_stamp_ready: Boolean(
      (p.auto_stamp_enabled ?? 1) && ((p.mpesa_till ?? '').trim().length > 0 || Boolean(p.till_verified ?? 0))
    ),
    auto_stamp_cooldown_min: p.auto_stamp_cooldown_min ?? 30,
    require_phone_on_join: Boolean(p.require_phone_on_join ?? 1),
  };
}

export function serializePublicCustomer(
  c: CustomerRow,
  rewardTokens?: {
    singleUseQr: string | null;
    singleUseClaimCode: string | null;
    totpDisplayCode?: string | null;
    totpSeedHex?: string | null;
    totpStepSeconds?: number;
    qrSecretVersion?: number;
    hasRedeemableValue?: boolean;
  }
) {
  const activeMembership = (c.membership_until ?? 0) > nowSec();
  const base: Record<string, unknown> = {
    name: c.name,
    code: c.code,
    stamps: c.stamps,
    points: c.points,
    lifetime_points: c.lifetime_points,
    rewards_available: c.rewards_available,
    rewards_redeemed: c.rewards_redeemed,
    visits: c.visits,
    prepaid_balance: c.prepaid_balance ?? 0,
    pass_remaining: c.pass_remaining ?? 0,
    membership_until: c.membership_until ?? 0,
    membership_active: activeMembership,
    active_table: c.active_table ?? '',
    single_use_qr: rewardTokens?.singleUseQr ?? null,
    single_use_claim_code: rewardTokens?.singleUseClaimCode ?? null,
    totp_display_code: rewardTokens?.totpDisplayCode ?? null,
    totp_step_seconds: rewardTokens?.totpStepSeconds ?? TOTP_TIME_STEP_SECONDS,
    qr_secret_version: rewardTokens?.qrSecretVersion ?? (c.qr_secret_version ?? 1),
    marketing_opt_out: Boolean(c.marketing_opt_out ?? 0),
    has_redeemable_value: rewardTokens?.hasRedeemableValue ?? false,
  };
  if (rewardTokens?.totpSeedHex) {
    base.totp_seed_hex = rewardTokens.totpSeedHex;
  }
  return base;
}

async function deriveSingleUseRewardSecrets(
  p: ProgramRow,
  c: { id: number; code: string },
  nonce: string
): Promise<{ sig16: string; claim6: string; qrPayload: string }> {
  const signingKey = `${p.staff_pin_hash}:${p.staff_pin_salt}:${p.id}`;
  const macHex = await hmacSha256Hex(signingKey, `KADI-RWD1:${c.id}:${c.code}:${nonce}`);
  const sig16 = macHex.slice(0, 16).toUpperCase();
  let claim6 = '';
  for (let i = 0; i < 6; i++) {
    const byte = Number.parseInt(macHex.slice(16 + i * 2, 18 + i * 2), 16);
    claim6 += ALPHABET[byte % ALPHABET.length]!;
  }
  return {
    sig16,
    claim6,
    qrPayload: `KADI-RWD1:${c.code}:${nonce}:${sig16}`,
  };
}

async function serializeCustomerWithSingleUseReward(
  env: KadiWorkerEnv,
  p: ProgramRow,
  c: CustomerRow,
  opts?: { readonly includePrivatePassSeed?: boolean }
) {
  const secretVersion = Math.max(1, c.qr_secret_version ?? 1);
  const seedHex = await deriveWalletTotpSeedHex({
    masterSecret: getMasterTotpSecret(env, p),
    programId: p.id,
    customerId: c.id,
    customerCode: c.code,
    secretVersion,
  });

  const hasRedeemable = customerHasRedeemableValue(p, c);
  if (!hasRedeemable) {
    return serializePublicCustomer(c, {
      singleUseQr: null,
      singleUseClaimCode: null,
      totpDisplayCode: null,
      totpSeedHex: opts?.includePrivatePassSeed ? seedHex : null,
      totpStepSeconds: TOTP_TIME_STEP_SECONDS,
      qrSecretVersion: secretVersion,
      hasRedeemableValue: false,
    });
  }

  const step = currentTotpStep(nowSec());
  const totp8 = await generateTotp8FromSeedHex(seedHex, step);
  const compactTotpQr = buildCompactKadiTotpQr(c.code, totp8);
  const formattedTotp = `${totp8.slice(0, 4)}-${totp8.slice(4)}`;

  let claim6Formatted: string | null = null;
  if (c.rewards_available > 0) {
    let nonce = (c.reward_nonce ?? '').trim();
    if (nonce.length < 10) {
      nonce = randomCode(14);
      await env.DB.prepare('UPDATE customers SET reward_nonce=? WHERE id=?').bind(nonce, c.id).run();
      c = { ...c, reward_nonce: nonce };
    }
    const derived = await deriveSingleUseRewardSecrets(p, c, nonce);
    claim6Formatted = `${derived.claim6.slice(0, 3)}-${derived.claim6.slice(3)}`;
  }

  return serializePublicCustomer(c, {
    singleUseQr: compactTotpQr,
    singleUseClaimCode: claim6Formatted,
    totpDisplayCode: formattedTotp,
    totpSeedHex: opts?.includePrivatePassSeed ? seedHex : null,
    totpStepSeconds: TOTP_TIME_STEP_SECONDS,
    qrSecretVersion: secretVersion,
    hasRedeemableValue: true,
  });
}

const tierOf = (p: ProgramRow, lifetime: number): 'Bronze' | 'Silver' | 'Gold' =>
  lifetime >= p.gold_at ? 'Gold' : lifetime >= p.silver_at ? 'Silver' : 'Bronze';

const multiplierOf = (p: ProgramRow, lifetime: number): number =>
  lifetime >= p.gold_at ? 2 : lifetime >= p.silver_at ? 1.5 : 1;

function applyEarnRule(p: ProgramRow, c: CustomerRow, actionKind: 'stamp' | 'bill', amount: number) {
  let stamps = c.stamps;
  let points = c.points;
  let life = c.lifetime_points;
  let rew = c.rewards_available;
  let earned = 0;

  if (p.kind === 'stamp') {
    if (actionKind === 'bill' && p.stamp_min_spend > 0 && amount < p.stamp_min_spend) {
      throw new KadiHttpError(400, `Minimum spend for a stamp is ${p.currency} ${p.stamp_min_spend}`);
    }
    earned = actionKind === 'stamp' ? Math.max(1, amount) : 1;
    stamps += earned;
    while (stamps >= p.stamp_goal) {
      stamps -= p.stamp_goal;
      rew++;
    }
  } else {
    if (actionKind !== 'bill') throw new KadiHttpError(400, 'Enter the bill amount');
    earned = Math.floor((amount / p.spend_per_point) * multiplierOf(p, life));
    if (earned < 1) {
      throw new KadiHttpError(400, `Minimum spend for a point is ${p.currency} ${p.spend_per_point}`);
    }
    const before = life;
    points += earned;
    life += earned;
    if (p.kind === 'points') {
      while (points >= p.point_goal) {
        points -= p.point_goal;
        rew++;
      }
    } else if (p.kind === 'tier') {
      if (before < p.silver_at && life >= p.silver_at) rew++;
      if (before < p.gold_at && life >= p.gold_at) rew++;
    }
  }
  return { stamps, points, life, rew, earned };
}

async function findCustomerForProgram(
  env: KadiWorkerEnv,
  programId: number,
  rawCode: string | null
): Promise<CustomerRow> {
  const code = String(rawCode ?? '')
    .toUpperCase()
    .replace(/^KADI:/, '')
    .replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) throw new KadiHttpError(400, 'Invalid 8-character customer code');
  const c = await env.DB.prepare('SELECT * FROM customers WHERE code=? AND program_id=?')
    .bind(code, programId)
    .first<CustomerRow>();
  if (!c) throw new KadiHttpError(404, 'Customer not found for this business');
  return c;
}

/**
 * Pay-First Settlement Engine:
 * Strictly verifies `paidAmount >= expected_amount` and idempotently prevents duplicate provider_ref credits.
 */
async function settleVerifiedCheckout(
  env: KadiWorkerEnv,
  params: {
    readonly checkoutId: string;
    readonly providerRef: string;
    readonly paidAmount: number;
    readonly restrictProgramId?: number | undefined;
  }
) {
  const row = await env.DB.prepare('SELECT * FROM payment_checkouts WHERE id=?')
    .bind(params.checkoutId)
    .first<{
      id: string;
      program_id: number;
      customer_id: number;
      purchase_kind: 'prepaid_topup' | 'membership' | 'multivisit_pass' | 'bill_auto_stamp';
      expected_amount: number;
      credit_value: number;
      status: string;
      provider_ref: string | null;
      table_label?: string;
    }>();

  if (!row) throw new KadiHttpError(404, 'Checkout session not found');
  if (params.restrictProgramId !== undefined && row.program_id !== params.restrictProgramId) {
    throw new KadiHttpError(403, 'Checkout belongs to a different programme');
  }

  // Idempotent replay check
  if (row.status === 'settled' || row.status === 'settled_cooldown') {
    if (row.provider_ref === params.providerRef) {
      const cust = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
        .bind(row.customer_id)
        .first<CustomerRow>();
      return {
        idempotentReplay: true,
        autoStamped: false,
        checkoutId: row.id,
        customer: cust ? serializePublicCustomer(cust) : null,
      };
    }
    throw new KadiHttpError(409, 'Checkout has already been settled');
  }

  // Duplicate provider_ref across different checkouts check
  const dupRef = await env.DB.prepare('SELECT id FROM payment_checkouts WHERE provider_ref=?')
    .bind(params.providerRef)
    .first<{ id: string }>();
  if (dupRef && dupRef.id !== row.id) {
    throw new KadiHttpError(409, 'Duplicate payment receipt reference rejected');
  }

  // STRICT PAY-FIRST INVARIANT: paidAmount MUST be >= expected_amount
  if (params.paidAmount < row.expected_amount) {
    await env.DB.prepare("UPDATE payment_checkouts SET status='underpaid', paid_amount=? WHERE id=?")
      .bind(params.paidAmount, row.id)
      .run();
    throw new KadiHttpError(
      422,
      `Underpaid checkout rejected: paid ${params.paidAmount}, expected at least ${row.expected_amount}`
    );
  }

  const cust = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
    .bind(row.customer_id)
    .first<CustomerRow>();
  if (!cust) throw new KadiHttpError(404, 'Customer record missing');

  const prog = await env.DB.prepare('SELECT * FROM programs WHERE id=?')
    .bind(row.program_id)
    .first<ProgramRow>();
  if (!prog) throw new KadiHttpError(404, 'Programme missing');

  const t = nowSec();

  // Branch A: Bill Payment -> Automatic Stamp / Points Tick
  if (row.purchase_kind === 'bill_auto_stamp') {
    const cooldownSec = (prog.auto_stamp_cooldown_min ?? 30) * 60;
    const lastAuto = cust.last_auto_stamp_at ?? 0;
    const inCooldown = prog.kind === 'stamp' && cooldownSec > 0 && lastAuto > 0 && t - lastAuto < cooldownSec;

    if (inCooldown) {
      await env.DB.prepare(
        "UPDATE payment_checkouts SET status='settled_cooldown', paid_amount=?, provider_ref=?, settled_at=? WHERE id=?"
      )
        .bind(params.paidAmount, params.providerRef, t, row.id)
        .run();
      return {
        idempotentReplay: false,
        autoStamped: false,
        cooldownSkipped: true,
        checkoutId: row.id,
        purchaseKind: row.purchase_kind,
        credited: 0,
        customer: serializePublicCustomer(cust),
      };
    }

    const earn =
      prog.kind === 'stamp' || prog.kind === 'points' || prog.kind === 'tier'
        ? applyEarnRule(prog, cust, 'bill', params.paidAmount)
        : {
            stamps: cust.stamps,
            points: cust.points,
            life: cust.lifetime_points,
            rew: cust.rewards_available,
            earned: 0,
          };

    await env.DB.prepare(
      "UPDATE payment_checkouts SET status='settled', paid_amount=?, provider_ref=?, settled_at=? WHERE id=?"
    )
      .bind(params.paidAmount, params.providerRef, t, row.id)
      .run();

    await env.DB.prepare(
      `UPDATE customers
       SET stamps=?, points=?, lifetime_points=?, rewards_available=?, visits=visits+1, last_visit=?, last_auto_stamp_at=?,
           active_table=CASE WHEN ?!='' THEN ? ELSE active_table END
       WHERE id=?`
    )
      .bind(
        earn.stamps,
        earn.points,
        earn.life,
        earn.rew,
        t,
        t,
        row.table_label ?? '',
        row.table_label ?? '',
        cust.id
      )
      .run();

    const txRes = await env.DB.prepare(
      `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        row.program_id,
        cust.id,
        'bill',
        params.paidAmount,
        cust.stamps,
        cust.points,
        cust.lifetime_points,
        cust.rewards_available,
        cust.rewards_redeemed,
        cust.visits,
        cust.last_visit,
        cust.prepaid_balance ?? 0,
        cust.pass_remaining ?? 0,
        cust.membership_until ?? 0,
        t,
        `autostamp_${row.id}`
      )
      .run();

    if (earn.earned > 0 && (prog.kind === 'points' || prog.kind === 'tier')) {
      await recordEarnedPointsBatch(env, prog, cust.id, earn.earned, params.providerRef, t);
      if (prog.kind === 'points' && earn.rew > cust.rewards_available) {
        const converted = (earn.rew - cust.rewards_available) * prog.point_goal;
        await consumePointsFifo(env, prog, cust, converted, txRes.meta.last_row_id, t);
      }
    }

    const updatedCust = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
      .bind(cust.id)
      .first<CustomerRow>();
    await notifyAppleWalletPassUpdated(env, cust.id, t);

    return {
      idempotentReplay: false,
      autoStamped: earn.earned > 0,
      earned: earn.earned,
      rewardUnlocked: earn.rew > cust.rewards_available,
      checkoutId: row.id,
      purchaseKind: row.purchase_kind,
      credited: earn.earned,
      customer: updatedCust ? serializePublicCustomer(updatedCust) : null,
    };
  }

  let nextPrepaid = cust.prepaid_balance ?? 0;
  let nextPass = cust.pass_remaining ?? 0;
  let nextMemUntil = cust.membership_until ?? 0;

  if (row.purchase_kind === 'prepaid_topup') {
    nextPrepaid += row.credit_value;
  } else if (row.purchase_kind === 'multivisit_pass') {
    nextPass += row.credit_value;
  } else if (row.purchase_kind === 'membership') {
    const baseTime = Math.max(t, nextMemUntil);
    nextMemUntil = baseTime + row.credit_value * DAY_SEC;
  }

  await env.DB.prepare(
    "UPDATE payment_checkouts SET status='settled', paid_amount=?, provider_ref=?, settled_at=? WHERE id=?"
  )
    .bind(params.paidAmount, params.providerRef, t, row.id)
    .run();

  await env.DB.prepare(
    'UPDATE customers SET prepaid_balance=?, pass_remaining=?, membership_until=? WHERE id=?'
  )
    .bind(nextPrepaid, nextPass, nextMemUntil, cust.id)
    .run();

  await env.DB.prepare(
    `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(
      row.program_id,
      cust.id,
      row.purchase_kind,
      params.paidAmount,
      cust.stamps,
      cust.points,
      cust.lifetime_points,
      cust.rewards_available,
      cust.rewards_redeemed,
      cust.visits,
      cust.last_visit,
      cust.prepaid_balance ?? 0,
      cust.pass_remaining ?? 0,
      cust.membership_until ?? 0,
      t,
      `pay_${row.id}`
    )
    .run();

  const updated = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
    .bind(cust.id)
    .first<CustomerRow>();
  await notifyAppleWalletPassUpdated(env, cust.id, t);

  return {
    idempotentReplay: false,
    autoStamped: false,
    checkoutId: row.id,
    purchaseKind: row.purchase_kind,
    credited: row.credit_value,
    customer: updated ? serializePublicCustomer(updated) : null,
  };
}

/**
 * Automated Birthday & "We Miss You" Retention Sweep (Cron + On-Demand Dashboard Trigger)
 */
export async function runAutomatedRetentionSweep(
  env: KadiWorkerEnv,
  restrictProgramId?: number
): Promise<{ birthdayCount: number; winbackCount: number }> {
  const t = nowSec();
  const nowDate = new Date();
  const currentYear = nowDate.getUTCFullYear();
  const todayMmDd = nowDate.toISOString().slice(5, 10); // MM-DD

  const { results: programs } = restrictProgramId
    ? await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(restrictProgramId).all<ProgramRow>()
    : await env.DB.prepare('SELECT * FROM programs').all<ProgramRow>();

  let birthdayCount = 0;
  let winbackCount = 0;

  for (const p of programs) {
    if (p.auto_birthday_enabled ?? 1) {
      const { results: bdays } = await env.DB.prepare(
        'SELECT id FROM customers WHERE program_id=? AND birthday=? AND COALESCE(last_birthday_year,0) < ?'
      )
        .bind(p.id, todayMmDd, currentYear)
        .all<{ id: number }>();

      if (bdays.length > 0) {
        const bdayTitle = `Happy Birthday from ${p.name}!`;
        const bdayBody = p.birthday_message ?? 'Show your card this week for a birthday treat on us.';
        for (const c of bdays) {
          await env.DB.prepare(
            'UPDATE customers SET rewards_available=rewards_available+1, last_birthday_year=? WHERE id=?'
          )
            .bind(currentYear, c.id)
            .run();
          await notifyAppleWalletPassUpdated(env, c.id, t);
        }
        let bdayDelivered = bdays.length;
        if (env.VAPID_PRIVATE_JWK_JSON && env.VAPID_PUBLIC_KEY) {
          const placeholders = bdays.map(() => '?').join(',');
          const { results: bdaySubs } = await env.DB.prepare(
            `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE program_id=? AND active=1 AND customer_id IN (${placeholders})`
          )
            .bind(p.id, ...bdays.map((b) => b.id))
            .all<PushSubscriptionRecord>();
          if (bdaySubs.length > 0) {
            const sent = await deliverVapidWebPushBroadcast({
              db: env.DB,
              subscriptions: bdaySubs,
              vapidPublicKey: env.VAPID_PUBLIC_KEY,
              vapidPrivateJwkJson: env.VAPID_PRIVATE_JWK_JSON,
              vapidSubject: env.VAPID_SUBJECT,
              payload: { title: bdayTitle, body: bdayBody, url: `/j/${p.slug}`, tag: `kadi-bday-${p.id}` },
              fetchFn: env.fetchImpl,
            });
            bdayDelivered = sent.deliveredCount;
          }
        }
        await env.DB.prepare(
          'INSERT INTO push_campaigns(program_id,kind,title,body,target_segment,targeted_count,delivered_count,created_at) VALUES(?,?,?,?,?,?,?,?)'
        )
          .bind(
            p.id,
            'auto_birthday',
            bdayTitle,
            bdayBody,
            'birthday_today',
            bdays.length,
            bdayDelivered,
            t
          )
          .run();
        birthdayCount += bdays.length;
      }
    }

    if (p.auto_winback_enabled ?? 1) {
      const days = p.winback_days ?? 30;
      const cutoff = t - days * DAY_SEC;
      const { results: lapsed } = await env.DB.prepare(
        'SELECT id FROM customers WHERE program_id=? AND visits>0 AND last_visit<? AND COALESCE(last_winback_at,0) < ?'
      )
        .bind(p.id, cutoff, cutoff)
        .all<{ id: number }>();

      if (lapsed.length > 0) {
        const winTitle = `We miss you at ${p.name}!`;
        const winBody = p.winback_message ?? 'Pop in this week and keep earning toward your next reward.';
        for (const c of lapsed) {
          await env.DB.prepare('UPDATE customers SET last_winback_at=? WHERE id=?').bind(t, c.id).run();
        }
        let winDelivered = lapsed.length;
        if (env.VAPID_PRIVATE_JWK_JSON && env.VAPID_PUBLIC_KEY) {
          const placeholders = lapsed.map(() => '?').join(',');
          const { results: winSubs } = await env.DB.prepare(
            `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE program_id=? AND active=1 AND customer_id IN (${placeholders})`
          )
            .bind(p.id, ...lapsed.map((l) => l.id))
            .all<PushSubscriptionRecord>();
          if (winSubs.length > 0) {
            const sent = await deliverVapidWebPushBroadcast({
              db: env.DB,
              subscriptions: winSubs,
              vapidPublicKey: env.VAPID_PUBLIC_KEY,
              vapidPrivateJwkJson: env.VAPID_PRIVATE_JWK_JSON,
              vapidSubject: env.VAPID_SUBJECT,
              payload: { title: winTitle, body: winBody, url: `/j/${p.slug}`, tag: `kadi-winback-${p.id}` },
              fetchFn: env.fetchImpl,
            });
            winDelivered = sent.deliveredCount;
          }
        }
        await env.DB.prepare(
          'INSERT INTO push_campaigns(program_id,kind,title,body,target_segment,targeted_count,delivered_count,created_at) VALUES(?,?,?,?,?,?,?,?)'
        )
          .bind(
            p.id,
            'auto_winback',
            winTitle,
            winBody,
            `lapsed_${days}d`,
            lapsed.length,
            winDelivered,
            t
          )
          .run();
        winbackCount += lapsed.length;
      }
    }
  }

  return { birthdayCount, winbackCount };
}

async function computeProgramStats(env: KadiWorkerEnv, p: ProgramRow) {
  const t = nowSec();
  const since7 = t - 7 * DAY_SEC;
  const since30 = t - (p.winback_days ?? 30) * DAY_SEC;
  const scalar = async (sql: string, ...args: unknown[]): Promise<number> => {
    const row = await env.DB.prepare(sql).bind(...args).first<{ n: number }>();
    return Number(row?.n ?? 0);
  };

  const { results: daily } = await env.DB.prepare(
    `SELECT date(created_at,'unixepoch') AS d, COUNT(*) AS n FROM transactions
     WHERE program_id=? AND type IN ('stamp','bill','prepaid_spend','punch_pass','verify_membership') AND undone=0 AND created_at>=?
     GROUP BY d ORDER BY d`
  )
    .bind(p.id, t - 14 * DAY_SEC)
    .all<{ d: string; n: number }>();

  const { results: lapsed } = await env.DB.prepare(
    `SELECT name,phone,last_visit,visits FROM customers WHERE program_id=? AND visits>0 AND last_visit<? ORDER BY last_visit LIMIT 50`
  )
    .bind(p.id, since30)
    .all<{ name: string; phone: string; last_visit: number; visits: number }>();

  const mm = new Date().toISOString().slice(5, 7);
  const { results: birthdays } = await env.DB.prepare(
    `SELECT name,phone,birthday FROM customers WHERE program_id=? AND birthday LIKE ? ORDER BY birthday LIMIT 50`
  )
    .bind(p.id, `${mm}-%`)
    .all<{ name: string; phone: string; birthday: string }>();

  const unresolvedRecovery = await scalar(
    "SELECT COUNT(*) n FROM reviews WHERE program_id=? AND routed_to='private_recovery' AND resolved=0",
    p.id
  );
  const avgRatingRow = await env.DB.prepare(
    'SELECT ROUND(AVG(rating),1) AS avg_r, COUNT(*) AS total_r FROM reviews WHERE program_id=?'
  )
    .bind(p.id)
    .first<{ avg_r: number | null; total_r: number }>();

  const pushSubscribers = await scalar(
    'SELECT COUNT(*) n FROM push_subscriptions WHERE program_id=? AND active=1',
    p.id
  );

  const prepaidRevenue = await scalar(
    "SELECT COALESCE(SUM(paid_amount),0) n FROM payment_checkouts WHERE program_id=? AND status='settled'",
    p.id
  );

  const kshPerPt = Math.max(1, p.ksh_per_point ?? 1);
  const activePointsLiability = await scalar(
    "SELECT COALESCE(SUM(points_remaining),0) n FROM loyalty_point_batches WHERE program_id=? AND status='ACTIVE' AND expires_at>?",
    p.id,
    t
  );
  const expiring30dPoints = await scalar(
    "SELECT COALESCE(SUM(points_remaining),0) n FROM loyalty_point_batches WHERE program_id=? AND status='ACTIVE' AND expires_at>? AND expires_at<=?",
    p.id,
    t,
    t + 30 * DAY_SEC
  );
  const breakageExpiredPoints = await scalar(
    'SELECT COALESCE(SUM(points_expired),0) n FROM loyalty_breakage_logs WHERE program_id=?',
    p.id
  );
  const breakageKshRetired = await scalar(
    'SELECT COALESCE(SUM(ksh_liability_retired),0) n FROM loyalty_breakage_logs WHERE program_id=?',
    p.id
  );
  const expiryAlertsSent = await scalar(
    "SELECT COUNT(*) n FROM expiry_notification_logs WHERE program_id=? AND channel IN ('whatsapp_utility','sms_fallback','queued_local')",
    p.id
  );

  return {
    members: await scalar('SELECT COUNT(*) n FROM customers WHERE program_id=?', p.id),
    new7: await scalar('SELECT COUNT(*) n FROM customers WHERE program_id=? AND created_at>=?', p.id, since7),
    visits7: await scalar(
      "SELECT COUNT(*) n FROM transactions WHERE program_id=? AND type IN ('stamp','bill','prepaid_spend','punch_pass','verify_membership','redeem_points') AND undone=0 AND created_at>=?",
      p.id,
      since7
    ),
    redeemed: await scalar(
      "SELECT COUNT(*) n FROM transactions WHERE program_id=? AND type IN ('redeem','redeem_points') AND undone=0",
      p.id
    ),
    pending: await scalar('SELECT COALESCE(SUM(rewards_available),0) n FROM customers WHERE program_id=?', p.id),
    unresolvedRecovery,
    avgRating: avgRatingRow?.avg_r ?? null,
    totalReviews: Number(avgRatingRow?.total_r ?? 0),
    pushSubscribers,
    prepaidRevenue,
    activePointsLiability,
    activeKshLiability: activePointsLiability * kshPerPt,
    expiring30dPoints,
    breakageExpiredPoints,
    breakageKshRetired,
    expiryAlertsSent,
    daily,
    lapsed,
    birthdays,
  };
}

export async function handleKadiApiRequest(
  req: Request,
  env: KadiWorkerEnv,
  url: URL
): Promise<Response> {
  const path = url.pathname;
  const method = req.method;
  const iter = getIter(env);

  if (path === '/api/health' && method === 'GET') {
    const probe = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    return jsonResp({
      ok: probe?.ok === 1,
      service: '7Star Kadi Loyalty & Reputation OS (Kenya KES Edition v3.0)',
      version: '3.0.0',
      currency: 'KES',
      formats: ['stamp', 'points', 'tier', 'prepaid', 'membership', 'multivisit', 'coupon'],
    });
  }

  // Signed payment webhook (HMAC-verified, bounded 32 KB body, exempt from browser Origin cookie check)
  if (path === '/api/webhooks/payment' && method === 'POST') {
    const secret = env.PAYMENT_WEBHOOK_SECRET?.trim();
    if (!secret) throw new KadiHttpError(503, 'Payment webhook secret not configured');
    const rawText = await readBoundedText(req, 32_768);
    const sig = req.headers.get('x-kadi-webhook-signature')?.trim() ?? '';
    const expected = await hmacSha256Hex(secret, rawText);
    if (!sig || !safeEqual(sig.toLowerCase(), expected.toLowerCase())) {
      throw new KadiHttpError(401, 'Invalid payment webhook signature');
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new KadiHttpError(400, 'Invalid webhook JSON');
    }
    const payload = parseZod(KadiVerifyCheckoutWebhookSchema, parsedJson);
    const settled = await settleVerifiedCheckout(env, payload);
    return jsonResp({ ok: true, ...settled });
  }

  // Signed External M-Pesa Till/Paybill C2B / Pesapal / Hospitality OS Auto-Stamp Webhook (Phone or Card Code Match)
  if (path === '/api/webhooks/auto-stamp' && method === 'POST') {
    const secret = env.PAYMENT_WEBHOOK_SECRET?.trim();
    if (!secret) throw new KadiHttpError(503, 'Payment webhook secret not configured');
    const rawText = await readBoundedText(req, 32_768);
    const sig = req.headers.get('x-kadi-webhook-signature')?.trim() ?? '';
    const expected = await hmacSha256Hex(secret, rawText);
    if (!sig || !safeEqual(sig.toLowerCase(), expected.toLowerCase())) {
      throw new KadiHttpError(401, 'Invalid payment webhook signature');
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new KadiHttpError(400, 'Invalid webhook JSON');
    }
    const payload = parseZod(KadiExternalAutoStampWebhookSchema, parsedJson);
    const prog = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(payload.slug)
      .first<ProgramRow>();
    if (!prog) throw new KadiHttpError(404, 'Programme not found');
    if (!(prog.auto_stamp_enabled ?? 1)) {
      return jsonResp({ ok: true, autoStamped: false, reason: 'auto_stamp_disabled' });
    }

    // Idempotent providerRef check before creating an auto-stamp checkout record
    const existingChk = await env.DB.prepare(
      'SELECT id, customer_id FROM payment_checkouts WHERE provider_ref=?'
    )
      .bind(payload.providerRef)
      .first<{ id: string; customer_id: number }>();
    if (existingChk) {
      const cust = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
        .bind(existingChk.customer_id)
        .first<CustomerRow>();
      return jsonResp({
        ok: true,
        idempotentReplay: true,
        autoStamped: false,
        checkoutId: existingChk.id,
        customer: cust ? serializePublicCustomer(cust) : null,
      });
    }

    let customer: CustomerRow | null = null;
    if (payload.customerCode) {
      const cleanCode = payload.customerCode
        .toUpperCase()
        .replace(/^KADI:/, '')
        .replace(/[^A-Z0-9]/g, '');
      if (cleanCode.length === 8) {
        customer = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? AND code=?')
          .bind(prog.id, cleanCode)
          .first<CustomerRow>();
      }
    }
    if (!customer && payload.phone) {
      const phoneKey = normalizePhoneMatchKey(payload.phone);
      if (phoneKey) {
        customer = await env.DB.prepare(
          'SELECT * FROM customers WHERE program_id=? AND phone_norm=? ORDER BY id DESC LIMIT 1'
        )
          .bind(prog.id, phoneKey)
          .first<CustomerRow>();
        if (!customer) {
          const { results } = await env.DB.prepare(
            "SELECT * FROM customers WHERE program_id=? AND phone!='' ORDER BY id DESC LIMIT 100"
          )
            .bind(prog.id)
            .all<CustomerRow>();
          customer = results.find((r) => normalizePhoneMatchKey(r.phone) === phoneKey) ?? null;
        }
      }
    }

    if (!customer) {
      return jsonResp({
        ok: true,
        matchedCustomer: false,
        autoStamped: false,
        reason: 'no_registered_card_for_phone',
      });
    }

    const minRequired =
      prog.kind === 'stamp'
        ? Math.max(1, prog.stamp_min_spend)
        : Math.max(1, prog.spend_per_point);
    if (payload.paidAmount < minRequired) {
      return jsonResp({
        ok: true,
        matchedCustomer: true,
        autoStamped: false,
        reason: 'below_min_spend_threshold',
        minRequired,
      });
    }

    const checkoutId = `chk_auto_${randomCode(10).toLowerCase()}`;
    await env.DB.prepare(
      `INSERT INTO payment_checkouts(id,program_id,customer_id,purchase_kind,rail,currency,expected_amount,credit_value,table_label,status,created_at)
       VALUES(?,?,?,'bill_auto_stamp',?,?,?,?,?,'pending',?)`
    )
      .bind(
        checkoutId,
        prog.id,
        customer.id,
        payload.rail,
        prog.currency,
        minRequired,
        1,
        payload.tableLabel,
        nowSec()
      )
      .run();

    const settled = await settleVerifiedCheckout(env, {
      checkoutId,
      providerRef: payload.providerRef,
      paidAmount: payload.paidAmount,
      restrictProgramId: prog.id,
    });
    return jsonResp({ ok: true, matchedCustomer: true, ...settled });
  }

  // Signed Daily 09:00 EAT / n8n Batch Worker Expiry & Breakage Sweep Webhook
  if (path === '/api/webhooks/expiry-cron' && method === 'POST') {
    const secret = env.PAYMENT_WEBHOOK_SECRET?.trim();
    if (!secret) throw new KadiHttpError(503, 'Webhook secret not configured');
    const rawText = await readBoundedText(req, 32_768);
    const sig = req.headers.get('x-kadi-webhook-signature')?.trim() ?? '';
    const expected = await hmacSha256Hex(secret, rawText);
    if (!sig || !safeEqual(sig.toLowerCase(), expected.toLowerCase())) {
      throw new KadiHttpError(401, 'Invalid expiry cron webhook signature');
    }
    let parsedJson: unknown = {};
    if (rawText.trim()) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new KadiHttpError(400, 'Invalid webhook JSON');
      }
    }
    const input = parseZod(KadiExpiryCronRequestSchema, parsedJson);
    const result = await runDailyFifoExpiryAndWarningSweep(env, {
      programId: input.programId,
      nowUnixSec: input.nowUnixSec,
      maxMessagesPerRun: input.maxMessagesPerRun,
      origin: input.origin || url.origin,
    });
    return jsonResp({ ok: true, ...result });
  }

  // Meta WhatsApp Cloud API Webhook (Verification + Delivery Status SMS Failover + KDPA STOP/TOKA Opt-Out)
  if (path === '/api/webhooks/meta-whatsapp' && method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const verifyTok = url.searchParams.get('hub.verify_token') ?? '';
    const challenge = url.searchParams.get('hub.challenge') ?? '';
    const expectedTok = (env.META_WEBHOOK_VERIFY_TOKEN || env.PAYMENT_WEBHOOK_SECRET || '').trim();
    if (mode === 'subscribe' && expectedTok && safeEqual(verifyTok, expectedTok)) {
      return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    throw new KadiHttpError(403, 'Meta webhook verification failed');
  }

  if (path === '/api/webhooks/meta-whatsapp' && method === 'POST') {
    const secret = (env.META_APP_SECRET || env.PAYMENT_WEBHOOK_SECRET || '').trim();
    if (!secret) throw new KadiHttpError(503, 'Meta webhook secret not configured');
    const rawText = await readBoundedText(req, 32_768);
    const sigHeader = (req.headers.get('x-hub-signature-256') ?? req.headers.get('x-kadi-webhook-signature') ?? '').trim();
    const cleanSig = sigHeader.replace(/^sha256=/i, '');
    const expected = await hmacSha256Hex(secret, rawText);
    if (!cleanSig || !safeEqual(cleanSig.toLowerCase(), expected.toLowerCase())) {
      throw new KadiHttpError(401, 'Invalid Meta webhook signature');
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new KadiHttpError(400, 'Invalid Meta webhook JSON');
    }
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      throw new KadiHttpError(400, 'Invalid Meta webhook payload');
    }
    const res = await processMetaWhatsappWebhookEvents({
      env,
      payload: parsedJson as Record<string, unknown>,
      origin: url.origin,
    });
    return jsonResp({ ok: true, ...res });
  }

  // Zero-Trust HMAC Handshake for n8n Daraja Production STK Push Bridge
  if (path === '/api/webhooks/verify-stk-intent' && method === 'GET') {
    await throttle(env, `stk_verify:${clientIp(req)}`, 40, 60);
    const verified = await verifySaasStkIntentHandshake({
      env,
      invoiceId: url.searchParams.get('invoice') ?? '',
      submittedSig: url.searchParams.get('sig') ?? '',
      origin: url.origin,
      hmacFn: hmacSha256Hex,
    });
    return jsonResp(verified);
  }

  // Zero-Trust HMAC Handshake for n8n Paystack Kenya (KES) Card Bridge
  if (path === '/api/webhooks/verify-card-intent' && method === 'GET') {
    await throttle(env, `card_verify_hs:${clientIp(req)}`, 60, 60);
    const verified = await verifySaasCardIntentHandshake({
      env,
      mode: url.searchParams.get('mode') ?? 'initialize',
      invoiceId: url.searchParams.get('invoice') ?? '',
      submittedSig: url.searchParams.get('sig') ?? '',
      origin: url.origin,
      hmacFn: hmacSha256Hex,
    });
    return jsonResp(verified);
  }

  // Signed Automated SaaS Subscription Upgrade Webhook (M-Pesa Daraja STK Callback, C2B Paybill, Ratiba & Pesapal KES)
  if (path === '/api/webhooks/saas-billing' && method === 'POST') {
    const secret = (env.SAAS_BILLING_WEBHOOK_SECRET || env.PAYMENT_WEBHOOK_SECRET || '').trim();
    if (!secret) throw new KadiHttpError(503, 'SaaS billing webhook secret not configured');
    const rawText = await readBoundedText(req, 32_768);
    const headerSig = (req.headers.get('x-kadi-webhook-signature') ?? '').trim();
    const queryInvoice = (url.searchParams.get('invoice') ?? '').trim();
    const queryCbSig = (url.searchParams.get('cb_sig') ?? '').trim();

    let signatureVerified = false;
    if (headerSig) {
      const expectedBodyHmac = await hmacSha256Hex(secret, rawText);
      signatureVerified = safeEqual(headerSig.toLowerCase(), expectedBodyHmac.toLowerCase());
    } else if (queryInvoice && queryCbSig) {
      const expectedCbHmac = await hmacSha256Hex(secret, `daraja_cb:${queryInvoice}`);
      signatureVerified = safeEqual(queryCbSig.toLowerCase(), expectedCbHmac.toLowerCase());
    }
    if (!signatureVerified) {
      throw new KadiHttpError(401, 'Invalid SaaS billing webhook signature');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new KadiHttpError(400, 'Invalid SaaS billing webhook JSON');
    }
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      throw new KadiHttpError(400, 'Invalid SaaS billing webhook payload');
    }

    try {
      const ev = parseIncomingSaasBillingWebhook(parsedJson as Record<string, unknown>, queryInvoice);
      const settled = await settleVerifiedSaasBillingEvent({ env, event: ev });
      return jsonResp(settled);
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 400;
      throw new KadiHttpError(status, err instanceof Error ? err.message : 'Billing settlement failed');
    }
  }

  // Zero-Trust HMAC Handshake for n8n Meta WhatsApp & Google Wallet RS256 Bridge
  if (path === '/api/webhooks/verify-bridge-op' && method === 'GET') {
    await throttle(env, `bridge_op:${clientIp(req)}`, 60, 60);
    const verified = await verifyAndConsumeBridgeOperation({
      env,
      opId: url.searchParams.get('op') ?? '',
      submittedSig: url.searchParams.get('sig') ?? '',
    });
    return jsonResp(verified);
  }

  // Per-Programme 1-Click Self-Serve Daraja C2B / Paystack Kenya / Pesapal IPN Auto-Stamp Webhook
  // Supports both clean zero-query-string paths (required by Safaricom Daraja C2B Production:
  // `/api/webhooks/till/:slug/:token/confirm` and `/validate`) and legacy `?key=` / header auth.
  let preCsrfMatch = path.match(
    /^\/api\/webhooks\/till\/([a-z0-9-]+)(?:\/(ktill_[A-Za-z0-9_-]{16,64})(?:\/(confirm|validate))?)?$/
  );
  if (preCsrfMatch && (method === 'GET' || method === 'POST')) {
    const slug = preCsrfMatch[1]!;
    const pathToken = preCsrfMatch[2] ?? '';
    const pathMode = (preCsrfMatch[3] ?? '').toLowerCase();
    if (method === 'GET') {
      return jsonResp({
        ok: true,
        status: 'kadi_till_webhook_ready',
        slug,
        message: 'POST Daraja C2B, Paystack charge.success, or Pesapal IPN JSON to this URL.',
      });
    }
    await throttle(env, `till_wh:${slug}:${clientIp(req)}`, 180, 60);
    const prog = await env.DB.prepare('SELECT * FROM programs WHERE slug=?').bind(slug).first<ProgramRow>();
    if (!prog) throw new KadiHttpError(404, 'Programme not found');
    const rawText = await readBoundedText(req, 32_768);
    const authOk = await verifyProgramTillWebhookAuth({
      expectedToken: prog.till_webhook_token ?? '',
      queryKey: pathToken || (url.searchParams.get('key') ?? ''),
      headerKey: req.headers.get('x-kadi-till-token') ?? '',
      paystackSigHeader: req.headers.get('x-paystack-signature') ?? '',
      rawBodyText: rawText,
    });
    if (!authOk) {
      throw new KadiHttpError(401, 'Invalid or rotated Till webhook key');
    }
    let parsedJson: Record<string, unknown>;
    try {
      const obj = JSON.parse(rawText);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('Expected JSON object');
      }
      parsedJson = obj as Record<string, unknown>;
    } catch {
      const contentType = (req.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams(rawText);
        const formObj: Record<string, unknown> = {};
        for (const [k, v] of params.entries()) {
          if (k) formObj[k] = v;
        }
        parsedJson = formObj;
      } else if (contentType.includes('text/plain') || /\b[A-Z][A-Z0-9]{9}\s+Confirmed\./i.test(rawText)) {
        parsedJson = { sms: rawText };
      } else {
        throw new KadiHttpError(400, 'Invalid Till webhook JSON');
      }
    }

    // Safaricom Daraja C2B ValidationURL handshake: accept immediately WITHOUT stamping
    // (stamps are credited strictly upon settled ConfirmationURL callback).
    if (pathMode === 'validate' || (url.searchParams.get('mode') ?? '').toLowerCase() === 'validation') {
      return jsonResp({
        ResultCode: 0,
        ResultDesc: 'Accepted',
        ok: true,
        validationOnly: true,
      });
    }

    const parsed = parseMultiProviderTillWebhookPayload(parsedJson);
    if (parsed.kind === 'ignored') {
      return jsonResp({ ResultCode: 0, ResultDesc: 'Accepted', ok: true, ignored: true, reason: parsed.reason });
    }

    const t = nowSec();
    if (parsed.isTestPing) {
      const phone9 = normalizePhoneMatchKey(parsed.phone);
      const matchedCust = phone9
        ? await env.DB.prepare('SELECT code FROM customers WHERE program_id=? AND phone_norm=? ORDER BY id DESC LIMIT 1')
            .bind(prog.id, phone9)
            .first<{ code: string }>()
        : null;
      await env.DB.prepare(
        `INSERT INTO till_ping_logs(program_id,provider,ping_ref,phone_e164,amount_kes,matched_customer_code,created_at)
         VALUES(?,?,?,?,?,?,?)`
      )
        .bind(
          prog.id,
          parsed.provider,
          parsed.providerRef,
          phone9 ? `+254${phone9}` : parsed.phone,
          parsed.paidAmountKes,
          matchedCust?.code ?? '',
          t
        )
        .run();
      await env.DB.prepare('UPDATE programs SET till_verified=1, till_last_ping_at=?, till_last_ping_ref=? WHERE id=?')
        .bind(t, parsed.providerRef, prog.id)
        .run();
      return jsonResp({
        ResultCode: 0,
        ResultDesc: 'Accepted',
        ok: true,
        verifiedTestPing: true,
        dryRunIsolated: true,
        providerRef: parsed.providerRef,
      });
    }

    if (!(prog.auto_stamp_enabled ?? 1)) {
      return jsonResp({ ResultCode: 0, ResultDesc: 'Accepted', ok: true, autoStamped: false, reason: 'auto_stamp_disabled' });
    }

    const existingChk = await env.DB.prepare('SELECT id, customer_id FROM payment_checkouts WHERE provider_ref=?')
      .bind(parsed.providerRef)
      .first<{ id: string; customer_id: number }>();
    if (existingChk) {
      const cust = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
        .bind(existingChk.customer_id)
        .first<CustomerRow>();
      return jsonResp({
        ResultCode: 0,
        ResultDesc: 'Accepted',
        ok: true,
        idempotentReplay: true,
        autoStamped: false,
        checkoutId: existingChk.id,
        customer: cust ? serializePublicCustomer(cust) : null,
      });
    }

    let customer: CustomerRow | null = null;
    if (parsed.customerCode) {
      const cleanCode = parsed.customerCode.toUpperCase().replace(/^KADI:/, '').replace(/[^A-Z0-9]/g, '');
      if (cleanCode.length === 8) {
        customer = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? AND code=?')
          .bind(prog.id, cleanCode)
          .first<CustomerRow>();
      }
    }
    if (!customer && parsed.phone) {
      const matchedId = await findCustomerIdByRawOrHashedMsisdn(env.DB, prog.id, parsed.phone, parsed.payerName);
      if (matchedId) {
        customer = await env.DB.prepare('SELECT * FROM customers WHERE id=?').bind(matchedId).first<CustomerRow>();
      }
    }

    const logLiveTillReceipt = async (matchedCodeOrReason: string) => {
      const rawPhone = String(parsed.phone ?? '').trim();
      const phonePreview =
        rawPhone.length === 64 && /^[a-f0-9]+$/i.test(rawPhone)
          ? `sha256:${rawPhone.slice(0, 10)}…`
          : rawPhone.slice(0, 32);
      await env.DB.prepare(
        `INSERT INTO till_ping_logs(program_id,provider,ping_ref,phone_e164,amount_kes,matched_customer_code,created_at)
         VALUES(?,?,?,?,?,?,?)`
      )
        .bind(
          prog.id,
          parsed.provider,
          parsed.providerRef.slice(0, 48),
          phonePreview,
          parsed.paidAmountKes,
          matchedCodeOrReason.slice(0, 48),
          t
        )
        .run()
        .catch(() => {});
      await env.DB.prepare('UPDATE programs SET till_verified=1, till_last_ping_at=?, till_last_ping_ref=? WHERE id=?')
        .bind(t, parsed.providerRef.slice(0, 48), prog.id)
        .run()
        .catch(() => {});
    };

    if (!customer) {
      await logLiveTillReceipt('UNMATCHED:no_card');
      return jsonResp({
        ResultCode: 0,
        ResultDesc: 'Accepted',
        ok: true,
        matchedCustomer: false,
        autoStamped: false,
        reason: 'no_registered_card_for_phone',
      });
    }

    const minRequired =
      prog.kind === 'stamp' ? Math.max(1, prog.stamp_min_spend) : Math.max(1, prog.spend_per_point);
    if (parsed.paidAmountKes < minRequired) {
      await logLiveTillReceipt(`BELOW_MIN:${customer.code}`);
      return jsonResp({
        ResultCode: 0,
        ResultDesc: 'Accepted',
        ok: true,
        matchedCustomer: true,
        autoStamped: false,
        reason: 'below_min_spend_threshold',
        minRequired,
      });
    }

    const checkoutId = `chk_till_${randomCode(10).toLowerCase()}`;
    await env.DB.prepare(
      `INSERT INTO payment_checkouts(id,program_id,customer_id,purchase_kind,rail,currency,expected_amount,credit_value,table_label,status,created_at)
       VALUES(?,?,?,'bill_auto_stamp',?,?,?,?,?,'pending',?)`
    )
      .bind(checkoutId, prog.id, customer.id, parsed.rail, prog.currency, minRequired, 1, parsed.tableLabel, t)
      .run();

    const settled = await settleVerifiedCheckout(env, {
      checkoutId,
      providerRef: parsed.providerRef,
      paidAmount: parsed.paidAmountKes,
      restrictProgramId: prog.id,
    });
    await logLiveTillReceipt(customer.code);
    return jsonResp({ ResultCode: 0, ResultDesc: 'Accepted', ok: true, matchedCustomer: true, ...settled });
  }

  // ---------------- Apple Wallet PassKit Web Service v1 (Native iOS Lock-Screen Updates) ----------------
  if (path === '/api/apple-wallet/v1/log' && method === 'POST') {
    await readBoundedText(req, 16_384).catch(() => '');
    return new Response(null, { status: 200 });
  }

  preCsrfMatch = path.match(
    /^\/api\/apple-wallet\/v1\/devices\/([A-Za-z0-9._-]{4,120})\/registrations\/([A-Za-z0-9._-]{4,120})\/(KADI-[a-z0-9-]+-[A-Z0-9]{8})$/
  );
  if (preCsrfMatch && (method === 'POST' || method === 'DELETE')) {
    const [, deviceLibraryId, passTypeId, serialNumber] = preCsrfMatch;
    const serialParts = serialNumber!.match(/^KADI-([a-z0-9-]+)-([A-Z0-9]{8})$/);
    if (!serialParts) throw new KadiHttpError(404, 'Pass serial not found');
    const prog = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(serialParts[1])
      .first<ProgramRow>();
    if (!prog) throw new KadiHttpError(404, 'Programme not found');
    const cust = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? AND code=?')
      .bind(prog.id, serialParts[2])
      .first<CustomerRow>();
    if (!cust) throw new KadiHttpError(404, 'Card not found');

    const authHdr = (req.headers.get('authorization') ?? '').trim();
    const givenTok = authHdr.replace(/^ApplePass\s+/i, '').trim();
    const expectedTok = await deriveApplePassAuthToken(env, cust.id, cust.token);
    if (!/^ApplePass\s+/i.test(authHdr) || !safeEqual(givenTok, expectedTok)) {
      throw new KadiHttpError(401, 'Invalid ApplePass authorization token');
    }

    if (method === 'DELETE') {
      await env.DB.prepare(
        'DELETE FROM apple_wallet_registrations WHERE device_library_id=? AND pass_type_id=? AND serial_number=?'
      )
        .bind(deviceLibraryId, passTypeId, serialNumber)
        .run();
      return new Response(null, { status: 200 });
    }

    const body = await readBoundedJson(req, 8_192);
    const pushToken = String(body.pushToken ?? '').trim().slice(0, 256);
    if (!pushToken) throw new KadiHttpError(400, 'Missing pushToken');

    const existingReg = await env.DB.prepare(
      'SELECT id FROM apple_wallet_registrations WHERE device_library_id=? AND pass_type_id=? AND serial_number=?'
    )
      .bind(deviceLibraryId, passTypeId, serialNumber)
      .first<{ id: number }>();

    if (existingReg) {
      await env.DB.prepare('UPDATE apple_wallet_registrations SET push_token=? WHERE id=?')
        .bind(pushToken, existingReg.id)
        .run();
      return new Response(null, { status: 200 });
    }

    await env.DB.prepare(
      `INSERT INTO apple_wallet_registrations(device_library_id,push_token,pass_type_id,serial_number,program_id,customer_id,created_at)
       VALUES(?,?,?,?,?,?,?)`
    )
      .bind(deviceLibraryId, pushToken, passTypeId, serialNumber, prog.id, cust.id, nowSec())
      .run();
    return new Response(null, { status: 201 });
  }

  preCsrfMatch = path.match(
    /^\/api\/apple-wallet\/v1\/devices\/([A-Za-z0-9._-]{4,120})\/registrations\/([A-Za-z0-9._-]{4,120})$/
  );
  if (preCsrfMatch && method === 'GET') {
    const [, deviceLibraryId, passTypeId] = preCsrfMatch;
    const sinceTag = Number(url.searchParams.get('passesUpdatedSince') ?? '0') || 0;
    const { results } = await env.DB.prepare(
      `SELECT r.serial_number, COALESCE(NULLIF(c.pass_updated_at,0), c.created_at) AS upd
       FROM apple_wallet_registrations r
       JOIN customers c ON c.id = r.customer_id
       WHERE r.device_library_id = ? AND r.pass_type_id = ?`
    )
      .bind(deviceLibraryId, passTypeId)
      .all<{ serial_number: string; upd: number }>();

    const matching = results.filter((r) => r.upd > sinceTag);
    if (!matching.length) {
      return new Response(null, { status: 204 });
    }
    const maxUpd = Math.max(...matching.map((r) => r.upd));
    return jsonResp({
      lastUpdated: String(maxUpd),
      serialNumbers: matching.map((r) => r.serial_number),
    });
  }

  preCsrfMatch = path.match(
    /^\/api\/apple-wallet\/v1\/passes\/([A-Za-z0-9._-]{4,120})\/(KADI-[a-z0-9-]+-[A-Z0-9]{8})$/
  );
  if (preCsrfMatch && method === 'GET') {
    const serialNumber = preCsrfMatch[2]!;
    const serialParts = serialNumber.match(/^KADI-([a-z0-9-]+)-([A-Z0-9]{8})$/);
    if (!serialParts) throw new KadiHttpError(404, 'Pass serial not found');
    const prog = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(serialParts[1])
      .first<ProgramRow>();
    if (!prog) throw new KadiHttpError(404, 'Programme not found');
    const cust = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? AND code=?')
      .bind(prog.id, serialParts[2])
      .first<CustomerRow>();
    if (!cust) throw new KadiHttpError(404, 'Card not found');

    const authHdr = (req.headers.get('authorization') ?? '').trim();
    const givenTok = authHdr.replace(/^ApplePass\s+/i, '').trim();
    const expectedTok = await deriveApplePassAuthToken(env, cust.id, cust.token);
    if (!/^ApplePass\s+/i.test(authHdr) || !safeEqual(givenTok, expectedTok)) {
      throw new KadiHttpError(401, 'Invalid ApplePass authorization token');
    }

    const cardCustomer = await serializeCustomerWithSingleUseReward(env, prog, cust);
    const qrMessage = (cardCustomer.single_use_qr as string | null) || `KADI:${cust.code}`;
    const bundle = await buildNativeApplePkpassBundle({
      env,
      origin: url.origin,
      program: prog,
      customer: cust,
      tierLabel: tierOf(prog, cust.lifetime_points),
      qrMessage,
    });
    const lastMod = new Date(((cust.pass_updated_at || cust.created_at) || nowSec()) * 1000).toUTCString();
    if (bundle.signed && bundle.pkpassBytes) {
      return new Response(bundle.pkpassBytes.slice(), {
        status: 200,
        headers: {
          'content-type': 'application/vnd.apple.pkpass',
          'last-modified': lastMod,
          'cache-control': 'no-store',
        },
      });
    }
    return jsonResp({ ok: true, signed: false, passSpec: bundle.passJson }, 200, { 'last-modified': lastMod });
  }

  // Multi-layer CSRF shield on all browser state-mutating endpoints
  if (method !== 'GET' && method !== 'HEAD') {
    const fetchSite = (req.headers.get('sec-fetch-site') ?? '').toLowerCase();
    if (fetchSite === 'cross-site') {
      throw new KadiHttpError(403, 'Cross-site state mutation blocked');
    }
    const ct = (req.headers.get('content-type') ?? '').toLowerCase();
    if (
      ct.includes('application/x-www-form-urlencoded') ||
      ct.includes('multipart/form-data') ||
      ct.includes('text/plain')
    ) {
      throw new KadiHttpError(415, 'Simple-request form CSRF blocked; JSON required');
    }
    const origin = req.headers.get('origin');
    const referer = req.headers.get('referer');
    if (origin !== null) {
      let originHost = '';
      try {
        originHost = origin === 'null' ? '' : new URL(origin).host;
      } catch {
        originHost = '';
      }
      if (originHost !== url.host) {
        throw new KadiHttpError(403, 'Cross-origin mutation blocked');
      }
    } else if (referer !== null) {
      let refHost = '';
      try {
        refHost = new URL(referer).host;
      } catch {
        refHost = '';
      }
      if (refHost !== url.host) {
        throw new KadiHttpError(403, 'Cross-origin referer blocked');
      }
    }
  }

  // ---------------- 24/7 Support Tickets (Protected by Kadi AI Security Firewall) ----------------
  if (path === '/api/support/ticket' && method === 'POST') {
    await throttle(env, `support_ticket:${clientIp(req)}`, 10, 3600);
    const input = parseZod(KadiSupportTicketSchema, await readBoundedJson(req, 16_384));
    const scan = scanGovernanceInput(`${input.name}\n${input.message}`, {
      redactPii: true,
      blockOnInjection: true,
    });
    if (!scan.safe) {
      throw new KadiHttpError(400, scan.blockedReason || 'Message blocked by Kadi AI Security Guard.');
    }
    const safeMessage = scanGovernanceInput(input.message, { redactPii: true, blockOnInjection: true }).sanitized;
    const ticketId = `KADI-SUP-${randomCode(6)}`;
    const t = nowSec();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS support_tickets (
        id TEXT PRIMARY KEY,
        source_app TEXT NOT NULL,
        name TEXT NOT NULL,
        contact TEXT NOT NULL,
        topic TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL
      )`
    ).run();
    await env.DB.prepare(
      `INSERT INTO support_tickets(id,source_app,name,contact,topic,message,status,created_at)
       VALUES(?,?,?,?,?,?,'open',?)`
    )
      .bind(ticketId, input.sourceApp, input.name, input.contact, input.topic, safeMessage, t)
      .run();

    let alertDispatched = false;
    const bridgeUrl = env.N8N_MESSAGING_WALLET_WEBHOOK_URL?.trim();
    if (bridgeUrl && /^https:\/\//i.test(bridgeUrl)) {
      try {
        const alertBody = JSON.stringify({
          action: 'kadi_support_ticket_alert',
          ticketId,
          sourceApp: input.sourceApp,
          name: input.name,
          contact: input.contact,
          topic: input.topic,
          message: safeMessage,
          host: url.hostname,
          createdAt: t,
        });
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          'x-kadi-event': 'support_ticket_created',
        };
        if (env.PAYMENT_WEBHOOK_SECRET?.trim()) {
          headers['x-kadi-signature'] = await hmacSha256Hex(env.PAYMENT_WEBHOOK_SECRET.trim(), alertBody);
        }
        const fetchFn = env.fetchImpl ?? fetch;
        const notifyRes = await fetchFn(
          bridgeUrl,
          withOutboundTimeout({ method: 'POST', headers, body: alertBody }, 4_000)
        );
        alertDispatched = notifyRes.ok;
      } catch {
        alertDispatched = false;
      }
    }

    return jsonResp({
      ok: true,
      ticketId,
      alertDispatched,
      message: 'Support ticket received — our 24/7 Nairobi desk will follow up shortly.',
    });
  }

  const supportStatusMatch = path.match(/^\/api\/support\/ticket\/(KADI-SUP-[A-Z0-9]{6})$/);
  if (supportStatusMatch && method === 'GET') {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS support_tickets (
        id TEXT PRIMARY KEY,
        source_app TEXT NOT NULL,
        name TEXT NOT NULL,
        contact TEXT NOT NULL,
        topic TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL
      )`
    ).run();
    const row = await env.DB.prepare(
      'SELECT id, source_app, topic, status, created_at FROM support_tickets WHERE id=?'
    )
      .bind(supportStatusMatch[1])
      .first<{ id: string; source_app: string; topic: string; status: string; created_at: number }>();
    if (!row) throw new KadiHttpError(404, 'Support ticket not found');
    return jsonResp({
      ok: true,
      ticketId: row.id,
      sourceApp: row.source_app,
      topic: row.topic,
      status: row.status,
      createdAt: row.created_at,
    });
  }

  // ---------------- Merchant Auth (Email+Password + Safaricom Phone OTP) ----------------
  if (path === '/api/auth/otp/request' && method === 'POST') {
    await throttle(env, `otp_req:${clientIp(req)}`, 8, 900);
    const input = parseZod(KadiOtpRequestSchema, await readBoundedJson(req));
    const phoneKey = normalizePhoneMatchKey(input.phone);
    const phoneE164 = `+254${phoneKey}`;
    const otpDigits = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 9000));
    const salt = newSalt();
    const t = nowSec();

    await env.DB.prepare(
      `INSERT INTO merchant_otps(phone_norm,phone_e164,otp_hash,otp_salt,expires_at,attempts,created_at)
       VALUES(?,?,?,?,?,0,?)
       ON CONFLICT(phone_norm) DO UPDATE SET
         phone_e164=excluded.phone_e164,
         otp_hash=excluded.otp_hash,
         otp_salt=excluded.otp_salt,
         expires_at=excluded.expires_at,
         attempts=0,
         created_at=excluded.created_at`
    )
      .bind(phoneKey, phoneE164, await pbkdf2Hex(otpDigits, salt, iter), salt, t + 300, t)
      .run();

    let dispatchedLive = false;
    let deliveryChannel: 'whatsapp' | 'sms' | 'instant_trial_code' = 'instant_trial_code';
    let whatsappAttempted = false;
    const fetchFn = env.fetchImpl ?? ((inputUrl: string | URL | Request, init?: RequestInit) => fetch(inputUrl, init));

    if (env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID) {
      try {
        const waRes = await fetchFn(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID)}/messages`,
          withOutboundTimeout(
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: `254${phoneKey}`,
                type: 'text',
                text: { body: `Kadi Verification Code: ${otpDigits} (expires in 5 minutes).` },
              }),
            },
            10_000
          )
        );
        if (waRes.ok) {
          dispatchedLive = true;
          deliveryChannel = 'whatsapp';
          whatsappAttempted = true;
        }
      } catch {
        dispatchedLive = false;
      }
    } else if (env.AT_SMS_API_KEY && env.AT_SMS_USERNAME) {
      try {
        const smsForm = new URLSearchParams({
          username: env.AT_SMS_USERNAME,
          to: phoneE164,
          message: `Kadi Verification Code: ${otpDigits} (expires in 5 minutes).`,
        });
        if (env.AT_SMS_SENDER_ID) smsForm.set('from', env.AT_SMS_SENDER_ID);
        const smsRes = await fetchFn(
          'https://api.africastalking.com/version1/messaging',
          withOutboundTimeout(
            {
              method: 'POST',
              headers: {
                apiKey: env.AT_SMS_API_KEY,
                Accept: 'application/json',
                'Content-Type': 'application/x-www-form-urlencoded',
              },
              body: smsForm.toString(),
            },
            10_000
          )
        );
        if (smsRes.ok) {
          dispatchedLive = true;
          deliveryChannel = 'sms';
        }
      } catch {
        dispatchedLive = false;
      }
    } else if (env.N8N_MESSAGING_WALLET_WEBHOOK_URL && env.PAYMENT_WEBHOOK_SECRET) {
      const otpTemplate = env.WHATSAPP_OTP_TEMPLATE_NAME?.trim();
      const isAuthCopyCode = Boolean(otpTemplate && /auth/i.test(otpTemplate));
      const waPayload = otpTemplate
        ? {
            messaging_product: 'whatsapp',
            to: `254${phoneKey}`,
            type: 'template',
            template: {
              name: otpTemplate,
              language: { code: 'en' },
              components: isAuthCopyCode
                ? [
                    { type: 'body', parameters: [{ type: 'text', text: otpDigits }] },
                    {
                      type: 'button',
                      sub_type: 'url',
                      index: '0',
                      parameters: [{ type: 'text', text: otpDigits }],
                    },
                  ]
                : [{ type: 'body', parameters: [{ type: 'text', text: otpDigits }] }],
            },
          }
        : {
            messaging_product: 'whatsapp',
            to: `254${phoneKey}`,
            type: 'text',
            text: { body: `Kadi Verification Code: ${otpDigits} (expires in 5 minutes).` },
          };
      const bridgeRes = await dispatchWhatsAppViaN8nBridge({
        env,
        whatsappPayload: waPayload,
        fetchFn,
        nowUnixSec: t,
      });
      whatsappAttempted = bridgeRes.ok;
      if (bridgeRes.ok && otpTemplate) {
        dispatchedLive = true;
        deliveryChannel = 'whatsapp';
      }
    }

    return jsonResp({
      ok: true,
      phoneE164,
      expiresInSeconds: 300,
      deliveryChannel,
      whatsappAttempted,
      instantTrialOtp: dispatchedLive ? undefined : otpDigits,
    });
  }

  if (path === '/api/auth/otp/verify' && method === 'POST') {
    await throttle(env, `otp_ver:${clientIp(req)}`, 10, 900);
    const input = parseZod(KadiOtpVerifySchema, await readBoundedJson(req));
    const phoneKey = normalizePhoneMatchKey(input.phone);
    const phoneE164 = `+254${phoneKey}`;
    const t = nowSec();

    const row = await env.DB.prepare('SELECT * FROM merchant_otps WHERE phone_norm=?')
      .bind(phoneKey)
      .first<{ otp_hash: string; otp_salt: string; expires_at: number; attempts: number }>();

    if (!row || row.expires_at < t || row.attempts >= 5) {
      throw new KadiHttpError(401, 'Verification code expired — tap Send Code to get a fresh 4-digit code');
    }

    const candidateHash = await pbkdf2Hex(input.otp, row.otp_salt, iter);
    if (!safeEqual(candidateHash, row.otp_hash)) {
      await env.DB.prepare('UPDATE merchant_otps SET attempts=attempts+1 WHERE phone_norm=?')
        .bind(phoneKey)
        .run();
      throw new KadiHttpError(401, 'Incorrect 4-digit verification code');
    }

    await env.DB.prepare('DELETE FROM merchant_otps WHERE phone_norm=?').bind(phoneKey).run();

    let existing = await env.DB.prepare(
      'SELECT id, email, plan_tier FROM merchants WHERE phone=? OR billing_phone=? OR email=? ORDER BY id ASC LIMIT 1'
    )
      .bind(phoneE164, phoneE164, `${phoneKey}@phone.kadi.7starlabs.com`)
      .first<{ id: number; email: string; plan_tier?: string }>();

    let recoveryKey: string | undefined;
    if (!existing) {
      const salt = newSalt();
      const autoPass = randomToken(18);
      recoveryKey = newRecoveryKey();
      const synthEmail = `${phoneKey}@phone.kadi.7starlabs.com`;
      const ins = await env.DB.prepare(
        `INSERT INTO merchants(email,pass_hash,pass_salt,created_at,recovery_hash,phone,plan_tier,trial_ends_at,msg_quota_limit,msg_quota_used,quota_cycle_ym)
         VALUES(?,?,?,?,?,?,'trial_paylock',?,50,0,?)`
      )
        .bind(
          synthEmail,
          await pbkdf2Hex(autoPass, salt, iter),
          salt,
          t,
          await sha256Hex(normRecoveryKey(recoveryKey)),
          phoneE164,
          t + 14 * DAY_SEC,
          new Date().toISOString().slice(0, 7)
        )
        .run();
      existing = { id: ins.meta.last_row_id, email: synthEmail, plan_tier: 'trial_paylock' };
    }

    const token = await createSession(env, 'merchant', existing.id, 30);
    return jsonResp(
      {
        ok: true,
        merchantId: existing.id,
        phoneE164,
        planTier: existing.plan_tier ?? 'trial_paylock',
        trialDays: 14,
        recoveryKey,
      },
      200,
      { 'set-cookie': makeCookie('kadi_m', token, 30 * DAY_SEC) }
    );
  }

  if (path === '/api/auth/signup' && method === 'POST') {
    await throttle(env, `signup:${clientIp(req)}`, 10, 3600);
    const input = parseZod(KadiMerchantAuthSchema, await readBoundedJson(req));
    const salt = newSalt();
    const recoveryKey = newRecoveryKey();
    const t = nowSec();
    try {
      const r = await env.DB.prepare(
        `INSERT INTO merchants(email,pass_hash,pass_salt,created_at,recovery_hash,plan_tier,trial_ends_at,msg_quota_limit,msg_quota_used,quota_cycle_ym)
         VALUES(?,?,?,?,?,'trial_paylock',?,50,0,?)`
      )
        .bind(
          input.email,
          await pbkdf2Hex(input.password, salt, iter),
          salt,
          t,
          await sha256Hex(normRecoveryKey(recoveryKey)),
          t + 14 * DAY_SEC,
          new Date().toISOString().slice(0, 7)
        )
        .run();
      const token = await createSession(env, 'merchant', r.meta.last_row_id, 30);
      return jsonResp({ ok: true, recoveryKey }, 200, {
        'set-cookie': makeCookie('kadi_m', token, 30 * DAY_SEC),
      });
    } catch (err) {
      if (String(err).includes('UNIQUE')) {
        throw new KadiHttpError(409, 'That email already has an account');
      }
      throw err;
    }
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const input = parseZod(KadiMerchantAuthSchema, await readBoundedJson(req));
    const key = `login:${clientIp(req)}:${input.email}`;
    await throttle(env, key, 8, 900);
    const m = await env.DB.prepare('SELECT * FROM merchants WHERE email=?')
      .bind(input.email)
      .first<{ id: number; pass_hash: string; pass_salt: string }>();
    const attempt = await pbkdf2Hex(input.password, m ? m.pass_salt : newSalt(), iter);
    if (!m || !safeEqual(attempt, m.pass_hash)) {
      if (m) {
        await appendGovernanceAuditLog(env.DB, {
          merchantId: m.id,
          actorType: 'system',
          actorLabel: input.email,
          eventType: 'auth.merchant_login_failed',
          severity: 'warn',
          summary: `Failed Manager App sign-in attempt for ${input.email}`,
        }).catch(() => {});
      }
      throw new KadiHttpError(401, 'Wrong email or password');
    }
    await clearThrottle(env, key);
    const token = await createSession(env, 'merchant', m.id, 30);
    await appendGovernanceAuditLog(env.DB, {
      merchantId: m.id,
      actorType: 'merchant',
      actorLabel: input.email,
      eventType: 'auth.merchant_login',
      severity: 'info',
      summary: `Manager signed in via ${url.hostname}`,
    }).catch(() => {});
    return jsonResp({ ok: true }, 200, {
      'set-cookie': makeCookie('kadi_m', token, 30 * DAY_SEC),
    });
  }

  if (path === '/api/auth/reset' && method === 'POST') {
    const input = parseZod(KadiPasswordResetSchema, await readBoundedJson(req));
    await throttle(env, `reset:${clientIp(req)}:${input.email}`, 5, 900);
    const m = await env.DB.prepare('SELECT * FROM merchants WHERE email=?')
      .bind(input.email)
      .first<{ id: number; recovery_hash: string }>();
    const given = await sha256Hex(normRecoveryKey(input.recoveryKey));
    if (!m || !m.recovery_hash || !safeEqual(given, m.recovery_hash)) {
      throw new KadiHttpError(401, 'Email or recovery key is not correct');
    }
    const salt = newSalt();
    const recoveryKey = newRecoveryKey();
    await env.DB.prepare('UPDATE merchants SET pass_hash=?, pass_salt=?, recovery_hash=? WHERE id=?')
      .bind(
        await pbkdf2Hex(input.newPassword, salt, iter),
        salt,
        await sha256Hex(normRecoveryKey(recoveryKey)),
        m.id
      )
      .run();
    await env.DB.prepare("DELETE FROM sessions WHERE kind='merchant' AND ref_id=?").bind(m.id).run();
    return jsonResp({ ok: true, recoveryKey });
  }

  if (path === '/api/account/password' && method === 'POST') {
    const id = await requireMerchant(env, req);
    const b = await readBoundedJson(req);
    const current = String(b.current ?? '');
    const newPassword = String(b.newPassword ?? '');
    if (newPassword.length < 8 || newPassword.length > 200) {
      throw new KadiHttpError(400, 'New password must be 8–200 characters');
    }
    const m = await env.DB.prepare('SELECT pass_hash, pass_salt FROM merchants WHERE id=?')
      .bind(id)
      .first<{ pass_hash: string; pass_salt: string }>();
    await throttle(env, `acct:${id}`, 8, 900);
    if (!m || !safeEqual(await pbkdf2Hex(current, m.pass_salt, iter), m.pass_hash)) {
      throw new KadiHttpError(401, 'Current password is wrong');
    }
    const salt = newSalt();
    await env.DB.prepare('UPDATE merchants SET pass_hash=?, pass_salt=? WHERE id=?')
      .bind(await pbkdf2Hex(newPassword, salt, iter), salt, id)
      .run();
    await env.DB.prepare("DELETE FROM sessions WHERE kind='merchant' AND ref_id=?").bind(id).run();
    const rotated = await createSession(env, 'merchant', id, 30);
    await appendGovernanceAuditLog(env.DB, {
      merchantId: id,
      actorType: 'merchant',
      actorLabel: `merchant#${id}`,
      eventType: 'auth.password_changed',
      severity: 'warn',
      summary: 'Merchant password rotated and prior manager sessions invalidated',
    }).catch(() => {});
    return jsonResp({ ok: true }, 200, {
      'set-cookie': makeCookie('kadi_m', rotated, 30 * DAY_SEC),
    });
  }

  if (path === '/api/account/recovery-key' && method === 'POST') {
    const id = await requireMerchant(env, req);
    const b = await readBoundedJson(req);
    const m = await env.DB.prepare('SELECT pass_hash, pass_salt FROM merchants WHERE id=?')
      .bind(id)
      .first<{ pass_hash: string; pass_salt: string }>();
    await throttle(env, `acct:${id}`, 8, 900);
    if (!m || !safeEqual(await pbkdf2Hex(String(b.password ?? ''), m.pass_salt, iter), m.pass_hash)) {
      throw new KadiHttpError(401, 'Password is wrong');
    }
    const recoveryKey = newRecoveryKey();
    await env.DB.prepare('UPDATE merchants SET recovery_hash=? WHERE id=?')
      .bind(await sha256Hex(normRecoveryKey(recoveryKey)), id)
      .run();
    return jsonResp({ ok: true, recoveryKey });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const t = getCookie(req, 'kadi_m');
    if (t) {
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256Hex(t)).run();
    }
    return jsonResp({ ok: true }, 200, { 'set-cookie': makeCookie('kadi_m', '', 0) });
  }

  if (path === '/api/me' && method === 'GET') {
    const id = await requireMerchant(env, req);
    const m = await env.DB.prepare(
      'SELECT email, phone, plan_tier, billing_cycle, plan_expires_at, ratiba_active, billing_phone, trial_ends_at, msg_quota_limit, msg_quota_used, created_at FROM merchants WHERE id=?'
    )
      .bind(id)
      .first<{
        email: string;
        phone?: string;
        plan_tier?: string;
        billing_cycle?: string;
        plan_expires_at?: number;
        ratiba_active?: number;
        billing_phone?: string;
        trial_ends_at?: number;
        msg_quota_limit?: number;
        msg_quota_used?: number;
        created_at: number;
      }>();
    const t = nowSec();
    const planTier = m?.plan_tier || 'trial_paylock';
    const trialEnds = m?.trial_ends_at && m.trial_ends_at > 0 ? m.trial_ends_at : (m?.created_at ?? t) + 14 * DAY_SEC;
    const trialDaysLeft = planTier === 'trial_paylock' ? Math.max(0, Math.ceil((trialEnds - t) / DAY_SEC)) : null;
    const planExpiresAt = m?.plan_expires_at ?? 0;
    const paidDaysLeft =
      planTier !== 'trial_paylock' && planExpiresAt > 0
        ? Math.max(0, Math.ceil((planExpiresAt - t) / DAY_SEC))
        : null;
    return jsonResp({
      email: m?.email ?? '',
      phone: m?.phone ?? '',
      billingPhone: m?.billing_phone || m?.phone || '',
      planTier,
      billingCycle: m?.billing_cycle || 'monthly',
      planExpiresAt,
      paidDaysLeft,
      ratibaActive: Boolean(m?.ratiba_active ?? 0),
      maxNamedStaff: maxNamedStaffForPlanTier(planTier),
      trialEndsAt: trialEnds,
      trialDaysLeft,
      trialExpired: planTier === 'trial_paylock' && t > trialEnds,
      planExpired: planTier !== 'trial_paylock' && planExpiresAt > 0 && t > planExpiresAt,
      msgQuotaLimit: m?.msg_quota_limit ?? 50,
      msgQuotaUsed: m?.msg_quota_used ?? 0,
    });
  }

  if (path === '/api/platform/readiness' && method === 'GET') {
    await requireMerchant(env, req);
    return jsonResp({
      ok: true,
      darajaStkAndRatiba: {
        live: Boolean(env.N8N_DARAJA_STK_WEBHOOK_URL || (env.DARAJA_CONSUMER_KEY && env.DARAJA_PASSKEY)),
        mode: env.N8N_DARAJA_STK_WEBHOOK_URL
          ? 'n8n_daraja_production_bridge'
          : env.DARAJA_CONSUMER_KEY
            ? 'direct_worker_daraja'
            : 'paybill_c2b_fallback',
        tillNumber: env.SAAS_MPESA_TILL || '6956726',
      },
      paystackKesCardBilling: {
        live: Boolean(env.N8N_PAYSTACK_CARD_WEBHOOK_URL && (env.SAAS_BILLING_WEBHOOK_SECRET || env.PAYMENT_WEBHOOK_SECRET)),
        mode: env.N8N_PAYSTACK_CARD_WEBHOOK_URL ? 'n8n_paystack_kes_bridge' : 'static_fallback',
        currency: 'KES',
      },
      metaWhatsappUtility: {
        live: Boolean(
          (env.N8N_MESSAGING_WALLET_WEBHOOK_URL && env.PAYMENT_WEBHOOK_SECRET) ||
            (env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID)
        ),
        mode: env.N8N_MESSAGING_WALLET_WEBHOOK_URL ? 'n8n_whatsapp_cloud_bridge' : 'direct_graph_api',
        templateName: 'kadi_points_expiry_notice_v1',
      },
      googleWalletPassSigning: {
        live: Boolean(
          (env.N8N_MESSAGING_WALLET_WEBHOOK_URL && env.PAYMENT_WEBHOOK_SECRET) ||
            (env.GOOGLE_WALLET_ISSUER_EMAIL && env.GOOGLE_WALLET_PRIVATE_KEY_PEM && env.GOOGLE_WALLET_ISSUER_ID)
        ),
        mode: env.N8N_MESSAGING_WALLET_WEBHOOK_URL ? 'n8n_rs256_jwt_bridge' : 'direct_service_account',
      },
      africasTalkingSmsFailover: {
        live: Boolean(env.SMS_WEBHOOK_URL || (env.AT_SMS_API_KEY && env.AT_SMS_USERNAME)),
        requiredSecrets: ['AT_SMS_API_KEY', 'AT_SMS_USERNAME'],
      },
      appleWalletNativePkpass: {
        live: isApplePkpassCertConfigured(env),
        passkitWebServiceReady: true,
        webServiceUrl: `${url.origin}/api/apple-wallet`,
        requiredSecrets: ['APPLE_PASS_TYPE_ID', 'APPLE_TEAM_ID', 'APPLE_PASS_CERT_PEM', 'APPLE_PASS_KEY_PEM'],
      },
    });
  }

  // ---------------- AI Governance & Security Control Plane ----------------
  if (path === '/api/governance/overview' && method === 'GET') {
    const mid = await requireMerchant(env, req);
    const overview = await computeMerchantGovernanceOverview(env.DB, env, mid);
    return jsonResp({ ok: true, ...overview });
  }

  if (path === '/api/governance/policy' && method === 'PATCH') {
    const mid = await requireMerchant(env, req);
    const patch = parseZod(KadiGovernancePolicyUpdateSchema, await readBoundedJson(req));
    const mRow = await env.DB.prepare('SELECT email FROM merchants WHERE id=?').bind(mid).first<{ email: string }>();
    const policy = await updateMerchantGovernancePolicy(env.DB, mid, patch, mRow?.email || `merchant#${mid}`);
    const overview = await computeMerchantGovernanceOverview(env.DB, env, mid);
    return jsonResp({ ok: true, policy, score: overview.score, grade: overview.grade, chain: overview.chain });
  }

  if (path === '/api/governance/verify-chain' && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const result = await verifyMerchantAuditChain(env.DB, mid);
    return jsonResp({ ok: true, ...result });
  }

  if (path === '/api/governance/revoke-sessions' && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const currentTok = getCookie(req, 'kadi_m');
    const keepHash = currentTok ? await sha256Hex(currentTok) : null;
    const mRow = await env.DB.prepare('SELECT email FROM merchants WHERE id=?').bind(mid).first<{ email: string }>();
    const res = await revokeAllMerchantAndStaffSessions(env.DB, mid, keepHash, mRow?.email || `merchant#${mid}`);
    return jsonResp({ ok: true, ...res });
  }

  if (path === '/api/governance/kdpa-erase' && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const input = parseZod(KadiKdpaEraseMemberSchema, await readBoundedJson(req));
    const mRow = await env.DB.prepare('SELECT email FROM merchants WHERE id=?').bind(mid).first<{ email: string }>();
    const res = await executeKdpaMemberErasure(
      env.DB,
      mid,
      input.phone,
      input.reason,
      mRow?.email || `merchant#${mid}`
    );
    return jsonResp({ ok: true, ...res });
  }

  if (path === '/api/governance/export' && method === 'GET') {
    const mid = await requireMerchant(env, req);
    const overview = await computeMerchantGovernanceOverview(env.DB, env, mid);
    const mRow = await env.DB.prepare('SELECT email FROM merchants WHERE id=?').bind(mid).first<{ email: string }>();
    await appendGovernanceAuditLog(env.DB, {
      merchantId: mid,
      actorType: 'merchant',
      actorLabel: mRow?.email || `merchant#${mid}`,
      eventType: 'governance.compliance_exported',
      severity: 'info',
      summary: 'Downloaded AI Governance & KDPA compliance audit report',
    }).catch(() => {});
    return new Response(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          service: 'Kadi AI Governance & Security',
          host: url.hostname,
          ...overview,
        },
        null,
        2
      ),
      {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="kadi-governance-audit-${new Date().toISOString().slice(0, 10)}.json"`,
          'cache-control': 'no-store',
        },
      }
    );
  }

  // ---------------- Automated Kenyan Shilling SaaS Subscription Billing ----------------
  if (path === '/api/billing/plans' && method === 'GET') {
    return jsonResp({
      currency: 'KES',
      plans: Object.values(KADI_SAAS_PLANS),
    });
  }

  if (path === '/api/billing/invoices' && method === 'GET') {
    const mid = await requireMerchant(env, req);
    const { results } = await env.DB.prepare(
      `SELECT id, account_ref, target_plan, billing_cycle, rail, payer_phone_e164, currency,
              expected_amount_kes, paid_amount_kes, status, provider_receipt, created_at, paid_at, period_end_at
       FROM saas_billing_invoices
       WHERE merchant_id=?
       ORDER BY created_at DESC LIMIT 25`
    )
      .bind(mid)
      .all();
    return jsonResp({ invoices: results });
  }

  if (path === '/api/billing/checkout' && method === 'POST') {
    const mid = await requireMerchant(env, req);
    await throttle(env, `saas_chk:${mid}`, 12, 900);
    const input = parseZod(KadiSaasCheckoutInitiateSchema, await readBoundedJson(req));
    const initiated = await initiateSaasPlanUpgradeCheckout({
      env,
      merchantId: mid,
      planTier: input.planTier,
      billingCycle: input.billingCycle,
      rail: input.rail,
      phone: input.phone,
      origin: url.origin,
      hmacFn: hmacSha256Hex,
    });
    return jsonResp(initiated);
  }

  if (path === '/api/billing/verify-card' && method === 'POST') {
    const mid = await requireMerchant(env, req);
    await throttle(env, `saas_cver:${mid}`, 30, 900);
    const input = parseZod(KadiSaasCardVerifySchema, await readBoundedJson(req));
    try {
      const settled = await verifyAndSettleSaasCardInvoice({
        env,
        merchantId: mid,
        invoiceId: input.invoiceId,
        hmacFn: hmacSha256Hex,
      });
      return jsonResp(settled);
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 400;
      throw new KadiHttpError(status, err instanceof Error ? err.message : 'Card payment verification failed');
    }
  }

  // ---------------- Merchant Programmes (All 7 Formats + Geofence + Reviews + Automations) ----------------
  if (path === '/api/programs' && method === 'GET') {
    const mid = await requireMerchant(env, req);
    const { results } = await env.DB.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM customers c WHERE c.program_id=p.id) AS members
       FROM programs p WHERE merchant_id=? ORDER BY p.id`
    )
      .bind(mid)
      .all<ProgramRow>();
    const withCodes: ProgramRow[] = [];
    for (const p of results) {
      withCodes.push(await ensureProgramJoinCode(env, p));
    }
    return jsonResp({
      programs: withCodes.map((p) => ({
        id: p.id,
        members: p.members ?? 0,
        ...serializePublicProgram(p),
        latitude: p.latitude ?? '',
        longitude: p.longitude ?? '',
        auto_birthday_enabled: Boolean(p.auto_birthday_enabled ?? 1),
        birthday_message: p.birthday_message ?? '',
        auto_winback_enabled: Boolean(p.auto_winback_enabled ?? 1),
        winback_days: p.winback_days ?? 30,
        winback_message: p.winback_message ?? '',
        stripe_checkout_url: p.stripe_checkout_url ?? '',
        paypal_checkout_url: p.paypal_checkout_url ?? '',
      })),
    });
  }

  if (path === '/api/programs' && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const f = parseZod(KadiProgramUpsertSchema, await readBoundedJson(req));
    if (!f.staffPin) throw new KadiHttpError(400, 'Staff PIN (4–8 digits) is required');
    const base =
      f.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 30) || 'shop';
    const slug = `${base}-${randomCode(4).toLowerCase()}`;
    const joinCode = await allocateUniqueJoinCode(env, f.name);
    const salt = newSalt();
    const r = await env.DB.prepare(
      `INSERT INTO programs(
        merchant_id,slug,join_code,industry,logo_monogram,point_ttl_days,ksh_per_point,
        name,tagline,c1,c2,fg,kind,currency,stamp_goal,stamp_min_spend,spend_per_point,
        point_goal,silver_at,gold_at,reward,welcome_stamps,staff_pin_hash,staff_pin_salt,created_at,
        prepaid_topup_price,prepaid_bonus_pct,membership_price,membership_days,pass_visits,pass_price,
        google_review_url,tripadvisor_url,review_bonus_points,latitude,longitude,geofence_radius_m,geofence_message,
        auto_birthday_enabled,birthday_message,auto_winback_enabled,winback_days,winback_message,
        stripe_checkout_url,paypal_checkout_url,mpesa_till,
        auto_stamp_enabled,auto_stamp_cooldown_min,require_phone_on_join
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        mid,
        slug,
        joinCode,
        f.industry,
        f.logo_monogram,
        f.point_ttl_days,
        f.ksh_per_point,
        f.name,
        f.tagline,
        f.c1,
        f.c2,
        f.fg,
        f.kind,
        f.currency,
        f.stamp_goal,
        f.stamp_min_spend,
        f.spend_per_point,
        f.point_goal,
        f.silver_at,
        f.gold_at,
        f.reward,
        f.welcome_stamps,
        await pbkdf2Hex(f.staffPin, salt, iter),
        salt,
        nowSec(),
        f.prepaid_topup_price,
        f.prepaid_bonus_pct,
        f.membership_price,
        f.membership_days,
        f.pass_visits,
        f.pass_price,
        f.google_review_url,
        f.tripadvisor_url,
        f.review_bonus_points,
        f.latitude,
        f.longitude,
        f.geofence_radius_m,
        f.geofence_message,
        f.auto_birthday_enabled ? 1 : 0,
        f.birthday_message,
        f.auto_winback_enabled ? 1 : 0,
        f.winback_days,
        f.winback_message,
        f.stripe_checkout_url,
        f.paypal_checkout_url,
        f.mpesa_till,
        f.auto_stamp_enabled ? 1 : 0,
        f.auto_stamp_cooldown_min,
        f.require_phone_on_join ? 1 : 0
      )
      .run();
    return jsonResp({ id: r.meta.last_row_id, slug, join_code: joinCode, joinCode });
  }

  let match = path.match(/^\/api\/programs\/(\d+)$/);
  if (match && method === 'PUT') {
    const mid = await requireMerchant(env, req);
    const p = await ensureProgramJoinCode(env, await ownedProgram(env, mid, Number(match[1])));
    const f = parseZod(KadiProgramUpsertSchema, await readBoundedJson(req));
    let pinHash = p.staff_pin_hash;
    let pinSalt = p.staff_pin_salt;
    if (f.staffPin) {
      pinSalt = newSalt();
      pinHash = await pbkdf2Hex(f.staffPin, pinSalt, iter);
    }
    await env.DB.prepare(
      `UPDATE programs SET
        industry=?,logo_monogram=?,point_ttl_days=?,ksh_per_point=?,
        name=?,tagline=?,c1=?,c2=?,fg=?,kind=?,currency=?,stamp_goal=?,stamp_min_spend=?,spend_per_point=?,
        point_goal=?,silver_at=?,gold_at=?,reward=?,welcome_stamps=?,staff_pin_hash=?,staff_pin_salt=?,
        prepaid_topup_price=?,prepaid_bonus_pct=?,membership_price=?,membership_days=?,pass_visits=?,pass_price=?,
        google_review_url=?,tripadvisor_url=?,review_bonus_points=?,latitude=?,longitude=?,geofence_radius_m=?,geofence_message=?,
        auto_birthday_enabled=?,birthday_message=?,auto_winback_enabled=?,winback_days=?,winback_message=?,
        stripe_checkout_url=?,paypal_checkout_url=?,mpesa_till=?,
        auto_stamp_enabled=?,auto_stamp_cooldown_min=?,require_phone_on_join=?
       WHERE id=?`
    )
      .bind(
        f.industry,
        f.logo_monogram,
        f.point_ttl_days,
        f.ksh_per_point,
        f.name,
        f.tagline,
        f.c1,
        f.c2,
        f.fg,
        f.kind,
        f.currency,
        f.stamp_goal,
        f.stamp_min_spend,
        f.spend_per_point,
        f.point_goal,
        f.silver_at,
        f.gold_at,
        f.reward,
        f.welcome_stamps,
        pinHash,
        pinSalt,
        f.prepaid_topup_price,
        f.prepaid_bonus_pct,
        f.membership_price,
        f.membership_days,
        f.pass_visits,
        f.pass_price,
        f.google_review_url,
        f.tripadvisor_url,
        f.review_bonus_points,
        f.latitude,
        f.longitude,
        f.geofence_radius_m,
        f.geofence_message,
        f.auto_birthday_enabled ? 1 : 0,
        f.birthday_message,
        f.auto_winback_enabled ? 1 : 0,
        f.winback_days,
        f.winback_message,
        f.stripe_checkout_url,
        f.paypal_checkout_url,
        f.mpesa_till,
        f.auto_stamp_enabled ? 1 : 0,
        f.auto_stamp_cooldown_min,
        f.require_phone_on_join ? 1 : 0,
        p.id
      )
      .run();
    if (f.staffPin) {
      await env.DB.prepare("DELETE FROM sessions WHERE kind='staff' AND ref_id=? AND staff_member_id IS NULL").bind(p.id).run();
    }
    return jsonResp({ ok: true, join_code: p.join_code });
  }

  // ---------------- 1-Click Self-Serve Daraja C2B / Paystack / Pesapal Till Linking Wizard ----------------
  const canonicalPublicOrigin = url.hostname.toLowerCase().endsWith('.7starlabs.com')
    ? 'https://kadi.7starlabs.com'
    : url.origin;

  match = path.match(/^\/api\/programs\/(\d+)\/till-wizard$/);
  if (match && method === 'GET') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const cfg = await ensureProgramTillWebhookConfig(env.DB, p.id);
    const { results: recentPings } = await env.DB.prepare(
      `SELECT id, provider, ping_ref, phone_e164, amount_kes, matched_customer_code, created_at
       FROM till_ping_logs WHERE program_id=? ORDER BY id DESC LIMIT 10`
    )
      .bind(p.id)
      .all();
    const webhookUrlBase = `${canonicalPublicOrigin}/api/webhooks/till/${p.slug}`;
    const webhookUrlWithKey = `${webhookUrlBase}/${cfg.tillWebhookToken}/confirm`;
    const validationUrlWithKey = `${webhookUrlBase}/${cfg.tillWebhookToken}/validate`;
    return jsonResp({
      ok: true,
      programId: p.id,
      slug: p.slug,
      programName: p.name,
      kind: p.kind,
      autoStampEnabled: Boolean(p.auto_stamp_enabled ?? 1),
      stampMinSpendKes: p.stamp_min_spend,
      spendPerPointKes: p.spend_per_point,
      ...cfg,
      webhookUrlBase,
      webhookUrlWithKey,
      validationUrlWithKey,
      recentPings,
    });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/till-wizard\/save$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const input = parseZod(KadiTillWizardSaveSchema, await readBoundedJson(req));
    await ensureProgramTillWebhookConfig(env.DB, p.id);
    await env.DB.prepare('UPDATE programs SET till_provider=?, mpesa_till=?, auto_stamp_enabled=1 WHERE id=?')
      .bind(input.provider, input.mpesaTill, p.id)
      .run();
    const updated = await ensureProgramTillWebhookConfig(env.DB, p.id);
    const webhookUrlBase = `${canonicalPublicOrigin}/api/webhooks/till/${p.slug}`;
    const webhookUrlWithKey = `${webhookUrlBase}/${updated.tillWebhookToken}/confirm`;
    return jsonResp({
      ok: true,
      ...updated,
      webhookUrlBase,
      webhookUrlWithKey,
      validationUrlWithKey: `${webhookUrlBase}/${updated.tillWebhookToken}/validate`,
    });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/till-wizard\/rotate-token$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    await throttle(env, `till_rot:${mid}:${p.id}`, 10, 900);
    const freshToken = await rotateProgramTillWebhookToken(env.DB, p.id);
    const webhookUrlBase = `${canonicalPublicOrigin}/api/webhooks/till/${p.slug}`;
    const webhookUrlWithKey = `${webhookUrlBase}/${freshToken}/confirm`;
    return jsonResp({
      ok: true,
      tillWebhookToken: freshToken,
      tillVerified: false,
      webhookUrlBase,
      webhookUrlWithKey,
      validationUrlWithKey: `${webhookUrlBase}/${freshToken}/validate`,
    });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/till-wizard\/daraja-register$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    await throttle(env, `daraja_reg:${mid}:${p.id}`, 10, 900);
    const input = parseZod(KadiDarajaRegisterUrlSchema, await readBoundedJson(req));
    const cfg = await ensureProgramTillWebhookConfig(env.DB, p.id);
    const webhookUrlBase = `${canonicalPublicOrigin}/api/webhooks/till/${p.slug}`;
    const confirmationUrl = `${webhookUrlBase}/${cfg.tillWebhookToken}/confirm`;
    const validationUrl = `${webhookUrlBase}/${cfg.tillWebhookToken}/validate`;

    const reg = await registerDarajaC2bUrls({
      shortCode: input.shortCode,
      consumerKey: input.consumerKey,
      consumerSecret: input.consumerSecret,
      environment: input.environment,
      confirmationUrl,
      validationUrl,
      fetchFn: env.fetchImpl,
    });

    const t = nowSec();
    await env.DB.prepare(
      `UPDATE programs
       SET till_provider='daraja_c2b',
           mpesa_till=CASE WHEN TRIM(COALESCE(mpesa_till,''))='' THEN ? ELSE mpesa_till END,
           auto_stamp_enabled=1,
           till_verified=1, till_last_ping_at=?, till_last_ping_ref=?
       WHERE id=?`
    )
      .bind(input.shortCode, t, reg.originatorConversationId || 'DARAJA_C2B_REGISTERED', p.id)
      .run();

    await appendGovernanceAuditLog(env.DB, {
      merchantId: mid,
      programId: p.id,
      actorType: 'merchant',
      actorLabel: `merchant#${mid}`,
      eventType: 'till.daraja_c2b_registered',
      severity: 'info',
      summary: `Registered Safaricom Daraja C2B v2 (${input.environment}) Confirmation & Validation URLs for shortcode ${input.shortCode} (credentials not stored)`,
      metadata: { shortCode: input.shortCode, environment: input.environment },
    }).catch(() => {});

    return jsonResp({
      ...reg,
      webhookUrlBase,
      webhookUrlWithKey: confirmationUrl,
      validationUrlWithKey: validationUrl,
      message: `✓ Registered Confirmation & Validation URLs with Safaricom Daraja (${input.environment}) for shortcode ${input.shortCode}. Your Consumer Key & Secret were not stored.`,
    });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/till-wizard\/test-ping$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    await throttle(env, `till_ping:${mid}:${p.id}`, 20, 300);
    const input = parseZod(KadiTillWizardTestPingSchema, await readBoundedJson(req));
    const merch = await env.DB.prepare('SELECT phone, billing_phone FROM merchants WHERE id=?')
      .bind(mid)
      .first<{ phone?: string; billing_phone?: string }>();
    const fallbackPhone = input.samplePhone || merch?.billing_phone || merch?.phone || '0758667974';
    const pingResult = await runSelfServeTillKsh1TestPing({
      db: env.DB,
      programId: p.id,
      provider: input.provider,
      mpesaTill: input.mpesaTill,
      samplePhone: fallbackPhone,
    });
    return jsonResp(pingResult);
  }

  // ---------------- Named Per-Cashier Staff PIN Management & Shift Accountability ----------------
  match = path.match(/^\/api\/programs\/(\d+)\/staff$/);
  if (match && method === 'GET') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const merch = await env.DB.prepare('SELECT plan_tier FROM merchants WHERE id=?')
      .bind(mid)
      .first<{ plan_tier?: string }>();
    const summary = await listProgramStaffWithShiftMetrics(env.DB, p.id);
    return jsonResp({
      ok: true,
      maxNamedStaff: maxNamedStaffForPlanTier(merch?.plan_tier),
      planTier: merch?.plan_tier ?? 'trial_paylock',
      ...summary,
    });
  }

  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const input = parseZod(KadiStaffMemberCreateSchema, await readBoundedJson(req));

    const merch = await env.DB.prepare('SELECT plan_tier FROM merchants WHERE id=?')
      .bind(mid)
      .first<{ plan_tier?: string }>();
    const maxStaff = maxNamedStaffForPlanTier(merch?.plan_tier);
    const activeCountRow = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM staff_members WHERE program_id=? AND active=1'
    )
      .bind(p.id)
      .first<{ cnt: number }>();
    if (Number(activeCountRow?.cnt ?? 0) >= maxStaff) {
      throw new KadiHttpError(
        402,
        `Your current plan (${merch?.plan_tier ?? 'trial_paylock'}) includes up to ${maxStaff} active named staff PINs. Upgrade to Biashara (10 staff) or Enterprise (Unlimited) in the KSh Plan tab.`
      );
    }

    try {
      await assertPinUniqueWithinProgram({
        db: env.DB,
        programId: p.id,
        masterPinHash: p.staff_pin_hash,
        masterPinSalt: p.staff_pin_salt,
        candidatePin: input.pin,
        pbkdf2Fn: (pin, salt) => pbkdf2Hex(pin, salt, iter),
      });
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 409;
      throw new KadiHttpError(status, err instanceof Error ? err.message : 'Duplicate PIN');
    }

    const salt = newSalt();
    const hash = await pbkdf2Hex(input.pin, salt, iter);
    const ins = await env.DB.prepare(
      'INSERT INTO staff_members(program_id,name,role,pin_hash,pin_salt,active,created_at) VALUES(?,?,?,?,?,1,?)'
    )
      .bind(p.id, input.name, input.role, hash, salt, nowSec())
      .run();

    return jsonResp({
      ok: true,
      staffMember: {
        id: ins.meta.last_row_id,
        name: input.name,
        role: input.role,
        active: true,
      },
    });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/staff\/(\d+)$/);
  if (match && (method === 'PATCH' || method === 'DELETE')) {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const sid = Number(match[2]);
    const existing = await env.DB.prepare('SELECT * FROM staff_members WHERE id=? AND program_id=?')
      .bind(sid, p.id)
      .first<{ id: number; name: string; role: string; pin_hash: string; pin_salt: string; active: number }>();
    if (!existing) throw new KadiHttpError(404, 'Staff member not found');

    if (method === 'DELETE') {
      // Soft-suspend & immediately revoke active sessions while preserving historical shift audit rows
      await env.DB.prepare('UPDATE staff_members SET active=0 WHERE id=? AND program_id=?')
        .bind(sid, p.id)
        .run();
      await env.DB.prepare("DELETE FROM sessions WHERE kind='staff' AND staff_member_id=?")
        .bind(sid)
        .run();
      return jsonResp({ ok: true, suspended: true });
    }

    const input = parseZod(KadiStaffMemberUpdateSchema, await readBoundedJson(req));
    let nextActive = existing.active;
    if (input.active !== undefined) {
      if (input.active && !existing.active) {
        const merch = await env.DB.prepare('SELECT plan_tier FROM merchants WHERE id=?')
          .bind(mid)
          .first<{ plan_tier?: string }>();
        const maxStaff = maxNamedStaffForPlanTier(merch?.plan_tier);
        const activeCountRow = await env.DB.prepare(
          'SELECT COUNT(*) AS cnt FROM staff_members WHERE program_id=? AND active=1'
        )
          .bind(p.id)
          .first<{ cnt: number }>();
        if (Number(activeCountRow?.cnt ?? 0) >= maxStaff) {
          throw new KadiHttpError(
            402,
            `Active named staff limit (${maxStaff}) reached for your plan. Upgrade in the KSh Plan tab.`
          );
        }
      }
      nextActive = input.active ? 1 : 0;
    }

    let nextHash = existing.pin_hash;
    let nextSalt = existing.pin_salt;
    if (input.newPin) {
      try {
        await assertPinUniqueWithinProgram({
          db: env.DB,
          programId: p.id,
          masterPinHash: p.staff_pin_hash,
          masterPinSalt: p.staff_pin_salt,
          candidatePin: input.newPin,
          pbkdf2Fn: (pin, salt) => pbkdf2Hex(pin, salt, iter),
          excludeStaffId: sid,
        });
      } catch (err) {
        const status = (err as { status?: number })?.status ?? 409;
        throw new KadiHttpError(status, err instanceof Error ? err.message : 'Duplicate PIN');
      }
      nextSalt = newSalt();
      nextHash = await pbkdf2Hex(input.newPin, nextSalt, iter);
    }

    const nextRole = input.role ?? existing.role;
    await env.DB.prepare(
      'UPDATE staff_members SET role=?, active=?, pin_hash=?, pin_salt=? WHERE id=? AND program_id=?'
    )
      .bind(nextRole, nextActive, nextHash, nextSalt, sid, p.id)
      .run();

    if (!nextActive || input.newPin) {
      await env.DB.prepare("DELETE FROM sessions WHERE kind='staff' AND staff_member_id=?")
        .bind(sid)
        .run();
    }

    return jsonResp({ ok: true, id: sid, active: Boolean(nextActive), role: nextRole });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/customers\/(\d+)$/);
  if (match && method === 'DELETE') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const cid = Number(match[2]);
    await env.DB.prepare('DELETE FROM apple_wallet_registrations WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare('DELETE FROM expiry_notification_logs WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare('DELETE FROM loyalty_breakage_logs WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare(
      'DELETE FROM point_batch_consumptions WHERE batch_id IN (SELECT id FROM loyalty_point_batches WHERE customer_id=? AND program_id=?)'
    )
      .bind(cid, p.id)
      .run();
    await env.DB.prepare('DELETE FROM loyalty_point_batches WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare('DELETE FROM used_reward_nonces WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare('DELETE FROM payment_checkouts WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare('DELETE FROM transactions WHERE customer_id=? AND program_id=?').bind(cid, p.id).run();
    await env.DB.prepare('DELETE FROM customers WHERE id=? AND program_id=?').bind(cid, p.id).run();
    return jsonResp({ ok: true });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/(customers|stats|export|reviews|push-campaigns|checkouts)$/);
  if (match && method === 'GET') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const sub = match[2];

    if (sub === 'customers') {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 40);
      const like = `%${q.replace(/[%_]/g, '')}%`;
      const { results } = await env.DB.prepare(
        `SELECT id,name,phone,active_table,birthday,stamps,points,lifetime_points,rewards_available,rewards_redeemed,visits,last_visit,created_at,code,prepaid_balance,pass_remaining,membership_until
         FROM customers WHERE program_id=? AND (name LIKE ? OR phone LIKE ? OR code LIKE ?)
         ORDER BY COALESCE(last_visit,created_at) DESC LIMIT 500`
      )
        .bind(p.id, like, like, like.toUpperCase())
        .all();
      return jsonResp({ customers: results });
    }
    if (sub === 'stats') {
      return jsonResp(await computeProgramStats(env, p));
    }
    if (sub === 'reviews') {
      const { results } = await env.DB.prepare(
        'SELECT * FROM reviews WHERE program_id=? ORDER BY resolved ASC, created_at DESC LIMIT 200'
      )
        .bind(p.id)
        .all();
      return jsonResp({ reviews: results });
    }
    if (sub === 'push-campaigns') {
      const { results } = await env.DB.prepare(
        'SELECT * FROM push_campaigns WHERE program_id=? ORDER BY created_at DESC LIMIT 50'
      )
        .bind(p.id)
        .all();
      return jsonResp({ campaigns: results });
    }
    if (sub === 'checkouts') {
      const { results } = await env.DB.prepare(
        `SELECT pc.*, c.name AS customer_name, c.code AS customer_code
         FROM payment_checkouts pc JOIN customers c ON c.id = pc.customer_id
         WHERE pc.program_id=? ORDER BY pc.created_at DESC LIMIT 100`
      )
        .bind(p.id)
        .all();
      return jsonResp({ checkouts: results });
    }

    // CSV export with formula-injection neutralization & trial_paylock check
    await assertMerchantTrialActiveForExportsAndCampaigns(env, mid);
    const { results } = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? ORDER BY id')
      .bind(p.id)
      .all<CustomerRow>();
    const escCsv = (v: unknown): string => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows: unknown[][] = [
      [
        'Name',
        'Code',
        'Phone',
        'Birthday',
        'Stamps',
        'Points',
        'Prepaid Balance',
        'Pass Visits Left',
        'Rewards Available',
        'Rewards Redeemed',
        'Visits',
        'Last Visit',
        'Joined',
      ],
    ];
    for (const c of results) {
      rows.push([
        c.name,
        c.code,
        c.phone,
        c.birthday,
        c.stamps,
        c.points,
        c.prepaid_balance ?? 0,
        c.pass_remaining ?? 0,
        c.rewards_available,
        c.rewards_redeemed,
        c.visits,
        c.last_visit ? new Date(c.last_visit * 1000).toISOString() : '',
        new Date(c.created_at * 1000).toISOString(),
      ]);
    }
    return new Response(rows.map((r) => r.map(escCsv).join(',')).join('\n'), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${p.slug}-customers.csv"`,
      },
    });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/reviews\/(\d+)$/);
  if (match && method === 'PATCH') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const input = parseZod(KadiResolveReviewSchema, await readBoundedJson(req));
    await env.DB.prepare('UPDATE reviews SET resolved=?, manager_note=? WHERE id=? AND program_id=?')
      .bind(input.resolved ? 1 : 0, input.managerNote, Number(match[2]), p.id)
      .run();
    return jsonResp({ ok: true });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/push-broadcast$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    await assertMerchantTrialActiveForExportsAndCampaigns(env, mid);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const input = parseZod(KadiSendPushCampaignSchema, await readBoundedJson(req));
    const govPolicy = await getMerchantGovernancePolicy(env.DB, mid);
    if (govPolicy.aiSupportGuardrails) {
      const scan = scanGovernanceInput(`${input.title}\n${input.body}`, {
        redactPii: false,
        blockOnInjection: true,
      });
      if (!scan.safe) {
        await appendGovernanceAuditLog(env.DB, {
          merchantId: mid,
          programId: p.id,
          actorType: 'ai_guard',
          actorLabel: `merchant#${mid}`,
          eventType: 'ai_guard.broadcast_blocked',
          severity: 'high',
          summary: `Blocked unsafe push campaign broadcast (${scan.flags.join(', ')})`,
        }).catch(() => {});
        throw new KadiHttpError(400, scan.blockedReason || 'Campaign message blocked by Kadi AI Security Guard.');
      }
    }

    let segSql =
      'SELECT ps.id, ps.endpoint, ps.p256dh, ps.auth FROM push_subscriptions ps JOIN customers c ON c.id=ps.customer_id WHERE ps.program_id=? AND ps.active=1';
    if (govPolicy.kdpaConsentEnforced) {
      segSql += ' AND c.marketing_opt_out = 0';
    }
    const segBinds: Array<number | string> = [p.id];
    if (input.targetSegment === 'rewards_ready') {
      segSql += ' AND c.rewards_available > 0';
    } else if (input.targetSegment === 'lapsed_winback') {
      segSql += ' AND c.visits > 0 AND c.last_visit < ?';
      segBinds.push(nowSec() - (p.winback_days ?? 30) * DAY_SEC);
    } else if (input.targetSegment === 'vip_gold') {
      segSql += ' AND c.lifetime_points >= ?';
      segBinds.push(p.gold_at);
    }

    const { results: subs } = await env.DB.prepare(segSql).bind(...segBinds).all<PushSubscriptionRecord>();
    let deliveredCount = 0;
    let deactivatedCount = 0;

    if (env.VAPID_PRIVATE_JWK_JSON && env.VAPID_PUBLIC_KEY) {
      const dispatch = await deliverVapidWebPushBroadcast({
        db: env.DB,
        subscriptions: subs,
        vapidPublicKey: env.VAPID_PUBLIC_KEY,
        vapidPrivateJwkJson: env.VAPID_PRIVATE_JWK_JSON,
        vapidSubject: env.VAPID_SUBJECT,
        payload: {
          title: input.title,
          body: input.body,
          url: `${url.origin}/j/${p.slug}`,
          tag: `kadi-campaign-${p.id}`,
        },
        fetchFn: env.fetchImpl,
      });
      deliveredCount = dispatch.deliveredCount;
      deactivatedCount = dispatch.deactivatedCount;
    } else {
      deliveredCount = subs.length;
    }

    await env.DB.prepare(
      'INSERT INTO push_campaigns(program_id,kind,title,body,target_segment,targeted_count,delivered_count,created_at) VALUES(?,?,?,?,?,?,?,?)'
    )
      .bind(p.id, 'manual_broadcast', input.title, input.body, input.targetSegment, subs.length, deliveredCount, nowSec())
      .run();

    return jsonResp({ ok: true, targetedCount: subs.length, deliveredCount, deactivatedCount });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/automations\/run$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const res = await runAutomatedRetentionSweep(env, p.id);
    return jsonResp({ ok: true, ...res });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/expiry-sweep\/run$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const res = await runDailyFifoExpiryAndWarningSweep(env, {
      programId: p.id,
      origin: url.origin,
    });
    return jsonResp({ ok: true, ...res });
  }

  // ---------------- Public: Programme, 6-Char Join Code, Join, Card, Wallet, Geofence, Checkouts & Tap-to-Review ----------------
  const PUBLIC_DEMO_VENUES: ReadonlyArray<{
    readonly joinCode: string;
    readonly slug: string;
    readonly name: string;
    readonly tagline: string;
    readonly industry: string;
    readonly monogram: string;
    readonly c1: string;
    readonly c2: string;
    readonly fg: string;
    readonly kind: 'stamp' | 'points';
    readonly reward: string;
    readonly stampGoal: number;
    readonly stampMinSpend: number;
    readonly spendPerPoint: number;
    readonly pointGoal: number;
  }> = [
    {
      joinCode: 'ROAS42',
      slug: 'westlands-roast',
      name: 'Westlands Artisan Roast',
      tagline: 'Specialty Kenyan Coffee & Bakery · Interactive Demo',
      industry: 'cafe',
      monogram: 'WR',
      c1: '#214660',
      c2: '#e275a0',
      fg: '#faf5ed',
      kind: 'stamp',
      reward: 'Free Cappuccino + Almond Croissant',
      stampGoal: 8,
      stampMinSpend: 450,
      spendPerPoint: 100,
      pointGoal: 120,
    },
    {
      joinCode: 'GLOW19',
      slug: 'kilimani-groom-glow',
      name: 'Kilimani Groom & Glow',
      tagline: 'Hair, Nails & Executive Barber · Interactive Demo',
      industry: 'salon',
      monogram: 'KG',
      c1: '#2D1930',
      c2: '#F28FB2',
      fg: '#FFFDF9',
      kind: 'stamp',
      reward: 'Free Wash & Blow-Dry',
      stampGoal: 5,
      stampMinSpend: 1000,
      spendPerPoint: 100,
      pointGoal: 150,
    },
    {
      joinCode: 'VELV88',
      slug: 'karen-velvet-terrace',
      name: 'Karen Velvet Terrace',
      tagline: 'Cocktails, Grill & VIP Terrace · Interactive Demo',
      industry: 'lounge',
      monogram: 'KV',
      c1: '#0F1E2E',
      c2: '#E5A93C',
      fg: '#FAF6F0',
      kind: 'points',
      reward: 'KSh 1,500 Signature Platter',
      stampGoal: 6,
      stampMinSpend: 1000,
      spendPerPoint: 100,
      pointGoal: 150,
    },
    {
      joinCode: 'WASH64',
      slug: 'kiambu-rd-exec-wash',
      name: 'Kiambu Rd Exec Wash',
      tagline: 'Express Wash & Detailing · Interactive Demo',
      industry: 'carwash',
      monogram: 'KW',
      c1: '#12354A',
      c2: '#38BDF8',
      fg: '#F8FAFC',
      kind: 'stamp',
      reward: 'Free Full Valet Wash',
      stampGoal: 6,
      stampMinSpend: 500,
      spendPerPoint: 100,
      pointGoal: 120,
    },
    {
      joinCode: 'MART51',
      slug: 'lavington-wellness',
      name: 'Lavington Wellness',
      tagline: 'Everyday Essentials & Pharmacy · Interactive Demo',
      industry: 'retail',
      monogram: 'LW',
      c1: '#16382C',
      c2: '#34D399',
      fg: '#F7FDF9',
      kind: 'points',
      reward: 'KSh 1,000 Shopping Voucher',
      stampGoal: 8,
      stampMinSpend: 500,
      spendPerPoint: 200,
      pointGoal: 100,
    },
  ];

  async function ensurePublicDemoProgram(codeOrSlug: string): Promise<ProgramRow | null> {
    const cleanUpper = codeOrSlug.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cleanLower = codeOrSlug.toLowerCase();
    const spec = PUBLIC_DEMO_VENUES.find(
      (v) => v.joinCode === cleanUpper || v.slug === cleanLower || v.joinCode.toLowerCase() === cleanLower
    );
    if (!spec) return null;

    const existing = await env.DB.prepare('SELECT * FROM programs WHERE slug=? OR join_code=?')
      .bind(spec.slug, spec.joinCode)
      .first<ProgramRow>();
    if (existing) return existing;

    const t = nowSec();
    let demoMerchant = await env.DB.prepare('SELECT id FROM merchants WHERE email=?')
      .bind('demo@kadi.7starlabs.com')
      .first<{ id: number }>();
    if (!demoMerchant) {
      const salt = randomToken(16);
      const lockedHash = await sha256Hex(`locked-demo:${salt}:${randomToken(24)}`);
      await env.DB.prepare(
        `INSERT OR IGNORE INTO merchants(email,pass_hash,pass_salt,created_at,recovery_hash)
         VALUES(?,?,?,?,?)`
      )
        .bind('demo@kadi.7starlabs.com', lockedHash, salt, t, '')
        .run();
      demoMerchant = await env.DB.prepare('SELECT id FROM merchants WHERE email=?')
        .bind('demo@kadi.7starlabs.com')
        .first<{ id: number }>();
    }
    if (!demoMerchant) return null;

    const pinSalt = randomToken(16);
    const pinHash = await sha256Hex(`demo-locked-pin:${pinSalt}:${randomToken(16)}`);
    await env.DB.prepare(
      `INSERT OR IGNORE INTO programs(
        merchant_id,slug,join_code,industry,logo_monogram,name,tagline,c1,c2,fg,kind,currency,
        stamp_goal,stamp_min_spend,spend_per_point,point_goal,silver_at,gold_at,reward,welcome_stamps,
        google_review_url,review_bonus_points,auto_stamp_enabled,require_phone_on_join,staff_pin_hash,staff_pin_salt,created_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        demoMerchant.id,
        spec.slug,
        spec.joinCode,
        spec.industry,
        spec.monogram,
        spec.name,
        spec.tagline,
        spec.c1,
        spec.c2,
        spec.fg,
        spec.kind,
        'KSh ',
        spec.stampGoal,
        spec.stampMinSpend,
        spec.spendPerPoint,
        spec.pointGoal,
        500,
        1500,
        spec.reward,
        2,
        `https://g.page/r/${spec.slug}/review`,
        0,
        1,
        0,
        pinHash,
        pinSalt,
        t
      )
      .run();

    return await env.DB.prepare('SELECT * FROM programs WHERE slug=? OR join_code=?')
      .bind(spec.slug, spec.joinCode)
      .first<ProgramRow>();
  }

  match = path.match(/^\/api\/public\/by-code\/([A-Za-z0-9_-]{3,40})$/);
  if (match && method === 'GET') {
    const rawCode = match[1]!.trim();
    const upper = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
    let p = await env.DB.prepare('SELECT * FROM programs WHERE join_code=?')
      .bind(upper)
      .first<ProgramRow>();
    if (!p) {
      p = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
        .bind(rawCode.toLowerCase())
        .first<ProgramRow>();
    }
    if (!p) {
      p = await ensurePublicDemoProgram(rawCode);
    }
    if (!p) throw new KadiHttpError(404, 'Venue code not found — check the 6-character code on the counter poster');
    const ensured = await ensureProgramJoinCode(env, p);
    return jsonResp({
      ok: true,
      slug: ensured.slug,
      joinCode: ensured.join_code,
      name: ensured.name,
    });
  }

  match = path.match(/^\/api\/public\/([a-z0-9-]+)$/);
  if (match && method === 'GET') {
    let rawProg = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(match[1])
      .first<ProgramRow>();
    if (!rawProg) {
      rawProg = await ensurePublicDemoProgram(match[1]!);
    }
    if (!rawProg) throw new KadiHttpError(404, 'Not found');
    const p = await ensureProgramJoinCode(env, rawProg);
    const revSummary = await env.DB.prepare(
      "SELECT ROUND(AVG(rating),1) AS avg_r, COUNT(*) AS cnt FROM reviews WHERE program_id=? AND rating >= 4"
    )
      .bind(p.id)
      .first<{ avg_r: number | null; cnt: number }>();
    return jsonResp(
      {
        program: serializePublicProgram(p),
        reputation: {
          avgRating: revSummary?.avg_r ?? null,
          verifiedPositiveCount: Number(revSummary?.cnt ?? 0),
        },
        vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
      },
      200,
      { 'cache-control': 'public, max-age=30, stale-while-revalidate=120' }
    );
  }

  match = path.match(/^\/api\/join\/([a-z0-9-]+)$/);
  if (match && method === 'POST') {
    await throttle(env, `join:${clientIp(req)}`, 25, 3600);
    let p = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(match[1])
      .first<ProgramRow>();
    if (!p) {
      p = await ensurePublicDemoProgram(match[1]!);
    }
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const input = parseZod(KadiCustomerJoinSchema, await readBoundedJson(req));
    const cleanPhone = input.phone ? input.phone.replace(/[^\d+]/g, '').slice(0, 16) : '';
    const phoneKey = normalizePhoneMatchKey(cleanPhone);

    if ((p.require_phone_on_join ?? 1) && !phoneKey) {
      throw new KadiHttpError(
        400,
        'Enter your mobile / M-Pesa / WhatsApp number (9+ digits) so your payments auto-tick your stamp'
      );
    }

    // Reunite returning guest with their existing card ONLY when BOTH phone AND name match (prevents phone-only card hijack)
    if (phoneKey) {
      const existing = await env.DB.prepare(
        'SELECT token, code, name FROM customers WHERE program_id=? AND phone_norm=? ORDER BY id DESC LIMIT 1'
      )
        .bind(p.id, phoneKey)
        .first<{ token: string; code: string; name: string }>();
      if (existing) {
        if (existing.name.trim().toLowerCase() !== input.name.trim().toLowerCase()) {
          throw new KadiHttpError(
            409,
            'A loyalty card is already registered to this mobile number — tap "Already a member? Find my existing card" and enter your registered name + number.'
          );
        }
        if (input.tableLabel) {
          await env.DB.prepare('UPDATE customers SET active_table=? WHERE token=?')
            .bind(input.tableLabel, existing.token)
            .run();
        }
        return jsonResp({ token: existing.token, code: existing.code, reunitedExistingCard: true });
      }
    }

    const token = randomToken(18);
    const initialStamps = p.kind === 'stamp' ? Math.min(p.welcome_stamps, p.stamp_goal - 1) : 0;
    const initialRewards = p.kind === 'coupon' ? 1 : 0;

    for (let i = 0; i < 5; i++) {
      const code = randomCode(8);
      try {
        await env.DB.prepare(
          `INSERT INTO customers(program_id,token,code,name,phone,phone_norm,active_table,birthday,stamps,rewards_available,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`
        )
          .bind(
            p.id,
            token,
            code,
            input.name,
            cleanPhone,
            phoneKey,
            input.tableLabel,
            input.birthday,
            initialStamps,
            initialRewards,
            nowSec()
          )
          .run();
        return jsonResp({ token, code, reunitedExistingCard: false });
      } catch (err) {
        if (!String(err).includes('UNIQUE') || i === 4) throw err;
      }
    }
    throw new KadiHttpError(500, 'Could not allocate unique member code');
  }

  match = path.match(/^\/api\/recover\/([a-z0-9-]+)$/);
  if (match && method === 'POST') {
    await throttle(env, `recover:${clientIp(req)}`, 15, 3600);
    const p = await env.DB.prepare('SELECT id FROM programs WHERE slug=?')
      .bind(match[1])
      .first<{ id: number }>();
    const b = await readBoundedJson(req);
    const name = String(b.name ?? '').trim().toLowerCase();
    const digits = last9Digits(b.phone);
    if (!p || !name || digits.length < 7) {
      throw new KadiHttpError(404, 'No card found for that name and phone number');
    }
    const { results } = await env.DB.prepare(
      "SELECT token, phone FROM customers WHERE program_id=? AND lower(name)=? AND phone!='' ORDER BY id DESC LIMIT 20"
    )
      .bind(p.id, name)
      .all<{ token: string; phone: string }>();
    const hit = results.find((c) => last9Digits(c.phone) === digits);
    if (!hit) throw new KadiHttpError(404, 'No card found for that name and phone number');
    return jsonResp({ token: hit.token });
  }

  // Policy-Safe Tap-to-Review & Service-Recovery Router (No Review Gating: public review URL is always available for 1-5 stars)
  match = path.match(/^\/api\/review\/([a-z0-9-]+)$/);
  if (match && method === 'POST') {
    await throttle(env, `review:${clientIp(req)}`, 15, 3600);
    let p = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(match[1])
      .first<ProgramRow>();
    if (!p) {
      p = await ensurePublicDemoProgram(match[1]!);
    }
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const input = parseZod(KadiTapReviewSubmitSchema, await readBoundedJson(req));
    const t = nowSec();

    let customer: CustomerRow | null = null;
    if (input.customerCode) {
      const cleanCode = input.customerCode.toUpperCase().replace(/^KADI:/, '').replace(/[^A-Z0-9]/g, '');
      if (cleanCode.length === 8) {
        customer = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? AND code=?')
          .bind(p.id, cleanCode)
          .first<CustomerRow>();
      }
    }

    const isPublicPositive = input.rating >= 4;
    let publicPlatform: 'google' | 'tripadvisor' = 'google';
    let publicReviewUrl: string | null = null;
    if (input.preferredPlatform === 'tripadvisor' && p.tripadvisor_url) {
      publicPlatform = 'tripadvisor';
      publicReviewUrl = p.tripadvisor_url;
    } else if (p.google_review_url) {
      publicPlatform = 'google';
      publicReviewUrl = p.google_review_url;
    } else if (p.tripadvisor_url) {
      publicPlatform = 'tripadvisor';
      publicReviewUrl = p.tripadvisor_url;
    }

    const routedTo: 'google' | 'tripadvisor' | 'private_recovery' = isPublicPositive
      ? publicPlatform
      : 'private_recovery';
    const redirectUrl: string | null = isPublicPositive ? publicReviewUrl : null;

    // Optional feedback thank-you perk applies equally across ALL ratings (1-5) — never conditioned on 4-5 stars
    let bonusAwarded = 0;
    const bonusCfg = p.review_bonus_points ?? 0;
    if (
      customer &&
      bonusCfg > 0 &&
      t - (customer.last_review_bonus_at ?? 0) > 30 * DAY_SEC
    ) {
      bonusAwarded = bonusCfg;
      if (p.kind === 'stamp') {
        let nextStamps = customer.stamps + 1;
        let nextRew = customer.rewards_available;
        if (nextStamps >= p.stamp_goal) {
          nextStamps -= p.stamp_goal;
          nextRew++;
        }
        await env.DB.prepare(
          'UPDATE customers SET stamps=?, rewards_available=?, last_review_bonus_at=? WHERE id=?'
        )
          .bind(nextStamps, nextRew, t, customer.id)
          .run();
      } else {
        let nextPts = customer.points + bonusCfg;
        const nextLife = customer.lifetime_points + bonusCfg;
        let nextRew = customer.rewards_available;
        let convertedPts = 0;
        if (p.kind === 'points') {
          while (nextPts >= p.point_goal) {
            nextPts -= p.point_goal;
            nextRew++;
            convertedPts += p.point_goal;
          }
        }
        await env.DB.prepare(
          'UPDATE customers SET points=?, lifetime_points=?, rewards_available=?, last_review_bonus_at=? WHERE id=?'
        )
          .bind(nextPts, nextLife, nextRew, t, customer.id)
          .run();
        await recordEarnedPointsBatch(env, p, customer.id, bonusCfg, 'REVIEW_BONUS', t);
        if (convertedPts > 0) {
          await consumePointsFifo(env, p, customer, convertedPts, 0, t);
        }
      }
      await notifyAppleWalletPassUpdated(env, customer.id, t);
    }

    await env.DB.prepare(
      `INSERT INTO reviews(program_id,customer_id,customer_code,guest_name,guest_contact,rating,routed_to,comment,bonus_awarded,resolved,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        p.id,
        customer?.id ?? null,
        customer?.code ?? '',
        input.guestName,
        input.guestContact,
        input.rating,
        routedTo,
        input.comment,
        bonusAwarded,
        isPublicPositive ? 1 : 0,
        t
      )
      .run();

    return jsonResp({
      ok: true,
      mode: isPublicPositive ? 'public_review' : 'private_recovery',
      routedTo,
      redirectUrl,
      publicReviewUrl,
      publicPlatform,
      bonusAwarded,
      message: isPublicPositive
        ? 'Thank you for your feedback!'
        : 'Your private note was sent directly to the manager — and you can also post a public review anytime below.',
    });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/rotate-key$/);
  if (match && method === 'POST') {
    await throttle(env, `rotkey:${clientIp(req)}`, 10, 900);
    const c = await env.DB.prepare('SELECT * FROM customers WHERE token=?')
      .bind(match[1])
      .first<CustomerRow>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?')
      .bind(c.program_id)
      .first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const nextVer = Math.max(1, c.qr_secret_version ?? 1) + 1;
    const nextNonce = c.rewards_available > 0 ? randomCode(14) : '';
    await env.DB.prepare('UPDATE customers SET qr_secret_version=?, reward_nonce=? WHERE id=?')
      .bind(nextVer, nextNonce, c.id)
      .run();
    const fresh = await env.DB.prepare('SELECT * FROM customers WHERE id=?').bind(c.id).first<CustomerRow>();
    return jsonResp({
      ok: true,
      qrSecretVersion: nextVer,
      customer: fresh ? await serializeCustomerWithSingleUseReward(env, p, fresh, { includePrivatePassSeed: true }) : null,
    });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/alerts-pref$/);
  if (match && method === 'POST') {
    await throttle(env, `alertpref:${clientIp(req)}`, 15, 900);
    const c = await env.DB.prepare('SELECT id, phone_norm FROM customers WHERE token=?')
      .bind(match[1])
      .first<{ id: number; phone_norm?: string }>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const input = parseZod(KadiCustomerAlertsPrefSchema, await readBoundedJson(req));
    const flag = input.muteAlerts ? 1 : 0;
    await env.DB.prepare('UPDATE customers SET marketing_opt_out=? WHERE id=?').bind(flag, c.id).run();
    if (c.phone_norm && c.phone_norm.length === 9) {
      await env.DB.prepare('UPDATE customers SET marketing_opt_out=? WHERE phone_norm=?')
        .bind(flag, c.phone_norm)
        .run();
    }
    return jsonResp({ ok: true, marketingOptOut: input.muteAlerts });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/delete$/);
  if (match && method === 'POST') {
    const c = await env.DB.prepare('SELECT id FROM customers WHERE token=?')
      .bind(match[1])
      .first<{ id: number }>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    await env.DB.prepare('DELETE FROM apple_wallet_registrations WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare('DELETE FROM expiry_notification_logs WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare('DELETE FROM loyalty_breakage_logs WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare(
      'DELETE FROM point_batch_consumptions WHERE batch_id IN (SELECT id FROM loyalty_point_batches WHERE customer_id=?)'
    )
      .bind(c.id)
      .run();
    await env.DB.prepare('DELETE FROM loyalty_point_batches WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare('DELETE FROM used_reward_nonces WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare('DELETE FROM payment_checkouts WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare('DELETE FROM transactions WHERE customer_id=?').bind(c.id).run();
    await env.DB.prepare('DELETE FROM customers WHERE id=?').bind(c.id).run();
    return jsonResp({ ok: true });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/wallet$/);
  if (match && method === 'GET') {
    const c = await env.DB.prepare('SELECT * FROM customers WHERE token=?')
      .bind(match[1])
      .first<CustomerRow>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?')
      .bind(c.program_id)
      .first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');

    const cardCustomer = await serializeCustomerWithSingleUseReward(env, p, c);
    const tierRaw = tierOf(p, c.lifetime_points);
    const qrVal = (cardCustomer.single_use_qr as string | null) || `KADI:${c.code}`;

    let googleWalletSaveUrl: string | null = null;
    if (env.GOOGLE_WALLET_ISSUER_EMAIL && env.GOOGLE_WALLET_PRIVATE_KEY_PEM && env.GOOGLE_WALLET_ISSUER_ID) {
      const signed = await signGoogleWalletVipPass(
        {
          tenantSlug: p.slug,
          businessName: p.name,
          guestId: c.code,
          guestName: c.name,
          vipTier: tierRaw === 'Gold' ? 'gold' : 'silver',
          loyaltyPoints: p.kind === 'stamp' ? c.stamps : c.points,
        },
        {
          client_email: env.GOOGLE_WALLET_ISSUER_EMAIL,
          private_key: env.GOOGLE_WALLET_PRIVATE_KEY_PEM,
          issuer_id: env.GOOGLE_WALLET_ISSUER_ID,
        }
      );
      googleWalletSaveUrl = signed.saveUrl;
    } else if (env.N8N_MESSAGING_WALLET_WEBHOOK_URL && env.PAYMENT_WEBHOOK_SECRET) {
      googleWalletSaveUrl = await signGoogleWalletSaveUrlViaN8nBridge({
        env,
        origin: url.origin,
        program: p,
        customer: c,
        tierLabel: tierRaw,
        qrValue: qrVal,
      });
    }

    const applePkpassSignedReady = isApplePkpassCertConfigured(env);
    return jsonResp({
      ok: true,
      googleWalletSaveUrl,
      applePkpassSignedReady,
      applePassDescriptorUrl: `/api/card/${c.token}/apple-pass`,
      pwaInstallSupported: true,
      qrValue: cardCustomer.single_use_qr,
      singleUseClaimCode: cardCustomer.single_use_claim_code,
    });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/apple-pass$/);
  if (match && method === 'GET') {
    const c = await env.DB.prepare('SELECT * FROM customers WHERE token=?')
      .bind(match[1])
      .first<CustomerRow>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?')
      .bind(c.program_id)
      .first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');

    const cardCustomer = await serializeCustomerWithSingleUseReward(env, p, c);
    const qrMessage = (cardCustomer.single_use_qr as string | null) || `KADI:${c.code}`;
    const bundle = await buildNativeApplePkpassBundle({
      env,
      origin: url.origin,
      program: p,
      customer: c,
      tierLabel: tierOf(p, c.lifetime_points),
      qrMessage,
    });

    if (bundle.signed && bundle.pkpassBytes && url.searchParams.get('format') !== 'json') {
      return new Response(bundle.pkpassBytes.slice(), {
        status: 200,
        headers: {
          'content-type': 'application/vnd.apple.pkpass',
          'content-disposition': `attachment; filename="${p.slug}-${c.code}.pkpass"`,
          'last-modified': new Date(((c.pass_updated_at || c.created_at) || nowSec()) * 1000).toUTCString(),
          'cache-control': 'no-store',
        },
      });
    }
    return jsonResp({
      ok: true,
      signed: bundle.signed,
      serialNumber: bundle.serialNumber,
      passTypeIdentifier: bundle.passTypeIdentifier,
      passSpec: bundle.passJson,
    });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/push-subscribe$/);
  if (match && method === 'POST') {
    const c = await env.DB.prepare('SELECT id, program_id FROM customers WHERE token=?')
      .bind(match[1])
      .first<{ id: number; program_id: number }>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const sub = parseZod(KadiPushSubscribeSchema, await readBoundedJson(req));
    await env.DB.prepare(
      `INSERT INTO push_subscriptions(program_id,customer_id,endpoint,p256dh,auth,active,created_at)
       VALUES(?,?,?,?,?,1,?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, active=1`
    )
      .bind(c.program_id, c.id, sub.endpoint, sub.p256dh, sub.auth, nowSec())
      .run();
    return jsonResp({ ok: true });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/geofence-check$/);
  if (match && method === 'POST') {
    const c = await env.DB.prepare('SELECT id, program_id, name FROM customers WHERE token=?')
      .bind(match[1])
      .first<{ id: number; program_id: number; name: string }>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?')
      .bind(c.program_id)
      .first<ProgramRow>();
    if (!p || p.latitude === null || p.latitude === undefined || p.longitude === null || p.longitude === undefined) {
      return jsonResp({ insideGeofence: false, configured: false });
    }
    const coords = parseZod(KadiGeofenceCheckSchema, await readBoundedJson(req));
    const distanceMeters = computeHaversineMeters(coords.latitude, coords.longitude, p.latitude, p.longitude);
    const radius = p.geofence_radius_m ?? 150;
    const inside = distanceMeters <= radius;
    return jsonResp({
      configured: true,
      insideGeofence: inside,
      distanceMeters,
      radiusMeters: radius,
      welcomeMessage: inside ? (p.geofence_message || `Welcome back to ${p.name}!`) : null,
    });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/table-checkin$/);
  if (match && method === 'POST') {
    const c = await env.DB.prepare('SELECT id FROM customers WHERE token=?')
      .bind(match[1])
      .first<{ id: number }>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const input = parseZod(KadiTableCheckinSchema, await readBoundedJson(req));
    await env.DB.prepare('UPDATE customers SET active_table=? WHERE id=?')
      .bind(input.tableLabel, c.id)
      .run();
    return jsonResp({ ok: true, activeTable: input.tableLabel });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/checkout$/);
  if (match && method === 'POST') {
    await throttle(env, `checkout:${clientIp(req)}`, 15, 3600);
    const c = await env.DB.prepare('SELECT * FROM customers WHERE token=?')
      .bind(match[1])
      .first<CustomerRow>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?')
      .bind(c.program_id)
      .first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');

    const input = parseZod(KadiInitiateCheckoutSchema, await readBoundedJson(req));
    let expectedAmount = 0;
    let creditValue = 0;

    if (input.purchaseKind === 'bill_auto_stamp') {
      if (!(p.auto_stamp_enabled ?? 1)) {
        throw new KadiHttpError(400, 'Automatic bill stamping is disabled for this venue');
      }
      const minRequired =
        p.kind === 'stamp'
          ? Math.max(1, p.stamp_min_spend)
          : Math.max(1, p.spend_per_point);
      const rawBill = input.billAmount ?? 0;
      if (rawBill < minRequired) {
        throw new KadiHttpError(
          400,
          `Minimum bill amount to earn a stamp/point is ${p.currency}${minRequired}`
        );
      }
      expectedAmount = rawBill;
      creditValue = p.kind === 'stamp' ? 1 : Math.max(1, Math.floor(rawBill / p.spend_per_point));
    } else if (input.purchaseKind === 'prepaid_topup') {
      expectedAmount = p.prepaid_topup_price ?? 2500;
      const bonus = Math.round((expectedAmount * (p.prepaid_bonus_pct ?? 0)) / 100);
      creditValue = expectedAmount + bonus;
    } else if (input.purchaseKind === 'membership') {
      expectedAmount = p.membership_price ?? 3000;
      creditValue = p.membership_days ?? 30;
    } else {
      expectedAmount = p.pass_price ?? 4500;
      creditValue = p.pass_visits ?? 10;
    }

    const kesCurrency = 'KSh ';
    const tableLabel = input.tableLabel || c.active_table || '';
    const checkoutId = `chk_${randomCode(10).toLowerCase()}`;
    await env.DB.prepare(
      `INSERT INTO payment_checkouts(id,program_id,customer_id,purchase_kind,rail,currency,expected_amount,credit_value,table_label,status,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,'pending',?)`
    )
      .bind(
        checkoutId,
        p.id,
        c.id,
        input.purchaseKind,
        input.rail,
        kesCurrency,
        expectedAmount,
        creditValue,
        tableLabel,
        nowSec()
      )
      .run();

    const basePayUrl =
      input.rail === 'stripe_card'
        ? (p.stripe_checkout_url || p.paypal_checkout_url || null)
        : input.rail === 'pesapal_card'
          ? (p.paypal_checkout_url || p.stripe_checkout_url || null)
          : null;

    const redirectUrl = basePayUrl
      ? `${basePayUrl}${basePayUrl.includes('?') ? '&' : '?'}client_reference_id=${encodeURIComponent(c.code)}&kadi_checkout=${encodeURIComponent(checkoutId)}`
      : null;

    return jsonResp({
      ok: true,
      checkoutId,
      status: 'pending',
      purchaseKind: input.purchaseKind,
      rail: input.rail,
      currency: kesCurrency,
      expectedAmount,
      creditValue,
      tableLabel,
      redirectUrl,
      mpesaTill: p.mpesa_till ?? '',
      payFirstNotice:
        input.purchaseKind === 'bill_auto_stamp'
          ? 'Pay-First Auto-Stamp active: your stamp ticks automatically on this card the moment payment settlement is confirmed.'
          : 'Pay-First security active: your card balance or pass activates automatically once payment settlement is verified.',
    });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})$/);
  if (match && method === 'GET') {
    const c = await env.DB.prepare('SELECT * FROM customers WHERE token=?')
      .bind(match[1])
      .first<CustomerRow>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?')
      .bind(c.program_id)
      .first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const pendingCheckouts = await env.DB.prepare(
      "SELECT id, purchase_kind, rail, currency, expected_amount, credit_value, status FROM payment_checkouts WHERE customer_id=? AND status='pending' ORDER BY created_at DESC LIMIT 3"
    )
      .bind(c.id)
      .all();

    const cardCustomer = await serializeCustomerWithSingleUseReward(env, p, c, {
      includePrivatePassSeed: true,
    });
    return jsonResp({
      program: serializePublicProgram(await ensureProgramJoinCode(env, p)),
      customer: cardCustomer,
      tier: tierOf(p, c.lifetime_points),
      pendingCheckouts: pendingCheckouts.results,
      vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
    });
  }

  // ---------------- Staff PIN Scanner & Till Terminal (Named Cashier Attribution) ----------------
  if (path === '/api/staff/login' && method === 'POST') {
    const b = await readBoundedJson(req);
    const slug = String(b.slug ?? '').trim();
    const pin = String(b.pin ?? '').trim();
    if (!slug) throw new KadiHttpError(400, 'Missing programme slug');
    const key = `staff:${clientIp(req)}:${slug}`;
    await throttle(env, key, 8, 900);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(slug)
      .first<ProgramRow>();
    if (!p) {
      await pbkdf2Hex(pin, newSalt(), iter);
      throw new KadiHttpError(401, 'Wrong PIN');
    }
    const auth = await authenticateVenueStaffPin({
      db: env.DB,
      programId: p.id,
      masterPinHash: p.staff_pin_hash,
      masterPinSalt: p.staff_pin_salt,
      submittedPin: pin,
      pbkdf2Fn: (candidate, salt) => pbkdf2Hex(candidate, salt, iter),
      nowUnixSec: nowSec(),
    });
    if (!auth.matched) {
      throw new KadiHttpError(401, 'Wrong PIN');
    }
    await clearThrottle(env, key);
    const token = await createSession(env, 'staff', p.id, 1, {
      staffMemberId: auth.staffMemberId,
      staffName: auth.staffName,
    });
    return jsonResp(
      {
        ok: true,
        program: serializePublicProgram(p),
        staff: {
          id: auth.staffMemberId,
          name: auth.staffName,
          role: auth.staffRole,
        },
      },
      200,
      {
        'set-cookie': makeCookie('kadi_s', token, DAY_SEC),
      }
    );
  }

  if (path === '/api/staff/logout' && method === 'POST') {
    const t = getCookie(req, 'kadi_s');
    if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256Hex(t)).run();
    return jsonResp({ ok: true }, 200, { 'set-cookie': makeCookie('kadi_s', '', 0) });
  }

  if (path === '/api/staff/me' && method === 'GET') {
    const stf = await requireStaffContext(env, req);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(stf.programId).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    return jsonResp({
      program: serializePublicProgram(p),
      staff: {
        id: stf.staffMemberId,
        name: stf.staffName,
      },
    });
  }

  if (path === '/api/staff/redemptions' && method === 'GET') {
    const stf = await requireStaffContext(env, req);
    const pid = stf.programId;
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(pid).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.type, t.amount, t.created_at, t.undone, COALESCE(t.staff_name, '') AS staff_name,
              c.name, c.code, c.rewards_available, c.rewards_redeemed
       FROM transactions t
       JOIN customers c ON c.id = t.customer_id
       WHERE t.program_id = ? AND t.type IN ('redeem', 'redeem_points')
       ORDER BY t.id DESC LIMIT 15`
    )
      .bind(pid)
      .all();
    return jsonResp({ ok: true, rewardTitle: p.reward, redemptions: results });
  }

  // Staff PWA One-Scan ("Scans Once") Single-Use Reward Redemption (Blocks Generic Cameras & Screenshot Replay)
  if (path === '/api/staff/redeem-once' && method === 'POST') {
    const stf = await requireStaffContext(env, req);
    const pid = stf.programId;
    await throttle(env, `redeem_once:${clientIp(req)}:${pid}`, 30, 300);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(pid).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const input = parseZod(KadiStaffRedeemOnceSchema, await readBoundedJson(req));
    const t = nowSec();

    if (input.clientId) {
      const dup = await env.DB.prepare('SELECT id, customer_id FROM transactions WHERE program_id=? AND client_id=?')
        .bind(pid, input.clientId)
        .first<{ id: number; customer_id: number }>();
      if (dup) {
        const existingCust = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
          .bind(dup.customer_id)
          .first<CustomerRow>();
        return jsonResp({
          ok: true,
          duplicate: true,
          singleScanVerified: true,
          rewardTitle: p.reward,
          message: 'Reward already recorded from offline sync',
          customer: existingCust ? serializePublicCustomer(existingCust) : null,
        });
      }
    }

    const raw = input.tokenOrCode.trim();
    const parsedTotp = parseSubmittedTotpPayload(raw);
    let matchedCustomer: CustomerRow | null = null;
    let verifiedNonce = '';
    let verifiedClaim6 = '';
    let usedTotpStep: number | null = null;

    if (
      parsedTotp.kind === 'kadi1_qr' ||
      parsedTotp.kind === 'code_and_totp' ||
      parsedTotp.kind === 'totp_only'
    ) {
      if (parsedTotp.kind === 'totp_only') {
        const { results: eligible } = await env.DB.prepare(
          'SELECT * FROM customers WHERE program_id=? ORDER BY rewards_available DESC, last_redeemed_step DESC'
        )
          .bind(pid)
          .all<CustomerRow>();
        let replayHit = false;
        let noRewardHit = false;
        for (const cand of eligible) {
          const chk = await verifyRedemptionTotp({
            masterSecret: getMasterTotpSecret(env, p),
            programId: p.id,
            customerId: cand.id,
            customerCode: cand.code,
            secretVersion: Math.max(1, cand.qr_secret_version ?? 1),
            submittedTotp: parsedTotp.totp8,
            lastRedeemedStep: cand.last_redeemed_step ?? 0,
            nowUnixSec: t,
          });
          if (chk.reason === 'REPLAY_BLOCKED') {
            replayHit = true;
            continue;
          }
          if (chk.valid && chk.matchedStep !== undefined) {
            if (cand.rewards_available < 1) {
              noRewardHit = true;
              continue;
            }
            matchedCustomer = cand;
            usedTotpStep = await verifyAndLockCustomerTotp(env, p, cand, parsedTotp.totp8, t);
            break;
          }
        }
        if (!matchedCustomer) {
          if (replayHit) {
            throw new KadiHttpError(
              409,
              '⛔ ALREADY SCANNED & REDEEMED (QR_REPLAY_DETECTED) — This 2-minute rotating pass code was already used once.'
            );
          }
          if (noRewardHit) {
            throw new KadiHttpError(409, 'No unlocked reward available on this card');
          }
          throw new KadiHttpError(
            401,
            '⛔ EXPIRED_SCREENSHOT_OR_INVALID — Screenshot or expired 2-minute pass code rejected.'
          );
        }
      } else {
        const cust = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? AND code=?')
          .bind(pid, parsedTotp.memberCode)
          .first<CustomerRow>();
        if (!cust) {
          throw new KadiHttpError(404, 'Pass token belongs to another venue or unknown card');
        }
        if (cust.rewards_available < 1) {
          throw new KadiHttpError(409, 'No unlocked reward available on this card');
        }
        usedTotpStep = await verifyAndLockCustomerTotp(env, p, cust, parsedTotp.totp8, t);
        matchedCustomer = cust;
      }
      verifiedNonce = `TOTP120_STEP_${usedTotpStep}`;
      verifiedClaim6 = `T${String(usedTotpStep).slice(-5)}`;
    } else if (/^KADI-RWD1:/i.test(raw)) {
      const parts = raw.split(':');
      if (parts.length !== 4) {
        throw new KadiHttpError(400, 'Malformed Staff-Only reward token');
      }
      const codePart = (parts[1] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const givenNonce = (parts[2] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const givenSig = (parts[3] ?? '').toUpperCase().replace(/[^A-F0-9]/g, '');
      if (codePart.length !== 8 || givenNonce.length < 10 || givenSig.length !== 16) {
        throw new KadiHttpError(400, 'Invalid Staff-Only reward token format');
      }

      const cust = await env.DB.prepare('SELECT * FROM customers WHERE program_id=? AND code=?')
        .bind(pid, codePart)
        .first<CustomerRow>();
      if (!cust) {
        throw new KadiHttpError(404, 'Reward token belongs to another venue or unknown card');
      }

      // 1. Check cryptographically first so forged random strings return 401
      const expectedForGiven = await deriveSingleUseRewardSecrets(p, cust, givenNonce);
      if (!safeEqual(givenSig.toLowerCase(), expectedForGiven.sig16.toLowerCase())) {
        throw new KadiHttpError(401, 'Forged or invalid reward token signature');
      }

      // 2. Check immutable burned-nonce ledger ("Scans Once" anti-replay guard)
      const givenNonceHash = await sha256Hex(`${pid}:${cust.id}:${givenNonce}`);
      const alreadyUsed = await env.DB.prepare(
        'SELECT redeemed_at FROM used_reward_nonces WHERE nonce_hash=?'
      )
        .bind(givenNonceHash)
        .first<{ redeemed_at: number }>();
      if (alreadyUsed) {
        throw new KadiHttpError(
          409,
          '⛔ ALREADY SCANNED & REDEEMED — This single-use reward QR was already used once and cannot be scanned again.'
        );
      }

      if (cust.rewards_available < 1) {
        throw new KadiHttpError(409, 'No unlocked reward available on this card');
      }

      // Ensure active nonce matches
      let activeNonce = (cust.reward_nonce ?? '').trim();
      if (activeNonce.length < 10) {
        throw new KadiHttpError(409, '⛔ EXPIRED REWARD QR — Ask guest to refresh their live card');
      }
      if (!safeEqual(givenNonce, activeNonce)) {
        throw new KadiHttpError(
          409,
          '⛔ EXPIRED OR ALREADY USED QR — This single-use reward token has already rotated.'
        );
      }

      matchedCustomer = cust;
      verifiedNonce = activeNonce;
      verifiedClaim6 = expectedForGiven.claim6;
    } else {
      // Zero-Camera 6-Character Single-Use Claim Code
      const cleanClaim = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (cleanClaim.length !== 6) {
        throw new KadiHttpError(
          400,
          'Static QR codes cannot redeem rewards — scan the live Staff-Only Single-Use Reward QR or enter the 6-character One-Time Claim Code'
        );
      }

      const claimHash = await sha256Hex(`${pid}:claim:${cleanClaim}`);
      const alreadyClaimed = await env.DB.prepare(
        'SELECT redeemed_at FROM used_reward_nonces WHERE program_id=? AND claim_code_hash=?'
      )
        .bind(pid, claimHash)
        .first<{ redeemed_at: number }>();
      if (alreadyClaimed) {
        throw new KadiHttpError(
          409,
          '⛔ ALREADY REDEEMED — This 6-character single-use reward code was already used once and is permanently expired.'
        );
      }

      const { results: eligible } = await env.DB.prepare(
        'SELECT * FROM customers WHERE program_id=? AND rewards_available > 0'
      )
        .bind(pid)
        .all<CustomerRow>();

      for (const cand of eligible) {
        let candNonce = (cand.reward_nonce ?? '').trim();
        if (candNonce.length < 10) {
          candNonce = randomCode(14);
          await env.DB.prepare('UPDATE customers SET reward_nonce=? WHERE id=?')
            .bind(candNonce, cand.id)
            .run();
        }
        const derived = await deriveSingleUseRewardSecrets(p, cand, candNonce);
        if (safeEqual(cleanClaim, derived.claim6)) {
          matchedCustomer = { ...cand, reward_nonce: candNonce };
          verifiedNonce = candNonce;
          verifiedClaim6 = derived.claim6;
          break;
        }
      }

      if (!matchedCustomer) {
        throw new KadiHttpError(404, 'Invalid or expired 6-character single-use reward code');
      }
    }

    const c = matchedCustomer;
    const nonceHash = await sha256Hex(`${pid}:${c.id}:${verifiedNonce}`);
    const claimHash = await sha256Hex(`${pid}:claim:${verifiedClaim6}`);

    try {
      await env.DB.prepare(
        'INSERT INTO used_reward_nonces(program_id,customer_id,nonce_hash,claim_code_hash,redeemed_at) VALUES(?,?,?,?,?)'
      )
        .bind(pid, c.id, nonceHash, claimHash, t)
        .run();
    } catch (err) {
      if (String(err).includes('UNIQUE')) {
        throw new KadiHttpError(
          409,
          '⛔ ALREADY SCANNED & REDEEMED — Single-use reward token was already used.'
        );
      }
      throw err;
    }

    const snap = [
      c.stamps,
      c.points,
      c.lifetime_points,
      c.rewards_available,
      c.rewards_redeemed,
      c.visits,
      c.last_visit,
      c.prepaid_balance ?? 0,
      c.pass_remaining ?? 0,
      c.membership_until ?? 0,
    ] as const;

    const remainingAfter = c.rewards_available - 1;
    const rotatedNonce = remainingAfter > 0 ? randomCode(14) : '';

    await env.DB.prepare(
      `UPDATE customers
       SET rewards_available = rewards_available - 1,
           rewards_redeemed = rewards_redeemed + 1,
           reward_nonce = ?,
           visits = CASE WHEN ? = 'coupon' THEN visits + 1 ELSE visits END,
           last_visit = CASE WHEN ? = 'coupon' THEN ? ELSE last_visit END
       WHERE id = ?`
    )
      .bind(rotatedNonce, p.kind, p.kind, t, c.id)
      .run();

    await env.DB.prepare(
      `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id,staff_member_id,staff_name)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(pid, c.id, 'redeem', 1, ...snap, t, input.clientId ?? null, stf.staffMemberId, stf.staffName)
      .run();

    const fresh = await env.DB.prepare('SELECT * FROM customers WHERE id=?').bind(c.id).first<CustomerRow>();
    if (!fresh) throw new KadiHttpError(404, 'Customer missing');
    await notifyAppleWalletPassUpdated(env, c.id, t);

    return jsonResp({
      ok: true,
      singleScanVerified: true,
      burnedOnce: true,
      rewardTitle: p.reward,
      redeemedAt: t,
      redeemedByStaff: stf.staffName,
      message: `✓ Single-Use Reward Redeemed by ${stf.staffName} for ${fresh.name}: ${p.reward}`,
      customer: serializePublicCustomer(fresh),
      tier: tierOf(p, fresh.lifetime_points),
    });
  }

  if (path === '/api/staff/lookup' && method === 'GET') {
    const stf = await requireStaffContext(env, req);
    const pid = stf.programId;
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(pid).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const c = await findCustomerForProgram(env, pid, url.searchParams.get('code'));
    const pendingCheckouts = await env.DB.prepare(
      "SELECT id, purchase_kind, rail, currency, expected_amount, credit_value FROM payment_checkouts WHERE customer_id=? AND status='pending' ORDER BY created_at DESC LIMIT 3"
    )
      .bind(c.id)
      .all();
    return jsonResp({
      program: serializePublicProgram(await ensureProgramJoinCode(env, p)),
      customer: serializePublicCustomer(c, {
        singleUseQr: null,
        singleUseClaimCode: null,
        totpDisplayCode: null,
        totpSeedHex: null,
        hasRedeemableValue: customerHasRedeemableValue(p, c),
      }),
      tier: tierOf(p, c.lifetime_points),
      pendingCheckouts: pendingCheckouts.results,
    });
  }

  if (path === '/api/staff/act' && method === 'POST') {
    const stf = await requireStaffContext(env, req);
    const pid = stf.programId;
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(pid).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const input = parseZod(KadiStaffActSchema, await readBoundedJson(req));
    const c = await findCustomerForProgram(env, pid, input.code);
    const t = nowSec();

    if (input.action === 'settle_checkout') {
      if (!input.checkoutId || !input.providerRef || !input.paidAmount) {
        throw new KadiHttpError(400, 'checkoutId, providerRef, and paidAmount are required to settle checkout');
      }
      const settled = await settleVerifiedCheckout(env, {
        checkoutId: input.checkoutId,
        providerRef: input.providerRef,
        paidAmount: input.paidAmount,
        restrictProgramId: pid,
      });
      const fresh = await env.DB.prepare('SELECT * FROM customers WHERE id=?').bind(c.id).first<CustomerRow>();
      return jsonResp({
        ok: true,
        message: 'Verified payment settled & card credited',
        customer: fresh ? serializePublicCustomer(fresh) : settled.customer,
        tier: fresh ? tierOf(p, fresh.lifetime_points) : tierOf(p, c.lifetime_points),
      });
    }

    if (input.clientId) {
      const dup = await env.DB.prepare('SELECT id FROM transactions WHERE program_id=? AND client_id=?')
        .bind(pid, input.clientId)
        .first<{ id: number }>();
      if (dup) {
        return jsonResp({
          ok: true,
          duplicate: true,
          message: 'Already recorded',
          customer: serializePublicCustomer(c),
          tier: tierOf(p, c.lifetime_points),
        });
      }
    }

    const snap = [
      c.stamps,
      c.points,
      c.lifetime_points,
      c.rewards_available,
      c.rewards_redeemed,
      c.visits,
      c.last_visit,
      c.prepaid_balance ?? 0,
      c.pass_remaining ?? 0,
      c.membership_until ?? 0,
    ] as const;

    let msg = '';

    if (input.action === 'stamp' || input.action === 'bill') {
      const last = await env.DB.prepare(
        "SELECT created_at FROM transactions WHERE customer_id=? AND type IN ('stamp','bill') AND undone=0 ORDER BY id DESC LIMIT 1"
      )
        .bind(c.id)
        .first<{ created_at: number }>();
      if (last && t - last.created_at < 20 && !input.force) {
        throw new KadiHttpError(409, 'Just updated a moment ago. Tap again to confirm.');
      }
      const amt = input.action === 'stamp' ? (input.amount ?? 1) : (input.amount ?? 0);
      if (amt < 1) throw new KadiHttpError(400, 'Enter a valid amount');
      if (input.action === 'stamp') {
        const vel = await checkMemberStampVelocity(env.DB, {
          merchantId: p.merchant_id,
          programId: pid,
          customerId: c.id,
          addedStamps: amt,
          actorLabel: stf.staffName || 'Venue Staff',
        });
        if (!vel.allowed) {
          throw new KadiHttpError(429, vel.reason || 'Daily member stamp security limit reached.');
        }
      } else if (input.action === 'bill') {
        const govPolicy = await getMerchantGovernancePolicy(env.DB, p.merchant_id);
        if (amt >= govPolicy.humanApprovalAboveKes) {
          await appendGovernanceAuditLog(env.DB, {
            merchantId: p.merchant_id,
            programId: pid,
            actorType: 'staff',
            actorLabel: stf.staffName || 'Venue Staff',
            eventType: 'governance.high_value_bill_flagged',
            severity: 'warn',
            summary: `High-value manual bill logged (${p.currency} ${amt} ≥ review threshold ${govPolicy.humanApprovalAboveKes})`,
            metadata: { customerId: c.id, amount: amt, threshold: govPolicy.humanApprovalAboveKes },
          }).catch(() => {});
        }
      }
      const n = applyEarnRule(p, c, input.action, amt);
      await env.DB.prepare(
        'UPDATE customers SET stamps=?,points=?,lifetime_points=?,rewards_available=?,visits=visits+1,last_visit=? WHERE id=?'
      )
        .bind(n.stamps, n.points, n.life, n.rew, t, c.id)
        .run();
      const txIns = await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id,staff_member_id,staff_name)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, input.action, amt, ...snap, t, input.clientId ?? null, stf.staffMemberId, stf.staffName)
        .run();
      if (n.earned > 0 && (p.kind === 'points' || p.kind === 'tier')) {
        await recordEarnedPointsBatch(env, p, c.id, n.earned, `TILL_${txIns.meta.last_row_id}`, t);
        if (p.kind === 'points' && n.rew > c.rewards_available) {
          await consumePointsFifo(env, p, c, (n.rew - c.rewards_available) * p.point_goal, txIns.meta.last_row_id, t);
        }
      }
      msg = p.kind === 'stamp' ? `+${n.earned} stamp${n.earned > 1 ? 's' : ''}` : `+${n.earned} points`;
      if (n.rew > c.rewards_available) msg += ' – reward unlocked!';
    } else if (input.action === 'prepaid_spend') {
      if (!input.totpCode) {
        throw new KadiHttpError(
          401,
          'Enter the live 8-digit 2-minute rotating pass code from the customer card to deduct prepaid balance'
        );
      }
      const spend = input.amount ?? 0;
      const curBal = c.prepaid_balance ?? 0;
      if (spend < 1) throw new KadiHttpError(400, 'Enter spend amount');
      if (spend > curBal) {
        throw new KadiHttpError(400, `Insufficient prepaid balance (${p.currency}${curBal} available)`);
      }
      await verifyAndLockCustomerTotp(env, p, c, input.totpCode, t);
      await env.DB.prepare(
        'UPDATE customers SET prepaid_balance=?, visits=visits+1, last_visit=? WHERE id=?'
      )
        .bind(curBal - spend, t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id,staff_member_id,staff_name)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'prepaid_spend', spend, ...snap, t, input.clientId ?? null, stf.staffMemberId, stf.staffName)
        .run();
      msg = `Deducted ${p.currency}${spend} (${p.currency}${curBal - spend} remaining)`;
    } else if (input.action === 'punch_pass') {
      if (!input.totpCode) {
        throw new KadiHttpError(
          401,
          'Enter the live 8-digit 2-minute rotating pass code from the customer card to punch a visit'
        );
      }
      const rem = c.pass_remaining ?? 0;
      if (rem < 1) throw new KadiHttpError(400, 'No remaining visits on pass — top up required');
      await verifyAndLockCustomerTotp(env, p, c, input.totpCode, t);
      await env.DB.prepare(
        'UPDATE customers SET pass_remaining=?, visits=visits+1, last_visit=? WHERE id=?'
      )
        .bind(rem - 1, t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id,staff_member_id,staff_name)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'punch_pass', 1, ...snap, t, input.clientId ?? null, stf.staffMemberId, stf.staffName)
        .run();
      msg = `Visit punched (${rem - 1} visits left)`;
    } else if (input.action === 'verify_membership') {
      if ((c.membership_until ?? 0) <= t) {
        throw new KadiHttpError(400, 'VIP membership is expired or unpaid');
      }
      await env.DB.prepare('UPDATE customers SET visits=visits+1, last_visit=? WHERE id=?')
        .bind(t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id,staff_member_id,staff_name)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'verify_membership', 1, ...snap, t, input.clientId ?? null, stf.staffMemberId, stf.staffName)
        .run();
      msg = `Active VIP member checked in (${p.reward})`;
    } else if (input.action === 'redeem') {
      if (!input.totpCode) {
        throw new KadiHttpError(
          401,
          'Enter the live 8-digit 2-minute rotating pass code from the customer card to redeem reward'
        );
      }
      if (c.rewards_available < 1) throw new KadiHttpError(400, 'No reward available to redeem');
      await verifyAndLockCustomerTotp(env, p, c, input.totpCode, t);
      const nextNonce = c.rewards_available - 1 > 0 ? randomCode(14) : '';
      await env.DB.prepare(
        'UPDATE customers SET rewards_available=rewards_available-1, rewards_redeemed=rewards_redeemed+1, reward_nonce=?, visits=CASE WHEN ?=\'coupon\' THEN visits+1 ELSE visits END, last_visit=CASE WHEN ?=\'coupon\' THEN ? ELSE last_visit END WHERE id=?'
      )
        .bind(nextNonce, p.kind, p.kind, t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id,staff_member_id,staff_name)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'redeem', 1, ...snap, t, input.clientId ?? null, stf.staffMemberId, stf.staffName)
        .run();
      msg = p.kind === 'coupon' ? 'Coupon redeemed!' : 'Reward redeemed!';
    } else if (input.action === 'redeem_points') {
      if (!input.totpCode) {
        throw new KadiHttpError(
          401,
          'Enter the live 8-digit 2-minute rotating pass code from the customer card to burn points'
        );
      }
      const ptsToBurn = input.amount ?? 0;
      if (ptsToBurn < 1) throw new KadiHttpError(400, 'Enter the number of points to redeem');
      await verifyAndLockCustomerTotp(env, p, c, input.totpCode, t);
      try {
        const burned = await executeFifoPointsBurn({
          env,
          programId: pid,
          pointTtlDays: p.point_ttl_days ?? 365,
          kshPerPoint: p.ksh_per_point ?? 1,
          customerId: c.id,
          pointsToBurn: ptsToBurn,
          clientId: input.clientId ?? null,
          staffMemberId: stf.staffMemberId,
          staffName: stf.staffName,
          nowUnixSec: t,
        });
        msg = `Redeemed ${burned.pointsBurned} pts (KSh ${burned.kshValueRedeemed} · ${burned.remainingPoints} pts left)`;
      } catch (err) {
        const status = (err as { status?: number })?.status ?? 400;
        throw new KadiHttpError(status, err instanceof Error ? err.message : 'Points redemption failed');
      }
    } else if (input.action === 'undo') {
      const last = await env.DB.prepare(
        "SELECT * FROM transactions WHERE customer_id=? AND undone=0 AND type NOT IN ('undo','prepaid_topup','membership','multivisit_pass','breakage_expire') ORDER BY id DESC LIMIT 1"
      )
        .bind(c.id)
        .first<{
          id: number;
          created_at: number;
          prev_stamps: number;
          prev_points: number;
          prev_lifetime: number;
          prev_rewards: number;
          prev_redeemed: number;
          prev_visits: number;
          prev_last_visit: number | null;
          prev_prepaid: number | null;
          prev_pass: number | null;
          prev_membership_until: number | null;
          client_id?: string | null;
        }>();
      if (!last || t - last.created_at > 900) {
        throw new KadiHttpError(400, 'Nothing to undo (only actions from the last 15 minutes)');
      }
      await restoreFifoBatchesOnUndo(env, last.id, last.client_id);
      await env.DB.prepare(
        `UPDATE customers SET stamps=?,points=?,lifetime_points=?,rewards_available=?,rewards_redeemed=?,visits=?,last_visit=?,prepaid_balance=?,pass_remaining=?,membership_until=?
         WHERE id=?`
      )
        .bind(
          last.prev_stamps,
          last.prev_points,
          last.prev_lifetime,
          last.prev_rewards,
          last.prev_redeemed,
          last.prev_visits,
          last.prev_last_visit,
          last.prev_prepaid ?? 0,
          last.prev_pass ?? 0,
          last.prev_membership_until ?? 0,
          c.id
        )
        .run();
      await env.DB.prepare('UPDATE transactions SET undone=1 WHERE id=?').bind(last.id).run();
      msg = 'Last action undone';
    }

    const fresh = await env.DB.prepare('SELECT * FROM customers WHERE id=?').bind(c.id).first<CustomerRow>();
    if (!fresh) throw new KadiHttpError(404, 'Customer missing');
    await notifyAppleWalletPassUpdated(env, c.id, t);
    return jsonResp({
      ok: true,
      message: msg,
      actedByStaff: stf.staffName,
      customer: serializePublicCustomer(fresh),
      tier: tierOf(p, fresh.lifetime_points),
    });
  }

  throw new KadiHttpError(404, 'Not found');
}

export function isKadiHttpError(err: unknown): err is { status: number; message: string } {
  if (err instanceof KadiHttpError) return true;
  if (err instanceof Error && 'status' in err) {
    const st = Number((err as { status?: unknown }).status);
    return Number.isInteger(st) && st >= 400 && st <= 599 && st !== 500;
  }
  return false;
}
