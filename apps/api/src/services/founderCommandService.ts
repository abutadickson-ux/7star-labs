import {
  asTenantId,
  normalizePhoneE164,
  type AdCampaignStatus,
  type AdObjective,
  type AdPlatform,
  type AuthPrincipal,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { getAgencyCrmDashboard } from './agencyFunnelService.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { runDueBroadcastAutomations } from './broadcastService.ts';
import { getSanitizedWatchdogStatus } from './healthWatchdogService.ts';

export interface AgencyAdCampaignRow {
  id: string;
  campaign_ref: string;
  tenant_id: string | null;
  client_name: string;
  ad_platform: AdPlatform;
  objective: AdObjective;
  offer_headline: string;
  ad_budget_kes: number;
  management_retainer_kes: number;
  destination_url: string;
  hook_script: string;
  leads_generated: number;
  revenue_attributed_kes: number;
  status: AdCampaignStatus;
  notes: string;
  created_by_staff_id: string | null;
  created_at: string;
  updated_at: string;
}

function makeAdsRef(): string {
  const num = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000) + 100000;
  return `ADS-${num}`;
}

export function generateKenyanAdHookScript(params: {
  clientName: string;
  adPlatform: AdPlatform;
  objective: AdObjective;
  offerHeadline: string;
  destinationUrl: string;
}): string {
  const channelLabel =
    params.adPlatform === 'tiktok_ads'
      ? 'TikTok 9:16 Vertical Ad'
      : params.adPlatform === 'google_search_maps'
        ? 'Google Search & Maps Ad'
        : 'Instagram / Facebook Click-to-WhatsApp Ad';

  return [
    `[${channelLabel} — ${params.clientName}]`,
    `1. HOOK (0-3s): "Still waiting in line or calling unanswered numbers? Here is how ${params.clientName} gets you sorted in 30 seconds."`,
    `2. PROOF (3-12s): Fast close-up of ${params.clientName} in action + instant WhatsApp reply popping up on screen.`,
    `3. OFFER (12-22s): "${params.offerHeadline}" — clear price in KES on bold caption safe-zone.`,
    `4. CTA (22-30s): "Tap 'Send WhatsApp Message' below (${params.destinationUrl || 'WhatsApp link'}) to book or order instantly via M-Pesa."`,
  ].join('\n');
}

export async function listAgencyAdCampaigns(env: AppEnv) {
  const res = await env.DB.prepare(
    `SELECT * FROM agency_ad_campaigns ORDER BY created_at DESC LIMIT 150`
  ).all<AgencyAdCampaignRow>();

  let activeCampaigns = 0;
  let activeMonthlyAdBudgetKes = 0;
  let activeAdsRetainerMrrKes = 0;
  let totalLeadsGenerated = 0;
  let totalRevenueAttributedKes = 0;

  for (const c of res.results) {
    totalLeadsGenerated += Number(c.leads_generated ?? 0);
    totalRevenueAttributedKes += Number(c.revenue_attributed_kes ?? 0);
    if (c.status === 'active') {
      activeCampaigns++;
      activeMonthlyAdBudgetKes += Number(c.ad_budget_kes ?? 0);
      activeAdsRetainerMrrKes += Number(c.management_retainer_kes ?? 0);
    }
  }

  return {
    summary: {
      totalCampaigns: res.results.length,
      activeCampaigns,
      activeMonthlyAdBudgetKes,
      activeAdsRetainerMrrKes,
      totalLeadsGenerated,
      totalRevenueAttributedKes,
    },
    campaigns: res.results,
  };
}

export async function createAgencyAdCampaign(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    tenantId: string;
    clientName: string;
    adPlatform: AdPlatform;
    objective: AdObjective;
    offerHeadline: string;
    adBudgetKes: number;
    managementRetainerKes: number;
    whatsappPhone: string;
    destinationUrl: string;
    hookScript: string;
    status: AdCampaignStatus;
    notes: string;
  },
  meta: RequestMeta
) {
  let cleanTenantId: string | null = input.tenantId.trim() || null;
  let resolvedHost = '';
  if (cleanTenantId) {
    const t = await env.DB.prepare(
      `SELECT id, slug, custom_hostname FROM tenants WHERE id = ? OR slug = ? LIMIT 1`
    )
      .bind(cleanTenantId, cleanTenantId)
      .first<{ id: string; slug: string; custom_hostname: string | null }>();
    if (!t) {
      throw new AppError(404, 'TENANT_NOT_FOUND', 'Linked client business workspace was not found.');
    }
    cleanTenantId = t.id;
    resolvedHost = t.custom_hostname || `${t.slug.replace(/_/g, '-')}.7starlabs.com`;
  }

  let destinationUrl = input.destinationUrl.trim();
  if (!destinationUrl && input.whatsappPhone.trim()) {
    try {
      const e164 = normalizePhoneE164(input.whatsappPhone.trim()).replace(/^\+/, '');
      const text = encodeURIComponent(`Hi ${input.clientName.trim()}, I saw your offer: ${input.offerHeadline.trim()}`);
      destinationUrl = `https://wa.me/${e164}?text=${text}`;
    } catch {
      // Fallback below
    }
  }
  if (!destinationUrl && resolvedHost) {
    destinationUrl = `https://${resolvedHost}`;
  }

  const hookScript =
    input.hookScript.trim() ||
    generateKenyanAdHookScript({
      clientName: input.clientName.trim(),
      adPlatform: input.adPlatform,
      objective: input.objective,
      offerHeadline: input.offerHeadline.trim(),
      destinationUrl,
    });

  const id = `adc_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const campaignRef = makeAdsRef();
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO agency_ad_campaigns (
        id, campaign_ref, tenant_id, client_name, ad_platform, objective, offer_headline,
        ad_budget_kes, management_retainer_kes, destination_url, hook_script,
        leads_generated, revenue_attributed_kes, status, notes, created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      campaignRef,
      cleanTenantId,
      input.clientName.trim(),
      input.adPlatform,
      input.objective,
      input.offerHeadline.trim(),
      input.adBudgetKes,
      input.managementRetainerKes,
      destinationUrl,
      hookScript,
      input.status,
      input.notes.trim(),
      principal.staffId,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'agency.ad_campaign_created',
      resourceType: 'agency_ad_campaign',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        campaignRef,
        clientName: input.clientName.trim(),
        adPlatform: input.adPlatform,
        adBudgetKes: input.adBudgetKes,
        managementRetainerKes: input.managementRetainerKes,
      },
    }),
  ]);

  const created = await env.DB.prepare(`SELECT * FROM agency_ad_campaigns WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<AgencyAdCampaignRow>();

  return { campaign: created };
}

export async function updateAgencyAdCampaign(
  env: AppEnv,
  principal: AuthPrincipal,
  campaignId: string,
  input: {
    status?: AdCampaignStatus;
    adBudgetKes?: number;
    managementRetainerKes?: number;
    leadsGenerated?: number;
    revenueAttributedKes?: number;
    offerHeadline?: string;
    destinationUrl?: string;
    hookScript?: string;
    notes?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM agency_ad_campaigns WHERE id = ? OR campaign_ref = ? LIMIT 1`
  )
    .bind(campaignId, campaignId.toUpperCase())
    .first<AgencyAdCampaignRow>();

  if (!existing) {
    throw new AppError(404, 'AD_CAMPAIGN_NOT_FOUND', 'Client ad campaign was not found.');
  }

  const nextStatus = input.status ?? existing.status;
  const nextBudget = input.adBudgetKes ?? existing.ad_budget_kes;
  const nextRetainer = input.managementRetainerKes ?? existing.management_retainer_kes;
  const nextLeads = input.leadsGenerated ?? existing.leads_generated;
  const nextRev = input.revenueAttributedKes ?? existing.revenue_attributed_kes;
  const nextOffer = input.offerHeadline !== undefined ? input.offerHeadline.trim() : existing.offer_headline;
  const nextDest = input.destinationUrl !== undefined ? input.destinationUrl.trim() : existing.destination_url;
  const nextScript = input.hookScript !== undefined ? input.hookScript.trim() : existing.hook_script;
  const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE agency_ad_campaigns
       SET status = ?, ad_budget_kes = ?, management_retainer_kes = ?, leads_generated = ?,
           revenue_attributed_kes = ?, offer_headline = ?, destination_url = ?, hook_script = ?,
           notes = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      nextStatus,
      nextBudget,
      nextRetainer,
      nextLeads,
      nextRev,
      nextOffer,
      nextDest,
      nextScript,
      nextNotes,
      nowIso,
      existing.id
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'agency.ad_campaign_updated',
      resourceType: 'agency_ad_campaign',
      resourceId: existing.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        campaignRef: existing.campaign_ref,
        status: nextStatus,
        leadsGenerated: nextLeads,
        revenueAttributedKes: nextRev,
      },
    }),
  ]);

  const updated = await env.DB.prepare(`SELECT * FROM agency_ad_campaigns WHERE id = ? LIMIT 1`)
    .bind(existing.id)
    .first<AgencyAdCampaignRow>();

  return { campaign: updated };
}

export async function triggerFounderTenantAutomations(env: AppEnv, targetTenantIdOrSlug: string) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name FROM tenants WHERE id = ? OR slug = ? LIMIT 1`
  )
    .bind(targetTenantIdOrSlug, targetTenantIdOrSlug)
    .first<{ id: string; slug: string; business_name: string }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Client business workspace was not found.');
  }

  const out = await runDueBroadcastAutomations(env, {
    tenantId: asTenantId(tenant.id),
    forceRun: true,
  });

  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    businessName: tenant.business_name,
    automationRun: out,
  };
}

export async function getUnifiedFounderCommandSummary(env: AppEnv) {
  const baseDomain = env.PLATFORM_BASE_DOMAIN || '7starlabs.com';
  const [crm, ads, tenantsRes, salesByTenantRes, autoByTenantRes, watchdog] = await Promise.all([
    getAgencyCrmDashboard(env),
    listAgencyAdCampaigns(env),
    env.DB.prepare(
      `SELECT
         id, slug, business_name, location, custom_hostname, status,
         COALESCE(plan_tier, 'growth') AS plan_tier,
         COALESCE(industry_mode, 'hospitality') AS industry_mode,
         COALESCE(branch_label, 'Main Branch') AS branch_label,
         whatsapp_phone_number_id, mpesa_shortcode, created_at
       FROM tenants
       ORDER BY created_at DESC`
    ).all<{
      id: string;
      slug: string;
      business_name: string;
      location: string;
      custom_hostname: string | null;
      status: string;
      plan_tier: string;
      industry_mode: string;
      branch_label: string;
      whatsapp_phone_number_id: string | null;
      mpesa_shortcode: string | null;
      created_at: string;
    }>(),
    env.DB.prepare(
      `SELECT
         tenant_id,
         COUNT(*) AS entries_count,
         COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS collected_kes
       FROM payment_ledger
       GROUP BY tenant_id`
    ).all<{ tenant_id: string; entries_count: number; collected_kes: number }>(),
    env.DB.prepare(
      `SELECT tenant_id, COUNT(*) AS active_rules
       FROM whatsapp_automation_rules
       WHERE enabled = 1
       GROUP BY tenant_id`
    ).all<{ tenant_id: string; active_rules: number }>(),
    getSanitizedWatchdogStatus(env),
  ]);

  const salesMap = new Map(salesByTenantRes.results.map((r) => [r.tenant_id, r]));
  const autoMap = new Map(autoByTenantRes.results.map((r) => [r.tenant_id, Number(r.active_rules)]));

  let saasMrrKes = 0;
  let activeBusinessesCount = 0;

  const clientBusinesses = tenantsRes.results.map((t) => {
    const host = t.custom_hostname || `${t.slug.replace(/_/g, '-')}.${baseDomain}`;
    const tier = (t.plan_tier || 'growth').toLowerCase();
    const tierMrr = tier === 'enterprise' ? 65_000 : tier === 'starter' ? 15_000 : 30_000;
    if (t.status === 'active') {
      activeBusinessesCount++;
      saasMrrKes += tierMrr;
    }
    const sales = salesMap.get(t.id);
    return {
      id: t.id,
      slug: t.slug,
      businessName: t.business_name,
      location: t.location,
      hostname: host,
      posUrl: `https://${host}/pos`,
      storefrontUrl: `https://${host}/`,
      status: t.status,
      planTier: tier,
      monthlyPlanKes: tierMrr,
      industryMode: t.industry_mode,
      branchLabel: t.branch_label,
      whatsappConnected: Boolean(t.whatsapp_phone_number_id && t.whatsapp_phone_number_id.trim()),
      mpesaConnected: Boolean(t.mpesa_shortcode && t.mpesa_shortcode.trim()),
      activeAutomationsCount: autoMap.get(t.id) ?? 0,
      processedPaymentsCount: Number(sales?.entries_count ?? 0),
      processedSalesKes: Number(sales?.collected_kes ?? 0),
      createdAt: t.created_at,
    };
  });

  const combinedMrrKes =
    Math.max(saasMrrKes, Number(crm.kpis.monthlyRetainerKes ?? 0)) + ads.summary.activeAdsRetainerMrrKes;

  return {
    generatedAt: new Date().toISOString(),
    currency: 'KES',
    companyKpis: {
      combinedMonthlyRecurringKes: combinedMrrKes,
      systemSubscriptionsMrrKes: saasMrrKes,
      adsRetainersMrrKes: ads.summary.activeAdsRetainerMrrKes,
      managedClientAdSpendKes: ads.summary.activeMonthlyAdBudgetKes,
      collectedAgencyCashKes: Number(crm.kpis.collectedKes ?? 0),
      activeClientBusinesses: activeBusinessesCount,
      totalClientBusinesses: clientBusinesses.length,
      activeAdCampaigns: ads.summary.activeCampaigns,
      openSalesLeads: Number(crm.kpis.totalLeads ?? 0),
      paidOnboardingPilots: Number(crm.kpis.paidPilots ?? 0),
    },
    adsDesk: ads,
    crmPipeline: {
      kpis: crm.kpis,
      pilots: crm.pilots,
      leads: crm.leads,
    },
    clientBusinesses,
    quickLinks: {
      flagshipSiteUrl: `https://${baseDomain}/`,
      founderCommandUrl: `https://${baseDomain}/command/`,
      kadiLoyaltyStudioUrl: `https://kadi.${baseDomain}/dashboard`,
    },
    systemHealth: watchdog,
  };
}
