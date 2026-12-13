import {
  asTenantId,
  normalizePhoneE164,
  type AuthPrincipal,
  type OrderAttributionChannel,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import { formatMoneyMinor, moneyConfigFromTenant } from '../lib/countryProfiles.ts';
import { unsealTenantSecret } from '../lib/vault.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getTenantClientOrigin, type PublicTenantRow } from './domainService.ts';
import { sendOverdueB2bReminders } from './odooKillerErpService.ts';
import { createPurchaseOrder, upsertSupplier } from './procurementService.ts';

function makeRef(prefix: string): string {
  const num = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000) + 100000;
  return `${prefix}-${num}`;
}

function eatNow(): Date {
  return new Date(Date.now() + 3 * 3_600_000);
}

function todayEatYmd(): string {
  return eatNow().toISOString().slice(0, 10);
}

export function classifyOrderAttribution(params: {
  adCampaignRef?: string | null;
  attributionChannel?: OrderAttributionChannel | null;
  createdByStaffId: string | null;
  isRepeatGuest?: boolean;
}): { adCampaignRef: string; attributionChannel: OrderAttributionChannel } {
  const cleanRef = (params.adCampaignRef ?? '').trim().toUpperCase().slice(0, 64);
  if (cleanRef.startsWith('BOOST-')) {
    return { adCampaignRef: cleanRef, attributionChannel: 'flash_booster' };
  }
  if (cleanRef.length > 0) {
    return { adCampaignRef: cleanRef, attributionChannel: 'paid_ads' };
  }
  if (params.attributionChannel && params.attributionChannel !== 'direct') {
    return { adCampaignRef: '', attributionChannel: params.attributionChannel };
  }
  if (params.createdByStaffId === null) {
    return {
      adCampaignRef: '',
      attributionChannel: params.isRepeatGuest ? 'loyalty_repeat' : 'qr_self_serve',
    };
  }
  return {
    adCampaignRef: '',
    attributionChannel: params.isRepeatGuest ? 'loyalty_repeat' : 'direct',
  };
}

/**
 * Idempotently credits Closed-Loop Ad-to-M-Pesa / Slow-Day Flash Booster revenue
 * and queues a 30-minute post-payment Google Maps 5-Star review prompt whenever
 * an order reaches verified paid settlement.
 */
export async function creditSettledOrderAttribution(
  env: AppEnv,
  tenantId: TenantId,
  orderId: string
): Promise<{ credited: boolean; adCampaignRef: string; reviewInviteQueued: boolean }> {
  const [ord, tenantRow] = await Promise.all([
    env.DB.prepare(
      `SELECT id, order_ref, guest_name, guest_phone, paid_kes, total_kes,
              COALESCE(ad_campaign_ref, '') AS ad_campaign_ref,
              COALESCE(attribution_channel, 'direct') AS attribution_channel,
              COALESCE(ad_credited, 0) AS ad_credited
       FROM orders
       WHERE id = ? AND tenant_id = ?
       LIMIT 1`
    )
      .bind(orderId, tenantId)
      .first<{
        id: string;
        order_ref: string;
        guest_name: string;
        guest_phone: string;
        paid_kes: number;
        total_kes: number;
        ad_campaign_ref: string;
        attribution_channel: string;
        ad_credited: number;
      }>(),
    env.DB.prepare(`SELECT slug, business_name, custom_hostname FROM tenants WHERE id = ? LIMIT 1`)
      .bind(tenantId)
      .first<{ slug: string; business_name: string; custom_hostname: string | null }>(),
  ]);

  if (!ord || ord.ad_credited === 1 || ord.paid_kes <= 0) {
    return { credited: false, adCampaignRef: ord?.ad_campaign_ref ?? '', reviewInviteQueued: false };
  }

  const nowIso = new Date().toISOString();
  const settledKes = Math.max(ord.paid_kes, ord.total_kes);
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE orders SET ad_credited = 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND COALESCE(ad_credited, 0) = 0`
    ).bind(nowIso, ord.id, tenantId),
  ];

  const ref = ord.ad_campaign_ref.trim().toUpperCase();
  if (ref.startsWith('BOOST-')) {
    stmts.push(
      env.DB.prepare(
        `UPDATE flash_boost_campaigns
         SET orders_attributed = orders_attributed + 1,
             revenue_attributed_kes = revenue_attributed_kes + ?
         WHERE tenant_id = ? AND UPPER(boost_ref) = ?`
      ).bind(settledKes, tenantId, ref)
    );
  } else if (ref.length > 0) {
    stmts.push(
      env.DB.prepare(
        `UPDATE agency_ad_campaigns
         SET leads_generated = leads_generated + 1,
             revenue_attributed_kes = revenue_attributed_kes + ?,
             updated_at = ?
         WHERE UPPER(campaign_ref) = ? OR id = ?`
      ).bind(settledKes, nowIso, ref, ord.ad_campaign_ref.trim())
    );
  }

  let reviewInviteQueued = false;
  if (ord.guest_phone && ord.guest_phone.trim().length >= 9 && tenantRow) {
    const clientOrigin = getTenantClientOrigin(tenantRow, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
    const reviewUrl = `${clientOrigin}/review?order=${encodeURIComponent(ord.order_ref)}`;
    reviewInviteQueued = true;
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId,
        eventType: 'growth.review_invite_queued',
        aggregateId: ord.id,
        payload: {
          orderId: ord.id,
          orderRef: ord.order_ref,
          guestName: ord.guest_name,
          guestPhone: ord.guest_phone,
          paidKes: settledKes,
          sendAfterMinutes: 30,
          reviewUrl,
          message: `Thank you ${ord.guest_name} for choosing ${tenantRow.business_name}! How was your experience today? Tap in 5 seconds to rate us (1-5 stars): ${reviewUrl}`,
        },
      })
    );
  }

  await env.DB.batch(stmts);
  return { credited: true, adCampaignRef: ref, reviewInviteQueued };
}

// ============================================================================
// SUPERPOWER #1 & #2: Live "Extra Revenue Made by 7Star" Scoreboard & Ad-to-M-Pesa ROI
// ============================================================================
export async function getExtraRevenueAndVisibilityScoreboard(env: AppEnv, tenantId: TenantId) {
  const now = new Date();
  const since30d = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const since7d = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const since24h = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  const todayStartIso = `${todayEatYmd()}T00:00:00.000Z`;

  const [
    tenantRow,
    visCfg,
    ordersAttrAgg,
    linkedAdsRes,
    flashBoostsRes,
    vatSavedAgg,
    blockedLeakageAgg,
    paceAgg,
    reviewsAgg,
    recentReviewsRes,
    recentPulsesRes,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT id, slug, business_name, location, custom_hostname, COALESCE(plan_tier, 'growth') AS plan_tier,
              country_code, currency, money_exponent, locale
       FROM tenants WHERE id = ? LIMIT 1`
    )
      .bind(tenantId)
      .first<{
        id: string;
        slug: string;
        business_name: string;
        location: string;
        custom_hostname: string | null;
        plan_tier: string;
        country_code: string;
        currency: string;
        money_exponent: number;
        locale: string;
      }>(),
    env.DB.prepare(`SELECT * FROM tenant_visibility_configs WHERE tenant_id = ? LIMIT 1`)
      .bind(tenantId)
      .first<{
        owner_whatsapp_phone: string;
        google_maps_review_url: string;
        daily_brief_enabled: number;
      }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(attribution_channel, 'direct') = 'paid_ads' OR (COALESCE(ad_campaign_ref, '') != '' AND ad_campaign_ref NOT LIKE 'BOOST-%') THEN paid_kes ELSE 0 END), 0) AS ads_orders_kes,
         COUNT(CASE WHEN COALESCE(attribution_channel, 'direct') = 'paid_ads' OR (COALESCE(ad_campaign_ref, '') != '' AND ad_campaign_ref NOT LIKE 'BOOST-%') THEN 1 END) AS ads_orders_cnt,
         COALESCE(SUM(CASE WHEN COALESCE(attribution_channel, 'direct') = 'flash_booster' OR ad_campaign_ref LIKE 'BOOST-%' THEN paid_kes ELSE 0 END), 0) AS flash_orders_kes,
         COUNT(CASE WHEN COALESCE(attribution_channel, 'direct') = 'flash_booster' OR ad_campaign_ref LIKE 'BOOST-%' THEN 1 END) AS flash_orders_cnt,
         COALESCE(SUM(CASE WHEN COALESCE(attribution_channel, 'direct') IN ('whatsapp_ai', 'qr_self_serve') OR (created_by_staff_id IS NULL AND COALESCE(ad_campaign_ref, '') = '' AND COALESCE(attribution_channel, 'direct') NOT IN ('paid_ads', 'flash_booster', 'loyalty_repeat')) THEN paid_kes ELSE 0 END), 0) AS ai_self_serve_kes,
         COUNT(CASE WHEN COALESCE(attribution_channel, 'direct') IN ('whatsapp_ai', 'qr_self_serve') OR (created_by_staff_id IS NULL AND COALESCE(ad_campaign_ref, '') = '' AND COALESCE(attribution_channel, 'direct') NOT IN ('paid_ads', 'flash_booster', 'loyalty_repeat')) THEN 1 END) AS ai_self_serve_cnt,
         COALESCE(SUM(CASE WHEN COALESCE(attribution_channel, 'direct') = 'loyalty_repeat' THEN paid_kes ELSE 0 END), 0) AS loyalty_repeat_kes,
         COUNT(CASE WHEN COALESCE(attribution_channel, 'direct') = 'loyalty_repeat' THEN 1 END) AS loyalty_repeat_cnt
       FROM orders
       WHERE tenant_id = ? AND status IN ('paid', 'preparing', 'dispatched') AND created_at >= ?`
    )
      .bind(tenantId, since30d)
      .first<{
        ads_orders_kes: number;
        ads_orders_cnt: number;
        flash_orders_kes: number;
        flash_orders_cnt: number;
        ai_self_serve_kes: number;
        ai_self_serve_cnt: number;
        loyalty_repeat_kes: number;
        loyalty_repeat_cnt: number;
      }>(),
    env.DB.prepare(
      `SELECT id, campaign_ref, ad_platform, offer_headline, ad_budget_kes, leads_generated, revenue_attributed_kes, status, destination_url
       FROM agency_ad_campaigns
       WHERE tenant_id = ?
       ORDER BY created_at DESC LIMIT 20`
    )
      .bind(tenantId)
      .all<{
        id: string;
        campaign_ref: string;
        ad_platform: string;
        offer_headline: string;
        ad_budget_kes: number;
        leads_generated: number;
        revenue_attributed_kes: number;
        status: string;
        destination_url: string;
      }>(),
    env.DB.prepare(
      `SELECT * FROM flash_boost_campaigns
       WHERE tenant_id = ?
       ORDER BY created_at DESC LIMIT 15`
    )
      .bind(tenantId)
      .all<{
        id: string;
        boost_ref: string;
        offer_headline: string;
        valid_hours: number;
        recipients_targeted: number;
        orders_attributed: number;
        revenue_attributed_kes: number;
        status: string;
        expires_at: string;
        created_at: string;
      }>(),
    env.DB.prepare(
      `SELECT
         COALESCE((SELECT SUM(input_vat_kes) FROM goods_received_notes WHERE tenant_id = ? AND created_at >= ?), 0) +
         COALESCE((SELECT SUM(input_vat_kes) FROM operating_expenses WHERE tenant_id = ? AND incurred_at >= ?), 0) AS claimed_input_vat_kes`
    )
      .bind(tenantId, since30d, tenantId, since30d)
      .first<{ claimed_input_vat_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COUNT(CASE WHEN status IN ('underpaid', 'failed', 'cancelled') THEN 1 END) AS blocked_unpaid_attempts,
         COALESCE(SUM(CASE WHEN status IN ('underpaid', 'failed', 'cancelled') THEN expected_amount_kes ELSE 0 END), 0) AS blocked_unpaid_kes
       FROM payment_attempts
       WHERE tenant_id = ? AND created_at >= ?`
    )
      .bind(tenantId, since30d)
      .first<{ blocked_unpaid_attempts: number; blocked_unpaid_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN created_at >= ? AND direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS today_kes,
         COALESCE(SUM(CASE WHEN created_at >= ? AND direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS last_24h_kes,
         COALESCE(SUM(CASE WHEN created_at >= ? AND direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS last_7d_kes
       FROM payment_ledger
       WHERE tenant_id = ?`
    )
      .bind(todayStartIso, since24h, since7d, tenantId)
      .first<{ today_kes: number; last_24h_kes: number; last_7d_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total_reviews,
         COALESCE(AVG(rating), 0) AS avg_rating,
         COUNT(CASE WHEN routed_to = 'google_maps_5star' THEN 1 END) AS google_5star_redirects,
         COUNT(CASE WHEN routed_to = 'private_owner_recovery' THEN 1 END) AS private_recoveries,
         COUNT(CASE WHEN routed_to = 'private_owner_recovery' AND owner_resolved = 0 THEN 1 END) AS unresolved_recoveries
       FROM customer_feedback_reviews
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{
        total_reviews: number;
        avg_rating: number;
        google_5star_redirects: number;
        private_recoveries: number;
        unresolved_recoveries: number;
      }>(),
    env.DB.prepare(
      `SELECT * FROM customer_feedback_reviews
       WHERE tenant_id = ?
       ORDER BY created_at DESC LIMIT 15`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT * FROM owner_money_pulse_logs
       WHERE tenant_id = ?
       ORDER BY created_at DESC LIMIT 10`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
  ]);

  const linkedAdsSalesKes = linkedAdsRes.results.reduce(
    (s, c) => s + Number(c.revenue_attributed_kes ?? 0),
    0
  );
  const linkedAdsSpendKes = linkedAdsRes.results.reduce((s, c) => s + Number(c.ad_budget_kes ?? 0), 0);
  const linkedAdsLeads = linkedAdsRes.results.reduce((s, c) => s + Number(c.leads_generated ?? 0), 0);

  const adsToMpesaSalesKes = Math.max(Number(ordersAttrAgg?.ads_orders_kes ?? 0), linkedAdsSalesKes);
  const flashBoosterSalesKes = Math.max(
    Number(ordersAttrAgg?.flash_orders_kes ?? 0),
    flashBoostsRes.results.reduce((s, b) => s + Number(b.revenue_attributed_kes ?? 0), 0)
  );
  const aiAndSelfServeSalesKes = Number(ordersAttrAgg?.ai_self_serve_kes ?? 0);
  const repeatLoyaltySalesKes = Number(ordersAttrAgg?.loyalty_repeat_kes ?? 0);
  const claimedInputVatKes = Number(vatSavedAgg?.claimed_input_vat_kes ?? 0);
  const blockedUnpaidWalkoutsKes = Number(blockedLeakageAgg?.blocked_unpaid_kes ?? 0);

  const totalExtraRevenueAndSavingsKes =
    adsToMpesaSalesKes +
    flashBoosterSalesKes +
    aiAndSelfServeSalesKes +
    repeatLoyaltySalesKes +
    claimedInputVatKes;

  const tier = (tenantRow?.plan_tier ?? 'growth').toLowerCase();
  const monthlyPlanCostKes =
    (tenantRow?.country_code ?? 'KE') !== 'KE'
      ? 0
      : tier === 'enterprise'
        ? 65_000
        : tier === 'starter'
          ? 15_000
          : 30_000;
  const returnMultiple =
    monthlyPlanCostKes > 0 ? Number((totalExtraRevenueAndSavingsKes / monthlyPlanCostKes).toFixed(1)) : 0;
  const adRoasMultiple =
    linkedAdsSpendKes > 0 ? Number((adsToMpesaSalesKes / linkedAdsSpendKes).toFixed(1)) : 0;

  const todaySalesKes = Number(paceAgg?.today_kes ?? 0);
  const last24hSalesKes = Number(paceAgg?.last_24h_kes ?? 0);
  const dailyAverage7dKes = Math.round(Number(paceAgg?.last_7d_kes ?? 0) / 7);
  const isSlowDaySuggested = dailyAverage7dKes >= 2_000 && todaySalesKes < Math.round(dailyAverage7dKes * 0.75);

  const clientOrigin = tenantRow
    ? getTenantClientOrigin(tenantRow, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com')
    : '';
  const defaultGoogleMapsSearchUrl = tenantRow
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${tenantRow.business_name} ${tenantRow.location}`)}`
    : 'https://www.google.com/maps';

  return {
    asOf: now.toISOString(),
    currency: tenantRow?.currency ?? 'KES',
    money: moneyConfigFromTenant(tenantRow ?? {}),
    scoreboard30d: {
      totalExtraRevenueAndSavingsKes,
      monthlyPlanCostKes,
      netExtraGainAfterPlanKes: totalExtraRevenueAndSavingsKes - monthlyPlanCostKes,
      returnMultiple,
      adsToMpesaSalesKes,
      adsOrdersCount: Math.max(Number(ordersAttrAgg?.ads_orders_cnt ?? 0), linkedAdsLeads),
      adSpendKes: linkedAdsSpendKes,
      adRoasMultiple,
      aiAndSelfServeSalesKes,
      aiAndSelfServeOrdersCount: Number(ordersAttrAgg?.ai_self_serve_cnt ?? 0),
      repeatLoyaltySalesKes,
      repeatLoyaltyOrdersCount: Number(ordersAttrAgg?.loyalty_repeat_cnt ?? 0),
      flashBoosterSalesKes,
      flashBoosterOrdersCount: Number(ordersAttrAgg?.flash_orders_cnt ?? 0),
      claimedInputVatKes,
      blockedUnpaidWalkoutsKes,
      blockedUnpaidAttemptsCount: Number(blockedLeakageAgg?.blocked_unpaid_attempts ?? 0),
    },
    dailyPace: {
      todaySalesKes,
      last24hSalesKes,
      dailyAverage7dKes,
      isSlowDaySuggested,
    },
    googleVisibility: {
      publicReviewPageUrl: clientOrigin ? `${clientOrigin}/review` : '/review',
      configuredGoogleReviewUrl: visCfg?.google_maps_review_url || '',
      effectiveGoogleMapsUrl: visCfg?.google_maps_review_url || defaultGoogleMapsSearchUrl,
      ownerWhatsappPhone: visCfg?.owner_whatsapp_phone || '',
      dailyBriefEnabled: (visCfg?.daily_brief_enabled ?? 1) === 1,
      totalReviews: Number(reviewsAgg?.total_reviews ?? 0),
      averageRating: Number(Number(reviewsAgg?.avg_rating ?? 0).toFixed(1)),
      google5StarRedirects: Number(reviewsAgg?.google_5star_redirects ?? 0),
      privateRecoveries: Number(reviewsAgg?.private_recoveries ?? 0),
      unresolvedRecoveries: Number(reviewsAgg?.unresolved_recoveries ?? 0),
    },
    adCampaigns: linkedAdsRes.results,
    flashBoosts: flashBoostsRes.results,
    recentReviews: recentReviewsRes.results,
    recentOwnerPulses: recentPulsesRes.results,
  };
}

// ============================================================================
// SUPERPOWER #4B: 1-Tap "Slow-Day Instant Cash Booster"
// ============================================================================
export async function launchSlowDayFlashBooster(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    offerHeadline: string;
    validHours: number;
    targetSegment: 'top_regulars' | 'all_opted_in' | 'vip_gold_diamond';
  },
  meta: RequestMeta
) {
  const tenantRow = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{ id: string; slug: string; business_name: string; custom_hostname: string | null }>();

  if (!tenantRow) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Business workspace was not found.');
  }

  let whereClause = `tenant_id = ? AND COALESCE(marketing_opt_out, 0) = 0`;
  if (input.targetSegment === 'vip_gold_diamond') {
    whereClause += ` AND vip_tier IN ('gold', 'diamond')`;
  } else if (input.targetSegment === 'top_regulars') {
    whereClause += ` AND (total_spend_kes > 0 OR visits_count >= 1)`;
  }

  const guestsRes = await env.DB.prepare(
    `SELECT id, full_name, phone_e164, vip_tier
     FROM guests
     WHERE ${whereClause}
     ORDER BY total_spend_kes DESC, visits_count DESC
     LIMIT 200`
  )
    .bind(principal.tenantId)
    .all<{ id: string; full_name: string; phone_e164: string; vip_tier: string }>();

  const boostId = `fbs_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const boostRef = makeRef('BOOST');
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + input.validHours * 3_600_000).toISOString();
  const clientOrigin = getTenantClientOrigin(tenantRow, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const trackedOfferUrl = `${clientOrigin}/?ad=${encodeURIComponent(boostRef)}`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO flash_boost_campaigns (
        id, tenant_id, boost_ref, offer_headline, valid_hours, target_segment,
        recipients_targeted, orders_attributed, revenue_attributed_kes, status,
        expires_at, created_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'active', ?, ?, ?)`
    ).bind(
      boostId,
      principal.tenantId,
      boostRef,
      input.offerHeadline.trim(),
      input.validHours,
      input.targetSegment,
      guestsRes.results.length,
      expiresAt,
      principal.staffId,
      nowIso
    ),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'growth.flash_booster_dispatched',
      aggregateId: boostId,
      payload: {
        boostId,
        boostRef,
        businessName: tenantRow.business_name,
        offerHeadline: input.offerHeadline.trim(),
        validHours: input.validHours,
        trackedOfferUrl,
        recipientsCount: guestsRes.results.length,
        recipientsPreview: guestsRes.results.slice(0, 50).map((g) => ({
          name: g.full_name,
          phone: g.phone_e164,
        })),
        sampleMessage: `VIP Treat at ${tenantRow.business_name} (Next ${input.validHours}h): ${input.offerHeadline.trim()}! Order or claim straight on your phone: ${trackedOfferUrl} (Reply STOP to opt out)`,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'growth.flash_booster_launched',
      resourceType: 'flash_boost_campaign',
      resourceId: boostId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        boostRef,
        offerHeadline: input.offerHeadline.trim(),
        recipientsTargeted: guestsRes.results.length,
        validHours: input.validHours,
      },
    }),
  ]);

  return {
    boostId,
    boostRef,
    offerHeadline: input.offerHeadline.trim(),
    validHours: input.validHours,
    recipientsTargeted: guestsRes.results.length,
    trackedOfferUrl,
    expiresAt,
  };
}

// ============================================================================
// SUPERPOWER #4A: Google Maps 5-Star Visibility & Private 1-3 Star Recovery
// ============================================================================
export async function updateTenantVisibilitySettings(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    ownerPhone?: string;
    googleReviewUrl?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM tenant_visibility_configs WHERE tenant_id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{
      owner_whatsapp_phone: string;
      google_maps_review_url: string;
      daily_brief_enabled: number;
    }>();

  let nextPhone = existing?.owner_whatsapp_phone ?? '';
  if (input.ownerPhone !== undefined) {
    nextPhone = input.ownerPhone.trim() ? normalizePhoneE164(input.ownerPhone.trim()) : '';
  }
  const nextGoogleUrl =
    input.googleReviewUrl !== undefined
      ? input.googleReviewUrl.trim()
      : (existing?.google_maps_review_url ?? '');
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tenant_visibility_configs (
        tenant_id, owner_whatsapp_phone, google_maps_review_url, daily_brief_enabled, updated_at
      ) VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        owner_whatsapp_phone = excluded.owner_whatsapp_phone,
        google_maps_review_url = excluded.google_maps_review_url,
        updated_at = excluded.updated_at`
    ).bind(principal.tenantId, nextPhone, nextGoogleUrl, nowIso),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'growth.visibility_settings_updated',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { ownerPhoneSet: Boolean(nextPhone), googleReviewUrlSet: Boolean(nextGoogleUrl) },
    }),
  ]);

  return {
    ownerWhatsappPhone: nextPhone,
    googleMapsReviewUrl: nextGoogleUrl,
  };
}

export async function submitPublicCustomerReview(
  env: AppEnv,
  tenant: PublicTenantRow,
  input: {
    orderRef: string;
    guestName: string;
    guestPhone: string;
    rating: number;
    comment: string;
  },
  meta: RequestMeta
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `pub_rev:${meta.ipHash}`, 15, 60);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many review submissions. Please wait a moment.');
  }

  const tenantId = asTenantId(tenant.id);
  const [visCfg, matchedOrder] = await Promise.all([
    env.DB.prepare(`SELECT google_maps_review_url FROM tenant_visibility_configs WHERE tenant_id = ? LIMIT 1`)
      .bind(tenantId)
      .first<{ google_maps_review_url: string }>(),
    input.orderRef.trim()
      ? env.DB.prepare(`SELECT id, order_ref FROM orders WHERE tenant_id = ? AND UPPER(order_ref) = UPPER(?) LIMIT 1`)
          .bind(tenantId, input.orderRef.trim())
          .first<{ id: string; order_ref: string }>()
      : Promise.resolve(null),
  ]);

  const isPositive = input.rating >= 4;
  const routedTo: 'google_maps_5star' | 'private_owner_recovery' = isPositive
    ? 'google_maps_5star'
    : 'private_owner_recovery';
  const recoveryVoucherCode = isPositive ? '' : makeRef('SAVE');
  const id = `rev_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  const defaultMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    `${tenant.business_name} ${tenant.location}`
  )}`;
  const googleMapsRedirectUrl = visCfg?.google_maps_review_url || defaultMapsUrl;

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO customer_feedback_reviews (
        id, tenant_id, order_id, order_ref, guest_name, guest_phone, rating,
        comment, routed_to, recovery_voucher_code, owner_resolved, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).bind(
      id,
      tenantId,
      matchedOrder?.id ?? null,
      matchedOrder?.order_ref ?? input.orderRef.trim().toUpperCase(),
      input.guestName.trim(),
      input.guestPhone.trim(),
      input.rating,
      input.comment.trim(),
      routedTo,
      recoveryVoucherCode,
      nowIso
    ),
  ];

  if (!isPositive) {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId,
        eventType: 'growth.private_review_alert',
        aggregateId: id,
        payload: {
          reviewId: id,
          rating: input.rating,
          guestName: input.guestName.trim(),
          guestPhone: input.guestPhone.trim(),
          comment: input.comment.trim(),
          recoveryVoucherCode,
        },
      })
    );
  }

  await env.DB.batch(stmts);

  return {
    reviewId: id,
    rating: input.rating,
    routedTo,
    googleMapsRedirectUrl: isPositive ? googleMapsRedirectUrl : null,
    recoveryVoucherCode: isPositive ? null : recoveryVoucherCode,
    thankYouMessage: isPositive
      ? `Thank you for the ${input.rating}-star rating! Tap below to post it on Google Maps and support ${tenant.business_name}.`
      : `Thank you for telling us directly. Your feedback has been sent privately to the Owner of ${tenant.business_name}, and here is your VIP recovery code on your next visit: ${recoveryVoucherCode}.`,
  };
}

export async function resolveOwnerPrivateReview(
  env: AppEnv,
  principal: AuthPrincipal,
  reviewId: string,
  resolved: boolean,
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id FROM customer_feedback_reviews WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(reviewId, principal.tenantId)
    .first<{ id: string }>();

  if (!existing) {
    throw new AppError(404, 'REVIEW_NOT_FOUND', 'Customer review was not found.');
  }

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE customer_feedback_reviews SET owner_resolved = ? WHERE id = ? AND tenant_id = ?`
    ).bind(resolved ? 1 : 0, reviewId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'growth.private_review_resolved',
      resourceType: 'customer_feedback_review',
      resourceId: reviewId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { resolved },
    }),
  ]);

  return { reviewId, resolved };
}

// ============================================================================
// SUPERPOWER #3: Daily 8:00 AM EAT Owner WhatsApp Money Brief & 1-Word Commands
// ============================================================================
export async function dispatchOwnerWhatsAppMoneyBrief(
  env: AppEnv,
  tenantId: TenantId,
  opts?: { manualPulse?: boolean }
) {
  const pulseDateKey = opts?.manualPulse
    ? `manual-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`
    : todayEatYmd();

  if (!opts?.manualPulse) {
    const alreadySent = await env.DB.prepare(
      `SELECT id FROM owner_money_pulse_logs WHERE tenant_id = ? AND pulse_date_key = ? LIMIT 1`
    )
      .bind(tenantId, pulseDateKey)
      .first<{ id: string }>();
    if (alreadySent) {
      return { skippedDuplicate: true, pulseDateKey };
    }
  }

  const [tenantRow, visCfg, scoreboard, lowStockAgg, overdueB2bAgg] = await Promise.all([
    env.DB.prepare(
      `SELECT id, slug, business_name, whatsapp_phone_number_id, whatsapp_token_enc
       FROM tenants WHERE id = ? LIMIT 1`
    )
      .bind(tenantId)
      .first<{
        id: string;
        slug: string;
        business_name: string;
        whatsapp_phone_number_id: string | null;
        whatsapp_token_enc: string | null;
      }>(),
    env.DB.prepare(`SELECT * FROM tenant_visibility_configs WHERE tenant_id = ? LIMIT 1`)
      .bind(tenantId)
      .first<{ owner_whatsapp_phone: string; daily_brief_enabled: number }>(),
    getExtraRevenueAndVisibilityScoreboard(env, tenantId),
    env.DB.prepare(
      `SELECT COUNT(*) AS low_cnt FROM stock_items
       WHERE tenant_id = ? AND active = 1
         AND ((par_level_qty > 0 AND current_qty <= par_level_qty) OR (par_level_qty = 0 AND current_qty <= pack_size))`
    )
      .bind(tenantId)
      .first<{ low_cnt: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_kes - paid_kes), 0) AS overdue_kes
       FROM b2b_invoices
       WHERE tenant_id = ? AND doc_type = 'credit_invoice'
         AND status IN ('sent', 'partial_paid') AND total_kes > paid_kes AND due_date < ?`
    )
      .bind(tenantId, todayEatYmd())
      .first<{ cnt: number; overdue_kes: number }>(),
  ]);

  if (!tenantRow) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Business workspace not found.');
  }

  const sb = scoreboard.scoreboard30d;
  const fm = (n: number) => formatMoneyMinor(n, scoreboard.money);
  const pace = scoreboard.dailyPace;
  const gv = scoreboard.googleVisibility;
  const lowCnt = Number(lowStockAgg?.low_cnt ?? 0);
  const overdueKes = Number(overdueB2bAgg?.overdue_kes ?? 0);

  const summaryText = [
    `*${tenantRow.business_name} — Daily Owner Money Brief*`,
    `• *24h Verified Cash In:* ${fm(pace.last24hSalesKes)} (7d daily avg: ${fm(pace.dailyAverage7dKes)})`,
    `• *30-Day Extra Sales Made by 7Star:* ${fm(sb.totalExtraRevenueAndSavingsKes)}${sb.returnMultiple > 0 ? ` (${sb.returnMultiple}x plan return)` : ''}`,
    `  - Ads → WhatsApp Sales: ${fm(sb.adsToMpesaSalesKes)}`,
    `  - 24/7 AI & Self-Serve Sales: ${fm(sb.aiAndSelfServeSalesKes)}`,
    `  - Repeat Loyalty & Boosters: ${fm(sb.repeatLoyaltySalesKes + sb.flashBoosterSalesKes)}`,
    `• *Stock & Invoices:* ${lowCnt} low-stock item(s) • Overdue Client Invoices: ${fm(overdueKes)}`,
    `• *Google Visibility:* ${gv.averageRating > 0 ? `${gv.averageRating}★` : 'Ready'} (${gv.google5StarRedirects} 5-Star Google redirects)`,
    `Quick Actions: Reply *RESTOCK* (draft supplier POs), *REMIND* (chase overdue invoices), or *BOOST* (send 3h VIP flash offer).`,
  ].join('\n');

  const ownerPhone = visCfg?.owner_whatsapp_phone || '';
  let deliveryMode: 'whatsapp_live' | 'outbox_queued' = 'outbox_queued';

  // Attempt direct Meta WhatsApp Cloud API dispatch if ownerPhone + credentials are live
  if (ownerPhone && tenantRow.whatsapp_phone_number_id) {
    let waToken = (env.META_WHATSAPP_TOKEN ?? '').trim();
    if (tenantRow.whatsapp_token_enc) {
      try {
        waToken = await unsealTenantSecret(env, tenantRow.whatsapp_token_enc, `wa_token:${tenantRow.id}`);
      } catch {
        // Fallback to global token or outbox
      }
    }
    if (waToken) {
      try {
        const ver = env.META_GRAPH_VERSION || 'v21.0';
        const res = await fetch(
          `https://graph.facebook.com/${ver}/${encodeURIComponent(tenantRow.whatsapp_phone_number_id)}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${waToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              to: ownerPhone.replace(/^\+/, ''),
              type: 'text',
              text: { body: summaryText },
            }),
            signal: AbortSignal.timeout(7_000),
          }
        );
        if (res.ok) {
          deliveryMode = 'whatsapp_live';
        }
      } catch {
        // Outbox fallback guarantees zero lost briefs
      }
    }
  }

  const id = `omp_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO owner_money_pulse_logs (
        id, tenant_id, pulse_date_key, owner_phone, delivery_mode,
        verified_cash_24h_kes, extra_revenue_30d_kes, summary_text, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      tenantId,
      pulseDateKey,
      ownerPhone,
      deliveryMode,
      pace.last24hSalesKes,
      sb.totalExtraRevenueAndSavingsKes,
      summaryText,
      nowIso
    ),
    buildOutboxStatement(env.DB, {
      tenantId,
      eventType: 'owner.daily_money_pulse',
      aggregateId: id,
      payload: {
        pulseId: id,
        pulseDateKey,
        ownerPhone,
        deliveryMode,
        verifiedCash24hKes: pace.last24hSalesKes,
        extraRevenue30dKes: sb.totalExtraRevenueAndSavingsKes,
        summaryText,
      },
    }),
  ]);

  return {
    pulseId: id,
    pulseDateKey,
    ownerPhone,
    deliveryMode,
    verifiedCash24hKes: pace.last24hSalesKes,
    extraRevenue30dKes: sb.totalExtraRevenueAndSavingsKes,
    summaryText,
  };
}

export async function runScheduledDailyOwnerMoneyPulses(env: AppEnv): Promise<{ dispatched: number }> {
  const eat = eatNow();
  // Fire automatically between 08:00 and 08:20 EAT every morning (idempotent per day via pulse_date_key)
  if (eat.getUTCHours() !== 8 || eat.getUTCMinutes() > 20) {
    return { dispatched: 0 };
  }

  const tenantsRes = await env.DB.prepare(
    `SELECT t.id
     FROM tenants t
     LEFT JOIN tenant_visibility_configs vc ON vc.tenant_id = t.id
     WHERE t.status = 'active' AND COALESCE(vc.daily_brief_enabled, 1) = 1
     LIMIT 50`
  ).all<{ id: string }>();

  let dispatched = 0;
  for (const t of tenantsRes.results) {
    const out = await dispatchOwnerWhatsAppMoneyBrief(env, asTenantId(t.id));
    if (!('skippedDuplicate' in out && out.skippedDuplicate)) {
      dispatched++;
    }
  }
  return { dispatched };
}

export async function executeOwnerQuickCommand(
  env: AppEnv,
  principal: AuthPrincipal,
  commandText: string,
  meta: RequestMeta
) {
  const clean = commandText.trim();
  const firstWord = (clean.split(/\s+/)[0] ?? '').toUpperCase();

  if (firstWord === 'BRIEF' || firstWord === 'PULSE' || firstWord === 'SUMMARY') {
    const brief = await dispatchOwnerWhatsAppMoneyBrief(env, principal.tenantId, { manualPulse: true });
    return {
      executedCommand: 'BRIEF',
      message: 'Sent fresh Owner Money Brief.',
      result: brief,
    };
  }

  if (firstWord === 'REMIND' || firstWord === 'CHASE') {
    const out = await sendOverdueB2bReminders(env, principal, meta);
    return {
      executedCommand: 'REMIND',
      message: `Queued ${out.remindersQueued} overdue client invoice reminder(s) totaling KES ${out.totalOverdueChasedKes.toLocaleString('en-KE')}.`,
      result: out,
    };
  }

  if (firstWord === 'BOOST' || firstWord === 'FLASH') {
    const customOffer = clean.slice(firstWord.length).trim();
    const offerHeadline = customOffer || 'VIP 3-Hour Flash Perk — Order Now & Claim Priority Bonus';
    const out = await launchSlowDayFlashBooster(
      env,
      principal,
      {
        offerHeadline,
        validHours: 3,
        targetSegment: 'top_regulars',
      },
      meta
    );
    return {
      executedCommand: 'BOOST',
      message: `Launched 3-hour VIP Flash Booster (${out.boostRef}) to ${out.recipientsTargeted} past buyer(s)!`,
      result: out,
    };
  }

  if (firstWord === 'RESTOCK') {
    // Draft restock PO for low-stock items directly without circular import
    const lowStockRes = await env.DB.prepare(
      `SELECT id, pack_size, pack_cost_kes, par_level_qty, current_qty
       FROM stock_items
       WHERE tenant_id = ? AND active = 1
         AND ((par_level_qty > 0 AND current_qty <= par_level_qty) OR (par_level_qty = 0 AND current_qty <= pack_size))`
    )
      .bind(principal.tenantId)
      .all<{ id: string; pack_size: number; pack_cost_kes: number; par_level_qty: number; current_qty: number }>();

    if (lowStockRes.results.length === 0) {
      return { executedCommand: 'RESTOCK', message: 'All stock items are currently above par level.', result: { draftedLines: 0 } };
    }

    const supOut = await upsertSupplier(
      env,
      principal,
      {
        name: 'Primary Restock Supplier',
        kraPin: '',
        contactName: '',
        phone: '',
        email: '',
        paymentTermsDays: 14,
      },
      meta
    );
    const supplierId = String((supOut.supplier as { id?: string })?.id ?? '');
    const po = await createPurchaseOrder(
      env,
      principal,
      {
        supplierId,
        notes: 'Auto-drafted via Owner Quick Command RESTOCK',
        lines: lowStockRes.results.map((s) => {
          const targetRaw = Math.max(s.par_level_qty * 2, s.pack_size * 4);
          const packs = Math.max(2, Math.ceil((targetRaw - Math.max(0, s.current_qty)) / Math.max(1, s.pack_size)));
          return {
            stockItemId: s.id,
            orderedPacks: packs,
            agreedPackCostKes: s.pack_cost_kes,
          };
        }),
      },
      meta
    );
    return {
      executedCommand: 'RESTOCK',
      message: `Drafted supplier restock Purchase Order for ${lowStockRes.results.length} low-stock item(s).`,
      result: po,
    };
  }

  throw new AppError(
    400,
    'UNKNOWN_QUICK_COMMAND',
    'Supported 1-word commands: BRIEF, RESTOCK, REMIND, or BOOST [optional offer].'
  );
}
