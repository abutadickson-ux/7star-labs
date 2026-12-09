import {
  asTenantId,
  isValidWhatsAppSenderId,
  isWhatsAppBsuid,
  normalizePhoneE164,
  normalizeWhatsAppSenderId,
  type AuthPrincipal,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { hmacSha256Hex, randomHex, sha256Hex, timingSafeEqualStr } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getTenantClientOrigin, resolveTenantBySlugOrHost } from './domainService.ts';
import { processDueOutboxEvents } from './outboxWorker.ts';
import { inspectAndEnforcePromptShield } from './promptShieldService.ts';
import { generateEdgeConciergeAnswer } from './publicAgentService.ts';
import { resolveTenantWhatsAppToken } from './tenantTokenService.ts';
import { notifyStaffInboxMessage, notifyStaffSecurityAlert } from './webPushService.ts';

const INGRESS_BACKOFF_SECONDS = [10, 30, 90, 300, 900, 1800] as const;
const STALE_FORWARDING_LEASE_MS = 120_000;
const STALE_MESSAGE_MAX_AGE_SEC = 300;
const IGNORED_META_TYPES = new Set([
  'reaction',
  'unsupported',
  'system',
  'revoke',
  'ephemeral',
  'edit',
]);

const OPT_OUT_PATTERN = /^(STOP|UNSUBSCRIBE|OPTOUT|OPT OUT|STOP PROMOS|CANCEL PROMOS)[.!?\s]*$/i;
const OPT_IN_PATTERN = /^(START|SUBSCRIBE|OPTIN|OPT IN)[.!?\s]*$/i;

interface MetaMessage {
  id?: string;
  from?: string;
  from_user_id?: string;
  timestamp?: string | number;
  type?: string;
  errors?: unknown[];
  request_welcome?: Record<string, unknown>;
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string; description?: string };
  };
  image?: { id?: string; mime_type?: string; sha256?: string; caption?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  location?: { latitude?: number; longitude?: number; name?: string };
}

interface MetaStatus {
  id?: string;
  status?: string;
  recipient_id?: string;
  errors?: Array<{ code?: number; title?: string; message?: string }>;
}

interface MetaContact {
  wa_id?: string;
  user_id?: string;
  profile?: { name?: string; username?: string };
}

interface MetaChangeValue {
  messaging_product?: string;
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  contacts?: MetaContact[];
  messages?: MetaMessage[];
  statuses?: MetaStatus[];
}

interface MetaWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: MetaChangeValue;
    }>;
  }>;
}

interface TenantIngressRow {
  id: string;
  slug: string;
  business_name: string;
  whatsapp_verify_token: string;
  whatsapp_upstream_url: string;
  whatsapp_phone_number_id: string;
  whatsapp_token_enc?: string;
  max_ai_turns_per_min?: number;
  is_throttled?: number;
  throttle_reason?: string;
}

interface GuestLookupRow {
  id: string;
  full_name: string;
  ai_paused_until: string | null;
  marketing_opt_out: number;
}

function extractMessageText(msg: MetaMessage): string {
  const type = String(msg.type || 'text').toLowerCase();
  if (type === 'request_welcome') return 'Open Main Menu';
  if (type === 'text') return String(msg.text?.body || '').trim();
  if (type === 'interactive') {
    const reply = msg.interactive?.button_reply || msg.interactive?.list_reply;
    return String(reply?.title || reply?.id || '').trim();
  }
  if (type === 'button') return String(msg.button?.text || msg.button?.payload || '').trim();
  if (type === 'image') return String(msg.image?.caption || '[Image received]').trim();
  if (type === 'video') return String(msg.video?.caption || '[Video received]').trim();
  if (type === 'document') {
    const cap = msg.document?.caption?.trim();
    const fn = msg.document?.filename?.trim();
    return cap || (fn ? `[Document: ${fn}]` : '[Document received]');
  }
  if (type === 'audio' || type === 'voice') return '[Voice note received]';
  if (type === 'location') {
    const loc = msg.location;
    if (loc?.name) return `[Location: ${loc.name}]`;
    if (loc?.latitude !== undefined && loc?.longitude !== undefined) {
      return `[Location: ${loc.latitude}, ${loc.longitude}]`;
    }
    return '[Location shared]';
  }
  return `[${type} message]`;
}

function mapMetaDeliveryStatus(raw?: string): 'sent' | 'delivered' | 'read' | 'failed' | null {
  const s = String(raw || '').toLowerCase();
  if (s === 'sent' || s === 'delivered' || s === 'read' || s === 'failed') return s;
  return null;
}

async function sendMetaComplianceConfirmation(
  env: AppEnv,
  params: {
    tenantId: string;
    guestId: string | null;
    phoneNumberId: string;
    recipient: string;
    body: string;
    nowIso: string;
    encryptedToken?: string;
  },
  fetchImpl?: typeof fetch
): Promise<void> {
  const resolved = await resolveTenantWhatsAppToken(env, params.tenantId, params.encryptedToken);
  const metaToken = resolved.token;
  const phoneNumId = params.phoneNumberId.trim();
  if (!metaToken || !phoneNumId || !params.recipient) return;

  const fetchFn = fetchImpl ?? fetch;
  const graphVer = env.META_GRAPH_VERSION || 'v22.0';
  const targetRecipient = isWhatsAppBsuid(params.recipient)
    ? { recipient: params.recipient }
    : { to: params.recipient };

  let deliveryStatus: 'sent' | 'failed' = 'failed';
  let metaMessageId = '';
  let errorMessage = '';

  try {
    const res = await fetchFn(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${metaToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          ...targetRecipient,
          type: 'text',
          text: {
            preview_url: false,
            body: params.body,
          },
        }),
        signal: AbortSignal.timeout(5_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };
    if (res.ok) {
      deliveryStatus = 'sent';
      metaMessageId = String(json.messages?.[0]?.id || '');
    } else {
      errorMessage = String(json.error?.message || `Meta Graph HTTP ${res.status}`).slice(0, 240);
    }
  } catch (err) {
    errorMessage = err instanceof Error ? err.message.slice(0, 240) : 'Meta Graph compliance reply error';
  }

  const replyRowId = `wmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO whatsapp_messages (
       id, tenant_id, guest_id, phone_e164, direction, sender_type, external_message_id,
       message_type, body, delivery_status, error_message, created_at
     ) VALUES (?, ?, ?, ?, 'outbound', 'system', ?, 'text', ?, ?, ?, ?)`
  )
    .bind(
      replyRowId,
      params.tenantId,
      params.guestId,
      params.recipient,
      metaMessageId,
      params.body,
      deliveryStatus,
      errorMessage,
      params.nowIso
    )
    .run();
}

export async function verifyMetaWebhookChallenge(
  env: AppEnv,
  tenantSlug: string,
  mode: string,
  verifyToken: string,
  challenge: string
): Promise<string> {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, whatsapp_verify_token
     FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
  )
    .bind(tenantSlug)
    .first<{ id: string; slug: string; whatsapp_verify_token: string }>();

  if (!tenant || !tenant.whatsapp_verify_token) {
    throw new AppError(403, 'META_VERIFY_FAILED', 'Webhook verification token is not configured for this venue.');
  }

  if (mode !== 'subscribe' || !challenge || !(await timingSafeEqualStr(verifyToken, tenant.whatsapp_verify_token))) {
    throw new AppError(403, 'META_VERIFY_FAILED', 'Invalid Meta webhook verification challenge.');
  }

  return challenge;
}

export interface MetaIngressResult {
  tenantSlug: string;
  enqueuedForAi: number;
  pausedForHuman: number;
  optOutsHandled: number;
  optInsHandled: number;
  deduplicated: number;
  statusesUpdated: number;
  droppedErrors: number;
  droppedIgnoredTypes: number;
  droppedEchoes: number;
  droppedStale: number;
  blockedPromptInjections: number;
  droppedBlockedSenders: number;
  bsuidSenders: number;
  welcomeRequests: number;
  upstreamConfigured: boolean;
}

export async function handleMetaCloudIngress(
  env: AppEnv,
  tenantSlug: string,
  rawBodyText: string,
  signatureHeader: string,
  meta: RequestMeta,
  options?: {
    ctx?: { waitUntil(promise: Promise<unknown>): void };
    nowMs?: number;
    skipStaleCheck?: boolean;
    rawBodyBytes?: Uint8Array;
    pushFetchImpl?: typeof fetch;
    metaFetchImpl?: typeof fetch;
  }
): Promise<MetaIngressResult> {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, whatsapp_verify_token, whatsapp_upstream_url, whatsapp_phone_number_id,
            whatsapp_token_enc, max_ai_turns_per_min, is_throttled, throttle_reason
     FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
  )
    .bind(tenantSlug)
    .first<TenantIngressRow>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', `Venue '${tenantSlug}' was not found.`);
  }

  // Enforce X-Hub-Signature-256 HMAC verification whenever META_APP_SECRET is bound,
  // and fail CLOSED in production if META_APP_SECRET is missing.
  const appSecret = (env.META_APP_SECRET ?? '').trim();
  if (!appSecret && (env.ENVIRONMENT ?? '').trim().toLowerCase() === 'production') {
    logEvent('error', 'meta_hmac_secret_missing', {
      tenantSlug,
      requestId: meta.requestId,
    });
    throw new AppError(
      503,
      'WEBHOOK_SIGNATURE_UNCONFIGURED',
      'Meta webhook HMAC secret is not configured for production.'
    );
  }
  if (appSecret) {
    const provided = signatureHeader.trim().toLowerCase();
    if (!provided.startsWith('sha256=')) {
      console.warn(
        JSON.stringify({
          event: 'meta_hmac_missing_header',
          tenantSlug,
          requestId: meta.requestId,
        })
      );
      throw new AppError(401, 'INVALID_META_SIGNATURE', 'Missing or malformed X-Hub-Signature-256 header.');
    }
    const signInput = options?.rawBodyBytes ?? rawBodyText;
    const expected = `sha256=${await hmacSha256Hex(appSecret, signInput)}`;
    if (!(await timingSafeEqualStr(provided, expected))) {
      console.warn(
        JSON.stringify({
          event: 'meta_hmac_mismatch',
          tenantSlug,
          requestId: meta.requestId,
          secretLen: appSecret.length,
          looksLikeMetaAppSecretHex32: /^[0-9a-f]{32}$/i.test(appSecret),
          hadOuterWhitespace: appSecret.length !== (env.META_APP_SECRET ?? '').length,
          bodyByteLength: options?.rawBodyBytes?.byteLength ?? rawBodyText.length,
        })
      );
      throw new AppError(401, 'INVALID_META_SIGNATURE', 'Meta webhook HMAC signature verification failed.');
    }
  }

  // Stage 3 Quota + Stage 2 Scale: Per-tenant edge burst rate limiter (uses tenant plan RPM when configured)
  const configuredRpm = Number(tenant.max_ai_turns_per_min ?? 0);
  const fallbackRpm = Math.max(1, Number.parseInt(env.WHATSAPP_TENANT_RPM ?? '240', 10) || 240);
  const tenantBurstLimit =
    Number.isFinite(configuredRpm) && configuredRpm >= 5 ? Math.min(configuredRpm, fallbackRpm) : fallbackRpm;
  const ingressRl = await checkRateLimit(env.RATE_LIMIT_KV, `wa_ingress:${tenant.id}`, tenantBurstLimit, 60);
  if (!ingressRl.allowed) {
    const retryAfterSec = Math.max(1, ingressRl.resetAtEpochSec - Math.floor(Date.now() / 1000));
    logEvent('warn', 'whatsapp_ingress_tenant_rate_limited', {
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      limit: ingressRl.limit,
      retryAfterSec,
      requestId: meta.requestId,
    });
    throw new AppError(
      429,
      'TENANT_INGRESS_RATE_LIMITED',
      `WhatsApp ingress burst limit exceeded for venue '${tenant.slug}'. Retry shortly.`,
      { retryAfterSec, limitPerMinute: ingressRl.limit }
    );
  }

  let payload: MetaWebhookPayload;
  try {
    payload = JSON.parse(rawBodyText) as MetaWebhookPayload;
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Meta webhook body must be valid JSON.');
  }

  const nowMs = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowMs).toISOString();

  const summary: MetaIngressResult = {
    tenantSlug: tenant.slug,
    enqueuedForAi: 0,
    pausedForHuman: 0,
    optOutsHandled: 0,
    optInsHandled: 0,
    deduplicated: 0,
    statusesUpdated: 0,
    droppedErrors: 0,
    droppedIgnoredTypes: 0,
    droppedEchoes: 0,
    droppedStale: 0,
    blockedPromptInjections: 0,
    droppedBlockedSenders: 0,
    bsuidSenders: 0,
    welcomeRequests: 0,
    upstreamConfigured: Boolean(tenant.whatsapp_upstream_url),
  };

  const inboundPushAlerts: Array<{
    phoneE164: string;
    guestName: string;
    body: string;
    isAiPaused: boolean;
  }> = [];

  const securityPushAlerts: Array<{
    phoneE164: string;
    reasonCode: string;
    excerpt: string;
    riskScore: number;
  }> = [];

  const complianceReplies: Array<{
    guestId: string | null;
    phoneNumberId: string;
    recipient: string;
    body: string;
  }> = [];

  const entries = Array.isArray(payload.entry) ? payload.entry : [];

  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value;
      if (!value || typeof value !== 'object') continue;

      // 1. Reconcile outbound delivery statuses (sent / delivered / read / failed) — NEVER reply!
      if (Array.isArray(value.statuses)) {
        for (const st of value.statuses) {
          const mapped = mapMetaDeliveryStatus(st.status);
          const extId = String(st.id || '').trim();
          if (!mapped || !extId) continue;
          const errText =
            mapped === 'failed' && Array.isArray(st.errors) && st.errors.length > 0
              ? String(st.errors[0]?.title || st.errors[0]?.message || `Meta error ${st.errors[0]?.code ?? ''}`).slice(0, 240)
              : '';
          const upd = await env.DB.prepare(
            `UPDATE whatsapp_messages
             SET delivery_status = ?, error_message = CASE WHEN ? != '' THEN ? ELSE error_message END
             WHERE tenant_id = ? AND external_message_id = ?`
          )
            .bind(mapped, errText, errText, tenant.id, extId)
            .run();
          if ((upd.meta?.changes ?? 0) > 0) {
            summary.statusesUpdated++;
          }
        }
      }

      // 2. Unpack ALL inbound messages in this change batch
      const messages = Array.isArray(value.messages) ? value.messages : [];
      if (messages.length === 0) continue;

      const contactsList = Array.isArray(value.contacts) ? value.contacts : [];
      const contactsByWaId = new Map<string, MetaContact>();
      const contactsByUserId = new Map<string, MetaContact>();
      for (const c of contactsList) {
        if (!c || typeof c !== 'object') continue;
        const waPhone = normalizePhoneE164(String(c.wa_id || ''));
        const userId = normalizeWhatsAppSenderId(String(c.user_id || ''));
        if (waPhone) contactsByWaId.set(waPhone, c);
        if (isWhatsAppBsuid(userId)) contactsByUserId.set(userId, c);
      }

      const displayPhone = normalizePhoneE164(String(value.metadata?.display_phone_number || ''));
      const singleContactFallback = contactsList.length === 1 && messages.length === 1 ? contactsList[0] : undefined;

      for (const msg of messages) {
        if (!msg || typeof msg !== 'object') continue;

        if (Array.isArray(msg.errors) && msg.errors.length > 0) {
          summary.droppedErrors++;
          continue;
        }

        const msgType = String(msg.type || 'text').toLowerCase();
        if (IGNORED_META_TYPES.has(msgType)) {
          summary.droppedIgnoredTypes++;
          continue;
        }

        // Resolve E.164 phone OR Meta v26+ Business-Scoped User ID (BSUID) for WhatsApp Username / phone-privacy guests
        const rawFromPhone = normalizePhoneE164(String(msg.from || ''));
        const rawFromUserId = normalizeWhatsAppSenderId(String(msg.from_user_id || ''));
        const matchedContact =
          (rawFromPhone ? contactsByWaId.get(rawFromPhone) : undefined) ||
          (isWhatsAppBsuid(rawFromUserId) ? contactsByUserId.get(rawFromUserId) : undefined) ||
          singleContactFallback;

        const contactWaPhone = normalizePhoneE164(String(matchedContact?.wa_id || ''));
        const contactUserId = normalizeWhatsAppSenderId(String(matchedContact?.user_id || ''));

        const resolvedPhone = rawFromPhone || contactWaPhone;
        const resolvedBsuid = isWhatsAppBsuid(rawFromUserId)
          ? rawFromUserId
          : isWhatsAppBsuid(contactUserId)
            ? contactUserId
            : '';

        const senderPhone = resolvedPhone || resolvedBsuid;
        if (
          !senderPhone ||
          !isValidWhatsAppSenderId(senderPhone) ||
          (displayPhone && resolvedPhone && resolvedPhone === displayPhone)
        ) {
          summary.droppedEchoes++;
          continue;
        }

        const isBsuidOnly = !resolvedPhone && Boolean(resolvedBsuid);
        if (isBsuidOnly) {
          summary.bsuidSenders++;
        }
        if (msgType === 'request_welcome') {
          summary.welcomeRequests++;
        }

        const tsNum = Number(msg.timestamp);
        if (!options?.skipStaleCheck && Number.isFinite(tsNum) && tsNum > 0) {
          if (nowSec - tsNum > STALE_MESSAGE_MAX_AGE_SEC) {
            summary.droppedStale++;
            continue;
          }
        }

        const messageText = extractMessageText(msg);
        if (!messageText) {
          summary.droppedIgnoredTypes++;
          continue;
        }

        const senderName = String(
          matchedContact?.profile?.name ||
            (matchedContact?.profile?.username ? `@${matchedContact.profile.username.replace(/^@/, '')}` : '')
        ).trim();

        // Edge Prompt-Injection Shield & Persistent Blocklist Firewall
        // Runs BEFORE enqueueing or triggering any AI/Meta response so attackers are silenced immediately.
        const shield = await inspectAndEnforcePromptShield(
          env,
          {
            tenantId: asTenantId(tenant.id),
            phoneE164: senderPhone,
            messageText,
            senderName,
          },
          meta
        );
        if (!shield.allowed) {
          if (shield.action === 'auto_blocked_injection') {
            summary.blockedPromptInjections++;
            securityPushAlerts.push({
              phoneE164: senderPhone,
              reasonCode: shield.blockReason ?? 'prompt_injection',
              excerpt: shield.verdict?.sanitizedExcerpt ?? messageText.slice(0, 140),
              riskScore: shield.verdict?.riskScore ?? 100,
            });
          } else {
            summary.droppedBlockedSenders++;
          }
          continue;
        }

        const externalMessageId =
          String(msg.id || '').trim() ||
          `edge_${(await sha256Hex(`${tenant.id}:${senderPhone}:${msg.timestamp ?? ''}:${messageText}`)).slice(0, 24)}`;

        // Look up guest profile by (tenant_id, phone_e164)
        let guest = await env.DB.prepare(
          `SELECT id, full_name, ai_paused_until, marketing_opt_out
           FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
        )
          .bind(tenant.id, senderPhone)
          .first<GuestLookupRow>();

        const isOptOut = OPT_OUT_PATTERN.test(messageText.trim());
        const isOptIn = OPT_IN_PATTERN.test(messageText.trim());
        const didOptIn = Boolean(isOptIn && guest && guest.marketing_opt_out === 1);
        const isAiPaused =
          Number(tenant.is_throttled ?? 0) === 1 ||
          Boolean(guest?.ai_paused_until && Date.parse(guest.ai_paused_until) > nowMs);

        // Determine durable queue disposition
        const queueStatus: 'queued' | 'paused_for_human' | 'opt_out_handled' =
          isOptOut || didOptIn
            ? 'opt_out_handled'
            : isAiPaused
              ? 'paused_for_human'
              : 'queued';

        // Build lossless single-message Meta-shaped envelope preserving wa_id, BSUID user_id, and username
        const envelopeProfile: { name?: string; username?: string } = {};
        if (matchedContact?.profile?.name || senderName) {
          envelopeProfile.name = matchedContact?.profile?.name || senderName;
        }
        if (matchedContact?.profile?.username) {
          envelopeProfile.username = matchedContact.profile.username;
        }
        const envelopeContact: MetaContact | null =
          resolvedPhone || resolvedBsuid || Object.keys(envelopeProfile).length > 0
            ? {
                ...(resolvedPhone ? { wa_id: matchedContact?.wa_id || resolvedPhone } : {}),
                ...(resolvedBsuid ? { user_id: matchedContact?.user_id || resolvedBsuid } : {}),
                ...(Object.keys(envelopeProfile).length > 0 ? { profile: envelopeProfile } : {}),
              }
            : null;

        const singleEnvelope = JSON.stringify({
          object: payload.object || 'whatsapp_business_account',
          entry: [
            {
              id: entry.id || tenant.id,
              changes: [
                {
                  field: change.field || 'messages',
                  value: {
                    messaging_product: value.messaging_product || 'whatsapp',
                    metadata: value.metadata || {
                      display_phone_number: displayPhone,
                      phone_number_id: tenant.whatsapp_phone_number_id,
                    },
                    contacts: envelopeContact ? [envelopeContact] : [],
                    messages: [msg],
                  },
                },
              ],
            },
          ],
        });

        const queueId = `wiq_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;

        // Atomic deduplication via UNIQUE(tenant_id, external_message_id)
        const insertQ = await env.DB.prepare(
          `INSERT OR IGNORE INTO whatsapp_ingress_queue (
             id, tenant_id, external_message_id, sender_phone, sender_name, message_type,
             message_text, raw_payload_json, target_url, status, next_attempt_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            queueId,
            tenant.id,
            externalMessageId,
            senderPhone,
            senderName,
            msgType,
            messageText.slice(0, 2000),
            singleEnvelope,
            tenant.whatsapp_upstream_url || '',
            queueStatus,
            nowIso,
            nowIso,
            nowIso
          )
          .run();

        if ((insertQ.meta?.changes ?? 0) === 0) {
          summary.deduplicated++;
          continue;
        }

        // Apply automatic marketing opt-out / opt-in compliance directly in D1
        const replyPhoneNumId = String(value.metadata?.phone_number_id || tenant.whatsapp_phone_number_id || '').trim();
        if (isOptOut) {
          if (guest) {
            await env.DB.prepare(
              `UPDATE guests SET marketing_opt_out = 1, marketing_opt_out_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
            )
              .bind(nowIso, nowIso, guest.id, tenant.id)
              .run();
          } else {
            const newGuestId = `gst_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
            const cardCode = `CHAT-${randomHex(3).toUpperCase()}`;
            await env.DB.prepare(
              `INSERT OR IGNORE INTO guests (
                 id, tenant_id, phone_e164, full_name, card_code, vip_tier, loyalty_points,
                 loyalty_stamps, visits_count, marketing_opt_out, marketing_opt_out_at, last_message_at, unread_count
               ) VALUES (?, ?, ?, ?, ?, 'bronze', 0, 0, 0, 1, ?, ?, 1)`
            )
              .bind(newGuestId, tenant.id, senderPhone, senderName || senderPhone, cardCode, nowIso, nowIso)
              .run();
            guest = { id: newGuestId, full_name: senderName || senderPhone, ai_paused_until: null, marketing_opt_out: 1 };
          }
          complianceReplies.push({
            guestId: guest?.id ?? null,
            phoneNumberId: replyPhoneNumId,
            recipient: senderPhone,
            body: `You've been unsubscribed from promotional messages from ${tenant.business_name}. You can still message us anytime to order or book, or reply START to re-subscribe.`,
          });
        } else if (didOptIn && guest) {
          await env.DB.prepare(
            `UPDATE guests SET marketing_opt_out = 0, marketing_opt_out_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ?`
          )
            .bind(nowIso, guest.id, tenant.id)
            .run();
          summary.optInsHandled++;
          complianceReplies.push({
            guestId: guest.id,
            phoneNumberId: replyPhoneNumId,
            recipient: senderPhone,
            body: `Welcome back! VIP & promotional updates from ${tenant.business_name} are active again. Reply STOP anytime to opt out.`,
          });
        }

        // Persist inbound message to unified Human Takeover Inbox timeline
        const msgRowId = `wmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
        const batchStmts: D1PreparedStatement[] = [
          env.DB.prepare(
            `INSERT OR IGNORE INTO whatsapp_messages (
               id, tenant_id, guest_id, phone_e164, direction, sender_type, external_message_id,
               message_type, body, delivery_status, created_at
             ) VALUES (?, ?, ?, ?, 'inbound', 'guest', ?, ?, ?, 'received', ?)`
          ).bind(msgRowId, tenant.id, guest?.id ?? null, senderPhone, externalMessageId, msgType, messageText, nowIso),
        ];

        if (guest) {
          batchStmts.push(
            env.DB.prepare(
              `UPDATE guests
               SET last_message_at = ?, unread_count = unread_count + 1, updated_at = ?
               WHERE id = ? AND tenant_id = ?`
            ).bind(nowIso, nowIso, guest.id, tenant.id)
          );
        }

        if (isOptOut) {
          batchStmts.push(
            buildOutboxStatement(env.DB, {
              tenantId: asTenantId(tenant.id),
              eventType: 'whatsapp.marketing_opt_out',
              aggregateId: guest?.id ?? senderPhone,
              payload: { phoneE164: senderPhone, guestName: senderName || guest?.full_name || '', messageText },
            }),
            buildAuditStatement(env.DB, {
              tenantId: asTenantId(tenant.id),
              actorStaffId: null,
              actorRole: 'guest_whatsapp',
              action: 'guest.marketing_opt_out',
              resourceType: 'guest',
              resourceId: guest?.id ?? senderPhone,
              requestId: meta.requestId,
              ipHash: meta.ipHash,
              metadata: { phoneE164: senderPhone, trigger: messageText },
            })
          );
        } else if (didOptIn && guest) {
          batchStmts.push(
            buildOutboxStatement(env.DB, {
              tenantId: asTenantId(tenant.id),
              eventType: 'whatsapp.marketing_opt_in',
              aggregateId: guest.id,
              payload: { phoneE164: senderPhone, guestName: senderName || guest.full_name || '', messageText },
            }),
            buildAuditStatement(env.DB, {
              tenantId: asTenantId(tenant.id),
              actorStaffId: null,
              actorRole: 'guest_whatsapp',
              action: 'guest.marketing_opt_in',
              resourceType: 'guest',
              resourceId: guest.id,
              requestId: meta.requestId,
              ipHash: meta.ipHash,
              metadata: { phoneE164: senderPhone, trigger: messageText },
            })
          );
        }

        await env.DB.batch(batchStmts);

        if (queueStatus === 'queued') summary.enqueuedForAi++;
        else if (queueStatus === 'paused_for_human') summary.pausedForHuman++;
        else if (isOptOut) summary.optOutsHandled++;

        if (!isOptOut && !didOptIn) {
          inboundPushAlerts.push({
            phoneE164: senderPhone,
            guestName: senderName || guest?.full_name || '',
            body: messageText,
            isAiPaused,
          });
        }
      }
    }
  }

  // Trigger non-blocking immediate flush so live latency stays near-zero while preserving durable Cron retry
  if (summary.enqueuedForAi > 0 && options?.ctx) {
    options.ctx.waitUntil(
      processDueWhatsAppIngressQueue(env, {
        tenantId: asTenantId(tenant.id),
        limit: 25,
      })
    );
  }

  // Flush STOP/START compliance events to downstream Postgres immediately when running on Cloudflare Workers
  if ((summary.optOutsHandled > 0 || summary.optInsHandled > 0) && options?.ctx) {
    options.ctx.waitUntil(
      processDueOutboxEvents(env, {
        tenantId: asTenantId(tenant.id),
        limit: 15,
      })
    );
  }

  // Send 1-line Meta WhatsApp compliance confirmation replies for STOP / START (best-effort, never blocks 200 ACK)
  if (complianceReplies.length > 0) {
    const complianceWork = Promise.allSettled(
      complianceReplies.map((reply) =>
        sendMetaComplianceConfirmation(
          env,
          {
            tenantId: tenant.id,
            guestId: reply.guestId,
            phoneNumberId: reply.phoneNumberId,
            recipient: reply.recipient,
            body: reply.body,
            nowIso,
            encryptedToken: tenant.whatsapp_token_enc,
          },
          options?.metaFetchImpl
        )
      )
    );
    if (options?.ctx) {
      options.ctx.waitUntil(complianceWork);
    } else if (options?.metaFetchImpl) {
      await complianceWork;
    } else {
      void complianceWork;
    }
  }

  // Dispatch real VAPID lockscreen alerts to subscribed staff for inbound WhatsApp / Human Takeover messages
  if (inboundPushAlerts.length > 0) {
    const pushWork = Promise.allSettled(
      inboundPushAlerts.map((alert) =>
        notifyStaffInboxMessage(
          env,
          {
            tenantId: asTenantId(tenant.id),
            phoneE164: alert.phoneE164,
            guestName: alert.guestName,
            body: alert.body,
            isAiPaused: alert.isAiPaused,
          },
          options?.pushFetchImpl
        )
      )
    );
    if (options?.ctx) {
      options.ctx.waitUntil(pushWork);
    } else if (options?.pushFetchImpl) {
      await pushWork;
    } else {
      void pushWork;
    }
  }

  // Dispatch high-priority security lockscreen alerts whenever Prompt Shield blocks a sender
  if (securityPushAlerts.length > 0) {
    const secWork = Promise.allSettled(
      securityPushAlerts.map((alert) =>
        notifyStaffSecurityAlert(
          env,
          {
            tenantId: asTenantId(tenant.id),
            phoneE164: alert.phoneE164,
            reasonCode: alert.reasonCode,
            excerpt: alert.excerpt,
            riskScore: alert.riskScore,
          },
          options?.pushFetchImpl
        )
      )
    );
    if (options?.ctx) {
      options.ctx.waitUntil(secWork);
    } else if (options?.pushFetchImpl) {
      await secWork;
    } else {
      void secWork;
    }
  }

  const hasNotableDrops =
    summary.droppedEchoes > 0 ||
    summary.droppedIgnoredTypes > 0 ||
    summary.droppedStale > 0 ||
    summary.droppedErrors > 0 ||
    summary.blockedPromptInjections > 0 ||
    summary.droppedBlockedSenders > 0;

  logEvent(hasNotableDrops ? 'warn' : 'info', 'meta_edge_ingress_processed', {
    requestId: meta.requestId,
    ...summary,
  });

  return summary;
}

export interface IngressProcessSummary {
  processed: number;
  delivered: number;
  retried: number;
  deadLettered: number;
  skippedUnconfigured: number;
  skippedClaimed: number;
  failoverReplied: number;
  failoverResolved: number;
}

interface IngressQueueRow {
  id: string;
  tenant_id: string;
  external_message_id: string;
  sender_phone: string;
  sender_name: string;
  message_type: string;
  message_text: string;
  raw_payload_json: string;
  target_url: string;
  attempts: number;
  max_attempts: number;
  tenant_slug: string;
  tenant_business_name: string;
  tenant_custom_hostname: string | null;
  tenant_phone_number_id: string;
  tenant_upstream_url: string;
  tenant_webhook_secret: string;
  tenant_whatsapp_token_enc?: string;
}

interface EdgeFailoverResult {
  sentOk: boolean;
  resolvedOnEdge: boolean;
}

async function sendEdgeFailoverWhatsAppReply(
  env: AppEnv,
  row: IngressQueueRow,
  fetchFn: typeof fetch
): Promise<EdgeFailoverResult> {
  const resolved = await resolveTenantWhatsAppToken(env, row.tenant_id, row.tenant_whatsapp_token_enc);
  const metaToken = resolved.token;
  const phoneNumberId = (row.tenant_phone_number_id ?? '').trim();
  if (!metaToken || !phoneNumberId || !isValidWhatsAppSenderId(row.sender_phone)) {
    return { sentOk: false, resolvedOnEdge: false };
  }

  // Idempotent guard: never send more than one Edge failover notice per inbound queue item
  const failoverExtId = `edge_failover_${row.id}`;
  const alreadySent = await env.DB.prepare(
    `SELECT id FROM whatsapp_messages WHERE tenant_id = ? AND external_message_id = ? LIMIT 1`
  )
    .bind(row.tenant_id, failoverExtId)
    .first<{ id: string }>();
  if (alreadySent) {
    return { sentOk: false, resolvedOnEdge: false };
  }

  const origin = getTenantClientOrigin(
    { slug: row.tenant_slug, custom_hostname: row.tenant_custom_hostname },
    env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com'
  );
  const greetingName = row.sender_name ? ` ${row.sender_name.split(/\s+/)[0]}` : '';

  let resolvedOnEdge = false;
  let failoverIntent = 'holding_notice';
  let body =
    `Hi${greetingName}! Welcome to *${row.tenant_business_name}*.\n\n` +
    `We received your message and our live AI concierge is syncing right now (we will follow up automatically in a moment).\n\n` +
    `You can also browse our live menu, order with instant M-Pesa, book a VIP booth, or claim your VIP pass right here:\n` +
    `• Live Menu & Concierge: ${origin}\n` +
    `• Reserve VIP Booth: ${origin}/reserve\n` +
    `• Claim VIP Pass: ${origin}/join`;

  // Tier 2 Zero-Continuity-Break Failover: for plain text messages, answer real menu/venue/VIP
  // questions natively from live D1 so guests never feel an upstream outage.
  if (row.message_type === 'text' && row.message_text.trim()) {
    try {
      const tenantRow = await resolveTenantBySlugOrHost(env, row.tenant_slug);
      const answer = await generateEdgeConciergeAnswer(env, tenantRow, {
        message: row.message_text,
        guestName: row.sender_name,
        channel: 'whatsapp',
      });
      if (answer.blocked) {
        return { sentOk: false, resolvedOnEdge: false };
      }
      failoverIntent = answer.intent;
      if (answer.canResolveOnEdge) {
        body = answer.reply;
        resolvedOnEdge = true;
      } else {
        body =
          `Hi${greetingName}! We received your request at *${row.tenant_business_name}* and our live order/booking assistant is reconnecting now — we will pick it up automatically in a moment.\n\n` +
          `Want instant M-Pesa checkout or VIP booking right now?\n` +
          `• Live Menu & Instant M-Pesa: ${origin}\n` +
          `• Pay Checkout: ${origin}/pay\n` +
          `• Reserve VIP Booth: ${origin}/reserve`;
      }
    } catch (err) {
      logEvent('warn', 'meta_edge_failover_d1_concierge_fallback', {
        tenantId: row.tenant_id,
        queueId: row.id,
        error: err instanceof Error ? err.message : 'concierge_error',
      });
    }
  }

  const graphVer = env.META_GRAPH_VERSION || 'v22.0';
  const targetField = isWhatsAppBsuid(row.sender_phone)
    ? { recipient: row.sender_phone }
    : { to: row.sender_phone };

  let deliveryStatus: 'sent' | 'failed' = 'failed';
  let errorMessage = '';
  let sentOk = false;

  try {
    const res = await fetchFn(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${metaToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          ...targetField,
          type: 'text',
          text: {
            preview_url: false,
            body,
          },
        }),
        signal: AbortSignal.timeout(8_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (res.ok) {
      deliveryStatus = 'sent';
      sentOk = true;
    } else {
      errorMessage = String(json.error?.message || `Meta HTTP ${res.status}`).slice(0, 220);
    }
  } catch (err) {
    errorMessage = err instanceof Error ? err.message.slice(0, 220) : 'Meta failover network error';
  }

  const nowIso = new Date().toISOString();
  const msgId = `wmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO whatsapp_messages (
       id, tenant_id, guest_id, phone_e164, direction, sender_type, staff_id, staff_name,
       external_message_id, message_type, body, delivery_status, error_message, created_at
     ) VALUES (?, ?, NULL, ?, 'outbound', 'system', NULL, ?, ?, 'text', ?, ?, ?, ?)`
  )
    .bind(
      msgId,
      row.tenant_id,
      row.sender_phone,
      resolvedOnEdge ? '7Star Edge Concierge' : '7Star Edge Failover',
      failoverExtId,
      body,
      deliveryStatus,
      errorMessage,
      nowIso
    )
    .run();

  logEvent(sentOk ? 'info' : 'warn', 'meta_edge_failover_reply', {
    tenantId: row.tenant_id,
    queueId: row.id,
    isBsuid: isWhatsAppBsuid(row.sender_phone),
    sentOk,
    resolvedOnEdge: sentOk && resolvedOnEdge,
    intent: failoverIntent,
    errorMessage: errorMessage || undefined,
  });

  return { sentOk, resolvedOnEdge: sentOk && resolvedOnEdge };
}

export async function processDueWhatsAppIngressQueue(
  env: AppEnv,
  options?: {
    tenantId?: TenantId;
    limit?: number;
    fetchImpl?: typeof fetch;
    metaFetchImpl?: typeof fetch;
  }
): Promise<IngressProcessSummary> {
  const limit = Math.min(Math.max(options?.limit ?? 25, 1), 100);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleLeaseCutoffIso = new Date(nowMs - STALE_FORWARDING_LEASE_MS).toISOString();
  const fetchFn = options?.fetchImpl ?? fetch;
  const metaFetchFn = options?.metaFetchImpl ?? fetchFn;

  // 1. Recover any stale 'forwarding' leases left behind by a crashed/timed-out Worker isolate
  if (options?.tenantId) {
    await env.DB.prepare(
      `UPDATE whatsapp_ingress_queue
       SET status = 'queued', updated_at = ?
       WHERE tenant_id = ? AND status = 'forwarding' AND updated_at <= ?`
    )
      .bind(nowIso, options.tenantId, staleLeaseCutoffIso)
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE whatsapp_ingress_queue
       SET status = 'queued', updated_at = ?
       WHERE status = 'forwarding' AND updated_at <= ?`
    )
      .bind(nowIso, staleLeaseCutoffIso)
      .run();
  }

  const query = options?.tenantId
    ? env.DB.prepare(
        `SELECT q.id, q.tenant_id, q.external_message_id, q.sender_phone, q.sender_name, q.message_type,
                q.message_text, q.raw_payload_json, q.target_url, q.attempts, q.max_attempts,
                t.slug AS tenant_slug, t.business_name AS tenant_business_name,
                t.custom_hostname AS tenant_custom_hostname, t.whatsapp_phone_number_id AS tenant_phone_number_id,
                t.whatsapp_upstream_url AS tenant_upstream_url, t.whatsapp_webhook_secret AS tenant_webhook_secret,
                t.whatsapp_token_enc AS tenant_whatsapp_token_enc
         FROM whatsapp_ingress_queue q
         JOIN tenants t ON t.id = q.tenant_id
         WHERE q.tenant_id = ? AND q.status = 'queued' AND q.next_attempt_at <= ?
         ORDER BY q.created_at ASC
         LIMIT ?`
      ).bind(options.tenantId, nowIso, limit)
    : env.DB.prepare(
        `SELECT q.id, q.tenant_id, q.external_message_id, q.sender_phone, q.sender_name, q.message_type,
                q.message_text, q.raw_payload_json, q.target_url, q.attempts, q.max_attempts,
                t.slug AS tenant_slug, t.business_name AS tenant_business_name,
                t.custom_hostname AS tenant_custom_hostname, t.whatsapp_phone_number_id AS tenant_phone_number_id,
                t.whatsapp_upstream_url AS tenant_upstream_url, t.whatsapp_webhook_secret AS tenant_webhook_secret,
                t.whatsapp_token_enc AS tenant_whatsapp_token_enc
         FROM whatsapp_ingress_queue q
         JOIN tenants t ON t.id = q.tenant_id
         WHERE q.status = 'queued' AND q.next_attempt_at <= ? AND t.status = 'active'
         ORDER BY q.created_at ASC
         LIMIT ?`
      ).bind(nowIso, limit);

  const due = await query.all<IngressQueueRow>();
  const summary: IngressProcessSummary = {
    processed: 0,
    delivered: 0,
    retried: 0,
    deadLettered: 0,
    skippedUnconfigured: 0,
    skippedClaimed: 0,
    failoverReplied: 0,
    failoverResolved: 0,
  };

  const signingSecret = env.INTERNAL_WEBHOOK_SECRET || env.JWT_SIGNING_SECRET;

  for (const row of due.results) {
    const attemptNow = new Date().toISOString();

    // 2. Atomic single-flight claim lock: prevents overlapping waitUntil + Cron workers from double-forwarding
    const claim = await env.DB.prepare(
      `UPDATE whatsapp_ingress_queue
       SET status = 'forwarding', updated_at = ?
       WHERE id = ? AND tenant_id = ? AND status = 'queued'`
    )
      .bind(attemptNow, row.id, row.tenant_id)
      .run();

    if ((claim.meta?.changes ?? 0) !== 1) {
      summary.skippedClaimed++;
      continue;
    }

    summary.processed++;
    const nextAttempt = row.attempts + 1;
    const targetUrl = (row.target_url || row.tenant_upstream_url || '').trim();

    if (!targetUrl) {
      await env.DB.prepare(
        `UPDATE whatsapp_ingress_queue
         SET status = 'delivered', attempts = ?, last_http_status = NULL, last_latency_ms = 0,
             last_error = 'Stored in D1 Inbox (no upstream AI webhook configured)', delivered_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      )
        .bind(nextAttempt, attemptNow, attemptNow, row.id, row.tenant_id)
        .run();
      summary.skippedUnconfigured++;
      continue;
    }

    const signature = await hmacSha256Hex(signingSecret, row.raw_payload_json);
    const webhookToken = (row.tenant_webhook_secret ?? '').trim();
    const upstreamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-7Star-Edge-Ingress': '1',
      'X-7Star-Tenant': row.tenant_slug,
      'X-7Star-Queue-Id': row.id,
      'X-7Star-Signature': `sha256=${signature}`,
    };
    if (webhookToken) {
      upstreamHeaders['X-Webhook-Token'] = webhookToken;
    }

    const started = Date.now();
    let httpStatus: number | null = null;
    let errMsg = '';
    let succeeded = false;

    try {
      const res = await fetchFn(targetUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: row.raw_payload_json,
        signal: AbortSignal.timeout(12_000),
      });
      httpStatus = res.status;
      if (res.ok) {
        succeeded = true;
      } else {
        const bodyPreview = await res.text().catch(() => '');
        errMsg = `HTTP ${res.status}: ${bodyPreview.slice(0, 180)}`;
      }
    } catch (err) {
      errMsg = err instanceof Error ? err.message.slice(0, 200) : 'Upstream AI delivery error';
    }

    const latencyMs = Date.now() - started;

    if (succeeded) {
      await env.DB.prepare(
        `UPDATE whatsapp_ingress_queue
         SET status = 'delivered', attempts = ?, last_http_status = ?, last_latency_ms = ?,
             last_error = '', delivered_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      )
        .bind(nextAttempt, httpStatus, latencyMs, attemptNow, attemptNow, row.id, row.tenant_id)
        .run();
      summary.delivered++;
    } else if (nextAttempt >= (row.max_attempts || 6)) {
      await env.DB.prepare(
        `UPDATE whatsapp_ingress_queue
         SET status = 'dead_letter', attempts = ?, last_http_status = ?, last_latency_ms = ?,
             last_error = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      )
        .bind(nextAttempt, httpStatus, latencyMs, errMsg, attemptNow, row.id, row.tenant_id)
        .run();
      summary.deadLettered++;
      logEvent('error', 'whatsapp_ingress_dead_letter', {
        queueId: row.id,
        tenantId: row.tenant_id,
        externalMessageId: row.external_message_id,
        attempts: nextAttempt,
        errMsg,
      });
      const failover = await sendEdgeFailoverWhatsAppReply(env, row, metaFetchFn);
      if (failover.sentOk) {
        summary.failoverReplied++;
      }
    } else {
      // Zero-Silence Edge Failover on first upstream miss:
      // Informational questions answered natively from D1 are marked delivered to prevent a late duplicate reply;
      // transactional orders/bookings/interactive events stay queued for automatic n8n replay.
      let failover: EdgeFailoverResult = { sentOk: false, resolvedOnEdge: false };
      if (nextAttempt === 1) {
        failover = await sendEdgeFailoverWhatsAppReply(env, row, metaFetchFn);
        if (failover.sentOk) {
          summary.failoverReplied++;
        }
      }

      if (failover.resolvedOnEdge) {
        await env.DB.prepare(
          `UPDATE whatsapp_ingress_queue
           SET status = 'delivered', attempts = ?, last_http_status = ?, last_latency_ms = ?,
               last_error = ?, delivered_at = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        )
          .bind(
            nextAttempt,
            httpStatus,
            latencyMs,
            `Answered natively via 7Star Edge Concierge failover (${errMsg.slice(0, 120)})`,
            attemptNow,
            attemptNow,
            row.id,
            row.tenant_id
          )
          .run();
        summary.delivered++;
        summary.failoverResolved++;
      } else {
        const backoffSec = INGRESS_BACKOFF_SECONDS[Math.min(nextAttempt - 1, INGRESS_BACKOFF_SECONDS.length - 1)] ?? 300;
        const nextRetryIso = new Date(Date.now() + backoffSec * 1000).toISOString();
        await env.DB.prepare(
          `UPDATE whatsapp_ingress_queue
           SET status = 'queued', attempts = ?, next_attempt_at = ?, last_http_status = ?,
               last_latency_ms = ?, last_error = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        )
          .bind(nextAttempt, nextRetryIso, httpStatus, latencyMs, errMsg, attemptNow, row.id, row.tenant_id)
          .run();
        summary.retried++;
      }
    }
  }

  return summary;
}

export async function getIngressQueueOverview(env: AppEnv, tenantId: TenantId, limit = 50) {
  const safeLimit = Math.min(Math.max(limit, 1), 150);
  const [countsRes, itemsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status IN ('queued', 'forwarding') THEN 1 ELSE 0 END) AS queued_count,
         SUM(CASE WHEN status = 'forwarding' THEN 1 ELSE 0 END) AS forwarding_count,
         SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered_count,
         SUM(CASE WHEN status = 'paused_for_human' THEN 1 ELSE 0 END) AS paused_for_human_count,
         SUM(CASE WHEN status = 'opt_out_handled' THEN 1 ELSE 0 END) AS opt_out_count,
         SUM(CASE WHEN status = 'dead_letter' THEN 1 ELSE 0 END) AS dead_letter_count,
         ROUND(AVG(CASE WHEN status = 'delivered' AND last_latency_ms > 0 THEN last_latency_ms END), 0) AS avg_latency_ms
       FROM whatsapp_ingress_queue
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{
        queued_count: number | null;
        forwarding_count: number | null;
        delivered_count: number | null;
        paused_for_human_count: number | null;
        opt_out_count: number | null;
        dead_letter_count: number | null;
        avg_latency_ms: number | null;
      }>(),
    env.DB.prepare(
      `SELECT id, external_message_id, sender_phone, sender_name, message_type, message_text,
              target_url, status, attempts, max_attempts, next_attempt_at, last_http_status,
              last_latency_ms, last_error, delivered_at, created_at
       FROM whatsapp_ingress_queue
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
      .bind(tenantId, safeLimit)
      .all(),
  ]);

  return {
    stats: {
      queued: Number(countsRes?.queued_count ?? 0),
      forwarding: Number(countsRes?.forwarding_count ?? 0),
      delivered: Number(countsRes?.delivered_count ?? 0),
      pausedForHuman: Number(countsRes?.paused_for_human_count ?? 0),
      optOutHandled: Number(countsRes?.opt_out_count ?? 0),
      deadLetter: Number(countsRes?.dead_letter_count ?? 0),
      avgLatencyMs: Number(countsRes?.avg_latency_ms ?? 0),
    },
    items: itemsRes.results,
  };
}

export async function retryIngressQueueItem(
  env: AppEnv,
  principal: AuthPrincipal,
  queueId: string,
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, status FROM whatsapp_ingress_queue WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(queueId, principal.tenantId)
    .first<{ id: string; status: string }>();

  if (!existing) {
    throw new AppError(404, 'INGRESS_ITEM_NOT_FOUND', 'Queued WhatsApp message not found for this venue.');
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE whatsapp_ingress_queue
       SET status = 'queued', attempts = 0, next_attempt_at = ?, last_error = '', updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nowIso, nowIso, queueId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'whatsapp_ingress.manual_retry',
      resourceType: 'whatsapp_ingress_queue',
      resourceId: queueId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { previousStatus: existing.status },
    }),
  ]);

  return { id: queueId, status: 'queued' as const };
}

export async function retryAllDeadLetterIngress(
  env: AppEnv,
  principal: AuthPrincipal,
  meta: RequestMeta
) {
  const nowIso = new Date().toISOString();
  const res = await env.DB.prepare(
    `UPDATE whatsapp_ingress_queue
     SET status = 'queued', attempts = 0, next_attempt_at = ?, last_error = '', updated_at = ?
     WHERE tenant_id = ? AND status = 'dead_letter'`
  )
    .bind(nowIso, nowIso, principal.tenantId)
    .run();

  const requeuedCount = Number(res.meta?.changes ?? 0);

  await env.DB.batch([
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'whatsapp_ingress.replay_all_dead_letters',
      resourceType: 'whatsapp_ingress_queue',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { requeuedCount },
    }),
  ]);

  return { requeuedCount };
}
