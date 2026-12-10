import { signGoogleWalletVipPass } from '@7star/payments';
import { buildVapidAuthorizationHeader } from '@7star/ui';
import {
  computeHaversineMeters,
  KadiCustomerJoinSchema,
  KadiExternalAutoStampWebhookSchema,
  KadiGeofenceCheckSchema,
  KadiInitiateCheckoutSchema,
  KadiMerchantAuthSchema,
  KadiPasswordResetSchema,
  KadiProgramUpsertSchema,
  KadiPushSubscribeSchema,
  KadiResolveReviewSchema,
  KadiSendPushCampaignSchema,
  KadiStaffActSchema,
  KadiStaffRedeemOnceSchema,
  KadiTableCheckinSchema,
  KadiTapReviewSubmitSchema,
  KadiVerifyCheckoutWebhookSchema,
  normalizePhoneMatchKey,
  type KadiCardKind,
} from './contracts.ts';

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
  readonly PAYMENT_WEBHOOK_SECRET?: string | undefined;
  readonly GOOGLE_WALLET_ISSUER_EMAIL?: string | undefined;
  readonly GOOGLE_WALLET_PRIVATE_KEY_PEM?: string | undefined;
  readonly GOOGLE_WALLET_ISSUER_ID?: string | undefined;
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

interface ProgramRow {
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
  days: number
): Promise<string> {
  const token = randomToken(32);
  await env.DB.prepare('INSERT INTO sessions(token_hash,kind,ref_id,expires_at) VALUES(?,?,?,?)')
    .bind(await sha256Hex(token), kind, refId, nowSec() + days * DAY_SEC)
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

async function requireStaff(env: KadiWorkerEnv, req: Request): Promise<number> {
  const id = await getSession(env, req, 'staff', 'kadi_s');
  if (!id) throw new KadiHttpError(401, 'Staff PIN login required');
  return id;
}

async function ownedProgram(env: KadiWorkerEnv, merchantId: number, programId: number): Promise<ProgramRow> {
  const p = await env.DB.prepare('SELECT * FROM programs WHERE id=? AND merchant_id=?')
    .bind(programId, merchantId)
    .first<ProgramRow>();
  if (!p) throw new KadiHttpError(404, 'Programme not found');
  return p;
}

export function serializePublicProgram(p: ProgramRow) {
  return {
    slug: p.slug,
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
    review_bonus_points: p.review_bonus_points ?? 25,
    geofence_enabled: p.latitude !== null && p.latitude !== undefined && p.longitude !== null && p.longitude !== undefined,
    geofence_radius_m: p.geofence_radius_m ?? 150,
    geofence_message: p.geofence_message ?? '',
    stripe_enabled: Boolean(p.stripe_checkout_url),
    pesapal_enabled: Boolean(p.paypal_checkout_url),
    paypal_enabled: Boolean(p.paypal_checkout_url),
    mpesa_till: p.mpesa_till ?? '',
    auto_stamp_enabled: Boolean(p.auto_stamp_enabled ?? 1),
    auto_stamp_cooldown_min: p.auto_stamp_cooldown_min ?? 30,
    require_phone_on_join: Boolean(p.require_phone_on_join ?? 1),
  };
}

export function serializePublicCustomer(
  c: CustomerRow,
  rewardTokens?: { singleUseQr: string | null; singleUseClaimCode: string | null }
) {
  const activeMembership = (c.membership_until ?? 0) > nowSec();
  return {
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
  };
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
  c: CustomerRow
) {
  if (c.rewards_available < 1) {
    return serializePublicCustomer(c, { singleUseQr: null, singleUseClaimCode: null });
  }
  let nonce = (c.reward_nonce ?? '').trim();
  if (nonce.length < 10) {
    nonce = randomCode(14);
    await env.DB.prepare('UPDATE customers SET reward_nonce=? WHERE id=?').bind(nonce, c.id).run();
    c = { ...c, reward_nonce: nonce };
  }
  const derived = await deriveSingleUseRewardSecrets(p, c, nonce);
  return serializePublicCustomer(c, {
    singleUseQr: derived.qrPayload,
    singleUseClaimCode: `${derived.claim6.slice(0, 3)}-${derived.claim6.slice(3)}`,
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

    await env.DB.prepare(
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

    const updatedCust = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
      .bind(cust.id)
      .first<CustomerRow>();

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
        for (const c of bdays) {
          await env.DB.prepare(
            'UPDATE customers SET rewards_available=rewards_available+1, last_birthday_year=? WHERE id=?'
          )
            .bind(currentYear, c.id)
            .run();
        }
        await env.DB.prepare(
          'INSERT INTO push_campaigns(program_id,kind,title,body,target_segment,targeted_count,delivered_count,created_at) VALUES(?,?,?,?,?,?,?,?)'
        )
          .bind(
            p.id,
            'auto_birthday',
            `Happy Birthday from ${p.name}!`,
            p.birthday_message ?? 'Show your card this week for a birthday treat on us.',
            'birthday_today',
            bdays.length,
            bdays.length,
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
        for (const c of lapsed) {
          await env.DB.prepare('UPDATE customers SET last_winback_at=? WHERE id=?').bind(t, c.id).run();
        }
        await env.DB.prepare(
          'INSERT INTO push_campaigns(program_id,kind,title,body,target_segment,targeted_count,delivered_count,created_at) VALUES(?,?,?,?,?,?,?,?)'
        )
          .bind(
            p.id,
            'auto_winback',
            `We miss you at ${p.name}!`,
            p.winback_message ?? 'Pop in this week and keep earning toward your next reward.',
            `lapsed_${days}d`,
            lapsed.length,
            lapsed.length,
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

  return {
    members: await scalar('SELECT COUNT(*) n FROM customers WHERE program_id=?', p.id),
    new7: await scalar('SELECT COUNT(*) n FROM customers WHERE program_id=? AND created_at>=?', p.id, since7),
    visits7: await scalar(
      "SELECT COUNT(*) n FROM transactions WHERE program_id=? AND type IN ('stamp','bill','prepaid_spend','punch_pass','verify_membership') AND undone=0 AND created_at>=?",
      p.id,
      since7
    ),
    redeemed: await scalar(
      "SELECT COUNT(*) n FROM transactions WHERE program_id=? AND type='redeem' AND undone=0",
      p.id
    ),
    pending: await scalar('SELECT COALESCE(SUM(rewards_available),0) n FROM customers WHERE program_id=?', p.id),
    unresolvedRecovery,
    avgRating: avgRatingRow?.avg_r ?? null,
    totalReviews: Number(avgRatingRow?.total_r ?? 0),
    pushSubscribers,
    prepaidRevenue,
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
      service: '7Star Kadi Loyalty & Reputation OS (Kenya KES Edition v2.6)',
      version: '2.6.0',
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

  // ---------------- Merchant Auth ----------------
  if (path === '/api/auth/signup' && method === 'POST') {
    await throttle(env, `signup:${clientIp(req)}`, 10, 3600);
    const input = parseZod(KadiMerchantAuthSchema, await readBoundedJson(req));
    const salt = newSalt();
    const recoveryKey = newRecoveryKey();
    try {
      const r = await env.DB.prepare(
        'INSERT INTO merchants(email,pass_hash,pass_salt,created_at,recovery_hash) VALUES(?,?,?,?,?)'
      )
        .bind(
          input.email,
          await pbkdf2Hex(input.password, salt, iter),
          salt,
          nowSec(),
          await sha256Hex(normRecoveryKey(recoveryKey))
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
      throw new KadiHttpError(401, 'Wrong email or password');
    }
    await clearThrottle(env, key);
    const token = await createSession(env, 'merchant', m.id, 30);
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
    const m = await env.DB.prepare('SELECT email FROM merchants WHERE id=?')
      .bind(id)
      .first<{ email: string }>();
    return jsonResp({ email: m?.email ?? '' });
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
    return jsonResp({
      programs: results.map((p) => ({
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
    const salt = newSalt();
    const r = await env.DB.prepare(
      `INSERT INTO programs(
        merchant_id,slug,name,tagline,c1,c2,fg,kind,currency,stamp_goal,stamp_min_spend,spend_per_point,
        point_goal,silver_at,gold_at,reward,welcome_stamps,staff_pin_hash,staff_pin_salt,created_at,
        prepaid_topup_price,prepaid_bonus_pct,membership_price,membership_days,pass_visits,pass_price,
        google_review_url,tripadvisor_url,review_bonus_points,latitude,longitude,geofence_radius_m,geofence_message,
        auto_birthday_enabled,birthday_message,auto_winback_enabled,winback_days,winback_message,
        stripe_checkout_url,paypal_checkout_url,mpesa_till,
        auto_stamp_enabled,auto_stamp_cooldown_min,require_phone_on_join
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        mid,
        slug,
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
    return jsonResp({ id: r.meta.last_row_id, slug });
  }

  let match = path.match(/^\/api\/programs\/(\d+)$/);
  if (match && method === 'PUT') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const f = parseZod(KadiProgramUpsertSchema, await readBoundedJson(req));
    let pinHash = p.staff_pin_hash;
    let pinSalt = p.staff_pin_salt;
    if (f.staffPin) {
      pinSalt = newSalt();
      pinHash = await pbkdf2Hex(f.staffPin, pinSalt, iter);
    }
    await env.DB.prepare(
      `UPDATE programs SET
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
      await env.DB.prepare("DELETE FROM sessions WHERE kind='staff' AND ref_id=?").bind(p.id).run();
    }
    return jsonResp({ ok: true });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/customers\/(\d+)$/);
  if (match && method === 'DELETE') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const cid = Number(match[2]);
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

    // CSV export with formula-injection neutralization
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
    const p = await ownedProgram(env, mid, Number(match[1]));
    const input = parseZod(KadiSendPushCampaignSchema, await readBoundedJson(req));

    let segSql = 'SELECT ps.endpoint FROM push_subscriptions ps JOIN customers c ON c.id=ps.customer_id WHERE ps.program_id=? AND ps.active=1';
    if (input.targetSegment === 'rewards_ready') segSql += ' AND c.rewards_available > 0';
    else if (input.targetSegment === 'lapsed_winback') {
      segSql += ` AND c.visits > 0 AND c.last_visit < ${nowSec() - (p.winback_days ?? 30) * DAY_SEC}`;
    } else if (input.targetSegment === 'vip_gold') {
      segSql += ` AND c.lifetime_points >= ${p.gold_at}`;
    }

    const { results: subs } = await env.DB.prepare(segSql).bind(p.id).all<{ endpoint: string }>();
    let signedCount = 0;

    if (env.VAPID_PRIVATE_JWK_JSON && env.VAPID_PUBLIC_KEY) {
      const privateJwk = JSON.parse(env.VAPID_PRIVATE_JWK_JSON) as JsonWebKey;
      const rawSub = env.VAPID_SUBJECT ?? 'mailto:ops@7starlabs.com';
      const contact: `mailto:${string}` | `https://${string}` =
        rawSub.startsWith('mailto:') || rawSub.startsWith('https://')
          ? (rawSub as `mailto:${string}` | `https://${string}`)
          : 'mailto:ops@7starlabs.com';
      for (const s of subs) {
        const hdr = await buildVapidAuthorizationHeader({
          pushEndpointUrl: s.endpoint,
          subscriberContact: contact,
          vapidKeys: {
            publicKeyBase64Url: env.VAPID_PUBLIC_KEY,
            publicJwk: privateJwk,
            privateJwk,
          },
        });
        if (hdr.authorization) signedCount++;
      }
    } else {
      signedCount = subs.length;
    }

    await env.DB.prepare(
      'INSERT INTO push_campaigns(program_id,kind,title,body,target_segment,targeted_count,delivered_count,created_at) VALUES(?,?,?,?,?,?,?,?)'
    )
      .bind(p.id, 'manual_broadcast', input.title, input.body, input.targetSegment, subs.length, signedCount, nowSec())
      .run();

    return jsonResp({ ok: true, targetedCount: subs.length, deliveredCount: signedCount });
  }

  match = path.match(/^\/api\/programs\/(\d+)\/automations\/run$/);
  if (match && method === 'POST') {
    const mid = await requireMerchant(env, req);
    const p = await ownedProgram(env, mid, Number(match[1]));
    const res = await runAutomatedRetentionSweep(env, p.id);
    return jsonResp({ ok: true, ...res });
  }

  // ---------------- Public: Programme, Join, Card, Wallet, Geofence, Checkouts & Tap-to-Review ----------------
  match = path.match(/^\/api\/public\/([a-z0-9-]+)$/);
  if (match && method === 'GET') {
    const p = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(match[1])
      .first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Not found');
    const revSummary = await env.DB.prepare(
      "SELECT ROUND(AVG(rating),1) AS avg_r, COUNT(*) AS cnt FROM reviews WHERE program_id=? AND rating >= 4"
    )
      .bind(p.id)
      .first<{ avg_r: number | null; cnt: number }>();
    return jsonResp({
      program: serializePublicProgram(p),
      reputation: {
        avgRating: revSummary?.avg_r ?? null,
        verifiedPositiveCount: Number(revSummary?.cnt ?? 0),
      },
      vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
    });
  }

  match = path.match(/^\/api\/join\/([a-z0-9-]+)$/);
  if (match && method === 'POST') {
    await throttle(env, `join:${clientIp(req)}`, 25, 3600);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(match[1])
      .first<ProgramRow>();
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

  // TryTappi-UK Signature Tap-to-Review & Service-Recovery Router
  match = path.match(/^\/api\/review\/([a-z0-9-]+)$/);
  if (match && method === 'POST') {
    await throttle(env, `review:${clientIp(req)}`, 15, 3600);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
      .bind(match[1])
      .first<ProgramRow>();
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
    let routedTo: 'google' | 'tripadvisor' | 'private_recovery' = 'private_recovery';
    let redirectUrl: string | null = null;

    if (isPublicPositive) {
      if (input.preferredPlatform === 'tripadvisor' && p.tripadvisor_url) {
        routedTo = 'tripadvisor';
        redirectUrl = p.tripadvisor_url;
      } else if (p.google_review_url) {
        routedTo = 'google';
        redirectUrl = p.google_review_url;
      } else if (p.tripadvisor_url) {
        routedTo = 'tripadvisor';
        redirectUrl = p.tripadvisor_url;
      } else {
        routedTo = 'google';
      }
    }

    let bonusAwarded = 0;
    const bonusCfg = p.review_bonus_points ?? 0;
    if (
      isPublicPositive &&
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
        if (p.kind === 'points') {
          while (nextPts >= p.point_goal) {
            nextPts -= p.point_goal;
            nextRew++;
          }
        }
        await env.DB.prepare(
          'UPDATE customers SET points=?, lifetime_points=?, rewards_available=?, last_review_bonus_at=? WHERE id=?'
        )
          .bind(nextPts, nextLife, nextRew, t, customer.id)
          .run();
      }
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
      bonusAwarded,
      message: isPublicPositive
        ? 'Thank you for your feedback!'
        : 'Sent directly to the manager so our team can make this right immediately.',
    });
  }

  match = path.match(/^\/api\/card\/([A-Za-z0-9_-]{10,40})\/delete$/);
  if (match && method === 'POST') {
    const c = await env.DB.prepare('SELECT id FROM customers WHERE token=?')
      .bind(match[1])
      .first<{ id: number }>();
    if (!c) throw new KadiHttpError(404, 'Card not found');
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

    let googleWalletSaveUrl: string | null = null;
    if (env.GOOGLE_WALLET_ISSUER_EMAIL && env.GOOGLE_WALLET_PRIVATE_KEY_PEM && env.GOOGLE_WALLET_ISSUER_ID) {
      const tierRaw = tierOf(p, c.lifetime_points);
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
    }

    const cardCustomer = await serializeCustomerWithSingleUseReward(env, p, c);
    return jsonResp({
      ok: true,
      googleWalletSaveUrl,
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

    // Structured Apple Wallet PKPass specification payload
    const passJson = {
      formatVersion: 1,
      organizationName: p.name,
      description: `${p.name} Loyalty Card`,
      serialNumber: `KADI-${p.slug}-${c.code}`,
      backgroundColor: p.c1,
      foregroundColor: p.fg,
      labelColor: p.c2,
      barcode: {
        format: 'PKBarcodeFormatQR',
        message:
          c.rewards_available > 0 && c.reward_nonce
            ? (await deriveSingleUseRewardSecrets(p, c, c.reward_nonce)).qrPayload
            : `KADI-PASS:${c.code.slice(0, 4)}`,
        messageEncoding: 'iso-8859-1',
        altText: c.rewards_available > 0 ? 'STAFF-ONLY SINGLE-SCAN REWARD' : 'AUTO-STAMP ACTIVE',
      },
      storeCard: {
        headerFields: [{ key: 'tier', label: 'STATUS', value: tierOf(p, c.lifetime_points) }],
        primaryFields: [
          {
            key: 'balance',
            label: p.kind.toUpperCase(),
            value:
              p.kind === 'stamp'
                ? `${c.stamps}/${p.stamp_goal}`
                : p.kind === 'prepaid'
                  ? `${p.currency}${c.prepaid_balance ?? 0}`
                  : p.kind === 'multivisit'
                    ? `${c.pass_remaining ?? 0} visits`
                    : `${c.points} pts`,
          },
        ],
        secondaryFields: [
          { key: 'member', label: 'MEMBER', value: c.name },
          { key: 'reward', label: 'REWARD', value: p.reward },
        ],
      },
    };
    return jsonResp({ ok: true, passSpec: passJson });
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

    const cardCustomer = await serializeCustomerWithSingleUseReward(env, p, c);
    return jsonResp({
      program: serializePublicProgram(p),
      customer: cardCustomer,
      tier: tierOf(p, c.lifetime_points),
      pendingCheckouts: pendingCheckouts.results,
    });
  }

  // ---------------- Staff PIN Scanner & Till Terminal ----------------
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
    const attempt = await pbkdf2Hex(pin, p ? p.staff_pin_salt : newSalt(), iter);
    if (!p || !safeEqual(attempt, p.staff_pin_hash)) {
      throw new KadiHttpError(401, 'Wrong PIN');
    }
    await clearThrottle(env, key);
    const token = await createSession(env, 'staff', p.id, 1);
    return jsonResp({ ok: true, program: serializePublicProgram(p) }, 200, {
      'set-cookie': makeCookie('kadi_s', token, DAY_SEC),
    });
  }

  if (path === '/api/staff/logout' && method === 'POST') {
    const t = getCookie(req, 'kadi_s');
    if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256Hex(t)).run();
    return jsonResp({ ok: true }, 200, { 'set-cookie': makeCookie('kadi_s', '', 0) });
  }

  if (path === '/api/staff/me' && method === 'GET') {
    const pid = await requireStaff(env, req);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(pid).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    return jsonResp({ program: serializePublicProgram(p) });
  }

  if (path === '/api/staff/redemptions' && method === 'GET') {
    const pid = await requireStaff(env, req);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(pid).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.created_at, t.undone, c.name, c.code, c.rewards_available, c.rewards_redeemed
       FROM transactions t
       JOIN customers c ON c.id = t.customer_id
       WHERE t.program_id = ? AND t.type = 'redeem'
       ORDER BY t.id DESC LIMIT 15`
    )
      .bind(pid)
      .all();
    return jsonResp({ ok: true, rewardTitle: p.reward, redemptions: results });
  }

  // Staff PWA One-Scan ("Scans Once") Single-Use Reward Redemption (Blocks Generic Cameras & Screenshot Replay)
  if (path === '/api/staff/redeem-once' && method === 'POST') {
    const pid = await requireStaff(env, req);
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
          customer: existingCust ? await serializeCustomerWithSingleUseReward(env, p, existingCust) : null,
        });
      }
    }

    const raw = input.tokenOrCode.trim();
    let matchedCustomer: CustomerRow | null = null;
    let verifiedNonce = '';
    let verifiedClaim6 = '';

    if (/^KADI-RWD1:/i.test(raw)) {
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
      `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(pid, c.id, 'redeem', 1, ...snap, t, input.clientId ?? null)
      .run();

    const fresh = await env.DB.prepare('SELECT * FROM customers WHERE id=?').bind(c.id).first<CustomerRow>();
    if (!fresh) throw new KadiHttpError(404, 'Customer missing');

    return jsonResp({
      ok: true,
      singleScanVerified: true,
      burnedOnce: true,
      rewardTitle: p.reward,
      redeemedAt: t,
      message: `✓ Single-Use Reward Redeemed for ${fresh.name}: ${p.reward}`,
      customer: await serializeCustomerWithSingleUseReward(env, p, fresh),
      tier: tierOf(p, fresh.lifetime_points),
    });
  }

  if (path === '/api/staff/lookup' && method === 'GET') {
    const pid = await requireStaff(env, req);
    const p = await env.DB.prepare('SELECT * FROM programs WHERE id=?').bind(pid).first<ProgramRow>();
    if (!p) throw new KadiHttpError(404, 'Programme not found');
    const c = await findCustomerForProgram(env, pid, url.searchParams.get('code'));
    const pendingCheckouts = await env.DB.prepare(
      "SELECT id, purchase_kind, rail, currency, expected_amount, credit_value FROM payment_checkouts WHERE customer_id=? AND status='pending' ORDER BY created_at DESC LIMIT 3"
    )
      .bind(c.id)
      .all();
    const cardCustomer = await serializeCustomerWithSingleUseReward(env, p, c);
    return jsonResp({
      program: serializePublicProgram(p),
      customer: cardCustomer,
      tier: tierOf(p, c.lifetime_points),
      pendingCheckouts: pendingCheckouts.results,
    });
  }

  if (path === '/api/staff/act' && method === 'POST') {
    const pid = await requireStaff(env, req);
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
      const n = applyEarnRule(p, c, input.action, amt);
      await env.DB.prepare(
        'UPDATE customers SET stamps=?,points=?,lifetime_points=?,rewards_available=?,visits=visits+1,last_visit=? WHERE id=?'
      )
        .bind(n.stamps, n.points, n.life, n.rew, t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, input.action, amt, ...snap, t, input.clientId ?? null)
        .run();
      msg = p.kind === 'stamp' ? `+${n.earned} stamp${n.earned > 1 ? 's' : ''}` : `+${n.earned} points`;
      if (n.rew > c.rewards_available) msg += ' – reward unlocked!';
    } else if (input.action === 'prepaid_spend') {
      const spend = input.amount ?? 0;
      const curBal = c.prepaid_balance ?? 0;
      if (spend < 1) throw new KadiHttpError(400, 'Enter spend amount');
      if (spend > curBal) {
        throw new KadiHttpError(400, `Insufficient prepaid balance (${p.currency}${curBal} available)`);
      }
      await env.DB.prepare(
        'UPDATE customers SET prepaid_balance=?, visits=visits+1, last_visit=? WHERE id=?'
      )
        .bind(curBal - spend, t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'prepaid_spend', spend, ...snap, t, input.clientId ?? null)
        .run();
      msg = `Deducted ${p.currency}${spend} (${p.currency}${curBal - spend} remaining)`;
    } else if (input.action === 'punch_pass') {
      const rem = c.pass_remaining ?? 0;
      if (rem < 1) throw new KadiHttpError(400, 'No remaining visits on pass — top up required');
      await env.DB.prepare(
        'UPDATE customers SET pass_remaining=?, visits=visits+1, last_visit=? WHERE id=?'
      )
        .bind(rem - 1, t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'punch_pass', 1, ...snap, t, input.clientId ?? null)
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
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'verify_membership', 1, ...snap, t, input.clientId ?? null)
        .run();
      msg = `Active VIP member checked in (${p.reward})`;
    } else if (input.action === 'redeem') {
      if (c.rewards_available < 1) throw new KadiHttpError(400, 'No reward available to redeem');
      const nextNonce = c.rewards_available - 1 > 0 ? randomCode(14) : '';
      await env.DB.prepare(
        'UPDATE customers SET rewards_available=rewards_available-1, rewards_redeemed=rewards_redeemed+1, reward_nonce=?, visits=CASE WHEN ?=\'coupon\' THEN visits+1 ELSE visits END, last_visit=CASE WHEN ?=\'coupon\' THEN ? ELSE last_visit END WHERE id=?'
      )
        .bind(nextNonce, p.kind, p.kind, t, c.id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(pid, c.id, 'redeem', 1, ...snap, t, input.clientId ?? null)
        .run();
      msg = p.kind === 'coupon' ? 'Coupon redeemed!' : 'Reward redeemed!';
    } else if (input.action === 'undo') {
      const last = await env.DB.prepare(
        "SELECT * FROM transactions WHERE customer_id=? AND undone=0 AND type NOT IN ('undo','prepaid_topup','membership','multivisit_pass') ORDER BY id DESC LIMIT 1"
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
        }>();
      if (!last || t - last.created_at > 900) {
        throw new KadiHttpError(400, 'Nothing to undo (only actions from the last 15 minutes)');
      }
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
    return jsonResp({
      ok: true,
      message: msg,
      customer: serializePublicCustomer(fresh),
      tier: tierOf(p, fresh.lifetime_points),
    });
  }

  throw new KadiHttpError(404, 'Not found');
}

export function isKadiHttpError(err: unknown): err is KadiHttpError {
  return err instanceof KadiHttpError;
}
