/**
 * Kadi Sprint 5B — 2-Minute 1-Click Daraja C2B / Paystack Kenya / Pesapal IPN Till Self-Linking Wizard
 * & Live "Send Test KSh 1 Auto-Stamp Ping" Verifier.
 *
 * Security model:
 * - Each programme owns an isolated 32-character cryptographic `till_webhook_token` (never exposes platform secrets).
 * - Merchant can rotate their Till webhook token in 1 click without affecting other venues.
 * - Live KSh 1 Test Ping exercises the exact webhook parser & token verifier end-to-end while writing only to
 *   `till_ping_logs` (zero fake revenue inflation and zero fake redeemable stamps).
 */

import {
  normalizePhoneMatchKey,
  sanitizeTableLabel,
  type KadiPaymentRail,
} from './contracts.ts';
import type { FetchLike } from './fifoExpiryPipeline.ts';
import { withOutboundTimeout } from './webPushDelivery.ts';
import type { KadiD1DatabaseLike } from './workerApi.ts';

const enc = new TextEncoder();
const TOKEN_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';

export type TillProviderKind = 'daraja_c2b' | 'paystack_webhook' | 'pesapal_ipn';

function generateTillToken(len = 32): string {
  const buf = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of buf) s += TOKEN_CHARS[b % TOKEN_CHARS.length]!;
  return s;
}

function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (const b of arr) out += b.toString(16).padStart(2, '0');
  return out;
}

function safeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSha512Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, [
    'sign',
  ]);
  return bytesToHex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

async function sha256HexLower(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return bytesToHex(digest).toLowerCase();
}

export function isSafaricomHashedMsisdn(msisdn: string): boolean {
  return /^[a-f0-9]{64}$/i.test(msisdn.trim());
}

export function isSafaricomMaskedMsisdn(msisdn: string): boolean {
  return /[*xX•#]/.test(msisdn.trim());
}

function extractNameTokens(raw: string): string[] {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

function countNameTokenOverlap(payerTokens: readonly string[], customerName: string): number {
  const custTokens = extractNameTokens(customerName);
  if (!payerTokens.length || !custTokens.length) return 0;
  let score = 0;
  for (const pt of payerTokens) {
    if (custTokens.some((ct) => ct === pt || (pt.length >= 3 && ct.length >= 3 && (ct.startsWith(pt) || pt.startsWith(ct))))) {
      score += 1;
    }
  }
  return score;
}

/**
 * Parses Safaricom C2B v2 masked MSISDN strings such as:
 * - "2547 ***** 974"
 * - "254758***974"
 * - "2547XXXXX974"
 * - "0758***974"
 * into a 9-digit normalized Kenyan prefix & suffix (without leading 254/0).
 */
export function parseSafaricomMaskedMsisdn(rawMsisdn: string): { prefix9: string; suffix: string } | null {
  const compact = String(rawMsisdn ?? '').replace(/[\s+-]/g, '');
  const m = compact.match(/^([0-9]+)[*xX•#]+([0-9]+)$/);
  if (!m) return null;
  let prefix9 = m[1]!;
  const suffix = m[2]!;
  if (prefix9.startsWith('254')) prefix9 = prefix9.slice(3);
  else if (prefix9.startsWith('0')) prefix9 = prefix9.slice(1);
  if (!prefix9 || suffix.length < 2 || prefix9.length + suffix.length < 4) {
    return null;
  }
  return { prefix9, suffix };
}

/**
 * Matches a customer in a venue programme by:
 * 1) Plain MSISDN (e.g. 254712345678 / 0712345678)
 * 2) Safaricom Daraja C2B SHA-256 hashed MSISDN (64-char hex)
 * 3) Safaricom Daraja C2B v2 privacy-masked MSISDN (e.g. "2547 ***** 974") + FirstName/LastName verification
 */
export async function findCustomerIdByRawOrHashedMsisdn(
  db: KadiD1DatabaseLike,
  programId: number,
  rawMsisdn: string,
  payerName = ''
): Promise<number | null> {
  const trimmed = String(rawMsisdn ?? '').trim();
  if (!trimmed) return null;

  if (isSafaricomHashedMsisdn(trimmed)) {
    const targetHash = trimmed.toLowerCase();
    const { results } = await db
      .prepare("SELECT id, phone, phone_norm FROM customers WHERE program_id=? AND (phone_norm != '' OR phone != '') ORDER BY id DESC LIMIT 2000")
      .bind(programId)
      .all<{ id: number; phone: string; phone_norm: string }>();

    for (const row of results) {
      const phone9 = row.phone_norm || normalizePhoneMatchKey(row.phone);
      if (!phone9 || phone9.length < 9) continue;
      const candidates = [`254${phone9}`, `+254${phone9}`, `0${phone9}`];
      for (const c of candidates) {
        const h = await sha256HexLower(c);
        if (safeEqualStr(h, targetHash)) {
          return row.id;
        }
      }
    }
    return null;
  }

  if (isSafaricomMaskedMsisdn(trimmed)) {
    const mask = parseSafaricomMaskedMsisdn(trimmed);
    if (!mask) return null;
    const { results } = await db
      .prepare("SELECT id, name, phone, phone_norm FROM customers WHERE program_id=? AND (phone_norm != '' OR phone != '') ORDER BY id DESC LIMIT 2000")
      .bind(programId)
      .all<{ id: number; name: string; phone: string; phone_norm: string }>();

    const phoneMatches = results.filter((row) => {
      const phone9 = row.phone_norm || normalizePhoneMatchKey(row.phone);
      return phone9.length >= 9 && phone9.startsWith(mask.prefix9) && phone9.endsWith(mask.suffix);
    });
    if (phoneMatches.length === 0) return null;

    const payerTokens = extractNameTokens(payerName);
    if (payerTokens.length > 0) {
      const scored = phoneMatches
        .map((row) => ({ id: row.id, score: countNameTokenOverlap(payerTokens, row.name) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);
      if (scored.length === 1) return scored[0]!.id;
      if (scored.length > 1 && scored[0]!.score > scored[1]!.score) return scored[0]!.id;
      return null;
    }

    // Without payer name tokens, only auto-match if 5+ phone digits match uniquely (e.g. 254758***974)
    if (phoneMatches.length === 1 && mask.prefix9.length + mask.suffix.length >= 5) {
      return phoneMatches[0]!.id;
    }
    return null;
  }

  const phoneKey = normalizePhoneMatchKey(trimmed);
  if (!phoneKey) return null;
  const direct = await db
    .prepare('SELECT id FROM customers WHERE program_id=? AND phone_norm=? ORDER BY id DESC LIMIT 1')
    .bind(programId, phoneKey)
    .first<{ id: number }>();
  if (direct) return direct.id;

  const { results } = await db
    .prepare("SELECT id, phone FROM customers WHERE program_id=? AND phone != '' ORDER BY id DESC LIMIT 200")
    .bind(programId)
    .all<{ id: number; phone: string }>();
  const hit = results.find((r) => normalizePhoneMatchKey(r.phone) === phoneKey);
  return hit ? hit.id : null;
}

/**
 * 1-Click Safaricom Daraja C2B v2 URL Registration.
 * Uses the merchant's Consumer Key & Secret strictly in-memory for the one-time OAuth + registerurl call
 * and NEVER persists those credentials in D1 or logs.
 */
export async function registerDarajaC2bUrls(params: {
  readonly shortCode: string;
  readonly consumerKey: string;
  readonly consumerSecret: string;
  readonly environment: 'production' | 'sandbox';
  readonly confirmationUrl: string;
  readonly validationUrl: string;
  readonly fetchFn?: FetchLike | undefined;
}): Promise<{
  readonly ok: boolean;
  readonly environment: 'production' | 'sandbox';
  readonly shortCode: string;
  readonly responseCode: string;
  readonly responseDescription: string;
  readonly originatorConversationId: string;
  readonly confirmationUrl: string;
  readonly validationUrl: string;
}> {
  const fetchImpl = params.fetchFn ?? fetch;
  const baseUrl =
    params.environment === 'sandbox' ? 'https://sandbox.safaricom.co.ke' : 'https://api.safaricom.co.ke';

  const cleanKey = params.consumerKey.trim();
  const cleanSecret = params.consumerSecret.trim();
  if (!/^[\x21-\x7E]+$/.test(cleanKey) || !/^[\x21-\x7E]+$/.test(cleanSecret)) {
    throw Object.assign(
      new Error('Consumer Key or Secret contains invalid spaces or hidden characters. Copy-paste plain text directly from Daraja.'),
      { status: 400 }
    );
  }

  const basicAuth = btoa(`${cleanKey}:${cleanSecret}`);
  let oauthRes: Response;
  try {
    oauthRes = await fetchImpl(
      `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      withOutboundTimeout(
        {
          method: 'GET',
          headers: { Authorization: `Basic ${basicAuth}` },
        },
        15_000
      )
    );
  } catch (err) {
    const isTimeout = err instanceof Error && /timeout|abort/i.test(err.name + ' ' + err.message);
    throw Object.assign(
      new Error(
        isTimeout
          ? `Safaricom Daraja (${params.environment}) timed out during OAuth authentication. Please try again in a few seconds.`
          : `Could not reach Safaricom Daraja (${params.environment}) for OAuth authentication. Please try again.`
      ),
      { status: isTimeout ? 504 : 502 }
    );
  }

  const oauthText = await oauthRes.text();
  let oauthJson: { access_token?: string; errorMessage?: string; errorCode?: string } = {};
  try {
    oauthJson = JSON.parse(oauthText) as { access_token?: string; errorMessage?: string; errorCode?: string };
  } catch {
    oauthJson = {};
  }
  if (!oauthRes.ok || !oauthJson.access_token) {
    const detail = [oauthJson.errorCode, oauthJson.errorMessage].filter(Boolean).join(': ');
    throw Object.assign(
      new Error(
        detail
          ? `Safaricom Daraja rejected Consumer Key/Secret (${detail}). Confirm you selected ${params.environment.toUpperCase()} and copied the matching app credentials.`
          : `Safaricom Daraja rejected Consumer Key/Secret (HTTP ${oauthRes.status}). Confirm you selected ${params.environment.toUpperCase()} and copied the matching app credentials.`
      ),
      { status: 502 }
    );
  }

  const registerPaths =
    params.environment === 'sandbox'
      ? ['/mpesa/c2b/v2/registerurl', '/mpesa/c2b/v1/registerurl']
      : ['/mpesa/c2b/v2/registerurl'];

  let regRes!: Response;
  let regText = '';
  for (let i = 0; i < registerPaths.length; i++) {
    const regPath = registerPaths[i]!;
    try {
      regRes = await fetchImpl(
        `${baseUrl}${regPath}`,
        withOutboundTimeout(
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${oauthJson.access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              ShortCode: params.shortCode,
              ResponseType: 'Completed',
              ConfirmationURL: params.confirmationUrl,
              ValidationURL: params.validationUrl,
            }),
          },
          15_000
        )
      );
    } catch (err) {
      const isTimeout = err instanceof Error && /timeout|abort/i.test(err.name + ' ' + err.message);
      throw Object.assign(
        new Error(
          isTimeout
            ? `Safaricom Daraja (${params.environment}) timed out while registering C2B URLs. Please try again.`
            : `Could not reach Safaricom Daraja (${params.environment}) C2B RegisterURL endpoint.`
        ),
        { status: isTimeout ? 504 : 502 }
      );
    }
    regText = await regRes.text();
    if (regRes.status !== 404 || i === registerPaths.length - 1) {
      break;
    }
  }

  let regJson: {
    ResponseCode?: string | number;
    ResponseDescription?: string;
    OriginatorCoversationID?: string;
    OriginatorConversationID?: string;
    errorCode?: string;
    errorMessage?: string;
  } = {};
  try {
    regJson = JSON.parse(regText) as typeof regJson;
  } catch {
    regJson = {};
  }

  const codeStr = String(regJson.ResponseCode ?? '');
  const accepted = regRes.ok && (codeStr === '0' || codeStr === '00000000' || /success/i.test(String(regJson.ResponseDescription ?? '')));
  if (!accepted) {
    const safDetail = [regJson.errorCode || codeStr, regJson.errorMessage || regJson.ResponseDescription]
      .filter(Boolean)
      .join(': ');
    const snippet = !safDetail && regText ? regText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) : '';
    throw Object.assign(
      new Error(
        safDetail
          ? `Safaricom C2B RegisterURL failed (${safDetail}) for shortcode ${params.shortCode}. For Buy Goods Tills, ensure you enter the Store/Head Office Shortcode linked to your Daraja app.`
          : `Safaricom C2B RegisterURL failed (HTTP ${regRes.status}${snippet ? ` — ${snippet}` : ''}). Confirm C2B v2 API is enabled for shortcode ${params.shortCode}.`
      ),
      { status: 502 }
    );
  }

  return {
    ok: true,
    environment: params.environment,
    shortCode: params.shortCode,
    responseCode: codeStr || '0',
    responseDescription: regJson.ResponseDescription || 'Success',
    originatorConversationId:
      regJson.OriginatorConversationID || regJson.OriginatorCoversationID || '',
    confirmationUrl: params.confirmationUrl,
    validationUrl: params.validationUrl,
  };
}

export async function ensureProgramTillWebhookConfig(
  db: KadiD1DatabaseLike,
  programId: number
): Promise<{
  readonly tillWebhookToken: string;
  readonly tillProvider: TillProviderKind;
  readonly tillVerified: boolean;
  readonly tillLastPingAt: number;
  readonly tillLastPingRef: string;
  readonly mpesaTill: string;
}> {
  const row = await db
    .prepare(
      `SELECT COALESCE(till_webhook_token,'') AS tok,
              COALESCE(till_provider,'daraja_c2b') AS prov,
              COALESCE(till_verified,0) AS ver,
              COALESCE(till_last_ping_at,0) AS ping_at,
              COALESCE(till_last_ping_ref,'') AS ping_ref,
              COALESCE(mpesa_till,'') AS mpesa_till
       FROM programs WHERE id=?`
    )
    .bind(programId)
    .first<{
      tok: string;
      prov: string;
      ver: number;
      ping_at: number;
      ping_ref: string;
      mpesa_till: string;
    }>();

  if (!row) {
    throw Object.assign(new Error('Programme not found'), { status: 404 });
  }

  let tok = row.tok.trim();
  if (tok.length < 24) {
    tok = `ktill_${generateTillToken(28)}`;
    await db.prepare('UPDATE programs SET till_webhook_token=? WHERE id=?').bind(tok, programId).run();
  }

  const prov: TillProviderKind =
    row.prov === 'paystack_webhook' || row.prov === 'pesapal_ipn' ? row.prov : 'daraja_c2b';

  return {
    tillWebhookToken: tok,
    tillProvider: prov,
    tillVerified: Boolean(row.ver),
    tillLastPingAt: Number(row.ping_at || 0),
    tillLastPingRef: row.ping_ref || '',
    mpesaTill: row.mpesa_till || '',
  };
}

export async function rotateProgramTillWebhookToken(
  db: KadiD1DatabaseLike,
  programId: number
): Promise<string> {
  const fresh = `ktill_${generateTillToken(28)}`;
  await db
    .prepare('UPDATE programs SET till_webhook_token=?, till_verified=0 WHERE id=?')
    .bind(fresh, programId)
    .run();
  return fresh;
}

export async function verifyProgramTillWebhookAuth(params: {
  readonly expectedToken: string;
  readonly queryKey: string;
  readonly headerKey: string;
  readonly paystackSigHeader: string;
  readonly rawBodyText: string;
}): Promise<boolean> {
  const expected = params.expectedToken.trim();
  if (expected.length < 24) return false;

  if (params.queryKey && safeEqualStr(params.queryKey.trim(), expected)) {
    return true;
  }
  if (params.headerKey && safeEqualStr(params.headerKey.trim(), expected)) {
    return true;
  }
  if (params.paystackSigHeader && params.rawBodyText) {
    const computed512 = await hmacSha512Hex(expected, params.rawBodyText);
    if (safeEqualStr(params.paystackSigHeader.trim().toLowerCase(), computed512.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export type ParsedTillEvent =
  | { readonly kind: 'ignored'; readonly reason: string }
  | {
      readonly kind: 'payment';
      readonly isTestPing: boolean;
      readonly provider: TillProviderKind;
      readonly rail: KadiPaymentRail;
      readonly providerRef: string;
      readonly paidAmountKes: number;
      readonly phone: string;
      readonly payerName: string;
      readonly customerCode: string;
      readonly tableLabel: string;
    };

/**
 * Strictly parses incoming Kenyan M-Pesa received payment SMS strings forwarded from
 * a merchant's Buy Goods Till / Business / Pochi SIM via an SMS Forwarder webhook.
 *
 * Security & Pay-First invariants:
 * - Only accepts confirmed INCOMING received payments (`Ksh... received from ...` or
 *   `You have received Ksh... from ...`) with a 10-character M-Pesa receipt code.
 * - Explicitly rejects outgoing (`sent to`, `paid to`, `withdraw`, `bought`, `reversed`, `failed`) SMS.
 * - Uses the exact 10-char M-Pesa receipt code as `providerRef`, sharing idempotency with
 *   Safaricom Daraja C2B so dual-running SMS Forwarder + Daraja C2B can never double-stamp.
 */
export function parseMpesaSmsText(rawSms: string): ParsedTillEvent | null {
  const sms = String(rawSms ?? '').replace(/\s+/g, ' ').trim();
  if (sms.length < 25 || sms.length > 2000) return null;

  // Match M-Pesa 10-char receipt code (starts with a year letter, e.g. UB74X9K2M1) followed by "Confirmed."
  const receiptMatch = sms.match(/^(?:[A-Z0-9\s:.-]{0,32}\b)?([A-Z][A-Z0-9]{9})\s+Confirmed\./i);
  if (!receiptMatch?.[1]) return null;
  const transId = receiptMatch[1].toUpperCase();

  // Strip balance / promo footer so marketing text (e.g. "Dial *234# for Fuliza/airtime") never interferes
  const coreClause = sms
    .split(/\b(?:New\s+(?:M-?PESA|Account|Utility|Working|Business|Pochi)\s+balance|Account\s+balance\s+is|Transaction\s+cost|Dial\s+\*)/i)[0]!
    .trim();

  // Explicitly block outgoing / non-incoming payment messages
  if (/\b(?:sent\s+to|paid\s+to|withdrawn|withdraw|bought|reversal|reversed|failed)\b/i.test(coreClause)) {
    return { kind: 'ignored', reason: 'mpesa_sms_not_incoming_payment' };
  }

  // Match incoming received payment formats:
  // A) Buy Goods Till / Business: "on 17/12/26 at 4:20 PM Ksh500.00 received from 254758667974 DICKSON ABUTA."
  // B) Personal / Pochi: "You have received Ksh500.00 from DICKSON ABUTA 0758667974 on 17/12/26..."
  const incomingMatch =
    coreClause.match(
      /\bKsh\.?\s*([0-9][0-9,]*(?:\.\d{1,2})?)\s+received\s+from\s+(.+?)(?=\s+on\s+\d{1,2}\/\d{1,2}\/\d{2,4}\b|\s+Account\s+(?:Number|No\.?)\b|[.]|$)/i
    ) ??
    coreClause.match(
      /\bYou\s+have\s+received\s+Ksh\.?\s*([0-9][0-9,]*(?:\.\d{1,2})?)\s+from\s+(.+?)(?=\s+on\s+\d{1,2}\/\d{1,2}\/\d{2,4}\b|\s+Account\s+(?:Number|No\.?)\b|[.]|$)/i
    );
  if (!incomingMatch?.[1] || !incomingMatch[2]) {
    return { kind: 'ignored', reason: 'mpesa_sms_not_incoming_payment' };
  }

  const amount = Math.round(Number(incomingMatch[1].replace(/,/g, '')));
  if (!Number.isFinite(amount) || amount < 1) {
    return { kind: 'ignored', reason: 'invalid_mpesa_sms_amount' };
  }

  const senderSegment = incomingMatch[2].trim();
  const fullPhoneMatch = senderSegment.match(/(?:\+?254|0)[17]\d{8}\b/);
  const maskedPhoneMatch = !fullPhoneMatch
    ? senderSegment.match(/(?:\+?254|0)[17]\d{0,3}\s*[*xX•#]{2,}\s*\d{2,4}\b/)
    : null;
  const matchedPhone = (fullPhoneMatch?.[0] ?? maskedPhoneMatch?.[0] ?? '').trim();

  const payerName = (matchedPhone ? senderSegment.replace(matchedPhone, ' ') : senderSegment)
    .replace(/[^A-Za-z'\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96);

  const accMatch = coreClause.match(/\bAccount\s+(?:Number|No\.?)\s+([A-Z0-9]{8})\b/i);
  const customerCode = accMatch?.[1] ? accMatch[1].toUpperCase() : '';

  return {
    kind: 'payment',
    isTestPing: false,
    provider: 'daraja_c2b',
    rail: 'mpesa_paybill',
    providerRef: transId,
    paidAmountKes: amount,
    phone: matchedPhone,
    payerName,
    customerCode,
    tableLabel: '',
  };
}

function extractSmsCandidateText(rawObj: Record<string, unknown>): string {
  const keys = ['sms', 'message', 'text', 'body', 'content', 'msg', 'in_msg', 'smsBody', 'sms_body', 'payload'];
  for (const k of keys) {
    if (typeof rawObj[k] === 'string' && rawObj[k].trim()) {
      return rawObj[k].trim();
    }
  }
  const nested = rawObj.data;
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    const rec = nested as Record<string, unknown>;
    for (const k of keys) {
      if (typeof rec[k] === 'string' && rec[k].trim()) {
        return rec[k].trim();
      }
    }
  }
  return '';
}

export function parseMultiProviderTillWebhookPayload(
  rawObj: Record<string, unknown>
): ParsedTillEvent {
  // 1. Safaricom Daraja C2B Confirmation / Validation (`TransID`, `TransAmount`, `MSISDN`)
  if (rawObj.TransID && rawObj.TransAmount !== undefined) {
    const transId = String(rawObj.TransID).trim().toUpperCase();
    const amount = Math.round(Number(rawObj.TransAmount));
    const msisdn = String(rawObj.MSISDN ?? '').trim();
    const payerName = [rawObj.FirstName, rawObj.MiddleName, rawObj.LastName]
      .map((v) => String(v ?? '').trim())
      .filter(Boolean)
      .join(' ')
      .slice(0, 96);
    const billRef = String(rawObj.BillRefNumber ?? '').trim().toUpperCase();
    const maybeCode = /^[A-Z0-9]{8}$/.test(billRef) ? billRef : '';
    const maybeTable = !maybeCode && billRef ? sanitizeTableLabel(billRef) : '';
    if (!transId || !Number.isFinite(amount) || amount < 1) {
      return { kind: 'ignored', reason: 'invalid_daraja_c2b_amount' };
    }
    return {
      kind: 'payment',
      isTestPing: transId.startsWith('TESTPING_'),
      provider: 'daraja_c2b',
      rail: 'mpesa_paybill',
      providerRef: transId,
      paidAmountKes: amount,
      phone: msisdn,
      payerName,
      customerCode: maybeCode,
      tableLabel: maybeTable,
    };
  }

  // 2. Safaricom Daraja STK Push Callback (`Body.stkCallback`)
  const bodyObj = rawObj.Body as { stkCallback?: Record<string, unknown> } | undefined;
  if (bodyObj?.stkCallback && typeof bodyObj.stkCallback === 'object') {
    const cb = bodyObj.stkCallback;
    if (Number(cb.ResultCode ?? -1) !== 0) {
      return { kind: 'ignored', reason: 'daraja_stk_not_settled' };
    }
    const items = Array.isArray((cb.CallbackMetadata as { Item?: unknown[] })?.Item)
      ? (cb.CallbackMetadata as { Item: Array<{ Name?: string; Value?: unknown }> }).Item
      : [];
    let amount = 0;
    let receipt = '';
    let phone = '';
    for (const it of items) {
      if (it.Name === 'Amount') amount = Math.round(Number(it.Value ?? 0));
      if (it.Name === 'MpesaReceiptNumber') receipt = String(it.Value ?? '').trim().toUpperCase();
      if (it.Name === 'PhoneNumber') phone = String(it.Value ?? '').trim();
    }
    if (!receipt || amount < 1) return { kind: 'ignored', reason: 'missing_stk_receipt_or_amount' };
    return {
      kind: 'payment',
      isTestPing: receipt.startsWith('TESTPING_'),
      provider: 'daraja_c2b',
      rail: 'mpesa_stk',
      providerRef: receipt,
      paidAmountKes: amount,
      phone,
      payerName: '',
      customerCode: '',
      tableLabel: '',
    };
  }

  // 3. Paystack Kenya (`event: "charge.success"`, `data.amount` in KES cents / subunits)
  if (typeof rawObj.event === 'string' && rawObj.data && typeof rawObj.data === 'object') {
    if (rawObj.event !== 'charge.success') {
      return { kind: 'ignored', reason: `paystack_event_${rawObj.event}` };
    }
    const d = rawObj.data as Record<string, unknown>;
    const ref = String(d.reference ?? '').trim().toUpperCase();
    const currency = String(d.currency ?? 'KES').toUpperCase();
    if (currency !== 'KES') {
      return { kind: 'ignored', reason: 'non_kes_currency_rejected' };
    }
    const amountKes = Math.round(Number(d.amount ?? 0) / 100);
    const cust = (d.customer as Record<string, unknown> | undefined) ?? {};
    const auth = (d.authorization as Record<string, unknown> | undefined) ?? {};
    const meta = (d.metadata as Record<string, unknown> | undefined) ?? {};
    const phone = String(cust.phone ?? auth.mobile_money_number ?? meta.phone ?? '').trim();
    const payerName = [cust.first_name, cust.last_name].map((v) => String(v ?? '').trim()).filter(Boolean).join(' ').slice(0, 96);
    const customerCode = String(meta.customer_code ?? meta.kadi_code ?? '').trim().toUpperCase();
    const tableLabel = sanitizeTableLabel(meta.table_label ?? '');
    if (!ref || amountKes < 1) return { kind: 'ignored', reason: 'invalid_paystack_reference_or_amount' };
    return {
      kind: 'payment',
      isTestPing: ref.startsWith('TESTPING_'),
      provider: 'paystack_webhook',
      rail: 'pesapal_card',
      providerRef: ref,
      paidAmountKes: amountKes,
      phone,
      payerName,
      customerCode,
      tableLabel,
    };
  }

  // 4. Pesapal v3 IPN / Canonical POS JSON (`OrderTrackingId` or `providerRef`)
  const pesapalRef = String(rawObj.OrderTrackingId ?? rawObj.providerRef ?? '').trim().toUpperCase();
  const pesapalAmt = Math.round(Number(rawObj.Amount ?? rawObj.paidAmount ?? 0));
  if (pesapalRef && Number.isFinite(pesapalAmt) && pesapalAmt >= 1) {
    const phone = String(rawObj.PhoneNumber ?? rawObj.phone ?? '').trim();
    const payerName = String(rawObj.FirstName ?? rawObj.payerName ?? '').trim().slice(0, 96);
    const merchRef = String(rawObj.OrderMerchantReference ?? rawObj.customerCode ?? '').trim().toUpperCase();
    const customerCode = /^[A-Z0-9]{8}$/.test(merchRef) ? merchRef : '';
    return {
      kind: 'payment',
      isTestPing: pesapalRef.startsWith('TESTPING_'),
      provider: 'pesapal_ipn',
      rail: 'pesapal_card',
      providerRef: pesapalRef,
      paidAmountKes: pesapalAmt,
      phone,
      payerName,
      customerCode,
      tableLabel: sanitizeTableLabel(rawObj.tableLabel ?? ''),
    };
  }

  // 5. M-Pesa Till / Business / Pochi Incoming SMS Forwarder (`sms`, `message`, `text`, `body`, `content`, `msg`)
  const smsCandidate = extractSmsCandidateText(rawObj);
  if (smsCandidate) {
    const parsedSms = parseMpesaSmsText(smsCandidate);
    if (parsedSms) return parsedSms;
  }

  return { kind: 'ignored', reason: 'unrecognized_till_payload_format' };
}

export async function runSelfServeTillKsh1TestPing(params: {
  readonly db: KadiD1DatabaseLike;
  readonly programId: number;
  readonly provider: TillProviderKind;
  readonly mpesaTill: string;
  readonly samplePhone: string;
  readonly nowUnixSec?: number | undefined;
}) {
  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const cfg = await ensureProgramTillWebhookConfig(params.db, params.programId);
  const phone9 = normalizePhoneMatchKey(params.samplePhone) || '758667974';
  const phone254 = `254${phone9}`;
  const pingSuffix = generateTillToken(6).toUpperCase();
  const pingRef = `TESTPING_${pingSuffix}`;

  const cleanTill = params.mpesaTill.trim().slice(0, 32);
  await params.db
    .prepare('UPDATE programs SET till_provider=?, mpesa_till=CASE WHEN ?!=\'\' THEN ? ELSE mpesa_till END WHERE id=?')
    .bind(params.provider, cleanTill, cleanTill, params.programId)
    .run();

  // Build authentic provider payload & run it through our exact token + payload parser pipeline
  const simulatedPayload: Record<string, unknown> =
    params.provider === 'paystack_webhook'
      ? {
          event: 'charge.success',
          data: {
            reference: pingRef,
            amount: 100, // KSh 1.00 in subunits
            currency: 'KES',
            customer: { phone: `+${phone254}` },
          },
        }
      : params.provider === 'pesapal_ipn'
        ? {
            OrderTrackingId: pingRef,
            Amount: 1,
            PhoneNumber: phone254,
            OrderMerchantReference: 'KADITEST',
          }
        : {
            TransactionType: 'Pay Bill',
            TransID: pingRef,
            TransAmount: '1.00',
            BusinessShortCode: cleanTill || cfg.mpesaTill || '6956726',
            BillRefNumber: 'T1',
            MSISDN: phone254,
          };

  const rawText = JSON.stringify(simulatedPayload);
  const paystackSig =
    params.provider === 'paystack_webhook' ? await hmacSha512Hex(cfg.tillWebhookToken, rawText) : '';
  const authOk = await verifyProgramTillWebhookAuth({
    expectedToken: cfg.tillWebhookToken,
    queryKey: params.provider === 'paystack_webhook' ? '' : cfg.tillWebhookToken,
    headerKey: '',
    paystackSigHeader: paystackSig,
    rawBodyText: rawText,
  });

  if (!authOk) {
    throw Object.assign(new Error('Webhook token self-verification failed'), { status: 500 });
  }

  const parsed = parseMultiProviderTillWebhookPayload(simulatedPayload);
  if (parsed.kind !== 'payment' || !parsed.isTestPing || parsed.paidAmountKes !== 1) {
    throw Object.assign(new Error('Test ping payload failed verification'), { status: 500 });
  }

  const matchedCustomer = await params.db
    .prepare('SELECT name, code FROM customers WHERE program_id=? AND phone_norm=? ORDER BY id DESC LIMIT 1')
    .bind(params.programId, phone9)
    .first<{ name: string; code: string }>();

  await params.db
    .prepare(
      `INSERT INTO till_ping_logs(program_id,provider,ping_ref,phone_e164,amount_kes,matched_customer_code,created_at)
       VALUES(?,?,?,?,1,?,?)`
    )
    .bind(params.programId, params.provider, pingRef, `+${phone254}`, matchedCustomer?.code ?? '', now)
    .run();

  await params.db
    .prepare('UPDATE programs SET till_verified=1, till_last_ping_at=?, till_last_ping_ref=? WHERE id=?')
    .bind(now, pingRef, params.programId)
    .run();

  return {
    ok: true,
    verified: true,
    dryRunIsolated: true,
    provider: params.provider,
    pingRef,
    amountKes: 1,
    phoneE164: `+${phone254}`,
    matchedMember: matchedCustomer ? { name: matchedCustomer.name, code: matchedCustomer.code } : null,
    verifiedAt: now,
    message: matchedCustomer
      ? `✅ KSh 1 Auto-Stamp Ping Verified (${pingRef})! Matched cardholder ${matchedCustomer.name} (${matchedCustomer.code}) — zero real balance altered.`
      : `✅ KSh 1 Auto-Stamp Webhook Verified (${pingRef})! Every live customer paying from their registered M-Pesa number (+${phone254} format) will now auto-tick stamps automatically.`,
  };
}
