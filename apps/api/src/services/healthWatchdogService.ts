import type { TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { logEvent } from '../lib/logger.ts';
import { getClusterAndDrTelemetry } from './opsTelemetryService.ts';
import { resolveTenantWhatsAppToken } from './tenantTokenService.ts';
import { notifySuperAdminsAgencyEvent } from './webPushService.ts';

const WATCHDOG_INTERVAL_SECONDS = 900; // 15 minutes
const ALERT_COOLDOWN_SECONDS = 3600; // 60 minutes
const HEALTH_SNAPSHOT_TTL_SECONDS = 3600; // 60 minutes
const DEFAULT_OWNER_ALERT_PHONE = '254758667974';
const DEFAULT_WATCHDOG_WHATSAPP_PHONE_ID = '1365302496667215';
const DEFAULT_STUDIO_MAILER_URL = 'https://7star-studio-mailer.7starai.workers.dev/send';
const DEFAULT_FOUNDER_ALERT_EMAIL = 'abutadickson@gmail.com';
const WATCHDOG_TENANT_LIMIT = 200;
const META_PROBE_CONCURRENCY = 10;

const WATCHDOG_LAST_RUN_KEY = 'watchdog:last_run';
const WATCHDOG_LATEST_SUMMARY_KEY = 'watchdog:health:latest';
const WATCHDOG_EMPIRE_SUMMARY_KEY = 'watchdog:empire:latest';

export interface EmpireProbeTarget {
  key: string;
  name: string;
  url: string;
  critical?: boolean;
}

export interface EmpireServiceProbeResult {
  key: string;
  name: string;
  ok: boolean;
  status: number | null;
  latencyMs: number;
  critical: boolean;
  error?: string;
}

export interface EmpireHealthSummary {
  checkedAt: string;
  ok: boolean;
  total: number;
  healthy: number;
  degraded: number;
  downKeys: string[];
  services: EmpireServiceProbeResult[];
}

export const DEFAULT_EMPIRE_PROBE_TARGETS: readonly EmpireProbeTarget[] = [
  { key: 'n8n_engine', name: 'n8n Engine', url: 'https://n8n.7starlabs.com/healthz', critical: true },
  { key: 'ai_ceo_boardroom', name: 'AI CEO Boardroom', url: 'https://n8n.7starlabs.com/webhook/ai-ceo-boardroom', critical: true },
  { key: 'wananchi_civic', name: 'Wananchi CivicStudio KE', url: 'https://wananchi.7starlabs.com/api/health', critical: true },
  { key: 'kadi_loyalty', name: 'Kadi Loyalty', url: 'https://kadi.7starlabs.com', critical: true },
  { key: 'kadi_manager', name: 'Kadi Manager Console', url: 'https://manager.kadi.7starlabs.com', critical: true },
  { key: 'hq_console', name: '7Star HQ Console', url: 'https://hq.7starlabs.com', critical: true },
  { key: 'hospitality_app', name: 'Hospitality OS App', url: 'https://app.7starlabs.com', critical: true },
  { key: 'film_studio', name: 'AI Film Studio', url: 'https://studio.7starlabs.com', critical: false },
  { key: 'labs_web', name: '7Star Labs Web', url: 'https://7starlabs.com', critical: false },
];

interface WatchdogTenantRow {
  id: string;
  slug: string;
  business_name: string;
  whatsapp_phone_number_id: string;
  whatsapp_waba_id?: string;
  whatsapp_verify_token?: string;
  whatsapp_upstream_url: string;
  whatsapp_token_enc?: string;
}

export interface TenantHealthSnapshot {
  tenantId: string;
  tenantSlug: string;
  checkedAt: string;
  overall: 'healthy' | 'degraded';
  upstream: {
    configured: boolean;
    ok: boolean;
    status: number | null;
    latencyMs: number;
    error?: string;
  };
  meta: {
    configured: boolean;
    ok: boolean;
    status: number | null;
    qualityRating?: string;
    phoneStatus?: string;
    verifiedName?: string;
    error?: string;
  };
  issues: string[];
}

export interface HealthWatchdogResult {
  ran: boolean;
  skippedThrottled: boolean;
  checkedAt: string;
  snapshots: TenantHealthSnapshot[];
  infraIssues: string[];
  empire?: EmpireHealthSummary;
  alertsSent: number;
}

export interface SanitizedEmpireServiceStatus {
  key: string;
  name: string;
  ok: boolean;
  status: number | null;
  latencyMs: number;
  critical: boolean;
}

export interface SanitizedPublicHealthSummary {
  checkedAt: string;
  overall: 'healthy' | 'degraded';
  tenantsChecked: number;
  degradedCount: number;
  metaOk: boolean;
  upstreamOk: boolean;
  infraOk: boolean;
  empireOk?: boolean;
  empireChecked?: number;
  empireHealthy?: number;
  empireDownKeys?: string[];
  empireServices?: SanitizedEmpireServiceStatus[];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendOwnerMailerAlert(
  env: AppEnv,
  subject: string,
  detailLines: string[],
  checkedAt: string,
  fetchFn: typeof fetch
): Promise<boolean> {
  const mailerToken = (env.STUDIO_MAILER_TOKEN ?? '').trim();
  if (!mailerToken) return false;
  const mailerUrl = (env.STUDIO_MAILER_URL ?? DEFAULT_STUDIO_MAILER_URL).trim();
  const toEmail = (env.FOUNDER_ALERT_EMAIL ?? DEFAULT_FOUNDER_ALERT_EMAIL).trim();
  if (!mailerUrl || !toEmail) return false;

  const listItems = detailLines.map((line) => `<li style="margin:6px 0">${escapeHtml(line)}</li>`).join('');
  const html = `<!doctype html><html><body style="font-family:Inter,Arial,sans-serif;background:#0b1220;color:#e5e7eb;padding:24px"><div style="max-width:600px;margin:0 auto;background:#111827;border:1px solid #ef4444;border-radius:14px;padding:22px"><div style="color:#f87171;font-weight:800;font-size:13px;letter-spacing:.08em;text-transform:uppercase">7STAR CLOUDFLARE EDGE DEAD-MAN'S SWITCH</div><h2 style="margin:8px 0 12px;color:#fff">${escapeHtml(subject)}</h2><ul style="padding-left:18px;margin:0 0 16px;color:#fecaca">${listItems}</ul><div style="font-size:12px;color:#9ca3af">Checked from Cloudflare Edge at ${escapeHtml(checkedAt)} • Independent of GCE / n8n</div></div></body></html>`;

  try {
    const requestInit: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mailerToken}`,
      },
      body: JSON.stringify({
        to: toEmail,
        senderName: '7Star Cloudflare Edge Watchdog',
        subject: subject.slice(0, 180),
        html,
      }),
      signal: AbortSignal.timeout(8_000),
    };
    // Prefer Cloudflare Worker Service Binding (0ms internal edge IPC; avoids same-account *.workers.dev 404)
    const res = env.STUDIO_MAILER
      ? await env.STUDIO_MAILER.fetch('https://studio-mailer.internal/send', requestInit)
      : await fetchFn(mailerUrl, requestInit);
    return res.ok;
  } catch {
    return false;
  }
}

async function probeEmpireTargets(
  targets: readonly EmpireProbeTarget[],
  checkedAt: string,
  fetchFn: typeof fetch
): Promise<EmpireHealthSummary> {
  const services: EmpireServiceProbeResult[] = [];
  await Promise.all(
    targets.map(async (target) => {
      const started = Date.now();
      const result: EmpireServiceProbeResult = {
        key: target.key,
        name: target.name,
        ok: false,
        status: null,
        latencyMs: 0,
        critical: target.critical !== false,
      };
      try {
        const res = await fetchFn(target.url, {
          method: 'GET',
          headers: { 'User-Agent': '7Star-Cloudflare-Edge-Watchdog/1.0' },
          signal: AbortSignal.timeout(8_000),
        });
        result.status = res.status;
        result.latencyMs = Math.max(0, Date.now() - started);
        result.ok = res.status >= 200 && res.status < 400;
        if (!result.ok) {
          result.error = `HTTP ${res.status}`;
        }
      } catch (err) {
        result.latencyMs = Math.max(0, Date.now() - started);
        result.ok = false;
        result.error = err instanceof Error ? err.message.slice(0, 140) : 'Empire probe failed';
      }
      services.push(result);
    })
  );

  // Preserve deterministic target order
  const order = new Map(targets.map((t, idx) => [t.key, idx]));
  services.sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));

  const healthy = services.filter((s) => s.ok).length;
  const downKeys = services.filter((s) => !s.ok).map((s) => s.key);
  return {
    checkedAt,
    ok: downKeys.length === 0,
    total: services.length,
    healthy,
    degraded: services.length - healthy,
    downKeys,
    services,
  };
}

function buildUpstreamHealthUrl(upstreamUrl: string): string | null {
  const trimmed = upstreamUrl.trim();
  if (!trimmed) return null;
  try {
    return new URL('/healthz', trimmed).toString();
  } catch {
    return null;
  }
}

async function sendOwnerWhatsAppAlert(
  env: AppEnv,
  phoneNumberId: string,
  alertPhone: string,
  body: string,
  fetchFn: typeof fetch,
  resolvedToken?: string
): Promise<boolean> {
  const metaToken = (resolvedToken ?? env.META_WHATSAPP_TOKEN ?? '').trim();
  if (!metaToken || !phoneNumberId || !alertPhone) return false;

  const graphVer = env.META_GRAPH_VERSION || 'v22.0';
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
          to: alertPhone,
          type: 'text',
          text: {
            preview_url: false,
            body: body.slice(0, 1200),
          },
        }),
        signal: AbortSignal.timeout(8_000),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function runHealthWatchdog(
  env: AppEnv,
  options?: {
    force?: boolean;
    tenantId?: TenantId;
    alertPhone?: string;
    empireTargets?: readonly EmpireProbeTarget[];
    fetchImpl?: typeof fetch;
    pushFetchImpl?: typeof fetch;
  }
): Promise<HealthWatchdogResult> {
  const checkedAt = new Date().toISOString();

  if (!options?.force) {
    const lastRun = await env.RATE_LIMIT_KV.get(WATCHDOG_LAST_RUN_KEY).catch(() => null);
    if (lastRun) {
      return {
        ran: false,
        skippedThrottled: true,
        checkedAt,
        snapshots: [],
        infraIssues: [],
        alertsSent: 0,
      };
    }
    await env.RATE_LIMIT_KV.put(WATCHDOG_LAST_RUN_KEY, checkedAt, {
      expirationTtl: WATCHDOG_INTERVAL_SECONDS,
    }).catch(() => {});
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const alertPhone = (options?.alertPhone ?? DEFAULT_OWNER_ALERT_PHONE).trim();
  const graphVer = env.META_GRAPH_VERSION || 'v22.0';

  const tenantsQuery = options?.tenantId
    ? env.DB.prepare(
        `SELECT id, slug, business_name, whatsapp_phone_number_id, whatsapp_waba_id, whatsapp_verify_token, whatsapp_upstream_url, whatsapp_token_enc
         FROM tenants
         WHERE id = ? AND status = 'active'
         LIMIT 10`
      ).bind(options.tenantId)
    : env.DB.prepare(
        `SELECT id, slug, business_name, whatsapp_phone_number_id, whatsapp_waba_id, whatsapp_verify_token, whatsapp_upstream_url, whatsapp_token_enc
         FROM tenants
         WHERE status = 'active' AND (whatsapp_upstream_url != '' OR whatsapp_phone_number_id != '')
         LIMIT ${WATCHDOG_TENANT_LIMIT}`
      );

  const tenants = await tenantsQuery.all<WatchdogTenantRow>();
  const snapshots: TenantHealthSnapshot[] = [];
  let alertsSent = 0;

  // Stage 2 Scale: deduplicate upstream /healthz probes by unique origin so 100+ venues
  // sharing one n8n cluster make 1 HTTP probe instead of 100 sequential probes.
  const uniqueHealthUrls = Array.from(
    new Set(
      tenants.results
        .map((t) => buildUpstreamHealthUrl(t.whatsapp_upstream_url || ''))
        .filter((u): u is string => Boolean(u))
    )
  );
  const upstreamProbeCache = new Map<string, TenantHealthSnapshot['upstream']>();

  await Promise.allSettled(
    uniqueHealthUrls.map(async (healthUrl) => {
      const probe: TenantHealthSnapshot['upstream'] = {
        configured: true,
        ok: false,
        status: null,
        latencyMs: 0,
      };
      const started = Date.now();
      try {
        const res = await fetchFn(healthUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(8_000),
        });
        probe.status = res.status;
        probe.latencyMs = Math.max(0, Date.now() - started);
        probe.ok = res.ok;
        if (!res.ok) {
          probe.error = `HTTP ${res.status}`;
        }
      } catch (err) {
        probe.latencyMs = Math.max(0, Date.now() - started);
        probe.ok = false;
        probe.error = err instanceof Error ? err.message.slice(0, 140) : 'Upstream probe failed';
      }
      upstreamProbeCache.set(healthUrl, probe);
    })
  );

  // Stage 3 Vault + Stage 2 Scale: resolve per-tenant Meta token (AES-256-GCM vault -> platform fallback)
  const resolvedTokens = new Map<string, { token: string; source: 'tenant_vault' | 'platform_shared' | 'none' | 'decrypt_error' }>();
  await Promise.all(
    tenants.results.map(async (tenant) => {
      const resolved = await resolveTenantWhatsAppToken(env, tenant.id, tenant.whatsapp_token_enc);
      resolvedTokens.set(tenant.id, resolved);
    })
  );

  // Stage 2 Scale: probe Meta Graph API in bounded concurrent batches (10 at a time)
  const metaProbeResults = new Map<string, { meta: TenantHealthSnapshot['meta']; issues: string[] }>();
  const metaEligible = tenants.results.filter((t) => {
    const phoneNum = (t.whatsapp_phone_number_id || '').trim();
    const resolved = resolvedTokens.get(t.id);
    if (!phoneNum) return false;
    if (resolved?.source === 'decrypt_error') {
      metaProbeResults.set(t.id, {
        meta: {
          configured: true,
          ok: false,
          status: null,
          error: 'Tenant WhatsApp credential vault decryption failed',
        },
        issues: ['meta_vault_decrypt_error'],
      });
      return false;
    }
    return Boolean(resolved?.token);
  });

  for (let i = 0; i < metaEligible.length; i += META_PROBE_CONCURRENCY) {
    const batch = metaEligible.slice(i, i + META_PROBE_CONCURRENCY);
    await Promise.allSettled(
      batch.map(async (tenant) => {
        const phoneNumberId = (tenant.whatsapp_phone_number_id || '').trim();
        const tenantMetaToken = resolvedTokens.get(tenant.id)?.token ?? '';
        const meta: TenantHealthSnapshot['meta'] = {
          configured: true,
          ok: false,
          status: null,
        };
        const metaIssues: string[] = [];
        try {
          const res = await fetchFn(
            `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}?fields=id,verified_name,quality_rating,status,webhook_configuration`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${tenantMetaToken}`,
              },
              signal: AbortSignal.timeout(8_000),
            }
          );
          meta.status = res.status;
          const json = (await res.json().catch(() => ({}))) as {
            id?: string;
            verified_name?: string;
            quality_rating?: string;
            status?: string;
            webhook_configuration?: {
              application?: string | null;
              whatsapp_business_account?: string | null;
              phone_number?: string | null;
            };
            error?: { message?: string; code?: number; error_subcode?: number };
          };

          if (!res.ok) {
            meta.ok = false;
            meta.error = String(json.error?.message || `Meta HTTP ${res.status}`).slice(0, 160);
            metaIssues.push('meta_token_or_api_error');
          } else {
            meta.verifiedName = json.verified_name;
            meta.qualityRating = json.quality_rating;
            meta.phoneStatus = json.status;
            const qualityUpper = String(json.quality_rating || '').toUpperCase();
            const statusUpper = String(json.status || '').toUpperCase();
            if (qualityUpper === 'RED') {
              metaIssues.push('meta_quality_red');
            }
            if (statusUpper === 'FLAGGED' || statusUpper === 'RESTRICTED' || statusUpper === 'BANNED') {
              metaIssues.push('meta_phone_restricted');
            }
            if (json.webhook_configuration !== undefined) {
              const activeHook = String(
                json.webhook_configuration?.phone_number ||
                  json.webhook_configuration?.whatsapp_business_account ||
                  json.webhook_configuration?.application ||
                  ''
              ).trim();
              if (!activeHook) {
                // Attempt automatic self-heal via Meta Cloud API override_callback_uri before raising an alert
                const apiOrigin = (env.PLATFORM_API_ORIGIN || 'https://api.7starlabs.com').replace(/\/$/, '');
                const expectedWebhook = `${apiOrigin}/v1/webhooks/meta/${tenant.slug}`;
                const verifyTok = String(tenant.whatsapp_verify_token || '').trim();
                const wabaId = String(tenant.whatsapp_waba_id || '').trim();
                const metaAppSecret = (env.META_APP_SECRET ?? '').trim();
                let selfHealed = false;
                if (verifyTok) {
                  if (wabaId && metaAppSecret) {
                    const appsRes = await fetchFn(
                      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
                      {
                        method: 'GET',
                        headers: { Authorization: `Bearer ${tenantMetaToken}` },
                        signal: AbortSignal.timeout(8_000),
                      }
                    ).catch(() => null);
                    const appsJson = (await appsRes?.json().catch(() => null)) as {
                      data?: Array<{ whatsapp_business_api_data?: { id?: string } }>;
                    } | null;
                    const appId = String(appsJson?.data?.[0]?.whatsapp_business_api_data?.id || '').trim();
                    if (appId) {
                      const form = new URLSearchParams({
                        object: 'whatsapp_business_account',
                        callback_url: expectedWebhook,
                        verify_token: verifyTok,
                        fields: 'messages',
                        access_token: `${appId}|${metaAppSecret}`,
                      });
                      const subRes = await fetchFn(
                        `https://graph.facebook.com/${graphVer}/${encodeURIComponent(appId)}/subscriptions`,
                        {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                          body: form.toString(),
                          signal: AbortSignal.timeout(12_000),
                        }
                      ).catch(() => null);
                      if (subRes?.ok) {
                        selfHealed = true;
                        await fetchFn(
                          `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
                          {
                            method: 'POST',
                            headers: { Authorization: `Bearer ${tenantMetaToken}` },
                            signal: AbortSignal.timeout(8_000),
                          }
                        ).catch(() => null);
                      }
                    }
                  }
                  if (wabaId) {
                    const wRes = await fetchFn(
                      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
                      {
                        method: 'POST',
                        headers: {
                          Authorization: `Bearer ${tenantMetaToken}`,
                          'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({
                          override_callback_uri: expectedWebhook,
                          verify_token: verifyTok,
                        }),
                        signal: AbortSignal.timeout(10_000),
                      }
                    ).catch(() => null);
                    if (wRes?.ok) selfHealed = true;
                  }
                  const pRes = await fetchFn(
                    `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}`,
                    {
                      method: 'POST',
                      headers: {
                        Authorization: `Bearer ${tenantMetaToken}`,
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify({
                        webhook_configuration: {
                          override_callback_uri: expectedWebhook,
                          verify_token: verifyTok,
                        },
                      }),
                      signal: AbortSignal.timeout(10_000),
                    }
                  ).catch(() => null);
                  if (pRes?.ok) selfHealed = true;
                }
                if (!selfHealed) {
                  metaIssues.push('meta_webhook_missing');
                  meta.error = 'Meta inbound webhook callback URL is empty (null)';
                } else {
                  logEvent('info', 'health_watchdog_webhook_self_healed', {
                    tenantId: tenant.id,
                    tenantSlug: tenant.slug,
                    expectedWebhook,
                  });
                }
              }
            }
            meta.ok = metaIssues.length === 0;
          }
        } catch (err) {
          meta.ok = false;
          meta.error = err instanceof Error ? err.message.slice(0, 140) : 'Meta Graph probe failed';
          metaIssues.push('meta_token_or_api_error');
        }
        metaProbeResults.set(tenant.id, { meta, issues: metaIssues });
      })
    );
  }

  for (const tenant of tenants.results) {
    const issues: string[] = [];

    // 1. Resolve cached upstream n8n /healthz probe
    const healthUrl = buildUpstreamHealthUrl(tenant.whatsapp_upstream_url || '');
    const cachedUpstream = healthUrl ? upstreamProbeCache.get(healthUrl) : undefined;
    const upstream: TenantHealthSnapshot['upstream'] = cachedUpstream
      ? { ...cachedUpstream }
      : {
          configured: Boolean(healthUrl),
          ok: !healthUrl,
          status: null,
          latencyMs: 0,
        };
    if (upstream.configured && !upstream.ok) {
      issues.push('upstream_down');
    }

    // 2. Resolve batched Meta Graph API probe result
    const phoneNumberId = (tenant.whatsapp_phone_number_id || '').trim();
    const tenantTokenEntry = resolvedTokens.get(tenant.id);
    const metaConfigured = Boolean(
      phoneNumberId && (tenantTokenEntry?.token || tenantTokenEntry?.source === 'decrypt_error')
    );
    const metaProbe = metaProbeResults.get(tenant.id);
    const meta: TenantHealthSnapshot['meta'] = metaProbe
      ? { ...metaProbe.meta }
      : {
          configured: metaConfigured,
          ok: !metaConfigured,
          status: null,
        };
    if (metaProbe && metaProbe.issues.length > 0) {
      issues.push(...metaProbe.issues);
    }

    const snapshot: TenantHealthSnapshot = {
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      checkedAt,
      overall: issues.length === 0 ? 'healthy' : 'degraded',
      upstream,
      meta,
      issues,
    };
    snapshots.push(snapshot);

    await env.RATE_LIMIT_KV.put(`watchdog:health:${tenant.id}`, JSON.stringify(snapshot), {
      expirationTtl: HEALTH_SNAPSHOT_TTL_SECONDS,
    }).catch(() => {});

    if (issues.length > 0) {
      const issueKey = [...issues].sort().join('+');
      const cooldownKey = `watchdog:alert_cooldown:${tenant.id}:${issueKey}`;
      const coolingDown = await env.RATE_LIMIT_KV.get(cooldownKey).catch(() => null);

      logEvent('error', 'health_watchdog_degraded', {
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        issues,
        upstreamStatus: upstream.status,
        metaStatus: meta.status,
        qualityRating: meta.qualityRating,
        phoneStatus: meta.phoneStatus,
        alertSuppressedByCooldown: Boolean(coolingDown),
      });

      if (!coolingDown) {
        await env.RATE_LIMIT_KV.put(cooldownKey, checkedAt, {
          expirationTtl: ALERT_COOLDOWN_SECONDS,
        }).catch(() => {});

        const detailLines: string[] = [];
        if (!upstream.ok && upstream.configured) {
          detailLines.push(`• Upstream n8n: DOWN (${upstream.error || `HTTP ${upstream.status}`})`);
        }
        if (!meta.ok && meta.configured) {
          detailLines.push(
            `• Meta WhatsApp: DEGRADED (${meta.error || `${meta.phoneStatus || 'status'} / quality ${meta.qualityRating || 'unknown'}`})`
          );
        }

        const alertText =
          `[7Star Watchdog] ${tenant.business_name} health degraded (${issues.join(', ')}).\n` +
          `${detailLines.join('\n')}\n` +
          `Edge Concierge failover is active for guests. Checked at ${checkedAt}.`;

        let deliveredAlert = false;

        // Send WhatsApp alert to owner if Meta itself is healthy
        if (meta.ok && metaConfigured && alertPhone && tenantTokenEntry?.token) {
          deliveredAlert = await sendOwnerWhatsAppAlert(
            env,
            phoneNumberId,
            alertPhone,
            alertText,
            fetchFn,
            tenantTokenEntry.token
          );
        }

        // Always emit super_admin VAPID push fallback (especially critical if Meta token itself is dead)
        const pushRes = await notifySuperAdminsAgencyEvent(
          env,
          {
            title: `7Star Watchdog • ${tenant.business_name}`,
            body: `Health degraded: ${issues.join(', ')}. ${detailLines.join(' ')}`.slice(0, 195),
            tag: `watchdog-${tenant.slug}`,
            url: 'https://app.7starlabs.com/os/',
            urgency: 'high',
          },
          options?.pushFetchImpl ?? fetchFn
        ).catch(() => ({ sent: 0, failed: 0 }));

        if (deliveredAlert || pushRes.sent > 0) {
          alertsSent++;
        }
      }
    }
  }

  // Stage 3 & 4: Evaluate Off-Host Encrypted DR freshness, GCE Cluster Heartbeat,
  // AND Cross-Empire Dead-Man's Switch probes (independent of GCE / n8n)
  const infraIssues: string[] = [];
  const infraDetails: string[] = [];
  let empireSummary: EmpireHealthSummary | undefined;

  if (!options?.tenantId) {
    const telemetry = await getClusterAndDrTelemetry(env);
    const isProd = (env.ENVIRONMENT ?? '').trim().toLowerCase() === 'production';

    if (telemetry.dr.lastUploadedAt) {
      if (telemetry.dr.stale && telemetry.dr.backupAgeHours !== null) {
        infraIssues.push('dr_backup_stale');
        infraDetails.push(`Off-host DR backup stale (${telemetry.dr.backupAgeHours}h > 26h)`);
      }
    } else if (isProd && Boolean((env.OPS_TELEMETRY_TOKEN ?? '').trim())) {
      infraIssues.push('dr_backup_missing');
      infraDetails.push('No encrypted off-host DR snapshot recorded yet');
    }

    if (telemetry.cluster.reported) {
      if (telemetry.cluster.stale && telemetry.cluster.heartbeatAgeMinutes !== null) {
        infraIssues.push('cluster_heartbeat_stale');
        infraDetails.push(`GCE heartbeat stale (${telemetry.cluster.heartbeatAgeMinutes}m > 20m)`);
      }
      if (telemetry.cluster.diskUsedPct !== null && telemetry.cluster.diskUsedPct > 85) {
        infraIssues.push('cluster_disk_critical');
        infraDetails.push(`GCE disk critical (${telemetry.cluster.diskUsedPct}% > 85%)`);
      }
      if (telemetry.cluster.unhealthyContainers.length > 0) {
        infraIssues.push('cluster_container_unhealthy');
        infraDetails.push(`Unhealthy containers: ${telemetry.cluster.unhealthyContainers.join(', ')}`);
      }
      if (telemetry.cluster.pgConnPct !== null && telemetry.cluster.pgConnPct > 80) {
        infraIssues.push('postgres_connections_high');
        infraDetails.push(
          `Postgres connections high (${telemetry.cluster.pgActiveConnections}/${telemetry.cluster.pgMaxConnections})`
        );
      }
    }

    // Off-host Empire Dead-Man's Switch: runs automatically in production (or with explicit targets in tests)
    const activeEmpireTargets = options?.empireTargets ?? (isProd ? DEFAULT_EMPIRE_PROBE_TARGETS : undefined);
    if (activeEmpireTargets && activeEmpireTargets.length > 0) {
      empireSummary = await probeEmpireTargets(activeEmpireTargets, checkedAt, fetchFn);
      await env.RATE_LIMIT_KV.put(WATCHDOG_EMPIRE_SUMMARY_KEY, JSON.stringify(empireSummary), {
        expirationTtl: HEALTH_SNAPSHOT_TTL_SECONDS,
      }).catch(() => {});

      for (const svc of empireSummary.services) {
        if (!svc.ok) {
          infraIssues.push(`empire_down:${svc.key}`);
          infraDetails.push(`${svc.name} DOWN (${svc.error || `HTTP ${svc.status}`}, ${svc.latencyMs}ms)`);
        }
      }
    }

    if (infraIssues.length > 0) {
      const infraIssueKey = [...infraIssues].sort().join('+');
      const infraCooldownKey = `watchdog:infra_cooldown:${infraIssueKey}`;
      const coolingDown = await env.RATE_LIMIT_KV.get(infraCooldownKey).catch(() => null);

      logEvent('error', 'health_watchdog_infra_degraded', {
        infraIssues,
        infraDetails,
        empireOk: empireSummary?.ok,
        alertSuppressedByCooldown: Boolean(coolingDown),
      });

      if (!coolingDown) {
        await env.RATE_LIMIT_KV.put(infraCooldownKey, checkedAt, {
          expirationTtl: ALERT_COOLDOWN_SECONDS,
        }).catch(() => {});

        const hasEmpireOutage = infraIssues.some((issue) => issue.startsWith('empire_down:'));
        const alertTitle = hasEmpireOutage
          ? '7Star Edge Dead-Man’s Switch • Service Outage'
          : '7Star Cluster & DR Watchdog Alert';
        const waPhoneId = (env.WATCHDOG_WHATSAPP_PHONE_ID ?? DEFAULT_WATCHDOG_WHATSAPP_PHONE_ID).trim();
        const waBody =
          `🚨 [${alertTitle}]\n` +
          `${infraDetails.map((d) => `• ${d}`).join('\n')}\n` +
          `Checked off-host from Cloudflare Edge at ${checkedAt}.\n` +
          `HQ: https://hq.7starlabs.com`;

        const [waSent, mailSent, pushRes] = await Promise.all([
          alertPhone && (env.META_WHATSAPP_TOKEN ?? '').trim()
            ? sendOwnerWhatsAppAlert(env, waPhoneId, alertPhone, waBody, fetchFn)
            : Promise.resolve(false),
          sendOwnerMailerAlert(env, alertTitle, infraDetails, checkedAt, fetchFn),
          notifySuperAdminsAgencyEvent(
            env,
            {
              title: alertTitle,
              body: infraDetails.join(' • ').slice(0, 195),
              tag: hasEmpireOutage ? 'watchdog-empire-outage' : 'watchdog-infra-dr',
              url: 'https://hq.7starlabs.com',
              urgency: 'high',
            },
            options?.pushFetchImpl ?? fetchFn
          ).catch(() => ({ sent: 0, failed: 0 })),
        ]);

        if (waSent || mailSent || pushRes.sent > 0) {
          alertsSent++;
        }
      }
    }
  }

  const degradedCount = snapshots.filter((s) => s.overall === 'degraded').length;
  const infraOk = infraIssues.length === 0;
  const publicSummary: SanitizedPublicHealthSummary = {
    checkedAt,
    overall: degradedCount === 0 && infraOk ? 'healthy' : 'degraded',
    tenantsChecked: snapshots.length,
    degradedCount,
    metaOk: snapshots.every((s) => s.meta.ok),
    upstreamOk: snapshots.every((s) => s.upstream.ok),
    infraOk,
    ...(empireSummary
      ? {
          empireOk: empireSummary.ok,
          empireChecked: empireSummary.total,
          empireHealthy: empireSummary.healthy,
          empireDownKeys: empireSummary.downKeys,
          empireServices: empireSummary.services.map((s) => ({
            key: s.key,
            name: s.name,
            ok: s.ok,
            status: s.status,
            latencyMs: s.latencyMs,
            critical: s.critical,
          })),
        }
      : {}),
  };

  await env.RATE_LIMIT_KV.put(WATCHDOG_LATEST_SUMMARY_KEY, JSON.stringify(publicSummary), {
    expirationTtl: HEALTH_SNAPSHOT_TTL_SECONDS,
  }).catch(() => {});

  logEvent(degradedCount > 0 || !infraOk ? 'warn' : 'info', 'health_watchdog_completed', {
    ...publicSummary,
    infraIssues,
    alertsSent,
  });

  return {
    ran: true,
    skippedThrottled: false,
    checkedAt,
    snapshots,
    infraIssues,
    ...(empireSummary ? { empire: empireSummary } : {}),
    alertsSent,
  };
}

export async function getSanitizedWatchdogStatus(env: AppEnv): Promise<SanitizedPublicHealthSummary | null> {
  try {
    const raw = await env.RATE_LIMIT_KV.get(WATCHDOG_LATEST_SUMMARY_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SanitizedPublicHealthSummary;
  } catch {
    return null;
  }
}

export async function getEmpireWatchdogStatus(env: AppEnv): Promise<EmpireHealthSummary | null> {
  try {
    const raw = await env.RATE_LIMIT_KV.get(WATCHDOG_EMPIRE_SUMMARY_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as EmpireHealthSummary;
  } catch {
    return null;
  }
}
