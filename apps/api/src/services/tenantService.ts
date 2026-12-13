import {
  asTenantId,
  buildDefaultClientHostname,
  isReservedPlatformHostname,
  isValidClientHostname,
  normalizePhoneE164,
  PLAN_TIER_DEFAULTS,
  sanitizeHostnameInput,
  type AuthPrincipal,
  type IndustryMode,
  type PlanTier,
  type StationType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { hashPassword, randomHex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { assertStrongPassword } from '../lib/passwordPolicy.ts';
import { getCountryProfile } from '../lib/countryProfiles.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getSanitizedWatchdogStatus } from './healthWatchdogService.ts';
import { getClusterAndDrTelemetry } from './opsTelemetryService.ts';

const DAILY_BROADCAST_LIMIT = 3;

export async function listTenants(env: AppEnv) {
  const res = await env.DB.prepare(
    `SELECT t.id, t.slug, t.custom_hostname, t.domain_status, t.mpesa_shortcode,
            t.whatsapp_phone_number_id, t.whatsapp_upstream_url, t.outbox_webhook_url,
            t.business_name, t.location, t.brand_accent, t.kitchen_open, t.status, t.created_at,
            t.plan_tier, t.max_ai_turns_per_min, t.max_ai_turns_per_day, t.daily_broadcast_limit,
            t.is_throttled, t.throttle_reason, t.whatsapp_token_updated_at,
            CASE WHEN COALESCE(t.whatsapp_token_enc, '') != '' THEN 1 ELSE 0 END AS has_custom_wa_token,
            (SELECT COUNT(*) FROM staff_users s WHERE s.tenant_id = t.id AND s.active = 1) AS active_staff,
            (SELECT COUNT(*) FROM menu_items m WHERE m.tenant_id = t.id) AS menu_count,
            (SELECT COUNT(*) FROM guests g WHERE g.tenant_id = t.id) AS guest_count,
            (SELECT COALESCE(SUM(amount_kes), 0) FROM payment_ledger l WHERE l.tenant_id = t.id AND l.direction = 'credit') AS total_revenue_kes
     FROM tenants t
     ORDER BY t.created_at DESC`
  ).all();
  return res.results;
}

export async function getPlatformFleetOverview(env: AppEnv) {
  const [tenantAgg, outboxAgg, ingressAgg, guestsAgg, revenueAgg, watchdog, infra] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS total_tenants,
              COUNT(CASE WHEN status = 'active' THEN 1 END) AS active_tenants,
              COUNT(CASE WHEN status = 'suspended' THEN 1 END) AS suspended_tenants,
              COUNT(CASE WHEN status = 'archived' THEN 1 END) AS archived_tenants,
              COUNT(CASE WHEN domain_status = 'active' THEN 1 END) AS subdomains_live,
              COUNT(CASE WHEN COALESCE(whatsapp_phone_number_id, '') != '' THEN 1 END) AS whatsapp_configured,
              COUNT(CASE WHEN COALESCE(whatsapp_token_enc, '') != '' THEN 1 END) AS dedicated_wa_tokens,
              COUNT(CASE WHEN COALESCE(is_throttled, 0) = 1 THEN 1 END) AS throttled_tenants,
              COUNT(CASE WHEN COALESCE(mpesa_shortcode, '') != '' THEN 1 END) AS mpesa_configured,
              COUNT(CASE WHEN COALESCE(outbox_webhook_url, '') != '' THEN 1 END) AS outbox_wired
       FROM tenants`
    ).first<{
      total_tenants: number;
      active_tenants: number;
      suspended_tenants: number;
      archived_tenants: number;
      subdomains_live: number;
      whatsapp_configured: number;
      dedicated_wa_tokens: number;
      throttled_tenants: number;
      mpesa_configured: number;
      outbox_wired: number;
    }>(),
    env.DB.prepare(
      `SELECT COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending,
              COUNT(CASE WHEN status = 'dead_letter' THEN 1 END) AS dead_letter
       FROM outbox_events`
    ).first<{ pending: number; dead_letter: number }>(),
    env.DB.prepare(
      `SELECT COUNT(CASE WHEN status IN ('queued', 'forwarding') THEN 1 END) AS queued,
              COUNT(CASE WHEN status = 'dead_letter' THEN 1 END) AS dead_letter
       FROM whatsapp_ingress_queue`
    ).first<{ queued: number; dead_letter: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS total_guests FROM guests`).first<{ total_guests: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(amount_kes), 0) AS total_revenue_kes
       FROM payment_ledger
       WHERE direction = 'credit'`
    ).first<{ total_revenue_kes: number }>(),
    getSanitizedWatchdogStatus(env),
    getClusterAndDrTelemetry(env),
  ]);

  return {
    capacityTarget: 100,
    tenants: {
      total: Number(tenantAgg?.total_tenants ?? 0),
      active: Number(tenantAgg?.active_tenants ?? 0),
      suspended: Number(tenantAgg?.suspended_tenants ?? 0),
      archived: Number(tenantAgg?.archived_tenants ?? 0),
      subdomainsLive: Number(tenantAgg?.subdomains_live ?? 0),
      whatsappConfigured: Number(tenantAgg?.whatsapp_configured ?? 0),
      dedicatedWaTokens: Number(tenantAgg?.dedicated_wa_tokens ?? 0),
      throttledTenants: Number(tenantAgg?.throttled_tenants ?? 0),
      mpesaConfigured: Number(tenantAgg?.mpesa_configured ?? 0),
      outboxWired: Number(tenantAgg?.outbox_wired ?? 0),
    },
    queues: {
      outboxPending: Number(outboxAgg?.pending ?? 0),
      outboxDeadLetter: Number(outboxAgg?.dead_letter ?? 0),
      whatsappIngressQueued: Number(ingressAgg?.queued ?? 0),
      whatsappIngressDeadLetter: Number(ingressAgg?.dead_letter ?? 0),
    },
    totals: {
      vipGuests: Number(guestsAgg?.total_guests ?? 0),
      settledRevenueKes: Number(revenueAgg?.total_revenue_kes ?? 0),
    },
    watchdog,
    dr: infra.dr,
    cluster: infra.cluster,
    platformSyncTokenConfigured: Boolean((env.PLATFORM_SYNC_TOKEN ?? '').trim()),
    opsTelemetryConfigured: Boolean((env.OPS_TELEMETRY_TOKEN ?? '').trim()),
    tenantVaultConfigured: Boolean((env.TENANT_VAULT_KEY ?? '').trim()),
  };
}

export function assertValidOutboxUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(400, 'INVALID_WEBHOOK_URL', 'Outbox webhook URL must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new AppError(400, 'INSECURE_WEBHOOK_URL', 'Outbox webhook URL must use HTTPS.');
  }
  const h = parsed.hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h === '::1' ||
    h === '0.0.0.0'
  ) {
    throw new AppError(422, 'SSRF_BLOCKED', 'Webhook URL cannot point to loopback or private network addresses.');
  }
  return parsed.toString();
}

export async function provisionTenant(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    slug: string;
    businessName: string;
    location: string;
    motto: string;
    brandAccent: string;
    latitude: number;
    longitude: number;
    geofenceRadiusM: number;
    timezone: string;
    currency: string;
    walletClassId: string;
    ownerUsername: string;
    ownerFullName: string;
    ownerPassword: string;
    cloneFromSlug?: string;
    customHostname?: string;
    mpesaShortcode?: string;
    whatsappPhoneNumberId?: string;
    ownerPhone?: string;
    googleReviewUrl?: string;
    planTier?: 'starter' | 'growth' | 'enterprise';
    industryMode?: IndustryMode;
    countryCode?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(`SELECT id FROM tenants WHERE slug = ? LIMIT 1`)
    .bind(input.slug)
    .first<{ id: string }>();
  if (existing) {
    throw new AppError(409, 'TENANT_SLUG_EXISTS', `Venue slug '${input.slug}' is already registered.`);
  }

  const baseDomain = env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com';
  const resolvedHost = input.customHostname?.trim()
    ? sanitizeHostnameInput(input.customHostname)
    : buildDefaultClientHostname(input.slug, baseDomain);

  if (isReservedPlatformHostname(resolvedHost)) {
    throw new AppError(
      422,
      'RESERVED_HOSTNAME',
      `Hostname '${resolvedHost}' is reserved for the 7Star Labs platform. Assign a dedicated client subdomain (e.g., ${buildDefaultClientHostname(input.slug, baseDomain)}).`
    );
  }
  if (!isValidClientHostname(resolvedHost)) {
    throw new AppError(400, 'INVALID_HOSTNAME', `Client hostname '${resolvedHost}' is not a valid domain or subdomain.`);
  }

  const hostCollision = await env.DB.prepare(`SELECT id, slug FROM tenants WHERE custom_hostname = ? LIMIT 1`)
    .bind(resolvedHost)
    .first<{ id: string; slug: string }>();
  if (hostCollision) {
    throw new AppError(409, 'HOSTNAME_IN_USE', `Client hostname '${resolvedHost}' is already assigned to venue '${hostCollision.slug}'.`);
  }

  const whatsappPhoneNumberId = (input.whatsappPhoneNumberId ?? '').trim();
  const whatsappUpstreamUrl = (env.WHATSAPP_UPSTREAM_URL ?? '').trim();
  const outboxWebhookUrl = (env.OUTBOX_WEBHOOK_URL ?? '').trim();
  const ownerPhone = input.ownerPhone ? normalizePhoneE164(input.ownerPhone) : '';
  const googleReviewUrl = (input.googleReviewUrl ?? '').trim();
  const planTier: PlanTier = input.planTier ?? 'growth';
  const industryMode: IndustryMode = input.industryMode ?? 'hospitality';
  const planDefaults = PLAN_TIER_DEFAULTS[planTier];

  // Country profile (when a countryCode is supplied it decides currency, timezone, tax and money precision).
  const countryProfile = input.countryCode ? getCountryProfile(input.countryCode) : null;
  if (input.countryCode && !countryProfile) {
    throw new AppError(422, 'COUNTRY_NOT_SUPPORTED', `Country '${input.countryCode}' is not available for self-serve setup yet.`);
  }
  const cfgCurrency = countryProfile ? countryProfile.currency : input.currency;
  const cfgTimezone = countryProfile ? countryProfile.timezone : input.timezone;
  if (whatsappPhoneNumberId) {
    const waCollision = await env.DB.prepare(
      `SELECT id, slug FROM tenants WHERE whatsapp_phone_number_id = ? LIMIT 1`
    )
      .bind(whatsappPhoneNumberId)
      .first<{ id: string; slug: string }>();
    if (waCollision) {
      throw new AppError(
        409,
        'WHATSAPP_NUMBER_IN_USE',
        `WhatsApp Phone Number ID '${whatsappPhoneNumberId}' is already assigned to venue '${waCollision.slug}'.`
      );
    }
  }

  const newTenantId = asTenantId(`tenant_${input.slug}_${randomHex(3)}`);
  const doorQrSecret = randomHex(32); // Unique per-tenant 256-bit cryptographic signing secret
  const mpesaWebhookSecret = randomHex(24);
  const whatsappWebhookSecret = randomHex(24);
  const whatsappVerifyToken = `7star_${randomHex(14)}`;
  const ownerId = `stf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  assertStrongPassword(input.ownerPassword, {
    role: 'venue_owner',
    username: input.ownerUsername,
    tenantSlug: input.slug,
  });
  const ownerPasswordHash = await hashPassword(input.ownerPassword);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO tenants (
        id, slug, business_name, location, motto, brand_accent, latitude, longitude,
        geofence_radius_m, timezone, currency, wallet_class_id, door_qr_secret,
        custom_hostname, mpesa_shortcode, mpesa_webhook_secret, whatsapp_webhook_secret,
        whatsapp_verify_token, whatsapp_phone_number_id, whatsapp_upstream_url, outbox_webhook_url,
        plan_tier, max_ai_turns_per_min, max_ai_turns_per_day, daily_broadcast_limit,
        industry_mode, kitchen_open, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active')`
    ).bind(
      newTenantId,
      input.slug,
      input.businessName,
      input.location,
      input.motto,
      input.brandAccent,
      input.latitude,
      input.longitude,
      input.geofenceRadiusM,
      cfgTimezone,
      cfgCurrency,
      input.walletClassId,
      doorQrSecret,
      resolvedHost,
      input.mpesaShortcode ?? '',
      mpesaWebhookSecret,
      whatsappWebhookSecret,
      whatsappVerifyToken,
      whatsappPhoneNumberId,
      whatsappUpstreamUrl,
      outboxWebhookUrl,
      planTier,
      planDefaults.maxAiTurnsPerMin,
      planDefaults.maxAiTurnsPerDay,
      planDefaults.dailyBroadcastLimit,
      industryMode
    ),
    env.DB.prepare(
      `UPDATE tenants
       SET country_code = ?, region = ?, money_exponent = ?, locale = ?, tax_label = ?, tax_rate_bps = ?, tax_inclusive = ?
       WHERE id = ?`
    ).bind(
      countryProfile ? countryProfile.code : 'KE',
      countryProfile ? countryProfile.region : 'africa',
      countryProfile ? countryProfile.exponent : 0,
      countryProfile ? countryProfile.locale : 'en-KE',
      countryProfile ? countryProfile.taxLabel : 'VAT',
      countryProfile ? countryProfile.taxRateBps : 1600,
      countryProfile ? (countryProfile.taxInclusive ? 1 : 0) : 1,
      newTenantId
    ),
    env.DB.prepare(
      `INSERT INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active)
       VALUES (?, ?, ?, ?, 'venue_owner', NULL, ?, 1)`
    ).bind(ownerId, newTenantId, input.ownerUsername.toLowerCase(), input.ownerFullName, ownerPasswordHash),
    env.DB.prepare(
      `INSERT INTO whatsapp_templates (id, tenant_id, template_name, language_code, category, header_text, body_text, footer_text, variables_json, meta_status, created_by_staff_id)
       VALUES (?, ?, 'vip_birthday_offer', 'en', 'MARKETING', 'Happy Birthday VIP!', ?, ?, '["guest_name"]', 'approved', ?)`
    ).bind(
      `tpl_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      newTenantId,
      `Hey {{1}}! Celebrate your birthday week at ${input.businessName} with a complimentary welcome drink & priority VIP table. Reply BOOK to reserve!`,
      `${input.businessName} • Reply STOP to opt out`,
      ownerId
    ),
    env.DB.prepare(
      `INSERT INTO whatsapp_templates (id, tenant_id, template_name, language_code, category, header_text, body_text, footer_text, variables_json, meta_status, created_by_staff_id)
       VALUES (?, ?, 'vip_winback_invite', 'en', 'MARKETING', 'We Miss You!', ?, ?, '["guest_name","vip_tier","loyalty_points"]', 'approved', ?)`
    ).bind(
      `tpl_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
      newTenantId,
      `Hey {{1}}, your VIP perks ({{2}} • {{3}} pts) are waiting at ${input.businessName}. Drop in this weekend — reply MENU or BOOK anytime!`,
      `${input.businessName} • Reply STOP to opt out`,
      ownerId
    ),
    env.DB.prepare(
      `INSERT INTO whatsapp_automation_rules (id, tenant_id, rule_type, enabled, template_name, trigger_days, cooldown_days)
       VALUES (?, ?, 'birthday_vip', 0, 'vip_birthday_offer', 7, 330)`
    ).bind(`auto_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`, newTenantId),
    env.DB.prepare(
      `INSERT INTO whatsapp_automation_rules (id, tenant_id, rule_type, enabled, template_name, trigger_days, cooldown_days)
       VALUES (?, ?, 'winback_inactive', 0, 'vip_winback_invite', 21, 30)`
    ).bind(`auto_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`, newTenantId),
  ];

  let clonedZones = 0;
  let clonedMenuItems = 0;

  if (input.cloneFromSlug) {
    const sourceTenant = await env.DB.prepare(`SELECT id FROM tenants WHERE slug = ? LIMIT 1`)
      .bind(input.cloneFromSlug)
      .first<{ id: string }>();
    if (!sourceTenant) {
      throw new AppError(404, 'CLONE_SOURCE_NOT_FOUND', `Source venue '${input.cloneFromSlug}' was not found.`);
    }

    const [zonesRes, menuRes] = await Promise.all([
      env.DB.prepare(`SELECT name, capacity, tables_csv, sort_order FROM venue_zones WHERE tenant_id = ?`)
        .bind(sourceTenant.id)
        .all<{ name: string; capacity: number; tables_csv: string; sort_order: number }>(),
      env.DB.prepare(`SELECT sku, category, name, price_kes, station, available FROM menu_items WHERE tenant_id = ?`)
        .bind(sourceTenant.id)
        .all<{ sku: string; category: string; name: string; price_kes: number; station: StationType; available: number }>(),
    ]);

    for (const z of zonesRes.results) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(`zn_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`, newTenantId, z.name, z.capacity, z.tables_csv, z.sort_order)
      );
      clonedZones++;
    }
    for (const m of menuRes.results) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
          newTenantId,
          m.sku,
          m.category,
          m.name,
          m.price_kes,
          m.station,
          m.available,
          ownerId
        )
      );
      clonedMenuItems++;
    }
  } else {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES (?, ?, 'VIP Section', 8, 'VIP-1,VIP-2', 1)`
      ).bind(`zn_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`, newTenantId),
      env.DB.prepare(
        `INSERT INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES (?, ?, 'Main Lounge', 4, 'T1,T2,T3,T4', 2)`
      ).bind(`zn_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`, newTenantId)
    );
    clonedZones = 2;
  }

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId: newTenantId,
      eventType: 'tenant.provisioned',
      aggregateId: newTenantId,
      payload: {
        tenantId: newTenantId,
        slug: input.slug,
        businessName: input.businessName,
        location: input.location,
        customHostname: resolvedHost,
        mpesaShortcode: input.mpesaShortcode ?? '',
        whatsappPhoneNumberId,
        ownerPhone,
        ownerFullName: input.ownerFullName,
        googleReviewUrl,
        edgeWebhookToken: whatsappWebhookSecret,
        planTier,
        clonedFromSlug: input.cloneFromSlug ?? null,
        clonedZones,
        clonedMenuItems,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'platform.tenant_provisioned',
      resourceType: 'tenant',
      resourceId: newTenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { slug: input.slug, planTier, clonedFromSlug: input.cloneFromSlug ?? null, clonedZones, clonedMenuItems },
    })
  );

  await env.DB.batch(stmts);

  return {
    id: newTenantId,
    slug: input.slug,
    businessName: input.businessName,
    customHostname: resolvedHost,
    clientPortalUrl: `https://${resolvedHost}`,
    whatsappPhoneNumberId,
    planTier,
    outboxSyncConfigured: Boolean(outboxWebhookUrl),
    whatsappUpstreamConfigured: Boolean(whatsappUpstreamUrl),
    owner: { id: ownerId, username: input.ownerUsername.toLowerCase(), role: 'venue_owner' as const },
    clonedZones,
    clonedMenuItems,
    status: 'active' as const,
  };
}

export async function updateTenantStatus(
  env: AppEnv,
  principal: AuthPrincipal,
  targetTenantId: string,
  status: 'active' | 'suspended' | 'archived',
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(`SELECT id, slug FROM tenants WHERE id = ? LIMIT 1`)
    .bind(targetTenantId)
    .first<{ id: string; slug: string }>();
  if (!existing) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Target tenant not found.');
  }
  await env.DB.batch([
    env.DB.prepare(`UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?`).bind(
      status,
      new Date().toISOString(),
      targetTenantId
    ),
    buildOutboxStatement(env.DB, {
      tenantId: asTenantId(targetTenantId),
      eventType: 'tenant.status_updated',
      aggregateId: targetTenantId,
      payload: {
        tenantId: targetTenantId,
        slug: existing.slug,
        status,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'platform.tenant_status_updated',
      resourceType: 'tenant',
      resourceId: targetTenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { slug: existing.slug, status },
    }),
  ]);
  return { id: targetTenantId, slug: existing.slug, status };
}

export async function updateTenantQuota(
  env: AppEnv,
  principal: AuthPrincipal,
  targetTenantId: string,
  input: {
    planTier?: PlanTier;
    maxAiTurnsPerMin?: number;
    maxAiTurnsPerDay?: number;
    dailyBroadcastLimit?: number;
    isThrottled?: boolean;
    throttleReason?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, slug, plan_tier, max_ai_turns_per_min, max_ai_turns_per_day,
            daily_broadcast_limit, is_throttled, throttle_reason
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(targetTenantId)
    .first<{
      id: string;
      slug: string;
      plan_tier: string;
      max_ai_turns_per_min: number;
      max_ai_turns_per_day: number;
      daily_broadcast_limit: number;
      is_throttled: number;
      throttle_reason: string;
    }>();

  if (!existing) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Target tenant not found.');
  }

  const nextPlanTier: PlanTier =
    input.planTier ??
    (existing.plan_tier === 'starter' || existing.plan_tier === 'enterprise' ? existing.plan_tier : 'growth');
  const tierChanged = Boolean(input.planTier && input.planTier !== existing.plan_tier);
  const tierDefaults = PLAN_TIER_DEFAULTS[nextPlanTier];

  const nextMaxAiTurnsPerMin =
    input.maxAiTurnsPerMin ?? (tierChanged ? tierDefaults.maxAiTurnsPerMin : Number(existing.max_ai_turns_per_min || 60));
  const nextMaxAiTurnsPerDay =
    input.maxAiTurnsPerDay ??
    (tierChanged ? tierDefaults.maxAiTurnsPerDay : Number(existing.max_ai_turns_per_day || 8000));
  const nextDailyBroadcastLimit =
    input.dailyBroadcastLimit ??
    (tierChanged ? tierDefaults.dailyBroadcastLimit : Number(existing.daily_broadcast_limit || 5));
  const nextIsThrottled = input.isThrottled ?? Number(existing.is_throttled || 0) === 1;
  const nextThrottleReason =
    input.throttleReason !== undefined
      ? input.throttleReason.trim()
      : nextIsThrottled
        ? existing.throttle_reason || ''
        : '';

  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE tenants
       SET plan_tier = ?, max_ai_turns_per_min = ?, max_ai_turns_per_day = ?,
           daily_broadcast_limit = ?, is_throttled = ?, throttle_reason = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      nextPlanTier,
      nextMaxAiTurnsPerMin,
      nextMaxAiTurnsPerDay,
      nextDailyBroadcastLimit,
      nextIsThrottled ? 1 : 0,
      nextThrottleReason,
      nowIso,
      targetTenantId
    ),
    buildOutboxStatement(env.DB, {
      tenantId: asTenantId(targetTenantId),
      eventType: 'tenant.quota_updated',
      aggregateId: targetTenantId,
      payload: {
        tenantId: targetTenantId,
        slug: existing.slug,
        planTier: nextPlanTier,
        maxAiTurnsPerMin: nextMaxAiTurnsPerMin,
        maxAiTurnsPerDay: nextMaxAiTurnsPerDay,
        maxOutboundCampaignsPerDay: nextDailyBroadcastLimit,
        isThrottled: nextIsThrottled,
        throttleReason: nextThrottleReason,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'platform.tenant_quota_updated',
      resourceType: 'tenant',
      resourceId: targetTenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        slug: existing.slug,
        planTier: nextPlanTier,
        maxAiTurnsPerMin: nextMaxAiTurnsPerMin,
        maxAiTurnsPerDay: nextMaxAiTurnsPerDay,
        dailyBroadcastLimit: nextDailyBroadcastLimit,
        isThrottled: nextIsThrottled,
        throttleReason: nextThrottleReason,
      },
    }),
  ]);

  return {
    id: targetTenantId,
    slug: existing.slug,
    planTier: nextPlanTier,
    maxAiTurnsPerMin: nextMaxAiTurnsPerMin,
    maxAiTurnsPerDay: nextMaxAiTurnsPerDay,
    dailyBroadcastLimit: nextDailyBroadcastLimit,
    isThrottled: nextIsThrottled,
    throttleReason: nextThrottleReason,
    updatedAt: nowIso,
  };
}

export async function getDashboardSummary(env: AppEnv, tenantId: TenantId) {
  const cutoff24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

  const [tenant, revenue, orders, tickets, doorStats, walletQuota, outboxStats, guests] = await Promise.all([
    env.DB.prepare(
      `SELECT id, slug, business_name, location, motto, brand_accent, kitchen_open, status, currency, timezone
       FROM tenants WHERE id = ? LIMIT 1`
    )
      .bind(tenantId)
      .first(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS settled_revenue_kes,
              COUNT(CASE WHEN direction = 'credit' THEN 1 END) AS settled_count,
              COUNT(CASE WHEN entry_type = 'refund_flag' THEN 1 END) AS refund_flags
       FROM payment_ledger WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ settled_revenue_kes: number; settled_count: number; refund_flags: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS total_orders,
              COUNT(CASE WHEN status = 'pending_payment' THEN 1 END) AS pending_orders,
              COUNT(CASE WHEN status IN ('paid', 'preparing') THEN 1 END) AS active_paid_orders
       FROM orders WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ total_orders: number; pending_orders: number; active_paid_orders: number }>(),
    env.DB.prepare(
      `SELECT COUNT(CASE WHEN status IN ('open', 'preparing') THEN 1 END) AS open_tickets,
              COUNT(CASE WHEN status = 'dispatched' THEN 1 END) AS dispatched_tickets
       FROM station_tickets WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ open_tickets: number; dispatched_tickets: number }>(),
    env.DB.prepare(
      `SELECT COUNT(CASE WHEN admitted = 1 THEN 1 END) AS admissions_24h,
              COUNT(CASE WHEN admitted = 0 THEN 1 END) AS fraud_blocks_24h
       FROM door_scans WHERE tenant_id = ? AND scanned_at >= ?`
    )
      .bind(tenantId, cutoff24h)
      .first<{ admissions_24h: number; fraud_blocks_24h: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS broadcasts_24h
       FROM wallet_push_log
       WHERE tenant_id = ? AND push_scope = 'broadcast' AND status = 'sent' AND created_at >= ?`
    )
      .bind(tenantId, cutoff24h)
      .first<{ broadcasts_24h: number }>(),
    env.DB.prepare(
      `SELECT COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending,
              COUNT(CASE WHEN status = 'dead_letter' THEN 1 END) AS dead_letter
       FROM outbox_events WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ pending: number; dead_letter: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS total_guests FROM guests WHERE tenant_id = ?`)
      .bind(tenantId)
      .first<{ total_guests: number }>(),
  ]);

  return {
    tenant,
    kpis: {
      settledRevenueKes: revenue?.settled_revenue_kes ?? 0,
      settledPaymentsCount: revenue?.settled_count ?? 0,
      refundFlagsCount: revenue?.refund_flags ?? 0,
      totalOrders: orders?.total_orders ?? 0,
      pendingPaymentOrders: orders?.pending_orders ?? 0,
      activePaidOrders: orders?.active_paid_orders ?? 0,
      openStationTickets: tickets?.open_tickets ?? 0,
      dispatchedStationTickets: tickets?.dispatched_tickets ?? 0,
      doorAdmissions24h: doorStats?.admissions_24h ?? 0,
      doorFraudBlocks24h: doorStats?.fraud_blocks_24h ?? 0,
      walletBroadcastsUsed24h: walletQuota?.broadcasts_24h ?? 0,
      walletBroadcastLimit24h: DAILY_BROADCAST_LIMIT,
      totalVipGuests: guests?.total_guests ?? 0,
      outboxPending: outboxStats?.pending ?? 0,
      outboxDeadLetter: outboxStats?.dead_letter ?? 0,
    },
  };
}

export async function updateKitchenStatus(
  env: AppEnv,
  principal: AuthPrincipal,
  kitchenOpen: boolean,
  meta: RequestMeta
) {
  await env.DB.batch([
    env.DB.prepare(`UPDATE tenants SET kitchen_open = ?, updated_at = ? WHERE id = ?`).bind(
      kitchenOpen ? 1 : 0,
      new Date().toISOString(),
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: kitchenOpen ? 'tenant.kitchen_opened' : 'tenant.kitchen_closed',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
    }),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'tenant.kitchen_status',
      aggregateId: principal.tenantId,
      payload: { kitchenOpen },
    }),
  ]);
  return { kitchenOpen };
}

export async function listMenu(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT * FROM menu_items WHERE tenant_id = ? ORDER BY station ASC, category ASC, name ASC`
  )
    .bind(tenantId)
    .all();
  return res.results;
}

export async function createMenuItem(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    sku: string;
    category: string;
    name: string;
    priceKes: number;
    station: StationType;
    available: boolean;
    stockQty?: number | null;
    lowStockThreshold?: number;
  },
  meta: RequestMeta
) {
  const id = `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const stockQty = input.stockQty === undefined ? null : input.stockQty;
  const lowStockThreshold = input.lowStockThreshold ?? 3;
  const effectiveAvailable = stockQty === 0 ? 0 : input.available ? 1 : 0;
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, stock_qty, low_stock_threshold, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        principal.tenantId,
        input.sku.toUpperCase(),
        input.category,
        input.name,
        input.priceKes,
        input.station,
        effectiveAvailable,
        stockQty,
        lowStockThreshold,
        principal.staffId
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'menu.item_created',
        resourceType: 'menu_item',
        resourceId: id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: {
          sku: input.sku.toUpperCase(),
          name: input.name,
          priceKes: input.priceKes,
          station: input.station,
          stockQty,
          lowStockThreshold,
        },
      }),
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'menu.item_created',
        aggregateId: id,
        payload: {
          menuItemId: id,
          sku: input.sku.toUpperCase(),
          name: input.name,
          category: input.category,
          priceKes: input.priceKes,
          station: input.station,
          available: effectiveAvailable === 1,
        },
      }),
    ]);
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      throw new AppError(409, 'SKU_EXISTS', `Menu SKU '${input.sku.toUpperCase()}' already exists in this venue.`);
    }
    throw err;
  }
  return { id, ...input, sku: input.sku.toUpperCase(), stockQty, lowStockThreshold, available: effectiveAvailable === 1 };
}

export async function updateMenuItem(
  env: AppEnv,
  principal: AuthPrincipal,
  itemId: string,
  input: {
    priceKes?: number;
    available?: boolean;
    station?: StationType;
    name?: string;
    category?: string;
    stockQty?: number | null;
    lowStockThreshold?: number;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, sku, name, category, price_kes, station, available FROM menu_items WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(itemId, principal.tenantId)
    .first<{
      id: string;
      sku: string;
      name: string;
      category: string;
      price_kes: number;
      station: StationType;
      available: number;
    }>();

  if (!existing) {
    throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found in this venue.');
  }

  const sets: string[] = ['updated_at = ?', 'updated_by = ?'];
  const binds: unknown[] = [new Date().toISOString(), principal.staffId];

  if (input.priceKes !== undefined) {
    sets.push('price_kes = ?');
    binds.push(input.priceKes);
  }
  if (input.available !== undefined) {
    sets.push('available = ?');
    binds.push(input.available ? 1 : 0);
  }
  if (input.station !== undefined) {
    sets.push('station = ?');
    binds.push(input.station);
  }
  if (input.name !== undefined) {
    sets.push('name = ?');
    binds.push(input.name);
  }
  if (input.category !== undefined) {
    sets.push('category = ?');
    binds.push(input.category);
  }
  if (input.stockQty !== undefined) {
    sets.push('stock_qty = ?');
    binds.push(input.stockQty);
    if (input.stockQty === 0 && input.available === undefined) {
      sets.push('available = 0');
    }
  }
  if (input.lowStockThreshold !== undefined) {
    sets.push('low_stock_threshold = ?');
    binds.push(input.lowStockThreshold);
  }
  binds.push(itemId, principal.tenantId);

  const nextName = input.name ?? existing.name;
  const nextCategory = input.category ?? existing.category;
  const nextPriceKes = input.priceKes ?? existing.price_kes;
  const nextStation = input.station ?? existing.station;
  const nextAvailable =
    input.available !== undefined
      ? input.available
      : input.stockQty === 0
        ? false
        : existing.available === 1;

  await env.DB.batch([
    env.DB.prepare(`UPDATE menu_items SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...binds),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'menu.item_updated',
      resourceType: 'menu_item',
      resourceId: itemId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { previousPriceKes: existing.price_kes, changes: input },
    }),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'menu.item_updated',
      aggregateId: itemId,
      payload: {
        menuItemId: itemId,
        sku: existing.sku,
        name: nextName,
        category: nextCategory,
        priceKes: nextPriceKes,
        station: nextStation,
        available: nextAvailable,
      },
    }),
  ]);

  return { id: itemId, updated: true };
}

export async function listGuests(env: AppEnv, tenantId: TenantId, limit = 80) {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const res = await env.DB.prepare(
    `SELECT * FROM guests WHERE tenant_id = ? ORDER BY loyalty_points DESC, created_at DESC LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all();
  return res.results;
}

export async function registerGuestPublic(
  env: AppEnv,
  input: {
    tenantSlug: string;
    fullName: string;
    phone: string;
    birthDate?: string;
    tableLabel?: string;
    referredBy?: string;
  },
  meta: RequestMeta
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `pub_reg:${meta.ipHash}`, 20, 60);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many registration requests. Please try again in a minute.');
  }

  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
  )
    .bind(input.tenantSlug)
    .first<{ id: string; slug: string; business_name: string; custom_hostname: string | null }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found or inactive.');
  }

  const clientHost =
    tenant.custom_hostname && !isReservedPlatformHostname(tenant.custom_hostname)
      ? tenant.custom_hostname
      : buildDefaultClientHostname(tenant.slug, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const clientOrigin = `https://${clientHost}`;

  const tenantId = asTenantId(tenant.id);
  const phoneE164 = normalizePhoneE164(input.phone);
  if (phoneE164.length < 9) {
    throw new AppError(400, 'INVALID_PHONE', 'Enter a valid mobile number (e.g., 0712345678 or 254712345678).');
  }

  const existing = await env.DB.prepare(
    `SELECT * FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
  )
    .bind(tenantId, phoneE164)
    .first<{ id: string; full_name: string; card_code: string; vip_tier: string; loyalty_points: number }>();

  const nowIso = new Date().toISOString();
  if (existing) {
    await env.DB.prepare(
      `UPDATE guests
       SET full_name = ?, birth_date = COALESCE(NULLIF(?, ''), birth_date), active_table_label = COALESCE(NULLIF(?, ''), active_table_label), updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    )
      .bind(input.fullName, input.birthDate ?? '', input.tableLabel ?? '', nowIso, existing.id, tenantId)
      .run();

    return {
      isNewMember: false,
      guestId: existing.id,
      cardCode: existing.card_code,
      fullName: input.fullName,
      vipTier: existing.vip_tier,
      loyaltyPoints: existing.loyalty_points,
      venueName: tenant.business_name,
      clientOrigin,
      cardUrl: `${clientOrigin}/card/${encodeURIComponent(existing.card_code)}`,
    };
  }

  const guestId = `gst_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const prefix = tenant.slug.replace(/[^a-z0-9]/gi, '').slice(0, 5).toUpperCase() || 'VIP';
  const cardCode = `${prefix}-${randomHex(3).toUpperCase()}`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO guests (id, tenant_id, phone_e164, full_name, card_code, birth_date, vip_tier, loyalty_points, loyalty_stamps, visits_count, active_table_label, referred_by)
       VALUES (?, ?, ?, ?, ?, ?, 'bronze', 50, 1, 1, ?, ?)`
    ).bind(
      guestId,
      tenantId,
      phoneE164,
      input.fullName,
      cardCode,
      input.birthDate ?? '',
      input.tableLabel ?? '',
      input.referredBy ?? ''
    ),
    buildOutboxStatement(env.DB, {
      tenantId,
      eventType: 'guest.registered',
      aggregateId: guestId,
      payload: {
        guestId,
        cardCode,
        fullName: input.fullName,
        tableLabel: input.tableLabel ?? '',
        hasBirthday: Boolean(input.birthDate),
      },
    }),
  ]);

  return {
    isNewMember: true,
    guestId,
    cardCode,
    fullName: input.fullName,
    vipTier: 'bronze' as const,
    loyaltyPoints: 50,
    venueName: tenant.business_name,
    clientOrigin,
    cardUrl: `${clientOrigin}/card/${encodeURIComponent(cardCode)}`,
  };
}

export async function pauseGuestAi(
  env: AppEnv,
  principal: AuthPrincipal,
  guestId: string,
  hours: number,
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(`SELECT id, phone_e164 FROM guests WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(guestId, principal.tenantId)
    .first<{ id: string; phone_e164: string }>();
  if (!existing) {
    throw new AppError(404, 'GUEST_NOT_FOUND', 'Guest not found in this venue.');
  }
  const safeHours = Math.min(Math.max(hours, 0), 72);
  const pausedUntil = safeHours > 0 ? new Date(Date.now() + safeHours * 3600 * 1000).toISOString() : null;

  await env.DB.batch([
    env.DB.prepare(`UPDATE guests SET ai_paused_until = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
      pausedUntil,
      new Date().toISOString(),
      guestId,
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: pausedUntil ? 'guest.ai_paused' : 'guest.ai_resumed',
      resourceType: 'guest',
      resourceId: guestId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { pausedUntil },
    }),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: pausedUntil ? 'guest.ai_paused' : 'guest.ai_resumed',
      aggregateId: guestId,
      payload: {
        guestId,
        phoneE164: existing.phone_e164,
        aiPausedUntil: pausedUntil,
        pausedUntil,
        botPaused: Boolean(pausedUntil),
      },
    }),
  ]);

  return { guestId, aiPausedUntil: pausedUntil };
}

export async function sendWalletPush(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    pushScope: 'test_guest' | 'broadcast';
    header: string;
    body: string;
    targetPhone?: string;
    triggerType: string;
    dryRun: boolean;
  },
  meta: RequestMeta
) {
  const cutoff24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

  if (input.pushScope === 'broadcast') {
    const used = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt
       FROM wallet_push_log
       WHERE tenant_id = ? AND push_scope = 'broadcast' AND status = 'sent' AND created_at >= ?`
    )
      .bind(principal.tenantId, cutoff24h)
      .first<{ cnt: number }>();

    if ((used?.cnt ?? 0) >= DAILY_BROADCAST_LIMIT && !input.dryRun) {
      throw new AppError(
        429,
        'DAILY_BROADCAST_LIMIT',
        `Google Wallet broadcast guardrail reached: maximum ${DAILY_BROADCAST_LIMIT} broadcasts per 24 hours.`,
        { used24h: used?.cnt ?? DAILY_BROADCAST_LIMIT, limit24h: DAILY_BROADCAST_LIMIT }
      );
    }
  } else if (!input.targetPhone) {
    throw new AppError(400, 'TARGET_PHONE_REQUIRED', 'targetPhone is required when pushScope is test_guest.');
  }

  const pushId = `wph_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const targetPhone = input.targetPhone ? normalizePhoneE164(input.targetPhone) : '';
  const status = input.dryRun ? 'dry_run' : 'sent';
  const nowIso = new Date().toISOString();

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO wallet_push_log (id, tenant_id, push_scope, trigger_type, target_phone, header_text, body_text, status, actor_staff_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      pushId,
      principal.tenantId,
      input.pushScope,
      input.triggerType,
      targetPhone,
      input.header,
      input.body,
      status,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: input.dryRun ? 'wallet.push_dry_run' : 'wallet.push_queued',
      resourceType: 'wallet_push',
      resourceId: pushId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { pushScope: input.pushScope, triggerType: input.triggerType, dryRun: input.dryRun },
    }),
  ];

  if (!input.dryRun) {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'wallet.push_requested',
        aggregateId: pushId,
        payload: {
          pushId,
          pushScope: input.pushScope,
          targetPhone,
          header: input.header,
          body: input.body,
          triggerType: input.triggerType,
        },
      })
    );
  }

  await env.DB.batch(stmts);

  return {
    id: pushId,
    status,
    pushScope: input.pushScope,
    queuedForAsyncDelivery: !input.dryRun,
    createdAt: nowIso,
  };
}

export async function listWalletPushes(env: AppEnv, tenantId: TenantId, limit = 40) {
  const cutoff24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [rows, used] = await Promise.all([
    env.DB.prepare(`SELECT * FROM wallet_push_log WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`)
      .bind(tenantId, Math.min(Math.max(limit, 1), 100))
      .all(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM wallet_push_log WHERE tenant_id = ? AND push_scope = 'broadcast' AND status = 'sent' AND created_at >= ?`
    )
      .bind(tenantId, cutoff24h)
      .first<{ cnt: number }>(),
  ]);
  return {
    broadcastsUsed24h: used?.cnt ?? 0,
    broadcastLimit24h: DAILY_BROADCAST_LIMIT,
    history: rows.results,
  };
}

export async function listOutbox(env: AppEnv, tenantId: TenantId, limit = 60) {
  const res = await env.DB.prepare(
    `SELECT * FROM outbox_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`
  )
    .bind(tenantId, Math.min(Math.max(limit, 1), 150))
    .all();
  return res.results;
}

export async function listAuditLog(env: AppEnv, tenantId: TenantId, limit = 80) {
  const res = await env.DB.prepare(
    `SELECT a.*, s.username AS actor_username
     FROM audit_log a
     LEFT JOIN staff_users s ON s.id = a.actor_staff_id
     WHERE a.tenant_id = ?
     ORDER BY a.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, Math.min(Math.max(limit, 1), 200))
    .all();
  return res.results;
}

export async function getTenantIntegrations(env: AppEnv, tenantId: TenantId) {
  const row = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname, domain_status, mpesa_shortcode, mpesa_webhook_secret,
            outbox_webhook_url, whatsapp_webhook_secret, wallet_class_id, wallet_issuer_id,
            whatsapp_phone_number_id, whatsapp_waba_id, whatsapp_verify_token, whatsapp_upstream_url,
            whatsapp_token_enc, whatsapp_token_updated_at, daily_broadcast_limit
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(tenantId)
    .first<{
      id: string;
      slug: string;
      business_name: string;
      custom_hostname: string | null;
      domain_status: string;
      mpesa_shortcode: string;
      mpesa_webhook_secret: string;
      outbox_webhook_url: string;
      whatsapp_webhook_secret: string;
      wallet_class_id: string;
      wallet_issuer_id: string;
      whatsapp_phone_number_id: string;
      whatsapp_waba_id: string;
      whatsapp_verify_token: string;
      whatsapp_upstream_url: string;
      whatsapp_token_enc?: string;
      whatsapp_token_updated_at?: string | null;
      daily_broadcast_limit: number;
    }>();

  if (!row) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found.');
  }

  const zonesRes = await env.DB.prepare(
    `SELECT name, capacity, tables_csv FROM venue_zones WHERE tenant_id = ? ORDER BY sort_order ASC, name ASC`
  )
    .bind(tenantId)
    .all<{ name: string; capacity: number; tables_csv: string }>();

  const apiOrigin = env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com';
  const clientHost = row.custom_hostname || buildDefaultClientHostname(row.slug, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const clientOrigin = `https://${clientHost}`;
  const mask = (s: string) => (s.length > 8 ? `${s.slice(0, 4)}••••${s.slice(-4)}` : s ? '••••' : '');

  const tableQrPack: Array<{ zone: string; table: string; orderUrl: string; joinUrl: string }> = [];
  for (const z of zonesRes.results) {
    const tables = z.tables_csv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const table of tables) {
      tableQrPack.push({
        zone: z.name,
        table,
        orderUrl: `${clientOrigin}/?table=${encodeURIComponent(table)}`,
        joinUrl: `${clientOrigin}/join?table=${encodeURIComponent(table)}`,
      });
    }
  }

  return {
    tenantId: row.id,
    slug: row.slug,
    businessName: row.business_name,
    customHostname: clientHost,
    domainStatus: row.domain_status || 'pending_dns',
    clientPortalUrl: clientOrigin,
    qrStudioUrls: {
      gateRegistration: `${clientOrigin}/join`,
      tableVipAndOrder: `${clientOrigin}/join?table=VIP-1`,
      reserveBooth: `${clientOrigin}/reserve`,
      payFirstCheckout: `${clientOrigin}/pay`,
      staffConsole: `${clientOrigin}/ops`,
    },
    tableQrPack,
    mpesa: {
      shortcode: row.mpesa_shortcode,
      callbackEndpoint: `${apiOrigin}/v1/webhooks/mpesa/${row.slug}`,
      webhookSecretConfigured: Boolean(row.mpesa_webhook_secret),
      webhookSecretPreview: mask(row.mpesa_webhook_secret),
      darajaLiveConfigured: Boolean(env.DARAJA_CONSUMER_KEY && env.DARAJA_CONSUMER_SECRET && env.DARAJA_PASSKEY),
      darajaEnv: 'production',
    },
    whatsapp: {
      ingressEndpoint: `${apiOrigin}/v1/webhooks/whatsapp/${row.slug}`,
      metaEdgeIngressEndpoint: `${apiOrigin}/v1/webhooks/meta/${row.slug}`,
      mirrorEndpoint: `${apiOrigin}/v1/webhooks/whatsapp/${row.slug}/mirror`,
      webhookSecretConfigured: Boolean(row.whatsapp_webhook_secret),
      webhookSecretPreview: mask(row.whatsapp_webhook_secret),
      verifyTokenConfigured: Boolean(row.whatsapp_verify_token),
      verifyTokenPreview: mask(row.whatsapp_verify_token),
      phoneNumberId: row.whatsapp_phone_number_id || '',
      wabaId: row.whatsapp_waba_id || '',
      upstreamUrl: row.whatsapp_upstream_url || '',
      metaLiveSendConfigured: Boolean((env.META_WHATSAPP_TOKEN || row.whatsapp_token_enc) && row.whatsapp_phone_number_id),
      dedicatedTokenConfigured: Boolean(row.whatsapp_token_enc),
      dedicatedTokenUpdatedAt: row.whatsapp_token_updated_at ?? null,
      metaSignatureVerificationEnabled: Boolean(env.META_APP_SECRET),
      dailyBroadcastLimit: Number(row.daily_broadcast_limit ?? 5),
    },
    outbox: {
      webhookUrl: row.outbox_webhook_url,
      globalFallbackConfigured: Boolean(env.OUTBOX_WEBHOOK_URL),
    },
    wallet: {
      walletClassId: row.wallet_class_id,
      walletIssuerId: row.wallet_issuer_id || env.GOOGLE_WALLET_ISSUER_ID || '',
      googleWalletSignerConfigured: Boolean(
        (row.wallet_issuer_id || env.GOOGLE_WALLET_ISSUER_ID) &&
          env.GOOGLE_WALLET_CLIENT_EMAIL &&
          env.GOOGLE_WALLET_PRIVATE_KEY
      ),
    },
  };
}

export async function updateTenantIntegrations(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    customHostname?: string;
    mpesaShortcode?: string;
    outboxWebhookUrl?: string;
    walletClassId?: string;
    walletIssuerId?: string;
    rotateMpesaSecret?: boolean;
    rotateWhatsappSecret?: boolean;
    whatsappPhoneNumberId?: string;
    whatsappWabaId?: string;
    whatsappUpstreamUrl?: string;
    rotateWhatsappVerifyToken?: boolean;
    dailyBroadcastLimit?: number;
  },
  meta: RequestMeta
) {
  const sets: string[] = ['updated_at = ?'];
  const binds: unknown[] = [new Date().toISOString()];
  let rotatedMpesaSecret: string | undefined;
  let rotatedWhatsappSecret: string | undefined;
  let rotatedWhatsappVerifyToken: string | undefined;

  if (input.customHostname !== undefined) {
    const cleanHost = sanitizeHostnameInput(input.customHostname);
    if (isReservedPlatformHostname(cleanHost)) {
      throw new AppError(
        422,
        'RESERVED_HOSTNAME',
        `Hostname '${cleanHost}' belongs to the 7Star Labs platform and cannot be assigned to a client venue.`
      );
    }
    if (!isValidClientHostname(cleanHost)) {
      throw new AppError(400, 'INVALID_HOSTNAME', `Hostname '${cleanHost}' is invalid.`);
    }
    const collision = await env.DB.prepare(
      `SELECT id FROM tenants WHERE custom_hostname = ? AND id != ? LIMIT 1`
    )
      .bind(cleanHost, principal.tenantId)
      .first<{ id: string }>();
    if (collision) {
      throw new AppError(409, 'HOSTNAME_IN_USE', `Hostname '${cleanHost}' is already assigned to another venue.`);
    }
    sets.push('custom_hostname = ?');
    binds.push(cleanHost);
  }

  if (input.mpesaShortcode !== undefined) {
    sets.push('mpesa_shortcode = ?');
    binds.push(input.mpesaShortcode.trim());
  }

  if (input.outboxWebhookUrl !== undefined) {
    const validatedUrl = assertValidOutboxUrl(input.outboxWebhookUrl);
    sets.push('outbox_webhook_url = ?');
    binds.push(validatedUrl);
  }

  if (input.walletClassId !== undefined) {
    sets.push('wallet_class_id = ?');
    binds.push(input.walletClassId.trim());
  }

  if (input.walletIssuerId !== undefined) {
    sets.push('wallet_issuer_id = ?');
    binds.push(input.walletIssuerId.trim());
  }

  if (input.rotateMpesaSecret) {
    rotatedMpesaSecret = randomHex(24);
    sets.push('mpesa_webhook_secret = ?');
    binds.push(rotatedMpesaSecret);
  }

  if (input.rotateWhatsappSecret) {
    rotatedWhatsappSecret = randomHex(24);
    sets.push('whatsapp_webhook_secret = ?');
    binds.push(rotatedWhatsappSecret);
  }

  if (input.whatsappPhoneNumberId !== undefined) {
    sets.push('whatsapp_phone_number_id = ?');
    binds.push(input.whatsappPhoneNumberId.trim());
  }

  if (input.whatsappWabaId !== undefined) {
    sets.push('whatsapp_waba_id = ?');
    binds.push(input.whatsappWabaId.trim());
  }

  if (input.whatsappUpstreamUrl !== undefined) {
    const validatedUpstream = assertValidOutboxUrl(input.whatsappUpstreamUrl);
    sets.push('whatsapp_upstream_url = ?');
    binds.push(validatedUpstream);
  }

  if (input.rotateWhatsappVerifyToken) {
    rotatedWhatsappVerifyToken = `7star_${randomHex(14)}`;
    sets.push('whatsapp_verify_token = ?');
    binds.push(rotatedWhatsappVerifyToken);
  }

  if (input.dailyBroadcastLimit !== undefined) {
    sets.push('daily_broadcast_limit = ?');
    binds.push(Math.min(Math.max(Math.trunc(input.dailyBroadcastLimit), 1), 50));
  }

  binds.push(principal.tenantId);

  await env.DB.batch([
    env.DB.prepare(`UPDATE tenants SET ${sets.join(', ')} WHERE id = ?`).bind(...binds),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'tenant.integrations_updated',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        updatedHostname: input.customHostname ?? null,
        updatedMpesaShortcode: input.mpesaShortcode !== undefined,
        updatedOutboxUrl: input.outboxWebhookUrl !== undefined,
        updatedWhatsappUpstreamUrl: input.whatsappUpstreamUrl !== undefined,
        rotatedMpesaSecret: Boolean(rotatedMpesaSecret),
        rotatedWhatsappSecret: Boolean(rotatedWhatsappSecret),
        rotatedWhatsappVerifyToken: Boolean(rotatedWhatsappVerifyToken),
      },
    }),
  ]);

  const current = await getTenantIntegrations(env, principal.tenantId);
  return {
    ...current,
    ...(rotatedMpesaSecret ? { newMpesaWebhookSecretOnce: rotatedMpesaSecret } : {}),
    ...(rotatedWhatsappSecret ? { newWhatsappWebhookSecretOnce: rotatedWhatsappSecret } : {}),
    ...(rotatedWhatsappVerifyToken ? { newWhatsappVerifyTokenOnce: rotatedWhatsappVerifyToken } : {}),
  };
}
