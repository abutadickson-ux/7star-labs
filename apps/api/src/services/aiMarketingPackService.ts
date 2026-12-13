import type { AuthPrincipal, TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { formatMoneyMinor, moneyConfigFromTenant } from '../lib/countryProfiles.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getTenantClientOrigin } from './domainService.ts';
import { slugifySeo } from './seoEngineService.ts';

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
}

function makeCampaignRef(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const code = ((bytes[0]! % 900_000) + 100_000).toString(10);
  return `MKT-${code}`;
}

function safeParseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function generateAiMarketingPack(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    channel: 'meta_ig_fb' | 'tiktok_ads' | 'google_search_maps' | 'whatsapp_broadcast';
    objective: 'store_sales' | 'bookings_leads' | 'slow_day_offer' | 'new_product_launch';
    offerSummary: string;
    targetAudience: string;
    menuItemId?: string;
    budgetMinor: number;
    tone: 'direct_response' | 'warm_local' | 'premium_minimal';
  },
  meta: RequestMeta
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, location, custom_hostname, currency, money_exponent, locale
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{
      id: string;
      slug: string;
      business_name: string;
      location: string;
      custom_hostname: string | null;
      currency: string;
      money_exponent: number;
      locale: string;
    }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Business not found.');
  }

  let featuredItem: { id: string; sku: string; name: string; price_kes: number; seo_slug: string } | null = null;
  if (input.menuItemId && input.menuItemId.trim()) {
    featuredItem = await env.DB.prepare(
      `SELECT id, sku, name, price_kes, COALESCE(seo_slug, '') AS seo_slug
       FROM menu_items WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(input.menuItemId.trim(), principal.tenantId)
      .first<{ id: string; sku: string; name: string; price_kes: number; seo_slug: string }>();
    if (!featuredItem) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Featured product was not found in this business.');
    }
  }

  const money = moneyConfigFromTenant(tenant);
  const campaignRef = makeCampaignRef();
  const origin = getTenantClientOrigin(tenant).replace(/\/+$/, '');
  const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');

  let pathSuffix = '/';
  if (featuredItem) {
    const itemSlug = featuredItem.seo_slug.trim() || slugifySeo(`${featuredItem.name}-${featuredItem.sku}`);
    pathSuffix = `/p/${encodeURIComponent(itemSlug)}`;
  }
  const trackedUrl = `${origin}${pathSuffix}?ad=${encodeURIComponent(campaignRef)}&utm_source=${encodeURIComponent(input.channel)}&utm_campaign=${encodeURIComponent(campaignRef)}`;
  const instantTrackedUrl = `${apiOrigin}/t/${encodeURIComponent(tenant.slug)}${pathSuffix === '/' ? '' : pathSuffix}?ad=${encodeURIComponent(campaignRef)}`;

  const priceTag = featuredItem ? formatMoneyMinor(featuredItem.price_kes, money) : '';
  const itemPhrase = featuredItem ? `${featuredItem.name} (${priceTag})` : input.offerSummary;
  const locPhrase = tenant.location ? ` in ${tenant.location}` : '';

  const headlines =
    input.tone === 'premium_minimal'
      ? [
          `${tenant.business_name}: ${itemPhrase}`,
          `Discover ${input.offerSummary} — ${tenant.business_name}`,
          `Order Direct${locPhrase} | Instant Checkout`,
        ]
      : input.tone === 'warm_local'
        ? [
            `Fresh Today at ${tenant.business_name}${locPhrase}`,
            `${input.offerSummary} — Ready for Pickup or Delivery`,
            `Skip the Queue: Order ${featuredItem ? featuredItem.name : 'Online'} Now`,
          ]
        : [
            `${input.offerSummary} — Order Online Today`,
            `${itemPhrase} | Instant Checkout at ${tenant.business_name}`,
            `Ready Now${locPhrase}: Tap to Order & Pay in 30 Seconds`,
          ];

  const primaryCopies = [
    `${input.offerSummary} at ${tenant.business_name}${locPhrase}. ${featuredItem ? `Featured: ${itemPhrase}. ` : ''}Browse live availability, pay securely on your phone, and choose pickup or fast delivery. Tap our tracked link to order: ${trackedUrl}`,
    `Looking for ${featuredItem ? featuredItem.name : input.offerSummary} for ${input.targetAudience}? Order directly from ${tenant.business_name} with transparent prices and instant confirmation: ${trackedUrl}`,
    `No DMs or waiting for price replies. See live stock and order ${input.offerSummary} straight from ${tenant.business_name} right now: ${trackedUrl}`,
  ];

  const videoScript9x16 = [
    `[0-3s HOOK — Close-up on ${featuredItem ? featuredItem.name : input.offerSummary}]`,
    `Text on screen: "${headlines[0]}"`,
    `Voiceover: "Still asking for prices in DMs? Here is ${itemPhrase} ready right now at ${tenant.business_name}${locPhrase}."`,
    ``,
    `[3-12s PROOF — Slow 360-degree turn or real customer handover]`,
    `Show every angle clearly in natural light, plus price overlay${priceTag ? ` (${priceTag})` : ''}.`,
    `Voiceover: "Check every angle, pick pickup or delivery, and pay directly on your phone in under 30 seconds."`,
    ``,
    `[12-20s CTA — Screen recording of checkout link]`,
    `Text on screen: "Tap link in bio / button below"`,
    `Voiceover: "Tap the link now — every order is confirmed instantly with ${tenant.business_name}."`,
  ].join('\n');

  const visualBrief = [
    `Format: 9:16 vertical (1080x1920) for Reels/TikTok + 1:1 square (1080x1080) feed card.`,
    `Subject: ${featuredItem ? `${featuredItem.name} (${featuredItem.sku})` : input.offerSummary}.`,
    `Lighting & Framing: Clean daylight or warm tabletop key light, uncluttered background, keep top 15% and bottom 20% clear of platform UI overlays.`,
    `Destination URL (paste verbatim to track paid sales): ${trackedUrl}`,
  ].join('\n');

  const id = genId('mkp');
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO ai_marketing_packs (
        id, tenant_id, campaign_ref, channel, objective, menu_item_id,
        offer_summary, target_audience, tracked_url, instant_tracked_url,
        headlines_json, primary_copies_json, video_script_9x16, visual_brief,
        budget_minor, status, direct_ad_buying_status, created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'manual_launch_with_tracked_link', ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      campaignRef,
      input.channel,
      input.objective,
      featuredItem?.id ?? null,
      input.offerSummary,
      input.targetAudience,
      trackedUrl,
      instantTrackedUrl,
      JSON.stringify(headlines),
      JSON.stringify(primaryCopies),
      videoScript9x16,
      visualBrief,
      input.budgetMinor,
      principal.staffId,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'marketing.pack_generated',
      resourceType: 'ai_marketing_pack',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { campaignRef, channel: input.channel, objective: input.objective },
    }),
  ]);

  return {
    id,
    campaignRef,
    status: 'draft',
    channel: input.channel,
    objective: input.objective,
    trackedUrl,
    instantTrackedUrl,
    headlines,
    primaryCopies,
    videoScript9x16,
    visualBrief,
    budgetMinor: input.budgetMinor,
    requiresOwnerApproval: true,
    directAdBuyingAvailable: false,
    launchInstructions:
      'Review and approve this pack, then paste the approved copy and tracked URL into Meta Ads Manager, TikTok Ads, Google Ads, or WhatsApp. Direct API ad buying is deferred pending ad-platform app review; all paid orders via the tracked URL are automatically credited to this campaign.',
  };
}

export async function decideAiMarketingPack(
  env: AppEnv,
  principal: AuthPrincipal,
  packId: string,
  input: {
    decision: 'approve' | 'pause' | 'archive';
    headlines?: string[];
    primaryCopies?: string[];
    videoScript9x16?: string;
    visualBrief?: string;
    budgetMinor?: number;
  },
  meta: RequestMeta
) {
  const pack = await env.DB.prepare(
    `SELECT * FROM ai_marketing_packs WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(packId, principal.tenantId)
    .first<{
      id: string;
      campaign_ref: string;
      channel: string;
      objective: string;
      offer_summary: string;
      tracked_url: string;
      headlines_json: string;
      primary_copies_json: string;
      video_script_9x16: string;
      visual_brief: string;
      budget_minor: number;
      status: string;
    }>();

  if (!pack) {
    throw new AppError(404, 'MARKETING_PACK_NOT_FOUND', 'Marketing pack was not found.');
  }

  const nextStatus =
    input.decision === 'approve' ? 'approved' : input.decision === 'pause' ? 'paused' : 'archived';
  const nextHeadlines = input.headlines ? JSON.stringify(input.headlines) : pack.headlines_json;
  const nextCopies = input.primaryCopies ? JSON.stringify(input.primaryCopies) : pack.primary_copies_json;
  const nextScript = input.videoScript9x16 ?? pack.video_script_9x16;
  const nextBrief = input.visualBrief ?? pack.visual_brief;
  const nextBudget = input.budgetMinor ?? pack.budget_minor;
  const nowIso = new Date().toISOString();

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE ai_marketing_packs
       SET status = ?, headlines_json = ?, primary_copies_json = ?, video_script_9x16 = ?,
           visual_brief = ?, budget_minor = ?,
           approved_by_staff_id = CASE WHEN ? = 'approved' THEN ? ELSE approved_by_staff_id END,
           approved_at = CASE WHEN ? = 'approved' THEN COALESCE(approved_at, ?) ELSE approved_at END,
           updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      nextStatus,
      nextHeadlines,
      nextCopies,
      nextScript,
      nextBrief,
      nextBudget,
      nextStatus,
      principal.staffId,
      nextStatus,
      nowIso,
      nowIso,
      packId,
      principal.tenantId
    ),
  ];

  // When approved, also register/sync in agency_ad_campaigns so existing closed-loop attribution tracks it seamlessly
  if (nextStatus === 'approved') {
    const existingCamp = await env.DB.prepare(
      `SELECT id FROM agency_ad_campaigns WHERE tenant_id = ? AND UPPER(campaign_ref) = UPPER(?) LIMIT 1`
    )
      .bind(principal.tenantId, pack.campaign_ref)
      .first<{ id: string }>();

    const tenantRow = await env.DB.prepare(`SELECT business_name FROM tenants WHERE id = ? LIMIT 1`)
      .bind(principal.tenantId)
      .first<{ business_name: string }>();

    const mappedPlatform =
      pack.channel === 'whatsapp_broadcast' ? 'whatsapp_click_to_chat' : pack.channel;
    const mappedObjective =
      pack.objective === 'bookings_leads' ? 'bookings_leads' : 'whatsapp_sales';

    if (existingCamp) {
      stmts.push(
        env.DB.prepare(
          `UPDATE agency_ad_campaigns
           SET status = 'active', ad_budget_kes = ?, hook_script = ?, destination_url = ?, updated_at = ?
           WHERE id = ?`
        ).bind(nextBudget, nextScript, pack.tracked_url, nowIso, existingCamp.id)
      );
    } else {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO agency_ad_campaigns (
            id, tenant_id, client_name, campaign_ref, ad_platform, objective, offer_headline,
            ad_budget_kes, management_retainer_kes, destination_url, hook_script, status, created_by_staff_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'active', ?, ?, ?)`
        ).bind(
          genId('adc'),
          principal.tenantId,
          tenantRow?.business_name ?? 'Business',
          pack.campaign_ref,
          mappedPlatform,
          mappedObjective,
          pack.offer_summary.slice(0, 180),
          nextBudget,
          pack.tracked_url,
          nextScript,
          principal.staffId,
          nowIso,
          nowIso
        )
      );
    }
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `marketing.pack_${nextStatus}`,
      resourceType: 'ai_marketing_pack',
      resourceId: packId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { campaignRef: pack.campaign_ref, budgetMinor: nextBudget },
    })
  );

  await env.DB.batch(stmts);
  return {
    id: packId,
    campaignRef: pack.campaign_ref,
    status: nextStatus,
    trackedUrl: pack.tracked_url,
    budgetMinor: nextBudget,
    updatedAt: nowIso,
  };
}

export async function listAiMarketingPacks(env: AppEnv, tenantId: TenantId) {
  const [packsRes, orderStatsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM ai_marketing_packs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`
    )
      .bind(tenantId)
      .all<{
        id: string;
        campaign_ref: string;
        channel: string;
        objective: string;
        menu_item_id: string | null;
        offer_summary: string;
        target_audience: string;
        tracked_url: string;
        instant_tracked_url: string;
        headlines_json: string;
        primary_copies_json: string;
        video_script_9x16: string;
        visual_brief: string;
        budget_minor: number;
        status: string;
        direct_ad_buying_status: string;
        created_at: string;
        approved_at: string | null;
      }>(),
    env.DB.prepare(
      `SELECT UPPER(COALESCE(ad_campaign_ref, '')) AS ref,
              COUNT(*) AS paid_orders,
              COALESCE(SUM(paid_kes), 0) AS attributed_revenue_minor
       FROM orders
       WHERE tenant_id = ?
         AND COALESCE(ad_campaign_ref, '') != ''
         AND status IN ('paid', 'preparing', 'dispatched')
       GROUP BY UPPER(COALESCE(ad_campaign_ref, ''))`
    )
      .bind(tenantId)
      .all<{ ref: string; paid_orders: number; attributed_revenue_minor: number }>(),
  ]);

  const statsByRef = new Map<string, { paidOrders: number; attributedRevenueMinor: number }>();
  for (const row of orderStatsRes.results) {
    statsByRef.set(row.ref, {
      paidOrders: Number(row.paid_orders ?? 0),
      attributedRevenueMinor: Number(row.attributed_revenue_minor ?? 0),
    });
  }

  return packsRes.results.map((p) => {
    const stat = statsByRef.get(p.campaign_ref.toUpperCase()) ?? { paidOrders: 0, attributedRevenueMinor: 0 };
    return {
      id: p.id,
      campaignRef: p.campaign_ref,
      channel: p.channel,
      objective: p.objective,
      menuItemId: p.menu_item_id,
      offerSummary: p.offer_summary,
      targetAudience: p.target_audience,
      trackedUrl: p.tracked_url,
      instantTrackedUrl: p.instant_tracked_url,
      headlines: safeParseStringArray(p.headlines_json),
      primaryCopies: safeParseStringArray(p.primary_copies_json),
      videoScript9x16: p.video_script_9x16,
      visualBrief: p.visual_brief,
      budgetMinor: p.budget_minor,
      status: p.status,
      directAdBuyingStatus: p.direct_ad_buying_status,
      paidOrdersAttributed: stat.paidOrders,
      attributedRevenueMinor: stat.attributedRevenueMinor,
      returnMultiple: p.budget_minor > 0 ? Number((stat.attributedRevenueMinor / p.budget_minor).toFixed(2)) : null,
      createdAt: p.created_at,
      approvedAt: p.approved_at,
    };
  });
}

export async function getWeeklyMarketingSummary(env: AppEnv, tenantId: TenantId) {
  const since7dIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [packs, last7dOrders] = await Promise.all([
    listAiMarketingPacks(env, tenantId),
    env.DB.prepare(
      `SELECT UPPER(COALESCE(ad_campaign_ref, '')) AS ref,
              COUNT(*) AS paid_orders,
              COALESCE(SUM(paid_kes), 0) AS revenue_minor
       FROM orders
       WHERE tenant_id = ?
         AND COALESCE(ad_campaign_ref, '') != ''
         AND status IN ('paid', 'preparing', 'dispatched')
         AND created_at >= ?
       GROUP BY UPPER(COALESCE(ad_campaign_ref, ''))`
    )
      .bind(tenantId, since7dIso)
      .all<{ ref: string; paid_orders: number; revenue_minor: number }>(),
  ]);

  const packRefs = new Set(packs.map((p) => p.campaignRef.toUpperCase()));
  let last7dOrdersCount = 0;
  let last7dRevenueMinor = 0;
  for (const row of last7dOrders.results) {
    if (packRefs.has(row.ref)) {
      last7dOrdersCount += Number(row.paid_orders ?? 0);
      last7dRevenueMinor += Number(row.revenue_minor ?? 0);
    }
  }

  let totalBudgetMinor = 0;
  let allTimeOrdersCount = 0;
  let allTimeRevenueMinor = 0;
  let approvedPacksCount = 0;
  let topPack: (typeof packs)[number] | null = null;

  for (const p of packs) {
    if (p.status === 'approved') {
      approvedPacksCount += 1;
      totalBudgetMinor += p.budgetMinor;
    }
    allTimeOrdersCount += p.paidOrdersAttributed;
    allTimeRevenueMinor += p.attributedRevenueMinor;
    if (!topPack || p.attributedRevenueMinor > topPack.attributedRevenueMinor) {
      topPack = p;
    }
  }

  return {
    windowDays: 7,
    totalPacks: packs.length,
    approvedPacksCount,
    selfReportedBudgetMinor: totalBudgetMinor,
    last7Days: {
      paidOrdersAttributed: last7dOrdersCount,
      attributedRevenueMinor: last7dRevenueMinor,
    },
    allTime: {
      paidOrdersAttributed: allTimeOrdersCount,
      attributedRevenueMinor: allTimeRevenueMinor,
      verifiedReturnMultiple:
        totalBudgetMinor > 0 ? Number((allTimeRevenueMinor / totalBudgetMinor).toFixed(2)) : null,
    },
    topCampaign: topPack
      ? {
          id: topPack.id,
          campaignRef: topPack.campaignRef,
          offerSummary: topPack.offerSummary,
          paidOrdersAttributed: topPack.paidOrdersAttributed,
          attributedRevenueMinor: topPack.attributedRevenueMinor,
        }
      : null,
    directAdBuyingAvailable: false,
    transparencyNote:
      'Attributed revenue reflects verified paid orders carrying your tracked campaign link (?ad=...). Direct Meta/TikTok/Google Ads API buying is deferred pending platform app review.',
  };
}
