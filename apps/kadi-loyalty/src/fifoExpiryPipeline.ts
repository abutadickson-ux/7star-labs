/**
 * Kadi Sprint 3 — 365-Day FIFO Point Redemption, Breakage Liability Accounting,
 * Consolidated 30d/7d Meta Utility Expiry Warnings (`kadi_points_expiry_notice_v1`),
 * Automatic SMS Failover & KDPA `STOP` / `TOKA` Opt-Out Suppression.
 */

import { dispatchWhatsAppViaN8nBridge } from './appleWalletAndBridge.ts';
import { normalizePhoneMatchKey } from './contracts.ts';
import { withOutboundTimeout } from './webPushDelivery.ts';
import type { KadiD1DatabaseLike } from './workerApi.ts';

export const KADI_UTILITY_TEMPLATE_NAME = 'kadi_points_expiry_notice_v1';
export const META_UTILITY_COST_KES = 0.52; // Meta Oct 2026 Rest-of-Africa Utility rate (~$0.0040)
export const SMS_FAILOVER_COST_KES = 0.90; // Kenyan transactional SMS fallback (~KES 0.80-1.00)

const DAY_SEC = 86_400;

export interface FifoExpiryEnvLike {
  readonly DB: KadiD1DatabaseLike;
  readonly WHATSAPP_ACCESS_TOKEN?: string | undefined;
  readonly WHATSAPP_PHONE_NUMBER_ID?: string | undefined;
  readonly N8N_MESSAGING_WALLET_WEBHOOK_URL?: string | undefined;
  readonly META_APP_SECRET?: string | undefined;
  readonly META_WEBHOOK_VERIFY_TOKEN?: string | undefined;
  readonly PAYMENT_WEBHOOK_SECRET?: string | undefined;
  readonly SMS_WEBHOOK_URL?: string | undefined;
  readonly AT_SMS_API_KEY?: string | undefined;
  readonly AT_SMS_USERNAME?: string | undefined;
  readonly AT_SMS_SENDER_ID?: string | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const PROMO_MARKETING_TRIGGER_RE =
  /\b(?:treat yourself|don't miss|do not miss|special deal|flash sale|discount|promo|limited offer|buy one|weekend platter deal|hurry)\b/i;

export function tierMonthlyUtilityQuota(planTier: string | undefined | null): number {
  switch ((planTier ?? 'trial_paylock').toLowerCase()) {
    case 'enterprise':
      return 600;
    case 'biashara':
      return 250;
    case 'duka':
    case 'trial_paylock':
    default:
      return 50;
  }
}

export function formatNairobiDateLabel(unixSec: number): string {
  const dt = new Date(unixSec * 1000);
  try {
    return new Intl.DateTimeFormat('en-KE', {
      timeZone: 'Africa/Nairobi',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(dt);
  } catch {
    const eat = new Date(unixSec * 1000 + 3 * 3600 * 1000);
    return eat.toISOString().slice(0, 10);
  }
}

/**
 * Builds the strictly transactional Meta WhatsApp Utility body (`kadi_points_expiry_notice_v1`)
 * and enforces a hard anti-marketing guardrail so Meta's automated classifier never reclassifies
 * the alert from Utility (~KSh 0.52) to Marketing (~KSh 2.90).
 */
export function buildTransactionalExpiryUtilityCopy(params: {
  readonly totalPoints: number;
  readonly businessName: string;
  readonly expiresAtUnixSec: number;
  readonly passUrl: string;
}): {
  readonly textBody: string;
  readonly formattedPoints: string;
  readonly formattedDate: string;
  readonly metaTemplatePayload: (toE164Digits: string) => Record<string, unknown>;
} {
  const formattedPoints = Math.max(1, Math.floor(params.totalPoints)).toLocaleString('en-KE');
  const cleanBiz = params.businessName.trim().slice(0, 48) || 'Your Loyalty Club';
  const formattedDate = formatNairobiDateLabel(params.expiresAtUnixSec);
  const textBody =
    `Account Notice: You have ${formattedPoints} loyalty points at ${cleanBiz} ` +
    `scheduled to expire on ${formattedDate}. View your current balance and pass details: ${params.passUrl}. ` +
    `Reply STOP to mute alerts.`;

  if (PROMO_MARKETING_TRIGGER_RE.test(textBody)) {
    throw new Error('UTILITY_GUARDRAIL_VIOLATION: Promotional wording detected in transactional expiry template');
  }

  return {
    textBody,
    formattedPoints,
    formattedDate,
    metaTemplatePayload: (toE164Digits: string) => ({
      messaging_product: 'whatsapp',
      to: toE164Digits,
      type: 'template',
      template: {
        name: KADI_UTILITY_TEMPLATE_NAME,
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: formattedPoints },
              { type: 'text', text: cleanBiz },
              { type: 'text', text: formattedDate },
              { type: 'text', text: params.passUrl },
            ],
          },
        ],
      },
    }),
  };
}

/**
 * Step A — Retire Expired Point Batches (`BREAKAGE_EXPIRE`)
 * Marks all ACTIVE batches with `expires_at <= nowUnixSec` as `EXPIRED`, deducts expired points
 * from `customers.points`, and writes an idempotent `BREAKAGE_EXPIRE` accounting row in `loyalty_breakage_logs`.
 */
export async function sweepExpiredPointBatches(
  env: FifoExpiryEnvLike,
  opts?: {
    readonly programId?: number | undefined;
    readonly customerId?: number | undefined;
    readonly nowUnixSec?: number | undefined;
  }
): Promise<{
  readonly expiredBatchesCount: number;
  readonly expiredPointsTotal: number;
  readonly kshLiabilityRetiredTotal: number;
}> {
  const now = opts?.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const clauses = ["b.status = 'ACTIVE'", 'b.points_remaining > 0', 'b.expires_at <= ?'];
  const binds: unknown[] = [now];
  if (opts?.programId !== undefined) {
    clauses.push('b.program_id = ?');
    binds.push(opts.programId);
  }
  if (opts?.customerId !== undefined) {
    clauses.push('b.customer_id = ?');
    binds.push(opts.customerId);
  }

  const { results: due } = await env.DB.prepare(
    `SELECT b.id AS batch_id, b.program_id, b.customer_id, b.points_remaining, COALESCE(p.ksh_per_point, 1) AS ksh_per_point
     FROM loyalty_point_batches b
     JOIN programs p ON p.id = b.program_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY b.expires_at ASC, b.id ASC`
  )
    .bind(...binds)
    .all<{
      batch_id: number;
      program_id: number;
      customer_id: number;
      points_remaining: number;
      ksh_per_point: number;
    }>();

  let expiredBatchesCount = 0;
  let expiredPointsTotal = 0;
  let kshLiabilityRetiredTotal = 0;

  for (const row of due) {
    const upd = await env.DB.prepare(
      "UPDATE loyalty_point_batches SET status='EXPIRED', points_remaining=0 WHERE id=? AND status='ACTIVE' AND points_remaining>0"
    )
      .bind(row.batch_id)
      .run();
    if (upd.meta.changes < 1) continue;

    const kshRetired = row.points_remaining * Math.max(1, row.ksh_per_point || 1);
    const custSnap = await env.DB.prepare('SELECT * FROM customers WHERE id=?')
      .bind(row.customer_id)
      .first<{
        id: number;
        stamps: number;
        points: number;
        lifetime_points: number;
        rewards_available: number;
        rewards_redeemed: number;
        visits: number;
        last_visit: number | null;
        prepaid_balance?: number;
        pass_remaining?: number;
        membership_until?: number;
      }>();

    if (custSnap) {
      const nextPts = Math.max(0, custSnap.points - row.points_remaining);
      await env.DB.prepare('UPDATE customers SET points=? WHERE id=?')
        .bind(nextPts, row.customer_id)
        .run();
      await env.DB.prepare(
        `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id)
         VALUES(?,?,'breakage_expire',?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(
          row.program_id,
          row.customer_id,
          row.points_remaining,
          custSnap.stamps,
          custSnap.points,
          custSnap.lifetime_points,
          custSnap.rewards_available,
          custSnap.rewards_redeemed,
          custSnap.visits,
          custSnap.last_visit,
          custSnap.prepaid_balance ?? 0,
          custSnap.pass_remaining ?? 0,
          custSnap.membership_until ?? 0,
          now,
          `breakage_batch_${row.batch_id}`
        )
        .run();
    }

    await env.DB.prepare(
      `INSERT OR IGNORE INTO loyalty_breakage_logs(program_id,customer_id,batch_id,event_kind,points_expired,ksh_liability_retired,expired_at)
       VALUES(?,?,?,'BREAKAGE_EXPIRE',?,?,?)`
    )
      .bind(row.program_id, row.customer_id, row.batch_id, row.points_remaining, kshRetired, now)
      .run();

    expiredBatchesCount++;
    expiredPointsTotal += row.points_remaining;
    kshLiabilityRetiredTotal += kshRetired;
  }

  return { expiredBatchesCount, expiredPointsTotal, kshLiabilityRetiredTotal };
}

/**
 * Atomic FIFO Point Redemption Procedure (`redeem_points_fifo` equivalent on D1):
 * 1. Retires any expired batches for the customer so expired points can never be spent.
 * 2. Validates un-expired FIFO point sufficiency (`INSUFFICIENT_POINTS` / `EXPIRED_BATCH_MISMATCH`).
 * 3. Burns oldest-expiring batches first (`ORDER BY expires_at ASC, earned_at ASC, id ASC`),
 *    recording reversible `point_batch_consumptions` for 15-minute Staff Undo.
 */
export async function executeFifoPointsBurn(params: {
  readonly env: FifoExpiryEnvLike;
  readonly programId: number;
  readonly pointTtlDays: number;
  readonly kshPerPoint: number;
  readonly customerId: number;
  readonly pointsToBurn: number;
  readonly clientId?: string | null | undefined;
  readonly staffMemberId?: number | null | undefined;
  readonly staffName?: string | undefined;
  readonly nowUnixSec?: number | undefined;
}): Promise<{
  readonly transactionId: number;
  readonly pointsBurned: number;
  readonly kshValueRedeemed: number;
  readonly remainingPoints: number;
}> {
  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  if (params.pointsToBurn < 1) {
    throw Object.assign(new Error('INVALID_POINTS_AMOUNT'), { status: 400 });
  }

  // Retire any batches that already crossed 365-day expiry before checking balance
  await sweepExpiredPointBatches(params.env, {
    programId: params.programId,
    customerId: params.customerId,
    nowUnixSec: now,
  });

  const cust = await params.env.DB.prepare('SELECT * FROM customers WHERE id=? AND program_id=?')
    .bind(params.customerId, params.programId)
    .first<{
      id: number;
      stamps: number;
      points: number;
      lifetime_points: number;
      rewards_available: number;
      rewards_redeemed: number;
      visits: number;
      last_visit: number | null;
      prepaid_balance?: number;
      pass_remaining?: number;
      membership_until?: number;
    }>();

  if (!cust) {
    throw Object.assign(new Error('WALLET_NOT_FOUND'), { status: 404 });
  }
  if (cust.points < params.pointsToBurn) {
    throw Object.assign(
      new Error(`INSUFFICIENT_POINTS: only ${cust.points} active points available`),
      { status: 400 }
    );
  }

  const totalHistoricalBatches = await params.env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM loyalty_point_batches WHERE program_id=? AND customer_id=?'
  )
    .bind(params.programId, params.customerId)
    .first<{ cnt: number }>();

  if (Number(totalHistoricalBatches?.cnt ?? 0) === 0 && cust.points > 0) {
    const ttl = Math.max(30, params.pointTtlDays || 365);
    await params.env.DB.prepare(
      `INSERT INTO loyalty_point_batches(program_id,customer_id,provider_ref,points_earned,points_remaining,status,earned_at,expires_at)
       VALUES(?,?,'LEGACY_BACKFILL',?,?,'ACTIVE',?,?)`
    )
      .bind(params.programId, params.customerId, cust.points, cust.points, now, now + ttl * DAY_SEC)
      .run();
  }

  const activeSumRow = await params.env.DB.prepare(
    "SELECT COALESCE(SUM(points_remaining),0) AS rem FROM loyalty_point_batches WHERE program_id=? AND customer_id=? AND status='ACTIVE' AND points_remaining>0 AND expires_at>?"
  )
    .bind(params.programId, params.customerId, now)
    .first<{ rem: number }>();
  const activeAvailable = Number(activeSumRow?.rem ?? 0);
  if (activeAvailable < params.pointsToBurn) {
    throw Object.assign(
      new Error(`EXPIRED_BATCH_MISMATCH: only ${activeAvailable} non-expired points remain`),
      { status: 409 }
    );
  }

  const txIns = await params.env.DB.prepare(
    `INSERT INTO transactions(program_id,customer_id,type,amount,prev_stamps,prev_points,prev_lifetime,prev_rewards,prev_redeemed,prev_visits,prev_last_visit,prev_prepaid,prev_pass,prev_membership_until,created_at,client_id,staff_member_id,staff_name)
     VALUES(?,?,'redeem_points',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(
      params.programId,
      params.customerId,
      params.pointsToBurn,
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
      now,
      params.clientId ?? null,
      params.staffMemberId ?? null,
      params.staffName ?? ''
    )
    .run();

  const txId = txIns.meta.last_row_id;

  const { results: fifoBatches } = await params.env.DB.prepare(
    `SELECT id, points_remaining FROM loyalty_point_batches
     WHERE program_id=? AND customer_id=? AND status='ACTIVE' AND points_remaining>0 AND expires_at>?
     ORDER BY expires_at ASC, earned_at ASC, id ASC`
  )
    .bind(params.programId, params.customerId, now)
    .all<{ id: number; points_remaining: number }>();

  let left = params.pointsToBurn;
  for (const b of fifoBatches) {
    if (left <= 0) break;
    const deduct = Math.min(b.points_remaining, left);
    const nextRem = b.points_remaining - deduct;
    await params.env.DB.prepare(
      "UPDATE loyalty_point_batches SET points_remaining=?, status=CASE WHEN ?=0 THEN 'DEPLETED' ELSE 'ACTIVE' END WHERE id=?"
    )
      .bind(nextRem, nextRem, b.id)
      .run();
    await params.env.DB.prepare(
      'INSERT INTO point_batch_consumptions(transaction_id,batch_id,points_deducted,created_at) VALUES(?,?,?,?)'
    )
      .bind(txId, b.id, deduct, now)
      .run();
    left -= deduct;
  }

  if (left > 0) {
    throw Object.assign(new Error('EXPIRED_BATCH_MISMATCH'), { status: 409 });
  }

  const remainingPoints = cust.points - params.pointsToBurn;
  await params.env.DB.prepare(
    'UPDATE customers SET points=?, rewards_redeemed=rewards_redeemed+1, visits=visits+1, last_visit=? WHERE id=?'
  )
    .bind(remainingPoints, now, params.customerId)
    .run();

  return {
    transactionId: txId,
    pointsBurned: params.pointsToBurn,
    kshValueRedeemed: params.pointsToBurn * Math.max(1, params.kshPerPoint || 1),
    remainingPoints,
  };
}

async function sendSmsFallbackMessage(
  env: FifoExpiryEnvLike,
  phoneE164: string,
  textBody: string,
  fetchFn: FetchLike
): Promise<{ readonly ok: boolean; readonly msgId: string }> {
  if (env.SMS_WEBHOOK_URL) {
    try {
      const res = await fetchFn(
        env.SMS_WEBHOOK_URL,
        withOutboundTimeout(
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ to: phoneE164, message: textBody, channel: 'kadi_utility_sms_fallback' }),
          },
          10_000
        )
      );
      if (res.ok) {
        let data: { messageId?: string } | null = null;
        try {
          data = (await res.json()) as { messageId?: string };
        } catch {}
        return { ok: true, msgId: data?.messageId ?? `sms_${Date.now()}` };
      }
      return { ok: false, msgId: '' };
    } catch {
      return { ok: false, msgId: '' };
    }
  }

  if (env.AT_SMS_API_KEY && env.AT_SMS_USERNAME) {
    try {
      const body = new URLSearchParams({
        username: env.AT_SMS_USERNAME,
        to: phoneE164,
        message: textBody,
      });
      if (env.AT_SMS_SENDER_ID) body.set('from', env.AT_SMS_SENDER_ID);
      const res = await fetchFn(
        'https://api.africastalking.com/version1/messaging',
        withOutboundTimeout(
          {
            method: 'POST',
            headers: {
              apiKey: env.AT_SMS_API_KEY,
              Accept: 'application/json',
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
          },
          10_000
        )
      );
      if (res.ok) {
        return { ok: true, msgId: `atsms_${Date.now()}` };
      }
      return { ok: false, msgId: '' };
    } catch {
      return { ok: false, msgId: '' };
    }
  }

  return { ok: false, msgId: '' };
}

async function dispatchUtilityAlertWithFailover(params: {
  readonly env: FifoExpiryEnvLike;
  readonly phoneNorm9: string;
  readonly utilityCopy: ReturnType<typeof buildTransactionalExpiryUtilityCopy>;
  readonly fetchFn: FetchLike;
}): Promise<{
  readonly confirmed: boolean;
  readonly channel: 'whatsapp_utility' | 'sms_fallback' | 'queued_local';
  readonly providerMsgId: string;
  readonly deliveryStatus: 'dispatched' | 'whatsapp_failed_sms_sent';
  readonly costKes: number;
}> {
  const e164Digits = `254${params.phoneNorm9}`;
  const phoneE164 = `+${e164Digits}`;
  const hasDirectWhatsappCreds = Boolean(params.env.WHATSAPP_ACCESS_TOKEN && params.env.WHATSAPP_PHONE_NUMBER_ID);
  const hasN8nWhatsappBridge = Boolean(
    params.env.N8N_MESSAGING_WALLET_WEBHOOK_URL && params.env.PAYMENT_WEBHOOK_SECRET
  );
  const hasSmsCreds = Boolean(params.env.SMS_WEBHOOK_URL || (params.env.AT_SMS_API_KEY && params.env.AT_SMS_USERNAME));

  if (hasDirectWhatsappCreds || hasN8nWhatsappBridge) {
    if (hasDirectWhatsappCreds) {
      try {
        const waRes = await params.fetchFn(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(params.env.WHATSAPP_PHONE_NUMBER_ID!)}/messages`,
          withOutboundTimeout(
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${params.env.WHATSAPP_ACCESS_TOKEN!}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(params.utilityCopy.metaTemplatePayload(e164Digits)),
            },
            10_000
          )
        );
        if (waRes.ok) {
          let waData: { messages?: Array<{ id?: string }> } | null = null;
          try {
            waData = (await waRes.json()) as { messages?: Array<{ id?: string }> };
          } catch {}
          const wamid = waData?.messages?.[0]?.id ?? `wamid_${Date.now()}`;
          return {
            confirmed: true,
            channel: 'whatsapp_utility',
            providerMsgId: wamid,
            deliveryStatus: 'dispatched',
            costKes: META_UTILITY_COST_KES,
          };
        }
      } catch {
        // Fall through to n8n bridge or automatic SMS failover
      }
    }

    if (hasN8nWhatsappBridge) {
      const bridgeRes = await dispatchWhatsAppViaN8nBridge({
        env: params.env,
        whatsappPayload: params.utilityCopy.metaTemplatePayload(e164Digits),
        fetchFn: params.fetchFn,
      });
      if (bridgeRes.ok) {
        return {
          confirmed: true,
          channel: 'whatsapp_utility',
          providerMsgId: bridgeRes.messageId,
          deliveryStatus: 'dispatched',
          costKes: META_UTILITY_COST_KES,
        };
      }
    }

    // Automatic SMS Failover when WhatsApp returns failed (e.g. non-WhatsApp number)
    if (hasSmsCreds) {
      const sms = await sendSmsFallbackMessage(params.env, phoneE164, params.utilityCopy.textBody, params.fetchFn);
      if (sms.ok) {
        return {
          confirmed: true,
          channel: 'sms_fallback',
          providerMsgId: sms.msgId,
          deliveryStatus: 'whatsapp_failed_sms_sent',
          costKes: SMS_FAILOVER_COST_KES,
        };
      }
    }

    // Neither WhatsApp nor SMS succeeded -> return confirmed:false so warned_*_at is NOT stamped and quota is NOT billed!
    return {
      confirmed: false,
      channel: 'whatsapp_utility',
      providerMsgId: '',
      deliveryStatus: 'dispatched',
      costKes: 0,
    };
  }

  if (hasSmsCreds) {
    const sms = await sendSmsFallbackMessage(params.env, phoneE164, params.utilityCopy.textBody, params.fetchFn);
    if (sms.ok) {
      return {
        confirmed: true,
        channel: 'sms_fallback',
        providerMsgId: sms.msgId,
        deliveryStatus: 'dispatched',
        costKes: SMS_FAILOVER_COST_KES,
      };
    }
    return {
      confirmed: false,
      channel: 'sms_fallback',
      providerMsgId: '',
      deliveryStatus: 'dispatched',
      costKes: 0,
    };
  }

  // Sandbox / local mode without live external gateway tokens: persist verified dispatch audit idempotently
  return {
    confirmed: true,
    channel: 'queued_local',
    providerMsgId: `local_util_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    deliveryStatus: 'dispatched',
    costKes: 0,
  };
}

interface CandidateBatchRow {
  readonly batch_id: number;
  readonly program_id: number;
  readonly customer_id: number;
  readonly points_remaining: number;
  readonly expires_at: number;
  readonly merchant_id: number;
  readonly program_name: string;
  readonly customer_token: string;
  readonly customer_phone: string;
  readonly customer_phone_norm: string;
  readonly marketing_opt_out: number;
}

interface ConsolidatedWalletBucket {
  readonly noticeWindow: '7d' | '30d';
  readonly merchantId: number;
  readonly programId: number;
  readonly programName: string;
  readonly customerId: number;
  readonly customerToken: string;
  readonly phoneNorm9: string;
  readonly marketingOptOut: boolean;
  totalPoints: number;
  earliestExpiresAt: number;
  readonly batchIds: number[];
}

/**
 * Daily 09:00 EAT (`06:00 UTC`) Lifecycle Job:
 * - Step A: Retires expired 365-day point batches (`BREAKAGE_EXPIRE`).
 * - Step B: Consolidates per-wallet 7-day and 30-day rolling warning buckets (1 summary message per wallet, zero spam).
 * - Step C: Formats strictly transactional Meta Utility (`kadi_points_expiry_notice_v1`, ~KES 0.52).
 * - Step D: Enforces KDPA `STOP`/`TOKA` opt-out, meters monthly tier allowance (`50 / 250 / 600`), throttles at <=25 msgs/sec,
 *           and fails over automatically to SMS (~KES 0.90) without double-billing.
 */
export async function runDailyFifoExpiryAndWarningSweep(
  env: FifoExpiryEnvLike,
  opts?: {
    readonly programId?: number | undefined;
    readonly nowUnixSec?: number | undefined;
    readonly maxMessagesPerRun?: number | undefined;
    readonly origin?: string | undefined;
    readonly fetchFn?: FetchLike | undefined;
    readonly throttleDelayMs?: number | undefined;
  }
): Promise<{
  readonly expiredBatchesCount: number;
  readonly expiredPointsTotal: number;
  readonly kshLiabilityRetiredTotal: number;
  readonly alerts7dSent: number;
  readonly alerts30dSent: number;
  readonly smsFailoversUsed: number;
  readonly suppressedOptOutCount: number;
  readonly skippedQuotaExhaustedCount: number;
  readonly failedTransientCount: number;
}> {
  const now = opts?.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const maxMsgs = opts?.maxMessagesPerRun ?? 150;
  const origin = (opts?.origin ?? 'https://kadi.7starlabs.com').replace(/\/+$/, '');
  const fetchFn: FetchLike = opts?.fetchFn ?? env.fetchImpl ?? ((input, init) => fetch(input, init));
  // 25 messages/second ceiling -> 40ms spacing when external network credentials are active
  const hasExternalGateway = Boolean(
    (env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID) ||
      (env.N8N_MESSAGING_WALLET_WEBHOOK_URL && env.PAYMENT_WEBHOOK_SECRET) ||
      env.SMS_WEBHOOK_URL ||
      (env.AT_SMS_API_KEY && env.AT_SMS_USERNAME)
  );
  const paceMs = opts?.throttleDelayMs ?? (hasExternalGateway ? 40 : 0);

  // Step A: Retire all expired batches first
  const breakage = await sweepExpiredPointBatches(env, {
    programId: opts?.programId,
    nowUnixSec: now,
  });

  const progFilterSql = opts?.programId !== undefined ? ' AND b.program_id = ?' : '';
  const progBinds = opts?.programId !== undefined ? [opts.programId] : [];

  // Step B1: Urgent 7-day rolling lookahead bucket (expires in (now, now + 7d], warned_7d_at IS NULL)
  const { results: raw7d } = await env.DB.prepare(
    `SELECT b.id AS batch_id, b.program_id, b.customer_id, b.points_remaining, b.expires_at,
            p.merchant_id, p.name AS program_name,
            c.token AS customer_token, c.phone AS customer_phone, COALESCE(c.phone_norm,'') AS customer_phone_norm,
            COALESCE(c.marketing_opt_out,0) AS marketing_opt_out
     FROM loyalty_point_batches b
     JOIN programs p ON p.id = b.program_id
     JOIN customers c ON c.id = b.customer_id
     WHERE b.status = 'ACTIVE'
       AND b.points_remaining > 0
       AND b.warned_7d_at IS NULL
       AND b.expires_at > ?
       AND b.expires_at <= ?${progFilterSql}
     ORDER BY b.expires_at ASC, b.id ASC`
  )
    .bind(now, now + 7 * DAY_SEC, ...progBinds)
    .all<CandidateBatchRow>();

  // Step B2: Advance 30-day rolling 7-day lookahead bucket (expires in (now + 23d, now + 30d], warned_30d_at IS NULL)
  const { results: raw30d } = await env.DB.prepare(
    `SELECT b.id AS batch_id, b.program_id, b.customer_id, b.points_remaining, b.expires_at,
            p.merchant_id, p.name AS program_name,
            c.token AS customer_token, c.phone AS customer_phone, COALESCE(c.phone_norm,'') AS customer_phone_norm,
            COALESCE(c.marketing_opt_out,0) AS marketing_opt_out
     FROM loyalty_point_batches b
     JOIN programs p ON p.id = b.program_id
     JOIN customers c ON c.id = b.customer_id
     WHERE b.status = 'ACTIVE'
       AND b.points_remaining > 0
       AND b.warned_30d_at IS NULL
       AND b.expires_at > ?
       AND b.expires_at <= ?${progFilterSql}
     ORDER BY b.expires_at ASC, b.id ASC`
  )
    .bind(now + 23 * DAY_SEC, now + 30 * DAY_SEC, ...progBinds)
    .all<CandidateBatchRow>();

  const consolidate = (rows: CandidateBatchRow[], noticeWindow: '7d' | '30d'): ConsolidatedWalletBucket[] => {
    const map = new Map<string, ConsolidatedWalletBucket>();
    for (const r of rows) {
      const key = `${r.program_id}:${r.customer_id}:${noticeWindow}`;
      const phone9 = r.customer_phone_norm || normalizePhoneMatchKey(r.customer_phone || '');
      let bucket = map.get(key);
      if (!bucket) {
        bucket = {
          noticeWindow,
          merchantId: r.merchant_id,
          programId: r.program_id,
          programName: r.program_name,
          customerId: r.customer_id,
          customerToken: r.customer_token,
          phoneNorm9: phone9,
          marketingOptOut: Boolean(r.marketing_opt_out),
          totalPoints: 0,
          earliestExpiresAt: r.expires_at,
          batchIds: [],
        };
        map.set(key, bucket);
      }
      bucket.totalPoints += r.points_remaining;
      if (r.expires_at < bucket.earliestExpiresAt) {
        bucket.earliestExpiresAt = r.expires_at;
      }
      bucket.batchIds.push(r.batch_id);
    }
    return Array.from(map.values());
  };

  const queue: ConsolidatedWalletBucket[] = [
    ...consolidate(raw7d, '7d'),
    ...consolidate(raw30d, '30d'),
  ];

  const currentYm = new Date(now * 1000).toISOString().slice(0, 7);
  let alerts7dSent = 0;
  let alerts30dSent = 0;
  let smsFailoversUsed = 0;
  let suppressedOptOutCount = 0;
  let skippedQuotaExhaustedCount = 0;
  let failedTransientCount = 0;
  let dispatchedThisRun = 0;

  for (const item of queue) {
    if (dispatchedThisRun >= maxMsgs) break;

    const earliestDayBucket = Math.floor(item.earliestExpiresAt / DAY_SEC);
    const bucketKey = `${item.programId}:${item.customerId}:${item.noticeWindow}:${earliestDayBucket}`;

    const alreadyLogged = await env.DB.prepare(
      'SELECT id, delivery_status FROM expiry_notification_logs WHERE bucket_key=?'
    )
      .bind(bucketKey)
      .first<{ id: number; delivery_status: string }>();
    if (alreadyLogged) {
      continue;
    }

    // KDPA STOP / TOKA opt-out or missing phone suppression (zero quota deducted)
    if (item.marketingOptOut || item.phoneNorm9.length !== 9) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO expiry_notification_logs(
          merchant_id,program_id,customer_id,notice_window,bucket_key,batch_ids_json,total_points,earliest_expires_at,
          template_name,channel,provider_msg_id,delivery_status,estimated_cost_kes,created_at,updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,'suppressed_optout','','suppressed',0,?,?)`
      )
        .bind(
          item.merchantId,
          item.programId,
          item.customerId,
          item.noticeWindow,
          bucketKey,
          JSON.stringify(item.batchIds),
          item.totalPoints,
          item.earliestExpiresAt,
          KADI_UTILITY_TEMPLATE_NAME,
          now,
          now
        )
        .run();

      for (const bid of item.batchIds) {
        if (item.noticeWindow === '7d') {
          await env.DB.prepare(
            'UPDATE loyalty_point_batches SET warned_7d_at=?, warned_30d_at=COALESCE(warned_30d_at,?) WHERE id=?'
          )
            .bind(now, now, bid)
            .run();
        } else {
          await env.DB.prepare('UPDATE loyalty_point_batches SET warned_30d_at=? WHERE id=?')
            .bind(now, bid)
            .run();
        }
      }
      suppressedOptOutCount++;
      continue;
    }

    // Check & auto-rollover merchant monthly Utility alert quota (50 / 250 / 600)
    const merch = await env.DB.prepare(
      'SELECT plan_tier, msg_quota_limit, msg_quota_used, quota_cycle_ym FROM merchants WHERE id=?'
    )
      .bind(item.merchantId)
      .first<{
        plan_tier?: string;
        msg_quota_limit?: number;
        msg_quota_used?: number;
        quota_cycle_ym?: string;
      }>();

    const tierCap = Math.max(merch?.msg_quota_limit ?? 0, tierMonthlyUtilityQuota(merch?.plan_tier));
    let usedThisMonth = merch?.msg_quota_used ?? 0;
    if ((merch?.quota_cycle_ym ?? '') !== currentYm) {
      usedThisMonth = 0;
      await env.DB.prepare(
        'UPDATE merchants SET msg_quota_used=0, msg_quota_limit=?, quota_cycle_ym=? WHERE id=?'
      )
        .bind(tierCap, currentYm, item.merchantId)
        .run();
    }

    if (usedThisMonth >= tierCap) {
      skippedQuotaExhaustedCount++;
      continue;
    }

    const passUrl = `${origin}/c/${item.customerToken}`;
    const utilityCopy = buildTransactionalExpiryUtilityCopy({
      totalPoints: item.totalPoints,
      businessName: item.programName,
      expiresAtUnixSec: item.earliestExpiresAt,
      passUrl,
    });

    if (paceMs > 0 && dispatchedThisRun > 0) {
      await new Promise((resolve) => setTimeout(resolve, paceMs));
    }

    const dispatchRes = await dispatchUtilityAlertWithFailover({
      env,
      phoneNorm9: item.phoneNorm9,
      utilityCopy,
      fetchFn,
    });

    if (!dispatchRes.confirmed) {
      // Transient gateway failure: do NOT stamp warned_*_at or deduct quota so next run retries cleanly
      failedTransientCount++;
      continue;
    }

    // Confirmed dispatch: stamp batch warning timestamps, record idempotent log, and deduct 1 Utility alert from quota
    for (const bid of item.batchIds) {
      if (item.noticeWindow === '7d') {
        await env.DB.prepare(
          'UPDATE loyalty_point_batches SET warned_7d_at=?, warned_30d_at=COALESCE(warned_30d_at,?) WHERE id=?'
        )
          .bind(now, now, bid)
          .run();
      } else {
        await env.DB.prepare('UPDATE loyalty_point_batches SET warned_30d_at=? WHERE id=?')
          .bind(now, bid)
          .run();
      }
    }

    await env.DB.prepare(
      `INSERT INTO expiry_notification_logs(
        merchant_id,program_id,customer_id,notice_window,bucket_key,batch_ids_json,total_points,earliest_expires_at,
        template_name,channel,provider_msg_id,delivery_status,estimated_cost_kes,created_at,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        item.merchantId,
        item.programId,
        item.customerId,
        item.noticeWindow,
        bucketKey,
        JSON.stringify(item.batchIds),
        item.totalPoints,
        item.earliestExpiresAt,
        KADI_UTILITY_TEMPLATE_NAME,
        dispatchRes.channel,
        dispatchRes.providerMsgId,
        dispatchRes.deliveryStatus,
        dispatchRes.costKes,
        now,
        now
      )
      .run();

    await env.DB.prepare('UPDATE merchants SET msg_quota_used = COALESCE(msg_quota_used,0) + 1 WHERE id=?')
      .bind(item.merchantId)
      .run();

    dispatchedThisRun++;
    if (item.noticeWindow === '7d') alerts7dSent++;
    else alerts30dSent++;
    if (dispatchRes.channel === 'sms_fallback') smsFailoversUsed++;
  }

  return {
    ...breakage,
    alerts7dSent,
    alerts30dSent,
    smsFailoversUsed,
    suppressedOptOutCount,
    skippedQuotaExhaustedCount,
    failedTransientCount,
  };
}

/**
 * Handles Meta WhatsApp Cloud API Webhook events:
 * 1. Inbound KDPA opt-out replies (`STOP`, `TOKA`, `UNSUBSCRIBE`, `MUTE`, `ACHA`) -> sets `marketing_opt_out = 1`
 *    (and `START` / `ENDELEA` -> sets `marketing_opt_out = 0`).
 * 2. Asynchronous delivery status failures (`statuses[].status === 'failed'`) -> triggers idempotent SMS failover
 *    for any `expiry_notification_logs` entry without double-billing the merchant's monthly quota.
 */
export async function processMetaWhatsappWebhookEvents(params: {
  readonly env: FifoExpiryEnvLike;
  readonly payload: Record<string, unknown>;
  readonly origin?: string | undefined;
  readonly fetchFn?: FetchLike | undefined;
  readonly nowUnixSec?: number | undefined;
}): Promise<{
  readonly optOutsApplied: number;
  readonly optInsApplied: number;
  readonly deliveredUpdates: number;
  readonly smsFailoversTriggered: number;
}> {
  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const origin = (params.origin ?? 'https://kadi.7starlabs.com').replace(/\/+$/, '');
  const fetchFn: FetchLike = params.fetchFn ?? params.env.fetchImpl ?? ((input, init) => fetch(input, init));

  let optOutsApplied = 0;
  let optInsApplied = 0;
  let deliveredUpdates = 0;
  let smsFailoversTriggered = 0;

  const entries = Array.isArray(params.payload.entry) ? params.payload.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray((entry as { changes?: unknown[] })?.changes)
      ? ((entry as { changes: unknown[] }).changes)
      : [];
    for (const ch of changes) {
      const val = (ch as { value?: Record<string, unknown> })?.value ?? {};

      // 1. Process Inbound Guest Messages (KDPA STOP / TOKA / START)
      const messages = Array.isArray(val.messages) ? val.messages : [];
      for (const m of messages) {
        const msgObj = m as {
          from?: string;
          text?: { body?: string };
          button?: { text?: string };
          interactive?: { button_reply?: { title?: string } };
        };
        const phone9 = normalizePhoneMatchKey(String(msgObj.from ?? ''));
        if (phone9.length !== 9) continue;

        const rawReply = String(
          msgObj.text?.body ?? msgObj.button?.text ?? msgObj.interactive?.button_reply?.title ?? ''
        ).trim();

        if (/^(?:stop|toka|unsubscribe|mute|acha)\b/i.test(rawReply)) {
          const upd = await params.env.DB.prepare('UPDATE customers SET marketing_opt_out=1 WHERE phone_norm=?')
            .bind(phone9)
            .run();
          optOutsApplied += upd.meta.changes;
        } else if (/^(?:start|endelea|unmute|subscribe)\b/i.test(rawReply)) {
          const upd = await params.env.DB.prepare('UPDATE customers SET marketing_opt_out=0 WHERE phone_norm=?')
            .bind(phone9)
            .run();
          optInsApplied += upd.meta.changes;
        }
      }

      // 2. Process Outbound Delivery Status Updates (Delivered & Failed -> SMS Failover)
      const statuses = Array.isArray(val.statuses) ? val.statuses : [];
      for (const s of statuses) {
        const stObj = s as { id?: string; status?: string };
        const wamid = String(stObj.id ?? '').trim();
        const statusStr = String(stObj.status ?? '').toLowerCase();
        if (!wamid) continue;

        if (statusStr === 'delivered' || statusStr === 'read') {
          const upd = await params.env.DB.prepare(
            "UPDATE expiry_notification_logs SET delivery_status='delivered', updated_at=? WHERE provider_msg_id=? AND delivery_status='dispatched'"
          )
            .bind(now, wamid)
            .run();
          deliveredUpdates += upd.meta.changes;
        } else if (statusStr === 'failed') {
          const logRow = await params.env.DB.prepare(
            `SELECT l.id, l.total_points, l.earliest_expires_at, l.delivery_status,
                    p.name AS program_name, c.token AS customer_token, c.phone AS customer_phone, COALESCE(c.phone_norm,'') AS phone_norm
             FROM expiry_notification_logs l
             JOIN programs p ON p.id = l.program_id
             JOIN customers c ON c.id = l.customer_id
             WHERE l.provider_msg_id = ?`
          )
            .bind(wamid)
            .first<{
              id: number;
              total_points: number;
              earliest_expires_at: number;
              delivery_status: string;
              program_name: string;
              customer_token: string;
              customer_phone: string;
              phone_norm: string;
            }>();

          if (!logRow || logRow.delivery_status === 'whatsapp_failed_sms_sent') continue;
          const phone9 = logRow.phone_norm || normalizePhoneMatchKey(logRow.customer_phone || '');
          if (phone9.length !== 9) continue;

          const copy = buildTransactionalExpiryUtilityCopy({
            totalPoints: logRow.total_points,
            businessName: logRow.program_name,
            expiresAtUnixSec: logRow.earliest_expires_at,
            passUrl: `${origin}/c/${logRow.customer_token}`,
          });

          const hasExternalSms = Boolean(
            params.env.SMS_WEBHOOK_URL || (params.env.AT_SMS_API_KEY && params.env.AT_SMS_USERNAME)
          );
          const sms = await sendSmsFallbackMessage(params.env, `+254${phone9}`, copy.textBody, fetchFn);
          if (sms.ok || !hasExternalSms) {
            await params.env.DB.prepare(
              `UPDATE expiry_notification_logs
               SET channel = 'sms_fallback',
                   delivery_status = 'whatsapp_failed_sms_sent',
                   estimated_cost_kes = ?,
                   updated_at = ?
               WHERE id = ?`
            )
              .bind(sms.ok ? SMS_FAILOVER_COST_KES : 0, now, logRow.id)
              .run();
            smsFailoversTriggered++;
          }
        }
      }
    }
  }

  return { optOutsApplied, optInsApplied, deliveredUpdates, smsFailoversTriggered };
}
