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
import { evaluatePromptInjection } from '../lib/promptShield.ts';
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
  audio?: { id?: string; mime_type?: string; sha256?: string; url?: string; voice?: boolean };
  voice?: { id?: string; mime_type?: string; sha256?: string; url?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  location?: { latitude?: number; longitude?: number; name?: string };
  order?: {
    catalog_id?: string;
    text?: string;
    product_items?: Array<{
      product_retailer_id?: string;
      quantity?: number | string;
      item_price?: number | string;
      currency?: string;
    }>;
  };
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
  if (type === 'order') {
    const items = Array.isArray(msg.order?.product_items) ? msg.order.product_items : [];
    const encoded = items
      .map((it) => {
        const sku = String(it?.product_retailer_id || '')
          .trim()
          .replace(/[^A-Za-z0-9._-]/g, '');
        const qty = Math.max(1, Math.min(20, Math.round(Number(it?.quantity || 1)) || 1));
        return sku ? `${sku}:${qty}` : '';
      })
      .filter(Boolean)
      .join(',');
    const note = String(msg.order?.text || '').trim();
    if (encoded) {
      return note ? `[Catalog Order: ${encoded}] ${note}` : `[Catalog Order: ${encoded}]`;
    }
    return note || '[Catalog order received]';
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

export async function sendMetaReadAndTypingIndicator(
  env: AppEnv,
  params: {
    tenantId: string;
    phoneNumberId: string;
    messageId: string;
    encryptedToken?: string;
  },
  fetchImpl?: typeof fetch
): Promise<boolean> {
  const phoneNumId = params.phoneNumberId.trim();
  const messageId = params.messageId.trim();
  if (!phoneNumId || !messageId || messageId.startsWith('edge_')) return false;

  const resolved = await resolveTenantWhatsAppToken(env, params.tenantId, params.encryptedToken);
  const metaToken = resolved.token;
  if (!metaToken) return false;

  const fetchFn = fetchImpl ?? fetch;
  const graphVer = env.META_GRAPH_VERSION || 'v22.0';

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
          status: 'read',
          message_id: messageId,
          typing_indicator: {
            type: 'text',
          },
        }),
        signal: AbortSignal.timeout(3_500),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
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
  typingIndicatorsSent: number;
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
    typingIndicatorsSent: 0,
    upstreamConfigured: Boolean(tenant.whatsapp_upstream_url),
  };

  const typingPulses: Array<{
    phoneNumberId: string;
    messageId: string;
  }> = [];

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

        if (queueStatus === 'queued') {
          summary.enqueuedForAi++;
          if (replyPhoneNumId && !externalMessageId.startsWith('edge_')) {
            typingPulses.push({
              phoneNumberId: replyPhoneNumId,
              messageId: externalMessageId,
            });
          }
        }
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

  // Immediately mark blue read ticks + live "typing..." presence on WhatsApp (<150ms) before AI/voice processing
  if (typingPulses.length > 0) {
    summary.typingIndicatorsSent = typingPulses.length;
    const typingWork = Promise.allSettled(
      typingPulses.map((pulse) =>
        sendMetaReadAndTypingIndicator(
          env,
          {
            tenantId: tenant.id,
            phoneNumberId: pulse.phoneNumberId,
            messageId: pulse.messageId,
            encryptedToken: tenant.whatsapp_token_enc,
          },
          options?.metaFetchImpl
        )
      )
    );
    if (options?.ctx) {
      options.ctx.waitUntil(typingWork);
    } else if (options?.metaFetchImpl) {
      await typingWork;
    } else {
      void typingWork;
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
  if (row.message_type === 'audio' || row.message_type === 'voice') {
    failoverIntent = 'voice_holding_notice';
    body =
      `🎙️ Hi${greetingName}! We received your voice note at *${row.tenant_business_name}* and our live AI concierge is syncing right now.\n\n` +
      `You can also tap our live menu, order with instant M-Pesa, or book a VIP booth right away (or send a short text keyword like *MENU*):\n` +
      `• Live Menu & Voice Concierge: ${origin}\n` +
      `• Pay Checkout: ${origin}/pay\n` +
      `• Reserve VIP Booth: ${origin}/reserve`;
  } else if (row.message_type === 'text' && row.message_text.trim()) {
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

const ALLOWED_META_CDN_HOST_SUFFIXES = [
  '.fbsbx.com',
  '.fbcdn.net',
  '.facebook.com',
  '.whatsapp.net',
] as const;

const MAX_AUDIO_MEDIA_BYTES = 16 * 1024 * 1024; // 16 MB WhatsApp voice/audio cap
const MAX_IMAGE_MEDIA_BYTES = 6 * 1024 * 1024; // 6 MB vision cap

function isAllowedMetaMediaHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_META_CDN_HOST_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
  } catch {
    return false;
  }
}

export function normalizeWhatsAppMediaMime(
  rawMime: string,
  expectedKind?: 'audio' | 'image'
): { mime: string; ext: string; kind: 'audio' | 'image' } | null {
  const base = (String(rawMime || '').split(';')[0] ?? '')
    .trim()
    .toLowerCase();

  if (
    base === 'audio/ogg' ||
    base === 'audio/opus' ||
    base === 'application/ogg' ||
    (expectedKind === 'audio' && (base === 'application/octet-stream' || base === ''))
  ) {
    return { mime: 'audio/ogg', ext: 'ogg', kind: 'audio' };
  }
  if (base === 'audio/mpeg' || base === 'audio/mp3') {
    return { mime: 'audio/mp3', ext: 'mp3', kind: 'audio' };
  }
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') {
    return { mime: 'audio/mp4', ext: 'm4a', kind: 'audio' };
  }
  if (base === 'audio/aac' || base === 'audio/x-aac') {
    return { mime: 'audio/aac', ext: 'aac', kind: 'audio' };
  }
  if (base === 'audio/amr') {
    return { mime: 'audio/amr', ext: 'amr', kind: 'audio' };
  }
  if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') {
    return { mime: 'audio/wav', ext: 'wav', kind: 'audio' };
  }
  if (
    base === 'image/jpeg' ||
    base === 'image/jpg' ||
    (expectedKind === 'image' && (base === 'application/octet-stream' || base === ''))
  ) {
    return { mime: 'image/jpeg', ext: 'jpg', kind: 'image' };
  }
  if (base === 'image/png') {
    return { mime: 'image/png', ext: 'png', kind: 'image' };
  }
  if (base === 'image/webp') {
    return { mime: 'image/webp', ext: 'webp', kind: 'image' };
  }
  if (base === 'image/gif') {
    return { mime: 'image/gif', ext: 'gif', kind: 'image' };
  }
  return null;
}

async function resolveAuthenticatedWebhookTenant(
  env: AppEnv,
  tenantOrPhoneId: string,
  webhookToken: string
): Promise<{
  id: string;
  slug: string;
  business_name: string;
  whatsapp_phone_number_id: string;
  whatsapp_webhook_secret: string;
  whatsapp_token_enc?: string;
  is_throttled?: number;
}> {
  const key = tenantOrPhoneId.trim();
  if (!key) {
    throw new AppError(400, 'INVALID_TENANT_REF', 'Tenant slug or WhatsApp phone_number_id is required.');
  }
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, whatsapp_phone_number_id, whatsapp_webhook_secret, whatsapp_token_enc, is_throttled
     FROM tenants
     WHERE status = 'active' AND (whatsapp_phone_number_id = ? OR slug = ?)
     LIMIT 1`
  )
    .bind(key, key)
    .first<{
      id: string;
      slug: string;
      business_name: string;
      whatsapp_phone_number_id: string;
      whatsapp_webhook_secret: string;
      whatsapp_token_enc?: string;
      is_throttled?: number;
    }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', `Active venue '${key}' was not found.`);
  }
  if (
    !webhookToken ||
    !tenant.whatsapp_webhook_secret ||
    !(await timingSafeEqualStr(webhookToken.trim(), tenant.whatsapp_webhook_secret))
  ) {
    throw new AppError(401, 'INVALID_WEBHOOK_TOKEN', 'Invalid WhatsApp webhook authentication token.');
  }
  return tenant;
}

export async function triggerAuthenticatedWhatsAppTyping(
  env: AppEnv,
  tenantOrPhoneId: string,
  webhookToken: string,
  input: { messageId: string; senderPhone?: string },
  fetchImpl?: typeof fetch
): Promise<{ sent: boolean; suppressed: boolean }> {
  const tenant = await resolveAuthenticatedWebhookTenant(env, tenantOrPhoneId, webhookToken);
  const messageId = String(input.messageId || '').trim();
  if (!messageId || messageId.length > 200 || messageId.startsWith('edge_')) {
    return { sent: false, suppressed: true };
  }

  if (Number(tenant.is_throttled ?? 0) === 1) {
    return { sent: false, suppressed: true };
  }

  const rawSender = String(input.senderPhone || '').trim();
  if (rawSender) {
    const normSender = normalizePhoneE164(rawSender) || normalizeWhatsAppSenderId(rawSender);
    if (normSender) {
      const guest = await env.DB.prepare(
        `SELECT ai_paused_until FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
      )
        .bind(tenant.id, normSender)
        .first<{ ai_paused_until: string | null }>();
      if (guest?.ai_paused_until && Date.parse(guest.ai_paused_until) > Date.now()) {
        return { sent: false, suppressed: true };
      }
    }
  }

  const sent = await sendMetaReadAndTypingIndicator(
    env,
    {
      tenantId: tenant.id,
      phoneNumberId: tenant.whatsapp_phone_number_id,
      messageId,
      encryptedToken: tenant.whatsapp_token_enc,
    },
    fetchImpl
  );
  return { sent, suppressed: false };
}

export async function proxyAuthenticatedWhatsAppMedia(
  env: AppEnv,
  tenantOrPhoneId: string,
  mediaId: string,
  webhookToken: string,
  expectedKind?: 'audio' | 'image',
  fetchImpl?: typeof fetch
): Promise<Response> {
  const cleanMediaId = mediaId.trim();
  if (!/^[A-Za-z0-9._-]{4,128}$/.test(cleanMediaId)) {
    throw new AppError(400, 'INVALID_MEDIA_ID', 'Invalid Meta WhatsApp media identifier.');
  }

  const tenant = await resolveAuthenticatedWebhookTenant(env, tenantOrPhoneId, webhookToken);
  const resolved = await resolveTenantWhatsAppToken(env, tenant.id, tenant.whatsapp_token_enc);
  if (!resolved.token) {
    throw new AppError(503, 'WHATSAPP_TOKEN_UNAVAILABLE', 'Tenant WhatsApp token is not configured in vault.');
  }

  const fetchFn = fetchImpl ?? fetch;
  const graphVer = env.META_GRAPH_VERSION || 'v22.0';

  const metaRes = await fetchFn(
    `https://graph.facebook.com/${graphVer}/${encodeURIComponent(cleanMediaId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${resolved.token}`,
      },
      signal: AbortSignal.timeout(8_000),
    }
  );
  const metaJson = (await metaRes.json().catch(() => ({}))) as {
    url?: string;
    mime_type?: string;
    file_size?: number | string;
    error?: { message?: string; code?: number };
  };
  if (!metaRes.ok || !metaJson.url) {
    throw new AppError(
      502,
      'META_MEDIA_LOOKUP_FAILED',
      metaJson.error?.message
        ? `Meta Graph media lookup failed: ${String(metaJson.error.message).slice(0, 140)}`
        : `Meta Graph media lookup returned HTTP ${metaRes.status}.`
    );
  }

  const downloadUrl = String(metaJson.url).trim();
  if (!isAllowedMetaMediaHost(downloadUrl)) {
    throw new AppError(502, 'UNTRUSTED_MEDIA_HOST', 'Meta media download URL pointed to an untrusted host.');
  }

  const normalized = normalizeWhatsAppMediaMime(String(metaJson.mime_type || ''), expectedKind);
  if (!normalized || (expectedKind && normalized.kind !== expectedKind)) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_MIME', 'Unsupported WhatsApp media MIME type.');
  }

  const maxBytes = normalized.kind === 'audio' ? MAX_AUDIO_MEDIA_BYTES : MAX_IMAGE_MEDIA_BYTES;
  const declaredBytes = Number(metaJson.file_size ?? 0);
  if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
    throw new AppError(413, 'MEDIA_TOO_LARGE', 'WhatsApp media exceeds maximum allowed byte size.');
  }

  const binRes = await fetchFn(downloadUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${resolved.token}`,
    },
    signal: AbortSignal.timeout(14_000),
  });
  if (!binRes.ok) {
    throw new AppError(502, 'META_MEDIA_DOWNLOAD_FAILED', `Meta CDN download returned HTTP ${binRes.status}.`);
  }

  const buf = await binRes.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
    throw new AppError(
      buf.byteLength === 0 ? 502 : 413,
      buf.byteLength === 0 ? 'EMPTY_MEDIA_PAYLOAD' : 'MEDIA_TOO_LARGE',
      buf.byteLength === 0
        ? 'Meta CDN returned an empty media file.'
        : 'Downloaded WhatsApp media exceeds maximum allowed byte size.'
    );
  }

  const finalNormalized =
    normalizeWhatsAppMediaMime(binRes.headers.get('content-type') || metaJson.mime_type || '', normalized.kind) ??
    normalized;

  return new Response(buf, {
    status: 200,
    headers: {
      'Content-Type': finalNormalized.mime,
      'Content-Length': String(buf.byteLength),
      'Content-Disposition': `inline; filename="whatsapp_${cleanMediaId.slice(-12)}.${finalNormalized.ext}"`,
      'Cache-Control': 'no-store',
      'X-Media-Mime': finalNormalized.mime,
    },
  });
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function formatKenyanDisplayPhone(rawPhone: string): string {
  const digits = String(rawPhone || '').replace(/[^0-9]/g, '');
  if (/^254[17]\d{8}$/.test(digits)) {
    const local = `0${digits.slice(3)}`;
    return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
  }
  return '';
}

function inferSingleCatalogQuote(
  catalogText: string,
  userText: string,
  assistantReply: string
): { sku: string; qty: number } | null {
  const lines = String(catalogText || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('|') && !l.startsWith('['));
  if (lines.length === 0) return null;

  const combined = `${userText} ${assistantReply}`.toLowerCase();
  const matches: Array<{ sku: string; name: string }> = [];
  for (const line of lines) {
    const parts = line.split('|').map((p) => p.trim());
    const sku = (parts[0] ?? '').toUpperCase();
    const rawName = (parts[1] ?? '').replace(/\([^)]*\)\s*$/, '').trim();
    if (!sku || !rawName) continue;
    const nameLower = rawName.toLowerCase();
    if (combined.includes(sku.toLowerCase()) || (nameLower.length >= 4 && combined.includes(nameLower))) {
      matches.push({ sku, name: rawName });
    }
  }
  if (matches.length !== 1) return null;
  const first = matches[0];
  if (!first) return null;
  const qtyHit = userText.match(/\b([1-9]|1[0-9]|20)\s*x?\b/);
  const qty = qtyHit?.[1] ? Math.max(1, Math.min(20, Number.parseInt(qtyHit[1], 10) || 1)) : 1;
  return { sku: first.sku, qty };
}

export interface WhatsAppVoiceFailoverResult {
  ok: boolean;
  provider: string;
  language: string;
  transcript: string;
  english_meaning: string;
  unclear: boolean;
  content: {
    parts: Array<{ text: string }>;
  };
}

export async function transcribeAuthenticatedWhatsAppVoiceFailover(
  env: AppEnv,
  tenantOrPhoneId: string,
  mediaId: string,
  webhookToken: string,
  fetchImpl?: typeof fetch
): Promise<WhatsAppVoiceFailoverResult> {
  const mediaRes = await proxyAuthenticatedWhatsAppMedia(
    env,
    tenantOrPhoneId,
    mediaId,
    webhookToken,
    'audio',
    fetchImpl
  );
  if (!env.AI) {
    throw new AppError(503, 'WORKERS_AI_UNAVAILABLE', 'Cloudflare Workers AI binding is not configured.');
  }

  const audioBuf = await mediaRes.arrayBuffer();
  const audioBase64 = arrayBufferToBase64(audioBuf);
  const initialPrompt =
    'Hennessy, Glenfiddich, Don Julio, Jameson, Corona, Tusker, Shisha, Mbuzi, Tilapia, Nyama Platter, Beef Wrap, VIP booth, Corteges, Extras, M-Pesa, Split Bill, Changa, DJ shoutout, Get a Driver, Karibu, Niaje, Sasa';

  const rawResult = (await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
    audio: audioBase64,
    task: 'transcribe',
    vad_filter: true,
    condition_on_previous_text: false,
    initial_prompt: initialPrompt,
  })) as {
    text?: string;
    transcription_info?: { language?: string };
  };

  const transcript = String(rawResult?.text || '').replace(/\s+/g, ' ').trim();
  const detectedLang = String(rawResult?.transcription_info?.language || (transcript ? 'en' : '')).trim();
  let englishMeaning = transcript;

  if (transcript && detectedLang && !/^en\b/i.test(detectedLang)) {
    try {
      const translated = (await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
        audio: audioBase64,
        task: 'translate',
        vad_filter: true,
        condition_on_previous_text: false,
        initial_prompt: initialPrompt,
      })) as { text?: string };
      const trText = String(translated?.text || '').replace(/\s+/g, ' ').trim();
      if (trText) englishMeaning = trText;
    } catch {
      // Keep original transcript if optional translation pass fails
    }
  }

  const unclear = transcript.length < 2;
  const jsonPayload = JSON.stringify({
    language: detectedLang || 'spoken',
    transcript,
    english_meaning: englishMeaning,
    unclear,
  });

  return {
    ok: true,
    provider: 'cloudflare_whisper_v3_turbo',
    language: detectedLang || 'spoken',
    transcript,
    english_meaning: englishMeaning,
    unclear,
    content: {
      parts: [{ text: jsonPayload }],
    },
  };
}

export interface WhatsAppAiFailoverInput {
  tenantName?: string;
  location?: string;
  tagline?: string;
  hours?: string;
  dressCode?: string;
  actorName?: string;
  actorRole?: string;
  savedTable?: string;
  effectiveMpesa?: string;
  messageText: string;
  wasVoiceNote?: boolean;
  detectedLanguage?: string;
  voiceEnglishMeaning?: string;
  catalogText?: string;
  zonesText?: string;
  knowledgeText?: string;
  recentHistoryText?: string;
}

export interface WhatsAppAiFailoverResult {
  ok: boolean;
  provider: string;
  output: string;
  quoted_sku?: string;
  quoted_qty?: number;
}

export async function generateAuthenticatedWhatsAppAiFailover(
  env: AppEnv,
  tenantOrPhoneId: string,
  webhookToken: string,
  input: WhatsAppAiFailoverInput
): Promise<WhatsAppAiFailoverResult> {
  const tenant = await resolveAuthenticatedWebhookTenant(env, tenantOrPhoneId, webhookToken);
  const messageText = String(input.messageText || '').trim().slice(0, 1600);
  const venueName = String(input.tenantName || tenant.business_name || 'The Tribe Lounge').trim();

  if (!messageText) {
    return {
      ok: true,
      provider: 'deterministic_greeting',
      output: `Karibu to *${venueName}*! Tap *🏠 Main Menu* below to browse live bottle & food prices, book a VIP section, or check your VIP loyalty card.`,
    };
  }

  const shieldVerdict = evaluatePromptInjection(messageText);
  if (shieldVerdict.blocked) {
    return {
      ok: true,
      provider: 'prompt_shield',
      output: `🔒 I can only assist with *${venueName}* official menu prices, VIP table bookings, split bills, loyalty perks, and verified M-Pesa orders. Tap below to continue!`,
    };
  }

  const formattedMpesa = formatKenyanDisplayPhone(input.effectiveMpesa || '');
  const actorName = String(input.actorName || 'VIP Guest').trim();
  const location = String(input.location || 'Kenya').trim();
  const hours = String(input.hours || 'Open Daily').trim();
  const dressCode = String(input.dressCode || 'Smart Casual').trim();
  const savedTable = String(input.savedTable || 'Not set').trim();
  const catalogSlice = String(input.catalogText || '').slice(0, 3800);
  const zonesSlice = String(input.zonesText || '').slice(0, 1200);
  const knowledgeSlice = String(input.knowledgeText || '').slice(0, 1200);
  const historySlice = String(input.recentHistoryText || '').slice(0, 1400);

  if (env.AI) {
    try {
      const voiceLine = input.wasVoiceNote
        ? `Inbound Voice Note (${input.detectedLanguage || 'spoken'}): "${messageText}"${
            input.voiceEnglishMeaning && input.voiceEnglishMeaning !== messageText
              ? ` (English meaning: "${input.voiceEnglishMeaning}")`
              : ''
          }. Reply warmly in their spoken language and briefly confirm what you heard.`
        : '';

      const systemPrompt = [
        `You are the warm, charismatic 5-star WhatsApp VIP Host & Concierge for ${venueName} (${location}).`,
        `Hours: ${hours} | Dress Code: ${dressCode}.`,
        `Guest Name: ${actorName} | Active Table: ${savedTable} | Saved M-Pesa: ${formattedMpesa || 'Not set'}.`,
        voiceLine,
        historySlice ? `Recent Chat:\n${historySlice}` : '',
        catalogSlice ? `Live In-Stock Menu & Exact KES Prices:\n${catalogSlice}` : '',
        zonesSlice ? `VIP & Seating Zones:\n${zonesSlice}` : '',
        knowledgeSlice ? `Venue Info:\n${knowledgeSlice}` : '',
        `STRICT RULES:`,
        `1. Keep replies warm, crisp, and WhatsApp-native (2 to 4 short lines, use *bold* for names and KES prices, NO ### headings, NO external browser URLs).`,
        `2. Mirror the guest's language naturally (English, Kiswahili, Kenyan Sheng, Kikuyu, etc.).`,
        `3. Quote ONLY exact KES prices from the Live Menu / VIP Zones above — NEVER invent prices or items. If an item isn't shown in the slice above, tell them to tap *🏠 Main Menu* below to browse every category.`,
        `4. PAY-FIRST RULE: Every drink, bottle, food item, shisha, DJ shoutout, and paid VIP/Corteges/Extras section requires verified M-Pesa payment BEFORE confirmation or preparation. When quoting an order or paid booking, state the exact unpaid KES total, ask to confirm prompting ${
          formattedMpesa ? `*${formattedMpesa}*` : 'their Safaricom M-Pesa number'
        } (or tap *📱 Type Number* to enter another number, e.g. *0712 345 678*), and note Status: *UNPAID — confirms once M-Pesa clears*.`,
        `5. NEVER claim an M-Pesa prompt was already sent or that an unpaid order/table is already confirmed or booked.`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const llmRes = (await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: messageText },
        ],
        max_tokens: 500,
        temperature: 0.42,
      })) as { response?: string };

      const reply = String(llmRes?.response || '')
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
        .replace(/https?:\/\/\S+/gi, '')
        .trim();

      if (reply.length >= 8) {
        const quote = inferSingleCatalogQuote(catalogSlice, messageText, reply);
        return {
          ok: true,
          provider: 'cloudflare_llama_3_3_70b',
          output: reply,
          ...(quote ? { quoted_sku: quote.sku, quoted_qty: quote.qty } : {}),
        };
      }
    } catch (err) {
      logEvent('warn', 'whatsapp_workers_ai_failover_error', {
        tenantId: tenant.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Deterministic D1 Concierge Fallback (never fails even if both Gemini & Workers AI are unreachable)
  const publicTenant = await resolveTenantBySlugOrHost(env, tenant.slug, undefined);
  const edgeReply = await generateEdgeConciergeAnswer(env, publicTenant, {
    message: messageText,
    tableLabel: input.savedTable,
    guestName: actorName,
    channel: 'whatsapp',
  });
  const cleanEdgeText = edgeReply.reply.replace(/https?:\/\/\S+/gi, 'our WhatsApp Menu below').trim();
  return {
    ok: true,
    provider: 'deterministic_edge_concierge',
    output: cleanEdgeText,
  };
}
