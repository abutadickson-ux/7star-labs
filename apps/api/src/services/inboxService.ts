import {
  asTenantId,
  isValidWhatsAppSenderId,
  isWhatsAppBsuid,
  normalizeWhatsAppSenderId,
  type AuthPrincipal,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { randomHex, timingSafeEqualStr } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { isPhoneBlocked } from './promptShieldService.ts';
import { resolveTenantWhatsAppToken } from './tenantTokenService.ts';
import { notifySuperAdminsAgencyEvent } from './webPushService.ts';

// Meta Customer Service Window is 24h; enforce a 23h50m safety buffer to avoid boundary race 131047 rejections
const WHATSAPP_24H_WINDOW_MS = (23 * 60 + 50) * 60_000;
const SEND_FAIL_WINDOW_TTL_SECONDS = 600; // 10 minutes rolling spike counter
const SEND_FAIL_ALERT_COOLDOWN_SECONDS = 900; // 15 minutes VAPID alert cooldown
const SEND_FAIL_SPIKE_THRESHOLD = 3;

function isWithinWhatsApp24hWindow(lastInboundAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!lastInboundAt) return false;
  const parsed = Date.parse(lastInboundAt);
  return Number.isFinite(parsed) && nowMs - parsed <= WHATSAPP_24H_WINDOW_MS;
}

async function maybeDispatchWhatsAppOpsAlert(
  env: AppEnv,
  params: {
    tenantId: string;
    tenantSlug: string;
    businessName: string;
    phoneE164: string;
    isAuthError: boolean;
    metaErrorCode: number | null;
    httpStatus: number | null;
    errorMessage: string;
    forceImmediate?: boolean;
  },
  pushFetchImpl?: typeof fetch
): Promise<{ opsAlertTriggered: boolean; failureCount10m: number }> {
  const countKey = `wa:send_fail_cnt:${params.tenantId}`;
  const cooldownKey = `wa:send_fail_alert:${params.tenantId}`;

  let failureCount10m = 1;
  try {
    const prevRaw = await env.RATE_LIMIT_KV.get(countKey);
    const prev = prevRaw ? Number.parseInt(prevRaw, 10) || 0 : 0;
    failureCount10m = prev + 1;
    await env.RATE_LIMIT_KV.put(countKey, String(failureCount10m), {
      expirationTtl: SEND_FAIL_WINDOW_TTL_SECONDS,
    });
  } catch {
    // Non-fatal if KV unavailable
  }

  const shouldAlert =
    params.forceImmediate || params.isAuthError || failureCount10m >= SEND_FAIL_SPIKE_THRESHOLD;
  if (!shouldAlert) {
    return { opsAlertTriggered: false, failureCount10m };
  }

  try {
    const alreadyAlerted = await env.RATE_LIMIT_KV.get(cooldownKey);
    if (alreadyAlerted) {
      return { opsAlertTriggered: false, failureCount10m };
    }
    await env.RATE_LIMIT_KV.put(cooldownKey, '1', {
      expirationTtl: SEND_FAIL_ALERT_COOLDOWN_SECONDS,
    });
  } catch {
    // Proceed with alert if KV fails
  }

  const cleanErr = params.errorMessage.slice(0, 140) || 'Unknown Meta Cloud API error';
  logEvent('error', 'whatsapp.outbound_failure_alert', {
    tenantId: params.tenantId,
    tenantSlug: params.tenantSlug,
    phoneE164: params.phoneE164,
    isAuthError: params.isAuthError,
    failureCount10m,
    metaErrorCode: params.metaErrorCode,
    httpStatus: params.httpStatus,
    errorMessage: cleanErr,
  });

  try {
    await notifySuperAdminsAgencyEvent(
      env,
      {
        title: params.isAuthError
          ? `CRITICAL: WhatsApp Auth Dead • ${params.businessName}`
          : `WhatsApp Delivery Spike (${failureCount10m}/10m) • ${params.businessName}`,
        body: params.isAuthError
          ? `Meta Graph rejected outbound WhatsApp (HTTP ${params.httpStatus ?? '?'} / code ${params.metaErrorCode ?? '?'}): ${cleanErr}`
          : `${failureCount10m} outbound WhatsApp sends failed in 10m. Latest (…${params.phoneE164.slice(-4)}): ${cleanErr}`,
        tag: params.isAuthError ? `wa-auth-fail-${params.tenantSlug}` : `wa-spike-fail-${params.tenantSlug}`,
        url: 'https://app.7starlabs.com/os/',
        urgency: 'high',
      },
      pushFetchImpl
    );
  } catch {
    // Never break message logging if push transport is unreachable
  }

  return { opsAlertTriggered: true, failureCount10m };
}

interface GuestRecord {
  id: string;
  phone_e164: string;
  full_name: string;
  card_code: string;
  vip_tier: string;
  loyalty_points: number;
  total_spend_kes: number;
  visits_count: number;
  active_table_label: string;
  ai_paused_until: string | null;
  marketing_opt_out: number;
  marketing_opt_out_at: string | null;
  unread_count: number;
  last_message_at: string | null;
}

interface ThreadRow {
  phone_e164: string;
  last_body: string;
  last_direction: string;
  last_sender_type: string;
  last_delivery_status: string;
  last_message_at: string;
  last_inbound_at: string | null;
  message_count: number;
  guest_id: string | null;
  full_name: string | null;
  card_code: string | null;
  vip_tier: string | null;
  loyalty_points: number | null;
  total_spend_kes: number | null;
  visits_count: number | null;
  active_table_label: string | null;
  ai_paused_until: string | null;
  marketing_opt_out: number | null;
  unread_count: number | null;
}

async function resolveGuestByIdentifier(
  env: AppEnv,
  tenantId: TenantId,
  phoneOrGuestId: string
): Promise<{ phoneE164: string; guest: GuestRecord | null }> {
  const raw = phoneOrGuestId.trim();
  if (!raw) {
    throw new AppError(400, 'INVALID_THREAD_ID', 'Provide a valid guest ID or phone number.');
  }

  if (raw.startsWith('gst_')) {
    const guest = await env.DB.prepare(
      `SELECT id, phone_e164, full_name, card_code, vip_tier, loyalty_points, total_spend_kes,
              visits_count, active_table_label, ai_paused_until, marketing_opt_out,
              marketing_opt_out_at, unread_count, last_message_at
       FROM guests WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(raw, tenantId)
      .first<GuestRecord>();
    if (!guest) {
      throw new AppError(404, 'GUEST_NOT_FOUND', 'Guest thread not found in this venue.');
    }
    return { phoneE164: guest.phone_e164, guest };
  }

  const phoneE164 = normalizeWhatsAppSenderId(raw);
  if (!isValidWhatsAppSenderId(phoneE164)) {
    throw new AppError(400, 'INVALID_PHONE', 'Provide a valid E.164 phone number or Meta BSUID.');
  }

  const guest = await env.DB.prepare(
    `SELECT id, phone_e164, full_name, card_code, vip_tier, loyalty_points, total_spend_kes,
            visits_count, active_table_label, ai_paused_until, marketing_opt_out,
            marketing_opt_out_at, unread_count, last_message_at
     FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
  )
    .bind(tenantId, phoneE164)
    .first<GuestRecord>();

  return { phoneE164, guest: guest ?? null };
}

async function ensureGuestRecord(
  env: AppEnv,
  tenantId: TenantId,
  phoneE164: string,
  fallbackName?: string
): Promise<GuestRecord> {
  const existing = await env.DB.prepare(
    `SELECT id, phone_e164, full_name, card_code, vip_tier, loyalty_points, total_spend_kes,
            visits_count, active_table_label, ai_paused_until, marketing_opt_out,
            marketing_opt_out_at, unread_count, last_message_at
     FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
  )
    .bind(tenantId, phoneE164)
    .first<GuestRecord>();
  if (existing) return existing;

  const newId = `gst_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const cardCode = `CHAT-${randomHex(3).toUpperCase()}`;
  const displayName = (fallbackName || '').trim() || `Guest ${phoneE164.slice(-4)}`;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT OR IGNORE INTO guests (
       id, tenant_id, phone_e164, full_name, card_code, vip_tier, loyalty_points,
       loyalty_stamps, visits_count, last_message_at, unread_count, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'bronze', 0, 0, 0, ?, 0, ?, ?)`
  )
    .bind(newId, tenantId, phoneE164, displayName, cardCode, nowIso, nowIso, nowIso)
    .run();

  const created = await env.DB.prepare(
    `SELECT id, phone_e164, full_name, card_code, vip_tier, loyalty_points, total_spend_kes,
            visits_count, active_table_label, ai_paused_until, marketing_opt_out,
            marketing_opt_out_at, unread_count, last_message_at
     FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
  )
    .bind(tenantId, phoneE164)
    .first<GuestRecord>();

  if (!created) {
    throw new AppError(500, 'GUEST_CREATE_FAILED', 'Could not initialize guest chat profile.');
  }
  return created;
}

export async function listInboxThreads(
  env: AppEnv,
  tenantId: TenantId,
  options?: {
    filter?: 'all' | 'paused' | 'unread';
    search?: string;
    limit?: number;
  }
) {
  const safeLimit = Math.min(Math.max(options?.limit ?? 60, 1), 150);
  const nowMs = Date.now();

  const res = await env.DB.prepare(
    `WITH latest_per_phone AS (
       SELECT phone_e164,
              MAX(created_at) AS max_created_at,
              MAX(CASE WHEN direction = 'inbound' THEN created_at ELSE NULL END) AS last_inbound_at,
              COUNT(*) AS message_count
       FROM whatsapp_messages
       WHERE tenant_id = ?
       GROUP BY phone_e164
     )
     SELECT lp.phone_e164,
            lp.max_created_at AS last_message_at,
            lp.last_inbound_at,
            lp.message_count,
            COALESCE(
              (SELECT m2.body FROM whatsapp_messages m2
               WHERE m2.tenant_id = ? AND m2.phone_e164 = lp.phone_e164
               ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1), ''
            ) AS last_body,
            COALESCE(
              (SELECT m2.direction FROM whatsapp_messages m2
               WHERE m2.tenant_id = ? AND m2.phone_e164 = lp.phone_e164
               ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1), 'inbound'
            ) AS last_direction,
            COALESCE(
              (SELECT m2.sender_type FROM whatsapp_messages m2
               WHERE m2.tenant_id = ? AND m2.phone_e164 = lp.phone_e164
               ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1), 'guest'
            ) AS last_sender_type,
            COALESCE(
              (SELECT m2.delivery_status FROM whatsapp_messages m2
               WHERE m2.tenant_id = ? AND m2.phone_e164 = lp.phone_e164
               ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1), 'received'
            ) AS last_delivery_status,
            g.id AS guest_id,
            g.full_name,
            g.card_code,
            g.vip_tier,
            g.loyalty_points,
            g.total_spend_kes,
            g.visits_count,
            g.active_table_label,
            g.ai_paused_until,
            g.marketing_opt_out,
            g.unread_count
     FROM latest_per_phone lp
     LEFT JOIN guests g ON g.tenant_id = ? AND g.phone_e164 = lp.phone_e164
     ORDER BY lp.max_created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, tenantId, tenantId, tenantId, tenantId, tenantId, safeLimit)
    .all<ThreadRow>();

  const searchLower = (options?.search || '').trim().toLowerCase();
  const filter = options?.filter || 'all';

  let pausedCount = 0;
  let unreadThreads = 0;
  let totalUnreadMessages = 0;
  let optOutCount = 0;

  const formatted = res.results.map((r) => {
    const pausedMs = r.ai_paused_until ? Date.parse(r.ai_paused_until) : 0;
    const aiPaused = Boolean(pausedMs && pausedMs > nowMs);
    const unread = Number(r.unread_count ?? 0);
    const optedOut = Number(r.marketing_opt_out ?? 0) === 1;

    if (aiPaused) pausedCount++;
    if (unread > 0) {
      unreadThreads++;
      totalUnreadMessages += unread;
    }
    if (optedOut) optOutCount++;

    return {
      phoneE164: r.phone_e164,
      guestId: r.guest_id,
      guestName: r.full_name || `WhatsApp ${r.phone_e164.slice(-4)}`,
      cardCode: r.card_code || '',
      vipTier: r.vip_tier || 'bronze',
      loyaltyPoints: Number(r.loyalty_points ?? 0),
      totalSpendKes: Number(r.total_spend_kes ?? 0),
      visitsCount: Number(r.visits_count ?? 0),
      activeTableLabel: r.active_table_label || '',
      aiPaused,
      aiPausedUntil: aiPaused ? r.ai_paused_until : null,
      aiPausedMinutesRemaining: aiPaused ? Math.max(1, Math.ceil((pausedMs - nowMs) / 60_000)) : 0,
      marketingOptOut: optedOut,
      unreadCount: unread,
      messageCount: Number(r.message_count ?? 0),
      lastMessageAt: r.last_message_at,
      lastInboundAt: r.last_inbound_at || null,
      within24hWindow: isWithinWhatsApp24hWindow(r.last_inbound_at, nowMs),
      lastMessageBody: r.last_body,
      lastDirection: r.last_direction,
      lastSenderType: r.last_sender_type,
      lastDeliveryStatus: r.last_delivery_status,
    };
  });

  const filtered = formatted.filter((t) => {
    if (filter === 'paused' && !t.aiPaused) return false;
    if (filter === 'unread' && t.unreadCount <= 0) return false;
    if (searchLower) {
      const hay = `${t.guestName} ${t.phoneE164} ${t.cardCode} ${t.activeTableLabel} ${t.lastMessageBody}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  return {
    summary: {
      totalThreads: formatted.length,
      pausedCount,
      unreadThreads,
      totalUnreadMessages,
      optOutCount,
    },
    threads: filtered,
  };
}

export async function getInboxThreadDetail(
  env: AppEnv,
  principal: AuthPrincipal,
  phoneOrGuestId: string,
  limit = 100
) {
  const safeLimit = Math.min(Math.max(limit, 1), 250);
  const { phoneE164, guest } = await resolveGuestByIdentifier(env, principal.tenantId, phoneOrGuestId);

  const [messagesRes, ordersRes, reservationsRes, lastInboundRow] = await Promise.all([
    env.DB.prepare(
      `SELECT id, guest_id, phone_e164, direction, sender_type, staff_id, staff_name,
              external_message_id, message_type, body, template_name, delivery_status,
              error_message, created_at
       FROM whatsapp_messages
       WHERE tenant_id = ? AND phone_e164 = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
      .bind(principal.tenantId, phoneE164, safeLimit)
      .all(),
    env.DB.prepare(
      `SELECT id, order_ref, table_label, total_kes, paid_kes, status, created_at
       FROM orders
       WHERE tenant_id = ? AND guest_phone = ?
       ORDER BY created_at DESC
       LIMIT 5`
    )
      .bind(principal.tenantId, phoneE164)
      .all(),
    env.DB.prepare(
      `SELECT id, reservation_code, zone_name, table_label, reservation_date, time_slot, party_size, status
       FROM reservations
       WHERE tenant_id = ? AND guest_phone = ?
       ORDER BY created_at DESC
       LIMIT 3`
    )
      .bind(principal.tenantId, phoneE164)
      .all(),
    env.DB.prepare(
      `SELECT MAX(created_at) AS last_inbound_at
       FROM whatsapp_messages
       WHERE tenant_id = ? AND phone_e164 = ? AND direction = 'inbound'`
    )
      .bind(principal.tenantId, phoneE164)
      .first<{ last_inbound_at: string | null }>(),
  ]);

  // Mark thread read when staff opens it
  if (guest && guest.unread_count > 0) {
    await env.DB.prepare(
      `UPDATE guests SET unread_count = 0, updated_at = ? WHERE id = ? AND tenant_id = ?`
    )
      .bind(new Date().toISOString(), guest.id, principal.tenantId)
      .run();
  }

  const nowMs = Date.now();
  const pausedMs = guest?.ai_paused_until ? Date.parse(guest.ai_paused_until) : 0;
  const aiPaused = Boolean(pausedMs && pausedMs > nowMs);
  const lastInboundAt = lastInboundRow?.last_inbound_at || null;
  const within24hWindow = isWithinWhatsApp24hWindow(lastInboundAt, nowMs);

  return {
    phoneE164,
    lastInboundAt,
    within24hWindow,
    guest: guest
      ? {
          id: guest.id,
          fullName: guest.full_name,
          cardCode: guest.card_code,
          vipTier: guest.vip_tier,
          loyaltyPoints: guest.loyalty_points,
          totalSpendKes: guest.total_spend_kes,
          visitsCount: guest.visits_count,
          activeTableLabel: guest.active_table_label,
          aiPaused,
          aiPausedUntil: aiPaused ? guest.ai_paused_until : null,
          marketingOptOut: guest.marketing_opt_out === 1,
        }
      : {
          id: null,
          fullName: `WhatsApp ${phoneE164.slice(-4)}`,
          cardCode: '',
          vipTier: 'bronze',
          loyaltyPoints: 0,
          totalSpendKes: 0,
          visitsCount: 0,
          activeTableLabel: '',
          aiPaused: false,
          aiPausedUntil: null,
          marketingOptOut: false,
        },
    messages: [...messagesRes.results].reverse(),
    recentOrders: ordersRes.results,
    recentReservations: reservationsRes.results,
  };
}

export async function sendHumanInboxReply(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    phone: string;
    body: string;
    autoPauseHours: number;
    templateName?: string;
    templateLanguage?: string;
    templateVariables?: string[];
  },
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch; pushFetchImpl?: typeof fetch }
) {
  const phoneE164 = normalizeWhatsAppSenderId(input.phone);
  if (!isValidWhatsAppSenderId(phoneE164)) {
    throw new AppError(400, 'INVALID_PHONE', 'Recipient identifier must be a valid E.164 phone number or Meta BSUID.');
  }

  const blockCheck = await isPhoneBlocked(env, principal.tenantId, phoneE164);
  if (blockCheck.blocked) {
    throw new AppError(
      403,
      'PHONE_BLOCKED_BY_SHIELD',
      'This phone number is currently blocked by the Prompt-Injection Shield. Unblock it in Security Shield before replying.'
    );
  }

  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, whatsapp_phone_number_id, whatsapp_token_enc
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{
      id: string;
      slug: string;
      business_name: string;
      whatsapp_phone_number_id: string;
      whatsapp_token_enc?: string;
    }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found.');
  }

  const cleanTemplateName = (input.templateName ?? '').trim().toLowerCase();
  let templateLanguage = (input.templateLanguage ?? 'en').trim() || 'en';
  const templateVariables = (input.templateVariables ?? []).map((v) => v.trim()).filter(Boolean);

  if (cleanTemplateName) {
    const tplRow = await env.DB.prepare(
      `SELECT template_name, language_code, meta_status
       FROM whatsapp_templates
       WHERE tenant_id = ? AND template_name = ? LIMIT 1`
    )
      .bind(principal.tenantId, cleanTemplateName)
      .first<{ template_name: string; language_code: string; meta_status: string }>();

    if (tplRow?.meta_status === 'rejected') {
      throw new AppError(
        422,
        'TEMPLATE_REJECTED',
        `WhatsApp template '${cleanTemplateName}' was rejected by Meta and cannot be dispatched.`
      );
    }
    if (tplRow?.language_code && !input.templateLanguage) {
      templateLanguage = tplRow.language_code;
    }
  }

  const guest = await ensureGuestRecord(env, principal.tenantId, phoneE164);
  const nowIso = new Date().toISOString();
  const safePauseHours = Math.min(Math.max(input.autoPauseHours ?? 0, 0), 72);
  const pausedUntil =
    safePauseHours > 0 ? new Date(Date.now() + safePauseHours * 3600 * 1000).toISOString() : guest.ai_paused_until;

  const fetchFn = options?.fetchImpl ?? fetch;
  let deliveryMode: 'meta_live' | 'outbox_connector' = 'outbox_connector';
  let deliveryStatus: 'queued' | 'sent' | 'failed' = 'queued';
  let metaMessageId = '';
  let errorMessage = '';
  let metaErrorCode: number | null = null;
  let outside24hWindow = false;
  let authError = false;

  const resolvedToken = await resolveTenantWhatsAppToken(env, tenant.id, tenant.whatsapp_token_enc);
  const metaToken = resolvedToken.token;
  if (resolvedToken.source === 'decrypt_error' && tenant.whatsapp_phone_number_id) {
    deliveryMode = 'meta_live';
    deliveryStatus = 'failed';
    authError = true;
    errorMessage = 'Tenant WhatsApp credential vault decryption failed. Re-save token in Super-Admin Console.';
    await maybeDispatchWhatsAppOpsAlert(
      env,
      {
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        businessName: tenant.business_name,
        phoneE164,
        isAuthError: true,
        metaErrorCode: null,
        httpStatus: 500,
        errorMessage,
        forceImmediate: true,
      },
      options?.pushFetchImpl
    );
  } else if (metaToken && tenant.whatsapp_phone_number_id) {
    deliveryMode = 'meta_live';
    const graphVer = env.META_GRAPH_VERSION || 'v22.0';
    const targetRecipient = isWhatsAppBsuid(phoneE164) ? { recipient: phoneE164 } : { to: phoneE164 };
    const metaPayload = cleanTemplateName
      ? {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          ...targetRecipient,
          type: 'template',
          template: {
            name: cleanTemplateName,
            language: { code: templateLanguage },
            ...(templateVariables.length > 0
              ? {
                  components: [
                    {
                      type: 'body',
                      parameters: templateVariables.map((text) => ({ type: 'text', text })),
                    },
                  ],
                }
              : {}),
          },
        }
      : {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          ...targetRecipient,
          type: 'text',
          text: {
            preview_url: false,
            body: input.body,
          },
        };

    try {
      const res = await fetchFn(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(tenant.whatsapp_phone_number_id)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${metaToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(metaPayload),
          signal: AbortSignal.timeout(10_000),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string; code?: number; error_subcode?: number };
      };
      if (res.ok) {
        deliveryStatus = 'sent';
        metaMessageId = String(json.messages?.[0]?.id || '');
      } else {
        deliveryStatus = 'failed';
        metaErrorCode = typeof json.error?.code === 'number' ? json.error.code : null;
        outside24hWindow = metaErrorCode === 131047;
        authError = res.status === 401 || metaErrorCode === 190;
        errorMessage = outside24hWindow
          ? "Outside Meta's 24-hour customer service window (Meta 131047). Send an approved WhatsApp template to re-open the conversation."
          : String(json.error?.message || `Meta Graph HTTP ${res.status}`).slice(0, 240);
        if (authError) {
          await maybeDispatchWhatsAppOpsAlert(
            env,
            {
              tenantId: tenant.id,
              tenantSlug: tenant.slug,
              businessName: tenant.business_name,
              phoneE164,
              isAuthError: true,
              metaErrorCode,
              httpStatus: res.status,
              errorMessage,
              forceImmediate: true,
            },
            options?.pushFetchImpl
          );
        }
      }
    } catch (err) {
      deliveryStatus = 'failed';
      errorMessage = err instanceof Error ? err.message.slice(0, 240) : 'Meta Graph network error';
    }
  }

  const msgId = `wmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const messageType = cleanTemplateName ? 'template' : 'text';
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO whatsapp_messages (
         id, tenant_id, guest_id, phone_e164, direction, sender_type, staff_id, staff_name,
         external_message_id, message_type, body, template_name, delivery_status, error_message, created_at
       ) VALUES (?, ?, ?, ?, 'outbound', 'human_staff', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      msgId,
      principal.tenantId,
      guest.id,
      phoneE164,
      principal.staffId,
      principal.fullName,
      metaMessageId,
      messageType,
      input.body,
      cleanTemplateName,
      deliveryStatus,
      errorMessage,
      nowIso
    ),
    env.DB.prepare(
      `UPDATE guests
       SET ai_paused_until = ?, last_message_at = ?, unread_count = 0, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(pausedUntil, nowIso, nowIso, guest.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'inbox.human_reply_sent',
      resourceType: 'whatsapp_message',
      resourceId: msgId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        phoneE164,
        deliveryMode,
        deliveryStatus,
        templateName: cleanTemplateName || null,
        metaErrorCode,
        outside24hWindow,
        authError,
        autoPauseHours: safePauseHours,
        pausedUntil,
      },
    }),
  ];

  // Sync human reply to downstream Postgres/n8n AI memory in BOTH outbox_connector and successful meta_live modes
  // (never emit on failed meta_live send so dead messages do not pollute AI conversation memory or trigger retries)
  if (deliveryMode === 'outbox_connector' || (deliveryMode === 'meta_live' && deliveryStatus === 'sent')) {
    const alreadyDeliveredViaMeta = deliveryMode === 'meta_live' && deliveryStatus === 'sent';
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'whatsapp.human_reply',
        aggregateId: msgId,
        payload: {
          messageId: msgId,
          phoneE164,
          guestName: guest.full_name,
          body: input.body,
          staffName: principal.fullName,
          aiPausedUntil: pausedUntil,
          alreadyDeliveredViaMeta,
          metaMessageId: metaMessageId || null,
          templateName: cleanTemplateName || null,
          templateLanguage: cleanTemplateName ? templateLanguage : null,
          templateVariables: cleanTemplateName ? templateVariables : [],
        },
      })
    );
  }

  if (safePauseHours > 0) {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'guest.ai_paused',
        aggregateId: guest.id,
        payload: {
          guestId: guest.id,
          phoneE164,
          aiPausedUntil: pausedUntil,
          actorName: principal.fullName,
        },
      })
    );
  }

  await env.DB.batch(stmts);

  return {
    messageId: msgId,
    phoneE164,
    guestId: guest.id,
    deliveryMode,
    deliveryStatus,
    metaMessageId: metaMessageId || null,
    errorMessage: errorMessage || null,
    metaErrorCode,
    outside24hWindow,
    authError,
    templateName: cleanTemplateName || null,
    aiPausedUntil: pausedUntil,
  };
}

export async function toggleThreadAiTakeover(
  env: AppEnv,
  principal: AuthPrincipal,
  phoneOrGuestId: string,
  hours: number,
  meta: RequestMeta
) {
  const { phoneE164, guest: existing } = await resolveGuestByIdentifier(env, principal.tenantId, phoneOrGuestId);
  const safeHours = Math.min(Math.max(hours, 0), 72);
  const guest = existing ?? (await ensureGuestRecord(env, principal.tenantId, phoneE164));
  const nowIso = new Date().toISOString();
  const pausedUntil = safeHours > 0 ? new Date(Date.now() + safeHours * 3600 * 1000).toISOString() : null;

  const sysMsgId = `wmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const sysNote = pausedUntil
    ? `Human Takeover ON — AI Concierge paused for ${safeHours}h by ${principal.fullName}.`
    : `Human Takeover OFF — AI Concierge resumed by ${principal.fullName}.`;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE guests SET ai_paused_until = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
    ).bind(pausedUntil, nowIso, guest.id, principal.tenantId),
    env.DB.prepare(
      `INSERT INTO whatsapp_messages (
         id, tenant_id, guest_id, phone_e164, direction, sender_type, staff_id, staff_name,
         external_message_id, message_type, body, delivery_status, created_at
       ) VALUES (?, ?, ?, ?, 'outbound', 'system', ?, ?, '', 'system', ?, 'delivered', ?)`
    ).bind(sysMsgId, principal.tenantId, guest.id, phoneE164, principal.staffId, principal.fullName, sysNote, nowIso),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: pausedUntil ? 'guest.ai_paused' : 'guest.ai_resumed',
      aggregateId: guest.id,
      payload: {
        guestId: guest.id,
        phoneE164,
        aiPausedUntil: pausedUntil,
        actorName: principal.fullName,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: pausedUntil ? 'inbox.ai_paused' : 'inbox.ai_resumed',
      resourceType: 'guest',
      resourceId: guest.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { phoneE164, hours: safeHours, pausedUntil },
    }),
  ]);

  return {
    guestId: guest.id,
    phoneE164,
    aiPaused: Boolean(pausedUntil),
    aiPausedUntil: pausedUntil,
  };
}

export async function setThreadMarketingOptOut(
  env: AppEnv,
  principal: AuthPrincipal,
  phoneOrGuestId: string,
  optedOut: boolean,
  meta: RequestMeta
) {
  const { phoneE164, guest: existing } = await resolveGuestByIdentifier(env, principal.tenantId, phoneOrGuestId);
  const guest = existing ?? (await ensureGuestRecord(env, principal.tenantId, phoneE164));
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE guests
       SET marketing_opt_out = ?, marketing_opt_out_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(optedOut ? 1 : 0, optedOut ? nowIso : null, nowIso, guest.id, principal.tenantId),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: optedOut ? 'whatsapp.marketing_opt_out' : 'whatsapp.marketing_opt_in',
      aggregateId: guest.id,
      payload: {
        guestId: guest.id,
        phoneE164,
        guestName: guest.full_name,
        actorName: principal.fullName,
        source: 'staff_inbox',
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: optedOut ? 'guest.marketing_opt_out_staff' : 'guest.marketing_opt_in_staff',
      resourceType: 'guest',
      resourceId: guest.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { phoneE164, optedOut },
    }),
  ]);

  return { guestId: guest.id, phoneE164, marketingOptOut: optedOut };
}

export async function mirrorExternalWhatsAppMessage(
  env: AppEnv,
  tenantSlug: string,
  token: string,
  input: {
    phone: string;
    direction: 'inbound' | 'outbound';
    senderType: 'guest' | 'ai_concierge' | 'human_staff' | 'broadcast' | 'system';
    body: string;
    externalMessageId?: string;
    messageType: string;
    templateName: string;
    deliveryStatus: 'received' | 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
    guestName?: string;
    errorMessage?: string;
    metaErrorCode?: number;
    httpStatus?: number;
  },
  _meta: RequestMeta,
  options?: { pushFetchImpl?: typeof fetch }
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, whatsapp_webhook_secret FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
  )
    .bind(tenantSlug)
    .first<{ id: string; slug: string; business_name: string; whatsapp_webhook_secret: string }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', `Venue '${tenantSlug}' was not found.`);
  }
  if (!token || !tenant.whatsapp_webhook_secret || !(await timingSafeEqualStr(token, tenant.whatsapp_webhook_secret))) {
    throw new AppError(401, 'INVALID_WEBHOOK_TOKEN', 'Invalid WhatsApp mirror authentication token.');
  }

  const phoneE164 = normalizeWhatsAppSenderId(input.phone);
  if (!isValidWhatsAppSenderId(phoneE164)) {
    throw new AppError(400, 'INVALID_PHONE', 'Invalid phone number or Meta BSUID.');
  }

  const guest = await env.DB.prepare(
    `SELECT id FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
  )
    .bind(tenant.id, phoneE164)
    .first<{ id: string }>();

  const nowIso = new Date().toISOString();
  const msgId = `wmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const extId = (input.externalMessageId || '').trim();
  const cleanErrorMessage = (
    input.errorMessage ||
    (input.body.startsWith('SEND_FAILED:') ? input.body.slice('SEND_FAILED:'.length).trim() : '')
  ).slice(0, 300);

  const ins = await env.DB.prepare(
    `INSERT OR IGNORE INTO whatsapp_messages (
       id, tenant_id, guest_id, phone_e164, direction, sender_type, external_message_id,
       message_type, body, template_name, delivery_status, error_message, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      msgId,
      tenant.id,
      guest?.id ?? null,
      phoneE164,
      input.direction,
      input.senderType,
      extId,
      input.messageType || 'text',
      input.body,
      input.templateName || '',
      input.deliveryStatus || 'sent',
      cleanErrorMessage,
      nowIso
    )
    .run();

  const deduplicated = (ins.meta?.changes ?? 0) === 0;
  if (!deduplicated && guest) {
    await env.DB.prepare(
      `UPDATE guests
       SET last_message_at = ?,
           unread_count = CASE WHEN ? = 'inbound' THEN unread_count + 1 ELSE unread_count END,
           updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    )
      .bind(nowIso, input.direction, nowIso, guest.id, tenant.id)
      .run();
  }

  let opsAlertTriggered = false;
  let failureCount10m = 0;
  const isFailure = input.deliveryStatus === 'failed' || input.body.startsWith('SEND_FAILED:');
  if (!deduplicated && isFailure) {
    const metaErrorCode = typeof input.metaErrorCode === 'number' ? input.metaErrorCode : null;
    const httpStatus = typeof input.httpStatus === 'number' ? input.httpStatus : null;
    const isAuthError =
      httpStatus === 401 ||
      metaErrorCode === 190 ||
      /\b(190|401|expired|invalid oauth|session has expired)\b/i.test(cleanErrorMessage);

    const alertOutcome = await maybeDispatchWhatsAppOpsAlert(
      env,
      {
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        businessName: tenant.business_name,
        phoneE164,
        isAuthError,
        metaErrorCode,
        httpStatus,
        errorMessage: cleanErrorMessage || input.body,
      },
      options?.pushFetchImpl
    );
    opsAlertTriggered = alertOutcome.opsAlertTriggered;
    failureCount10m = alertOutcome.failureCount10m;
  }

  return {
    mirrored: !deduplicated,
    deduplicated,
    messageId: msgId,
    tenantId: asTenantId(tenant.id),
    phoneE164,
    opsAlertTriggered,
    failureCount10m,
  };
}
