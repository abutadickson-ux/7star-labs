import type { TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { getTenantClientOrigin } from './domainService.ts';
import { resolveTenantWhatsAppToken } from './tenantTokenService.ts';

export interface AgentDiagnosticBlocker {
  severity: 'critical' | 'warning';
  code: string;
  title: string;
  detail: string;
  action: string;
}

interface TenantDiagnosticRow {
  id: string;
  slug: string;
  business_name: string;
  custom_hostname: string | null;
  whatsapp_phone_number_id: string;
  whatsapp_waba_id: string;
  whatsapp_verify_token: string;
  whatsapp_upstream_url: string;
  whatsapp_token_enc?: string;
  status: string;
}

interface MetaPhoneProbeResponse {
  id?: string;
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  status?: string;
  code_verification_status?: string;
  name_status?: string;
  platform_type?: string;
  account_mode?: string;
  messaging_limit_tier?: string;
  is_official_business_account?: boolean;
  throughput?: { level?: string };
  webhook_configuration?: {
    application?: string;
    whatsapp_business_account?: string;
    phone_number?: string;
  };
  error?: { message?: string; code?: number; error_subcode?: number; type?: string };
}

interface MetaWabaProbeResponse {
  id?: string;
  name?: string;
  account_review_status?: string;
  business_verification_status?: string;
  message_template_namespace?: string;
  error?: { message?: string; code?: number };
}

interface MetaSubscribedAppsResponse {
  data?: Array<{
    whatsapp_business_api_data?: {
      id?: string;
      name?: string;
      link?: string;
    };
  }>;
  error?: { message?: string; code?: number };
}

function maskSenderForTelemetry(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return 'unknown';
  if (s.length <= 6) return '***';
  return `${s.slice(0, 3)}***${s.slice(-4)}`;
}

async function probeMetaJson<T>(
  url: string,
  metaToken: string,
  fetchFn: typeof fetch
): Promise<{ ok: boolean; status: number; latencyMs: number; json: T | null; networkError?: string }> {
  const started = Date.now();
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${metaToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    });
    const json = (await res.json().catch(() => null)) as T | null;
    return { ok: res.ok, status: res.status, latencyMs: Date.now() - started, json };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      json: null,
      networkError: err instanceof Error ? err.message.slice(0, 180) : 'Meta Graph probe failed',
    };
  }
}

export async function runAgentAccessibilityDiagnostics(
  env: AppEnv,
  tenantId: TenantId,
  options?: { fetchImpl?: typeof fetch }
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname, whatsapp_phone_number_id,
            whatsapp_waba_id, whatsapp_verify_token, whatsapp_upstream_url, whatsapp_token_enc, status
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(tenantId)
    .first<TenantDiagnosticRow>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Tenant was not found.');
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const graphVer = (env.META_GRAPH_VERSION || 'v22.0').trim();
  const resolvedToken = await resolveTenantWhatsAppToken(env, tenant.id, tenant.whatsapp_token_enc);
  const metaToken = resolvedToken.token.trim();
  const metaAppSecretBound = Boolean((env.META_APP_SECRET ?? '').trim());
  const apiOrigin = (env.PLATFORM_API_ORIGIN || 'https://api.7starlabs.com').replace(/\/$/, '');
  const expectedEdgeWebhook = `${apiOrigin}/v1/webhooks/meta/${tenant.slug}`;
  const publicPortalOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const phoneNumberId = (tenant.whatsapp_phone_number_id || '').trim();
  const wabaId = (tenant.whatsapp_waba_id || '').trim();

  const blockers: AgentDiagnosticBlocker[] = [];

  // 1. Live Meta Graph API Phone Number Probe (with safe field fallback for API version drift)
  let metaPhone: {
    probed: boolean;
    ok: boolean;
    httpStatus: number;
    latencyMs: number;
    displayPhoneNumber: string | null;
    verifiedName: string | null;
    status: string | null;
    accountMode: string | null;
    qualityRating: string | null;
    codeVerificationStatus: string | null;
    nameStatus: string | null;
    platformType: string | null;
    messagingLimitTier: string | null;
    throughputLevel: string | null;
    isOfficialBusinessAccount: boolean | null;
    webhookConfiguration: {
      application: string | null;
      whatsappBusinessAccount: string | null;
      phoneNumber: string | null;
    };
    error: string | null;
  } = {
    probed: false,
    ok: false,
    httpStatus: 0,
    latencyMs: 0,
    displayPhoneNumber: null,
    verifiedName: null,
    status: null,
    accountMode: null,
    qualityRating: null,
    codeVerificationStatus: null,
    nameStatus: null,
    platformType: null,
    messagingLimitTier: null,
    throughputLevel: null,
    isOfficialBusinessAccount: null,
    webhookConfiguration: {
      application: null,
      whatsappBusinessAccount: null,
      phoneNumber: null,
    },
    error: null,
  };

  if (!metaToken) {
    blockers.push({
      severity: 'critical',
      code: 'META_TOKEN_MISSING',
      title: 'Meta Cloud API Access Token Not Bound',
      detail: 'META_WHATSAPP_TOKEN secret is empty on Cloudflare Edge, preventing Edge Failover and direct replies.',
      action: 'Bind a permanent Meta System User token to META_WHATSAPP_TOKEN via wrangler secret put.',
    });
  }

  if (!phoneNumberId) {
    blockers.push({
      severity: 'critical',
      code: 'META_PHONE_ID_MISSING',
      title: 'WhatsApp Phone Number ID Not Configured',
      detail: 'Tenant whatsapp_phone_number_id is empty, so outbound Cloud API sends cannot target your number.',
      action: 'Set your Meta Phone Number ID in Staff OS -> Integrations.',
    });
  }

  if (metaToken && phoneNumberId) {
    const fullFields =
      'id,display_phone_number,verified_name,quality_rating,status,code_verification_status,name_status,platform_type,account_mode,messaging_limit_tier,throughput,is_official_business_account,webhook_configuration';
    let probe = await probeMetaJson<MetaPhoneProbeResponse>(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}?fields=${encodeURIComponent(fullFields)}`,
      metaToken,
      fetchFn
    );

    // Fallback to minimal fields if Meta rejects a newer/deprecated field name (error code 100)
    if (!probe.ok && probe.json?.error?.code === 100 && /nonexisting field/i.test(probe.json.error.message || '')) {
      const safeFields =
        'id,display_phone_number,verified_name,quality_rating,status,code_verification_status,name_status,platform_type,account_mode,webhook_configuration';
      probe = await probeMetaJson<MetaPhoneProbeResponse>(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}?fields=${encodeURIComponent(safeFields)}`,
        metaToken,
        fetchFn
      );
    }

    const d = probe.json;
    metaPhone = {
      probed: true,
      ok: probe.ok && !d?.error,
      httpStatus: probe.status,
      latencyMs: probe.latencyMs,
      displayPhoneNumber: d?.display_phone_number ?? null,
      verifiedName: d?.verified_name ?? null,
      status: d?.status ?? null,
      accountMode: d?.account_mode ?? null,
      qualityRating: d?.quality_rating ?? null,
      codeVerificationStatus: d?.code_verification_status ?? null,
      nameStatus: d?.name_status ?? null,
      platformType: d?.platform_type ?? null,
      messagingLimitTier: d?.messaging_limit_tier ?? null,
      throughputLevel: d?.throughput?.level ?? null,
      isOfficialBusinessAccount:
        typeof d?.is_official_business_account === 'boolean' ? d.is_official_business_account : null,
      webhookConfiguration: {
        application: d?.webhook_configuration?.application ?? null,
        whatsappBusinessAccount: d?.webhook_configuration?.whatsapp_business_account ?? null,
        phoneNumber: d?.webhook_configuration?.phone_number ?? null,
      },
      error: probe.networkError || d?.error?.message || (!probe.ok ? `Meta Graph HTTP ${probe.status}` : null),
    };

    if (!metaPhone.ok) {
      blockers.push({
        severity: 'critical',
        code: 'META_GRAPH_PROBE_FAILED',
        title: 'Meta Cloud API Token or Phone Probe Failed',
        detail: metaPhone.error || 'Could not inspect WhatsApp phone number on Meta Graph API.',
        action: 'Verify META_WHATSAPP_TOKEN has whatsapp_business_management + whatsapp_business_messaging permissions and has not expired.',
      });
    } else {
      if (metaPhone.accountMode && metaPhone.accountMode.toUpperCase() !== 'LIVE') {
        blockers.push({
          severity: 'critical',
          code: 'META_SANDBOX_MODE',
          title: `Meta WhatsApp Account Is in ${metaPhone.accountMode} Mode`,
          detail:
            'In SANDBOX/Development mode, Meta only delivers replies to manually whitelisted test numbers and blocks the general public.',
          action:
            'Switch your Meta App to LIVE mode in Meta Developer Dashboard, add a valid payment method in WhatsApp Manager, and complete Business Verification.',
        });
      }
      if (metaPhone.status && metaPhone.status.toUpperCase() !== 'CONNECTED') {
        blockers.push({
          severity: 'critical',
          code: 'META_PHONE_NOT_CONNECTED',
          title: `WhatsApp Number Status Is ${metaPhone.status}`,
          detail: 'Meta must report CONNECTED before public users can reliably message and receive replies.',
          action: 'Open WhatsApp Manager -> Phone Numbers and complete registration/connection for this number.',
        });
      }
      if (
        metaPhone.codeVerificationStatus &&
        metaPhone.codeVerificationStatus.toUpperCase() !== 'VERIFIED'
      ) {
        blockers.push({
          severity: 'warning',
          code: 'META_PHONE_UNVERIFIED',
          title: `Phone OTP Verification Status: ${metaPhone.codeVerificationStatus}`,
          detail: 'Unverified phone numbers can hit strict throughput or public accessibility limits.',
          action: 'Verify the phone number OTP inside Meta WhatsApp Manager.',
        });
      }

      const activeWebhook =
        metaPhone.webhookConfiguration.phoneNumber ||
        metaPhone.webhookConfiguration.whatsappBusinessAccount ||
        metaPhone.webhookConfiguration.application ||
        '';
      if (!activeWebhook) {
        blockers.push({
          severity: 'critical',
          code: 'META_WEBHOOK_UNCONFIGURED',
          title: 'Meta Inbound Webhook Callback URL Is Empty (Agent Offline)',
          detail:
            'Meta currently has NO active WhatsApp Callback URL (application, WABA, and phone overrides are all null), so inbound guest messages are never delivered to Cloudflare Edge.',
          action: `Run POST /v1/ops/agent/repair-webhook or set Meta App -> WhatsApp -> Configuration -> Callback URL to ${expectedEdgeWebhook} and subscribe the "messages" field.`,
        });
      } else if (activeWebhook.replace(/\/$/, '') !== expectedEdgeWebhook.replace(/\/$/, '')) {
        blockers.push({
          severity: 'critical',
          code: 'META_WEBHOOK_URL_MISMATCH',
          title: 'Meta Webhook Callback Does Not Point to Cloudflare Edge',
          detail: `Meta currently delivers webhooks to "${activeWebhook}" instead of "${expectedEdgeWebhook}".`,
          action: `Update Meta App -> WhatsApp -> Configuration -> Callback URL to ${expectedEdgeWebhook} and disable any competing n8n WhatsApp Trigger nodes.`,
        });
      }
    }
  }

  // 2. Live Meta WABA & Subscribed Apps Probe (when WABA ID is configured)
  let metaWaba: {
    probed: boolean;
    wabaId: string | null;
    ok: boolean;
    name: string | null;
    accountReviewStatus: string | null;
    businessVerificationStatus: string | null;
    subscribedApps: Array<{ id: string; name: string }>;
    error: string | null;
  } = {
    probed: false,
    wabaId: wabaId || null,
    ok: false,
    name: null,
    accountReviewStatus: null,
    businessVerificationStatus: null,
    subscribedApps: [],
    error: null,
  };

  if (metaToken && wabaId) {
    const [wabaProbe, appsProbe] = await Promise.all([
      probeMetaJson<MetaWabaProbeResponse>(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}?fields=id,name,account_review_status,business_verification_status`,
        metaToken,
        fetchFn
      ),
      probeMetaJson<MetaSubscribedAppsResponse>(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
        metaToken,
        fetchFn
      ),
    ]);

    const subscribedApps = (appsProbe.json?.data || [])
      .map((item) => ({
        id: String(item.whatsapp_business_api_data?.id || ''),
        name: String(item.whatsapp_business_api_data?.name || 'Meta App'),
      }))
      .filter((a) => Boolean(a.id));

    metaWaba = {
      probed: true,
      wabaId,
      ok: wabaProbe.ok && !wabaProbe.json?.error,
      name: wabaProbe.json?.name ?? null,
      accountReviewStatus: wabaProbe.json?.account_review_status ?? null,
      businessVerificationStatus: wabaProbe.json?.business_verification_status ?? null,
      subscribedApps,
      error:
        wabaProbe.networkError ||
        wabaProbe.json?.error?.message ||
        appsProbe.networkError ||
        appsProbe.json?.error?.message ||
        null,
    };

    if (appsProbe.ok && subscribedApps.length === 0) {
      blockers.push({
        severity: 'critical',
        code: 'META_WABA_NO_SUBSCRIBED_APP',
        title: 'No Meta App Subscribed to WABA Webhooks',
        detail: 'Meta will not forward public WhatsApp messages until your App is subscribed to the WABA.',
        action: 'Open Meta Developer Console -> WhatsApp -> Configuration and subscribe the messages webhook field.',
      });
    }
    if (
      metaWaba.accountReviewStatus &&
      !['APPROVED', 'PENDING'].includes(metaWaba.accountReviewStatus.toUpperCase())
    ) {
      blockers.push({
        severity: 'critical',
        code: 'META_WABA_REVIEW_RESTRICTED',
        title: `WABA Review Status: ${metaWaba.accountReviewStatus}`,
        detail: 'Your WhatsApp Business Account review status is restricting public messaging.',
        action: 'Resolve account review notices in Meta Business Suite -> Account Quality.',
      });
    }
  }

  // 3. Upstream n8n AI Brain Reachability Probe (safe non-destructive GET /healthz)
  const upstreamUrl = (tenant.whatsapp_upstream_url || '').trim();
  let upstreamProbe: {
    configured: boolean;
    url: string;
    healthUrl: string | null;
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number | null;
    error: string | null;
  } = {
    configured: Boolean(upstreamUrl),
    url: upstreamUrl,
    healthUrl: null,
    reachable: false,
    httpStatus: null,
    latencyMs: null,
    error: null,
  };

  if (upstreamUrl) {
    try {
      const parsed = new URL(upstreamUrl);
      const healthUrl = `${parsed.origin}/healthz`;
      upstreamProbe.healthUrl = healthUrl;
      const started = Date.now();
      const res = await fetchFn(healthUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(5_000),
      });
      upstreamProbe.httpStatus = res.status;
      upstreamProbe.latencyMs = Date.now() - started;
      upstreamProbe.reachable = res.ok;
      if (!res.ok) {
        upstreamProbe.error = `Upstream healthz returned HTTP ${res.status}`;
      }
    } catch (err) {
      upstreamProbe.error = err instanceof Error ? err.message.slice(0, 180) : 'Upstream health check timed out';
    }

    if (!upstreamProbe.reachable) {
      blockers.push({
        severity: 'warning',
        code: 'UPSTREAM_AI_UNREACHABLE',
        title: 'Upstream AI Orchestrator Unreachable (Edge Failover Active)',
        detail:
          upstreamProbe.error ||
          'n8n AI backend did not respond to /healthz. Cloudflare Edge Failover will reply directly to guests while retrying.',
        action: 'Verify your n8n host and DuckDNS tunnel are online, then replay any queued items in Edge Ingress.',
      });
    }
  }

  // 4. D1 Live 24h Traffic, BSUID, Welcome, Outbound Failures & Blocklist Telemetry
  const since24hIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [queueStats, outboundStats, recentFailures, activeBlockedRow] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total_24h,
         SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued_24h,
         SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered_24h,
         SUM(CASE WHEN status = 'dead_letter' THEN 1 ELSE 0 END) AS dead_letter_24h,
         COUNT(DISTINCT sender_phone) AS distinct_senders_24h,
         SUM(CASE WHEN sender_phone LIKE '__.%' THEN 1 ELSE 0 END) AS bsuid_messages_24h,
         SUM(CASE WHEN message_type = 'request_welcome' THEN 1 ELSE 0 END) AS welcome_events_24h,
         MAX(created_at) AS last_inbound_at,
         ROUND(AVG(CASE WHEN status = 'delivered' AND last_latency_ms > 0 THEN last_latency_ms END), 0) AS avg_latency_ms
       FROM whatsapp_ingress_queue
       WHERE tenant_id = ? AND created_at >= ?`
    )
      .bind(tenant.id, since24hIso)
      .first<{
        total_24h: number | null;
        queued_24h: number | null;
        delivered_24h: number | null;
        dead_letter_24h: number | null;
        distinct_senders_24h: number | null;
        bsuid_messages_24h: number | null;
        welcome_events_24h: number | null;
        last_inbound_at: string | null;
        avg_latency_ms: number | null;
      }>(),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN direction = 'outbound' AND delivery_status IN ('sent', 'delivered', 'read') THEN 1 ELSE 0 END) AS sent_24h,
         SUM(CASE WHEN direction = 'outbound' AND delivery_status = 'failed' THEN 1 ELSE 0 END) AS failed_24h
       FROM whatsapp_messages
       WHERE tenant_id = ? AND created_at >= ?`
    )
      .bind(tenant.id, since24hIso)
      .first<{ sent_24h: number | null; failed_24h: number | null }>(),
    env.DB.prepare(
      `SELECT phone_e164, error_message, created_at
       FROM whatsapp_messages
       WHERE tenant_id = ? AND direction = 'outbound' AND delivery_status = 'failed'
       ORDER BY created_at DESC
       LIMIT 5`
    )
      .bind(tenant.id)
      .all<{ phone_e164: string; error_message: string; created_at: string }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM whatsapp_blocked_numbers WHERE tenant_id = ? AND active = 1`
    )
      .bind(tenant.id)
      .first<{ cnt: number | null }>(),
  ]);

  if (!metaAppSecretBound) {
    blockers.push({
      severity: 'warning',
      code: 'META_APP_SECRET_UNSET',
      title: 'Meta HMAC Webhook Signature Not Enforced',
      detail: 'META_APP_SECRET is not set on Cloudflare Edge.',
      action: 'Bind your Meta App Secret to META_APP_SECRET for cryptographic webhook verification.',
    });
  }

  const deadLetter24h = Number(queueStats?.dead_letter_24h ?? 0);
  if (deadLetter24h > 0) {
    blockers.push({
      severity: 'warning',
      code: 'INGRESS_DEAD_LETTERS',
      title: `${deadLetter24h} Dead-Letter Message(s) in Last 24h`,
      detail: 'Messages failed upstream retries and are safely buffered in Cloudflare D1.',
      action: 'Click "Replay All Dead-Letters" in the Edge Ingress tab once upstream n8n is healthy.',
    });
  }

  const failedList = recentFailures.results.map((r) => ({
    recipientMasked: maskSenderForTelemetry(r.phone_e164),
    errorMessage: r.error_message || 'Unknown delivery error',
    createdAt: r.created_at,
  }));

  const hasMeta131030 = failedList.some((f) => /131030|not in allowed list/i.test(f.errorMessage));
  const hasMeta131042 = failedList.some((f) => /131042|payment issue|billing/i.test(f.errorMessage));

  if (hasMeta131030) {
    blockers.push({
      severity: 'critical',
      code: 'META_ERROR_131030_ALLOWED_LIST',
      title: 'Meta Blocked Public Replies (Error 131030: Recipient Not in Allowed List)',
      detail: 'Outbound logs show Meta rejected a real public user because the number is still restricted to Developer test recipients.',
      action: 'Switch Meta App to Live Mode and remove test-number restrictions in Meta Developer Dashboard.',
    });
  }
  if (hasMeta131042) {
    blockers.push({
      severity: 'critical',
      code: 'META_ERROR_131042_BILLING',
      title: 'Meta Blocked Outbound Messages (Error 131042: Payment Method Required)',
      detail: 'Meta WhatsApp Business Account requires a valid payment method before public replies can be delivered.',
      action: 'Add a valid payment card in Meta Business Settings -> WhatsApp Accounts -> Payment Settings.',
    });
  }

  const hasCritical = blockers.some((b) => b.severity === 'critical');
  const hasWarning = blockers.some((b) => b.severity === 'warning');
  const overallStatus: 'public_ready' | 'degraded' | 'blocked' = hasCritical
    ? 'blocked'
    : hasWarning
      ? 'degraded'
      : 'public_ready';

  return {
    checkedAt: new Date().toISOString(),
    overallStatus,
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      businessName: tenant.business_name,
      publicPortalUrl: publicPortalOrigin,
      publicWebConciergeEndpoint: `${publicPortalOrigin}/v1/public/agent/chat`,
      expectedMetaEdgeWebhook: expectedEdgeWebhook,
    },
    edgeCapabilities: {
      bsuidPrivacyIdsSupported: true,
      requestWelcomeSupported: true,
      zeroSilenceEdgeFailoverEnabled: Boolean(metaToken && phoneNumberId),
      promptShieldFirewallEnabled: true,
      hmacSignatureEnforced: metaAppSecretBound,
      publicWebConciergeEnabled: true,
    },
    metaPhone,
    metaWaba,
    upstream: upstreamProbe,
    telemetry24h: {
      inboundTotal: Number(queueStats?.total_24h ?? 0),
      inboundDeliveredToAi: Number(queueStats?.delivered_24h ?? 0),
      inboundQueued: Number(queueStats?.queued_24h ?? 0),
      inboundDeadLetter: deadLetter24h,
      distinctSenders: Number(queueStats?.distinct_senders_24h ?? 0),
      bsuidPrivacyMessages: Number(queueStats?.bsuid_messages_24h ?? 0),
      welcomeRequests: Number(queueStats?.welcome_events_24h ?? 0),
      lastInboundAt: queueStats?.last_inbound_at ?? null,
      avgUpstreamLatencyMs: Number(queueStats?.avg_latency_ms ?? 0),
      outboundSent: Number(outboundStats?.sent_24h ?? 0),
      outboundFailed: Number(outboundStats?.failed_24h ?? 0),
      activeBlockedSenders: Number(activeBlockedRow?.cnt ?? 0),
      recentOutboundFailures: failedList,
    },
    blockers,
  };
}

export interface MetaWebhookRepairResult {
  repairedAt: string;
  tenantId: string;
  tenantSlug: string;
  expectedEdgeWebhook: string;
  appSubscription: {
    attempted: boolean;
    appId: string | null;
    ok: boolean;
    httpStatus: number;
    error: string | null;
  };
  wabaOverride: {
    attempted: boolean;
    ok: boolean;
    httpStatus: number;
    error: string | null;
  };
  phoneOverride: {
    attempted: boolean;
    ok: boolean;
    httpStatus: number;
    error: string | null;
  };
  verifiedWebhookConfiguration: {
    application: string | null;
    whatsappBusinessAccount: string | null;
    phoneNumber: string | null;
  };
  activeEffectiveWebhook: string | null;
  verifiedMatch: boolean;
}

export async function repairTenantMetaWebhook(
  env: AppEnv,
  tenantId: TenantId,
  options?: { fetchImpl?: typeof fetch }
): Promise<MetaWebhookRepairResult> {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname, whatsapp_phone_number_id,
            whatsapp_waba_id, whatsapp_verify_token, whatsapp_upstream_url, whatsapp_token_enc, status
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(tenantId)
    .first<TenantDiagnosticRow>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Tenant was not found.');
  }

  const resolvedToken = await resolveTenantWhatsAppToken(env, tenant.id, tenant.whatsapp_token_enc);
  const metaToken = resolvedToken.token.trim();
  const verifyToken = (tenant.whatsapp_verify_token || '').trim();
  const phoneNumberId = (tenant.whatsapp_phone_number_id || '').trim();
  const wabaId = (tenant.whatsapp_waba_id || '').trim();

  if (!metaToken) {
    throw new AppError(503, 'META_TOKEN_MISSING', 'Meta Cloud API access token is not configured for this venue.');
  }
  if (!verifyToken) {
    throw new AppError(422, 'META_VERIFY_TOKEN_MISSING', 'Tenant whatsapp_verify_token is not configured.');
  }
  if (!phoneNumberId && !wabaId) {
    throw new AppError(422, 'META_IDS_MISSING', 'Neither whatsapp_phone_number_id nor whatsapp_waba_id is configured.');
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const graphVer = (env.META_GRAPH_VERSION || 'v22.0').trim();
  const apiOrigin = (env.PLATFORM_API_ORIGIN || 'https://api.7starlabs.com').replace(/\/$/, '');
  const expectedEdgeWebhook = `${apiOrigin}/v1/webhooks/meta/${tenant.slug}`;
  const metaAppSecret = (env.META_APP_SECRET ?? '').trim();

  const appSubscription = {
    attempted: false,
    appId: null as string | null,
    ok: false,
    httpStatus: 0,
    error: null as string | null,
  };

  // Step 1: Discover subscribed Meta App ID and register App-level whatsapp_business_account "messages" webhook
  // (Required by Meta Graph API before WABA/Phone override_callback_uri is accepted — fixes Meta Error #100)
  if (wabaId && metaAppSecret) {
    const appsProbe = await probeMetaJson<MetaSubscribedAppsResponse>(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
      metaToken,
      fetchFn
    );
    let targetAppId = String(appsProbe.json?.data?.[0]?.whatsapp_business_api_data?.id || '').trim();
    if (!targetAppId) {
      const dbgProbe = await probeMetaJson<{ data?: { app_id?: string } }>(
        `https://graph.facebook.com/${graphVer}/debug_token?input_token=${encodeURIComponent(metaToken)}`,
        metaToken,
        fetchFn
      );
      targetAppId = String(dbgProbe.json?.data?.app_id || '').trim();
    }

    if (targetAppId) {
      appSubscription.attempted = true;
      appSubscription.appId = targetAppId;
      try {
        const form = new URLSearchParams({
          object: 'whatsapp_business_account',
          callback_url: expectedEdgeWebhook,
          verify_token: verifyToken,
          fields: 'messages',
          access_token: `${targetAppId}|${metaAppSecret}`,
        });
        const subRes = await fetchFn(
          `https://graph.facebook.com/${graphVer}/${encodeURIComponent(targetAppId)}/subscriptions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: form.toString(),
            signal: AbortSignal.timeout(15_000),
          }
        );
        appSubscription.httpStatus = subRes.status;
        const subJson = (await subRes.json().catch(() => null)) as {
          success?: boolean;
          error?: { message?: string; code?: number };
        } | null;
        appSubscription.ok = subRes.ok && Boolean(subJson?.success ?? subRes.ok) && !subJson?.error;
        if (!appSubscription.ok) {
          appSubscription.error = subJson?.error?.message || `Meta App subscriptions HTTP ${subRes.status}`;
        } else {
          // Ensure WABA is subscribed to the App after App-level messages webhook is active
          await fetchFn(
            `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${metaToken}`,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(10_000),
            }
          ).catch(() => null);
        }
      } catch (err) {
        appSubscription.error = err instanceof Error ? err.message.slice(0, 180) : 'Meta App subscription request failed';
      }
    }
  }

  const wabaOverride = {
    attempted: false,
    ok: false,
    httpStatus: 0,
    error: null as string | null,
  };

  if (wabaId) {
    wabaOverride.attempted = true;
    try {
      const res = await fetchFn(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${metaToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            override_callback_uri: expectedEdgeWebhook,
            verify_token: verifyToken,
          }),
          signal: AbortSignal.timeout(12_000),
        }
      );
      wabaOverride.httpStatus = res.status;
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        error?: { message?: string; code?: number; error_subcode?: number };
      } | null;
      wabaOverride.ok = res.ok && Boolean(json?.success ?? res.ok) && !json?.error;
      if (!wabaOverride.ok) {
        wabaOverride.error = json?.error?.message || `Meta WABA subscribed_apps HTTP ${res.status}`;
      }
    } catch (err) {
      wabaOverride.error = err instanceof Error ? err.message.slice(0, 180) : 'WABA webhook override request failed';
    }
  }

  const phoneOverride = {
    attempted: false,
    ok: false,
    httpStatus: 0,
    error: null as string | null,
  };

  if (phoneNumberId) {
    phoneOverride.attempted = true;
    try {
      const res = await fetchFn(
        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${metaToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            webhook_configuration: {
              override_callback_uri: expectedEdgeWebhook,
              verify_token: verifyToken,
            },
          }),
          signal: AbortSignal.timeout(12_000),
        }
      );
      phoneOverride.httpStatus = res.status;
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        error?: { message?: string; code?: number; error_subcode?: number };
      } | null;
      phoneOverride.ok = res.ok && Boolean(json?.success ?? res.ok) && !json?.error;
      if (!phoneOverride.ok) {
        phoneOverride.error = json?.error?.message || `Meta Phone webhook_configuration HTTP ${res.status}`;
      }
    } catch (err) {
      phoneOverride.error = err instanceof Error ? err.message.slice(0, 180) : 'Phone webhook override request failed';
    }
  }

  let verifiedWebhookConfiguration = {
    application: null as string | null,
    whatsappBusinessAccount: null as string | null,
    phoneNumber: null as string | null,
  };

  if (phoneNumberId) {
    const verifyProbe = await probeMetaJson<MetaPhoneProbeResponse>(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}?fields=id,webhook_configuration`,
      metaToken,
      fetchFn
    );
    if (verifyProbe.ok && verifyProbe.json?.webhook_configuration) {
      verifiedWebhookConfiguration = {
        application: verifyProbe.json.webhook_configuration.application ?? null,
        whatsappBusinessAccount: verifyProbe.json.webhook_configuration.whatsapp_business_account ?? null,
        phoneNumber: verifyProbe.json.webhook_configuration.phone_number ?? null,
      };
    }
  }

  const activeEffectiveWebhook =
    verifiedWebhookConfiguration.phoneNumber ||
    verifiedWebhookConfiguration.whatsappBusinessAccount ||
    verifiedWebhookConfiguration.application ||
    null;

  const verifiedMatch =
    Boolean(activeEffectiveWebhook) &&
    activeEffectiveWebhook!.replace(/\/$/, '') === expectedEdgeWebhook.replace(/\/$/, '');

  logEvent(verifiedMatch ? 'info' : 'warn', 'meta_webhook_repair_executed', {
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    expectedEdgeWebhook,
    appSubOk: appSubscription.ok,
    appSubError: appSubscription.error,
    wabaOk: wabaOverride.ok,
    wabaError: wabaOverride.error,
    phoneOk: phoneOverride.ok,
    phoneError: phoneOverride.error,
    activeEffectiveWebhook,
    verifiedMatch,
  });

  return {
    repairedAt: new Date().toISOString(),
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    expectedEdgeWebhook,
    appSubscription,
    wabaOverride,
    phoneOverride,
    verifiedWebhookConfiguration,
    activeEffectiveWebhook,
    verifiedMatch,
  };
}
