import {
  asTenantId,
  isWhatsAppBsuid,
  type AuthPrincipal,
  type BroadcastSegmentType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { resolveTenantWhatsAppToken } from './tenantTokenService.ts';

const DIRECT_META_MARKETING_COST_KES = 3.5;
const WATI_ESTIMATED_MARKUP_RATE = 0.2;

export interface SegmentParams {
  minSpendKes: number;
  inactiveDays: number;
  birthdayWindowDays: number;
  cooldownHours: number;
  customVariable1?: string;
}

interface GuestSegmentRow {
  id: string;
  phone_e164: string;
  full_name: string;
  card_code: string;
  birth_date: string;
  vip_tier: string;
  loyalty_points: number;
  total_spend_kes: number;
  visits_count: number;
  active_table_label: string;
  last_checkin_day: string;
  last_message_at: string | null;
  last_broadcast_at: string | null;
  marketing_opt_out: number;
  updated_at: string;
  created_at: string;
}

interface TemplateRow {
  id: string;
  tenant_id: string;
  template_name: string;
  language_code: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  header_text: string;
  body_text: string;
  footer_text: string;
  variables_json: string;
  meta_status: 'approved' | 'pending' | 'rejected' | 'draft';
  created_at: string;
  updated_at: string;
}

function getNairobiDate(nowMs = Date.now()): Date {
  // Africa/Nairobi is fixed UTC+3 year-round (no DST)
  return new Date(nowMs + 3 * 3600 * 1000);
}

function formatIsoDateUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function extractBirthdayMonthDay(raw: string): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  const full = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (full) return `${full[2]}-${full[3]}`;
  const short = /^(\d{2})-(\d{2})$/.exec(s);
  if (short) return `${short[1]}-${short[2]}`;
  return null;
}

export function isBirthdayWithinWindow(birthDate: string, nowMs: number, windowDays: number): boolean {
  const md = extractBirthdayMonthDay(birthDate);
  if (!md) return false;
  const baseNairobi = getNairobiDate(nowMs);
  const safeWindow = Math.min(Math.max(windowDays, 0), 31);
  for (let offset = 0; offset <= safeWindow; offset++) {
    const candidate = new Date(baseNairobi.getTime() + offset * 86_400_000);
    const candMd = `${String(candidate.getUTCMonth() + 1).padStart(2, '0')}-${String(candidate.getUTCDate()).padStart(2, '0')}`;
    if (candMd === md) return true;
  }
  return false;
}

function maskPhone(phone: string): string {
  if (phone.length <= 6) return '••••';
  return `${phone.slice(0, 5)}•••${phone.slice(-3)}`;
}

function resolveGuestTemplateVars(
  guest: GuestSegmentRow,
  varKeys: string[],
  customVariable1?: string
): string[] {
  const firstName = (guest.full_name || 'VIP Guest').trim().split(/\s+/)[0] || 'VIP';
  return varKeys.map((key) => {
    switch (key) {
      case 'guest_name':
        return firstName;
      case 'full_name':
        return guest.full_name || 'VIP Guest';
      case 'vip_tier':
        return String(guest.vip_tier || 'bronze').toUpperCase();
      case 'loyalty_points':
        return String(guest.loyalty_points ?? 0);
      case 'total_spend_kes':
        return `KES ${Number(guest.total_spend_kes ?? 0).toLocaleString('en-KE')}`;
      case 'card_code':
        return guest.card_code || '';
      case 'table_label':
        return guest.active_table_label || 'VIP Lounge';
      case 'custom_1':
        return (customVariable1 || '').trim() || 'Tonight';
      default:
        return (customVariable1 || '').trim() || firstName;
    }
  });
}

function renderTemplateBody(bodyText: string, vars: string[]): string {
  return bodyText.replace(/\{\{(\d+)\}\}/g, (_match, numStr: string) => {
    const idx = Number(numStr) - 1;
    return vars[idx] ?? `{{${numStr}}}`;
  });
}

function normalizeSegmentParams(raw?: Partial<SegmentParams>): SegmentParams {
  return {
    minSpendKes: raw?.minSpendKes ?? 15_000,
    inactiveDays: raw?.inactiveDays ?? 21,
    birthdayWindowDays: raw?.birthdayWindowDays ?? 7,
    cooldownHours: raw?.cooldownHours ?? 24,
    customVariable1: raw?.customVariable1,
  };
}

function matchesSegment(
  g: GuestSegmentRow,
  segmentType: BroadcastSegmentType,
  params: SegmentParams,
  nowMs: number
): boolean {
  if (segmentType === 'all_opted_in') return true;
  if (segmentType === 'vip_gold_diamond') {
    return g.vip_tier === 'gold' || g.vip_tier === 'diamond';
  }
  if (segmentType === 'high_spenders') {
    return Number(g.total_spend_kes ?? 0) >= params.minSpendKes;
  }
  if (segmentType === 'inactive_winback') {
    const checkinIso = g.last_checkin_day ? `${g.last_checkin_day}T00:00:00.000Z` : '';
    const lastRef = checkinIso || g.last_message_at || g.updated_at || g.created_at;
    const lastMs = Date.parse(lastRef);
    if (!Number.isFinite(lastMs)) return false;
    return nowMs - lastMs >= params.inactiveDays * 86_400_000;
  }
  if (segmentType === 'upcoming_birthdays') {
    return isBirthdayWithinWindow(g.birth_date, nowMs, params.birthdayWindowDays);
  }
  if (segmentType === 'active_today') {
    const todayNairobi = formatIsoDateUtc(getNairobiDate(nowMs));
    if ((g.active_table_label || '').trim()) return true;
    if (g.last_checkin_day && g.last_checkin_day === todayNairobi) return true;
    return false;
  }
  return false;
}

async function resolveBroadcastAudience(
  env: AppEnv,
  tenantId: TenantId,
  segmentType: BroadcastSegmentType,
  params: SegmentParams,
  nowMs = Date.now()
) {
  const [res, blockedRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, phone_e164, full_name, card_code, birth_date, vip_tier, loyalty_points,
              total_spend_kes, visits_count, active_table_label, last_checkin_day, last_message_at,
              last_broadcast_at, marketing_opt_out, updated_at, created_at
       FROM guests
       WHERE tenant_id = ?
       ORDER BY total_spend_kes DESC, updated_at DESC`
    )
      .bind(tenantId)
      .all<GuestSegmentRow>(),
    env.DB.prepare(
      `SELECT phone_e164 FROM whatsapp_blocked_numbers WHERE tenant_id = ? AND active = 1`
    )
      .bind(tenantId)
      .all<{ phone_e164: string }>(),
  ]);

  const blockedSet = new Set(blockedRes.results.map((b) => b.phone_e164));

  const cooldownMs = params.cooldownHours * 3600 * 1000;
  let totalMatchedBeforeCompliance = 0;
  let excludedOptOut = 0;
  let excludedCooldown = 0;
  const eligible: GuestSegmentRow[] = [];

  for (const g of res.results) {
    if (!g.phone_e164 || g.phone_e164.length < 9) continue;
    if (blockedSet.has(g.phone_e164)) continue;
    if (!matchesSegment(g, segmentType, params, nowMs)) continue;

    totalMatchedBeforeCompliance++;

    if (Number(g.marketing_opt_out ?? 0) === 1) {
      excludedOptOut++;
      continue;
    }

    if (cooldownMs > 0 && g.last_broadcast_at) {
      const lastBcastMs = Date.parse(g.last_broadcast_at);
      if (Number.isFinite(lastBcastMs) && nowMs - lastBcastMs < cooldownMs) {
        excludedCooldown++;
        continue;
      }
    }

    eligible.push(g);
  }

  return {
    totalMatchedBeforeCompliance,
    excludedOptOut,
    excludedCooldown,
    eligible,
  };
}

// ---------------------------------------------------------------------------
// Meta Templates CRUD
// ---------------------------------------------------------------------------
export async function listTemplates(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT id, template_name, language_code, category, header_text, body_text,
            footer_text, variables_json, meta_status, created_at, updated_at
     FROM whatsapp_templates
     WHERE tenant_id = ?
     ORDER BY updated_at DESC`
  )
    .bind(tenantId)
    .all<TemplateRow>();

  return res.results.map((t) => ({
    ...t,
    variables: (() => {
      try {
        return JSON.parse(t.variables_json) as string[];
      } catch {
        return [];
      }
    })(),
  }));
}

export async function createTemplate(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    templateName: string;
    languageCode: string;
    category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
    headerText: string;
    bodyText: string;
    footerText: string;
    variables: string[];
    metaStatus: 'approved' | 'pending' | 'rejected' | 'draft';
  },
  meta: RequestMeta
) {
  const dup = await env.DB.prepare(
    `SELECT id FROM whatsapp_templates WHERE tenant_id = ? AND template_name = ? AND language_code = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.templateName, input.languageCode)
    .first<{ id: string }>();

  if (dup) {
    throw new AppError(409, 'TEMPLATE_EXISTS', `Template '${input.templateName}' (${input.languageCode}) already exists.`);
  }

  const id = `tpl_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO whatsapp_templates (
         id, tenant_id, template_name, language_code, category, header_text, body_text,
         footer_text, variables_json, meta_status, created_by_staff_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      input.templateName,
      input.languageCode,
      input.category,
      input.headerText,
      input.bodyText,
      input.footerText,
      JSON.stringify(input.variables),
      input.metaStatus,
      principal.staffId,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'broadcast.template_created',
      resourceType: 'whatsapp_template',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { templateName: input.templateName, category: input.category, metaStatus: input.metaStatus },
    }),
  ]);

  return {
    id,
    templateName: input.templateName,
    languageCode: input.languageCode,
    category: input.category,
    headerText: input.headerText,
    bodyText: input.bodyText,
    footerText: input.footerText,
    variables: input.variables,
    metaStatus: input.metaStatus,
  };
}

export async function updateTemplate(
  env: AppEnv,
  principal: AuthPrincipal,
  templateId: string,
  input: {
    headerText?: string;
    bodyText?: string;
    footerText?: string;
    variables?: string[];
    metaStatus?: 'approved' | 'pending' | 'rejected' | 'draft';
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id FROM whatsapp_templates WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(templateId, principal.tenantId)
    .first<{ id: string }>();

  if (!existing) {
    throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'WhatsApp template not found.');
  }

  const sets: string[] = ['updated_at = ?'];
  const binds: unknown[] = [new Date().toISOString()];

  if (input.headerText !== undefined) {
    sets.push('header_text = ?');
    binds.push(input.headerText);
  }
  if (input.bodyText !== undefined) {
    sets.push('body_text = ?');
    binds.push(input.bodyText);
  }
  if (input.footerText !== undefined) {
    sets.push('footer_text = ?');
    binds.push(input.footerText);
  }
  if (input.variables !== undefined) {
    sets.push('variables_json = ?');
    binds.push(JSON.stringify(input.variables));
  }
  if (input.metaStatus !== undefined) {
    sets.push('meta_status = ?');
    binds.push(input.metaStatus);
  }

  binds.push(templateId, principal.tenantId);

  await env.DB.batch([
    env.DB.prepare(`UPDATE whatsapp_templates SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...binds),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'broadcast.template_updated',
      resourceType: 'whatsapp_template',
      resourceId: templateId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { metaStatus: input.metaStatus ?? null },
    }),
  ]);

  return { id: templateId, updated: true };
}

// ---------------------------------------------------------------------------
// Dry-Run Preview & Campaign Launch
// ---------------------------------------------------------------------------
async function getDailyQuotaUsage(env: AppEnv, tenantId: TenantId) {
  const cutoff24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [tenantRow, usedRow] = await Promise.all([
    env.DB.prepare(
      `SELECT daily_broadcast_limit, whatsapp_phone_number_id, whatsapp_token_enc, business_name FROM tenants WHERE id = ? LIMIT 1`
    )
      .bind(tenantId)
      .first<{
        daily_broadcast_limit: number;
        whatsapp_phone_number_id: string;
        whatsapp_token_enc?: string;
        business_name: string;
      }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM whatsapp_campaigns
       WHERE tenant_id = ? AND status != 'cancelled' AND created_at >= ?`
    )
      .bind(tenantId, cutoff24h)
      .first<{ cnt: number }>(),
  ]);

  const dailyLimit = Number(tenantRow?.daily_broadcast_limit ?? 5);
  const used24h = Number(usedRow?.cnt ?? 0);
  const metaLiveConfigured = Boolean(
    (env.META_WHATSAPP_TOKEN || tenantRow?.whatsapp_token_enc) && tenantRow?.whatsapp_phone_number_id
  );

  return {
    dailyLimit,
    used24h,
    remaining24h: Math.max(0, dailyLimit - used24h),
    metaLiveConfigured,
    deliveryMode: (metaLiveConfigured ? 'meta_live' : 'sandbox_outbox') as 'meta_live' | 'sandbox_outbox',
  };
}

export async function previewBroadcastCampaign(
  env: AppEnv,
  tenantId: TenantId,
  input: {
    templateId: string;
    segmentType: BroadcastSegmentType;
    segmentParams?: Partial<SegmentParams>;
  },
  options?: { nowMs?: number }
) {
  const template = await env.DB.prepare(
    `SELECT id, tenant_id, template_name, language_code, category, header_text, body_text,
            footer_text, variables_json, meta_status, created_at, updated_at
     FROM whatsapp_templates WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(input.templateId, tenantId)
    .first<TemplateRow>();

  if (!template) {
    throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Selected WhatsApp template was not found.');
  }

  const params = normalizeSegmentParams(input.segmentParams);
  const nowMs = options?.nowMs ?? Date.now();
  const [audience, quota] = await Promise.all([
    resolveBroadcastAudience(env, tenantId, input.segmentType, params, nowMs),
    getDailyQuotaUsage(env, tenantId),
  ]);

  let varKeys: string[] = ['guest_name'];
  try {
    const parsed = JSON.parse(template.variables_json) as unknown;
    if (Array.isArray(parsed)) varKeys = parsed.map(String);
  } catch {
    varKeys = ['guest_name'];
  }

  const sampleGuest: GuestSegmentRow = audience.eligible[0] ?? {
    id: 'sample',
    phone_e164: '254712345678',
    full_name: 'Amina Wanjiku',
    card_code: 'VIP-84F2A1',
    birth_date: '1994-12-10',
    vip_tier: 'gold',
    loyalty_points: 450,
    total_spend_kes: 25000,
    visits_count: 6,
    active_table_label: 'VIP-1',
    last_checkin_day: '',
    last_message_at: null,
    last_broadcast_at: null,
    marketing_opt_out: 0,
    updated_at: new Date(nowMs).toISOString(),
    created_at: new Date(nowMs).toISOString(),
  };

  const sampleVars = resolveGuestTemplateVars(sampleGuest, varKeys, params.customVariable1);
  const renderedSample = renderTemplateBody(template.body_text, sampleVars);
  const estimatedMetaCostKes = Math.ceil(audience.eligible.length * DIRECT_META_MARKETING_COST_KES);
  const estimatedWatiMarkupSavedKes = Math.ceil(estimatedMetaCostKes * WATI_ESTIMATED_MARKUP_RATE);

  return {
    template: {
      id: template.id,
      templateName: template.template_name,
      languageCode: template.language_code,
      category: template.category,
      headerText: template.header_text,
      bodyText: template.body_text,
      footerText: template.footer_text,
      metaStatus: template.meta_status,
      variables: varKeys,
    },
    segmentType: input.segmentType,
    segmentParams: params,
    audience: {
      totalMatchedBeforeCompliance: audience.totalMatchedBeforeCompliance,
      eligibleCount: audience.eligible.length,
      excludedOptOut: audience.excludedOptOut,
      excludedCooldown: audience.excludedCooldown,
      sampleRecipients: audience.eligible.slice(0, 8).map((g) => ({
        guestId: g.id,
        fullName: g.full_name,
        maskedPhone: maskPhone(g.phone_e164),
        vipTier: g.vip_tier,
        totalSpendKes: g.total_spend_kes,
      })),
    },
    renderedSample,
    costEstimate: {
      currency: 'KES',
      ratePerMsgKes: DIRECT_META_MARKETING_COST_KES,
      estimatedMetaCostKes,
      estimatedWatiMarkupSavedKes,
      platformMarkupPercent: 0,
    },
    quota,
  };
}

export async function launchBroadcastCampaign(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    name: string;
    templateId: string;
    segmentType: BroadcastSegmentType;
    segmentParams?: Partial<SegmentParams>;
  },
  meta: RequestMeta,
  options?: { ctx?: { waitUntil(promise: Promise<unknown>): void }; nowMs?: number; isSystemAutomation?: boolean }
) {
  const template = await env.DB.prepare(
    `SELECT id, tenant_id, template_name, language_code, category, header_text, body_text,
            footer_text, variables_json, meta_status, created_at, updated_at
     FROM whatsapp_templates WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(input.templateId, principal.tenantId)
    .first<TemplateRow>();

  if (!template) {
    throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Selected WhatsApp template was not found.');
  }
  if (template.meta_status === 'rejected') {
    throw new AppError(422, 'TEMPLATE_REJECTED', 'Cannot broadcast using a Meta-rejected template.');
  }

  const quota = await getDailyQuotaUsage(env, principal.tenantId);
  if (quota.used24h >= quota.dailyLimit) {
    throw new AppError(
      429,
      'BROADCAST_DAILY_LIMIT_EXCEEDED',
      `Daily WhatsApp broadcast safety cap reached (${quota.used24h}/${quota.dailyLimit} in 24h).`
    );
  }

  const params = normalizeSegmentParams(input.segmentParams);
  const nowMs = options?.nowMs ?? Date.now();
  const audience = await resolveBroadcastAudience(env, principal.tenantId, input.segmentType, params, nowMs);

  if (audience.eligible.length === 0) {
    throw new AppError(
      422,
      'EMPTY_AUDIENCE',
      'No eligible opted-in guests matched this segment after opt-out & cooldown compliance checks.'
    );
  }

  let varKeys: string[] = ['guest_name'];
  try {
    const parsed = JSON.parse(template.variables_json) as unknown;
    if (Array.isArray(parsed)) varKeys = parsed.map(String);
  } catch {
    varKeys = ['guest_name'];
  }

  const campaignId = `cmp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date(nowMs).toISOString();
  const estimatedCostKes = Math.ceil(audience.eligible.length * DIRECT_META_MARKETING_COST_KES);
  const firstVars = resolveGuestTemplateVars(audience.eligible[0]!, varKeys, params.customVariable1);
  const renderedPreview = renderTemplateBody(template.body_text, firstVars);

  const actorStaffId = options?.isSystemAutomation ? null : principal.staffId;
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO whatsapp_campaigns (
         id, tenant_id, name, template_id, template_name, language_code, segment_type,
         segment_params_json, rendered_preview, status, total_recipients, sent_count,
         failed_count, skipped_opt_out, skipped_cooldown, estimated_cost_kes,
         delivery_mode, created_by_staff_id, started_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, 0, 0, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      campaignId,
      principal.tenantId,
      input.name,
      template.id,
      template.template_name,
      template.language_code,
      input.segmentType,
      JSON.stringify(params),
      renderedPreview,
      audience.eligible.length,
      audience.excludedOptOut,
      audience.excludedCooldown,
      estimatedCostKes,
      quota.deliveryMode,
      actorStaffId,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId,
      actorRole: options?.isSystemAutomation ? 'system_cron' : principal.role,
      action: 'broadcast.campaign_launched',
      resourceType: 'whatsapp_campaign',
      resourceId: campaignId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        name: input.name,
        templateName: template.template_name,
        segmentType: input.segmentType,
        totalRecipients: audience.eligible.length,
        skippedOptOut: audience.excludedOptOut,
        skippedCooldown: audience.excludedCooldown,
        deliveryMode: quota.deliveryMode,
      },
    }),
  ];

  // Queue recipients in clean chunks (D1 batch handles hundreds cleanly; cap single batch cleanly)
  for (const g of audience.eligible) {
    const vars = resolveGuestTemplateVars(g, varKeys, params.customVariable1);
    const recId = `cmpr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO whatsapp_campaign_recipients (
           id, campaign_id, tenant_id, guest_id, phone_e164, guest_name, variables_json, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      ).bind(recId, campaignId, principal.tenantId, g.id, g.phone_e164, g.full_name, JSON.stringify(vars), nowIso)
    );
  }

  // Execute in chunks of 80 statements to stay well below D1 batch parameter limits
  for (let i = 0; i < stmts.length; i += 80) {
    await env.DB.batch(stmts.slice(i, i + 80));
  }

  if (options?.ctx) {
    options.ctx.waitUntil(
      processDueBroadcastDispatches(env, {
        tenantId: principal.tenantId,
        limit: 25,
      })
    );
  }

  return {
    campaignId,
    name: input.name,
    templateName: template.template_name,
    segmentType: input.segmentType,
    status: 'sending' as const,
    deliveryMode: quota.deliveryMode,
    totalRecipients: audience.eligible.length,
    skippedOptOut: audience.excludedOptOut,
    skippedCooldown: audience.excludedCooldown,
    estimatedCostKes,
    renderedPreview,
  };
}

// ---------------------------------------------------------------------------
// Chunked Rate-Paced Broadcast Worker (runs on launch + every Cron minute)
// ---------------------------------------------------------------------------
interface PendingRecipientRow {
  id: string;
  campaign_id: string;
  tenant_id: string;
  guest_id: string | null;
  phone_e164: string;
  guest_name: string;
  variables_json: string;
  template_name: string;
  language_code: string;
  body_text: string | null;
  whatsapp_phone_number_id: string;
  whatsapp_token_enc?: string;
  live_opt_out: number | null;
}

export interface BroadcastDispatchSummary {
  processed: number;
  sent: number;
  failed: number;
  skippedOptOut: number;
  campaignsCompleted: number;
}

export async function processDueBroadcastDispatches(
  env: AppEnv,
  options?: {
    tenantId?: TenantId;
    limit?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<BroadcastDispatchSummary> {
  const limit = Math.min(Math.max(options?.limit ?? 25, 1), 60);
  const fetchFn = options?.fetchImpl ?? fetch;

  const query = options?.tenantId
    ? env.DB.prepare(
        `SELECT r.id, r.campaign_id, r.tenant_id, r.guest_id, r.phone_e164, r.guest_name, r.variables_json,
                c.template_name, c.language_code,
                tpl.body_text,
                t.whatsapp_phone_number_id,
                t.whatsapp_token_enc,
                g.marketing_opt_out AS live_opt_out
         FROM whatsapp_campaign_recipients r
         JOIN whatsapp_campaigns c ON c.id = r.campaign_id
         JOIN tenants t ON t.id = r.tenant_id
         LEFT JOIN whatsapp_templates tpl ON tpl.id = c.template_id
         LEFT JOIN guests g ON g.id = r.guest_id
         WHERE r.tenant_id = ? AND r.status = 'pending' AND c.status = 'sending'
         ORDER BY r.created_at ASC
         LIMIT ?`
      ).bind(options.tenantId, limit)
    : env.DB.prepare(
        `SELECT r.id, r.campaign_id, r.tenant_id, r.guest_id, r.phone_e164, r.guest_name, r.variables_json,
                c.template_name, c.language_code,
                tpl.body_text,
                t.whatsapp_phone_number_id,
                t.whatsapp_token_enc,
                g.marketing_opt_out AS live_opt_out
         FROM whatsapp_campaign_recipients r
         JOIN whatsapp_campaigns c ON c.id = r.campaign_id
         JOIN tenants t ON t.id = r.tenant_id
         LEFT JOIN whatsapp_templates tpl ON tpl.id = c.template_id
         LEFT JOIN guests g ON g.id = r.guest_id
         WHERE r.status = 'pending' AND c.status = 'sending' AND t.status = 'active'
         ORDER BY r.created_at ASC
         LIMIT ?`
      ).bind(limit);

  const due = await query.all<PendingRecipientRow>();
  const summary: BroadcastDispatchSummary = {
    processed: 0,
    sent: 0,
    failed: 0,
    skippedOptOut: 0,
    campaignsCompleted: 0,
  };

  const touchedCampaigns = new Set<string>();
  const tokenCache = new Map<string, { token: string; source: string }>();
  const graphVer = env.META_GRAPH_VERSION || 'v21.0';

  for (const r of due.results) {
    summary.processed++;
    touchedCampaigns.add(r.campaign_id);
    const nowIso = new Date().toISOString();

    // Live mid-flight opt-out re-check!
    if (Number(r.live_opt_out ?? 0) === 1) {
      await env.DB.prepare(
        `UPDATE whatsapp_campaign_recipients SET status = 'skipped_opt_out', error_message = 'Guest opted out before dispatch' WHERE id = ?`
      )
        .bind(r.id)
        .run();
      summary.skippedOptOut++;
      continue;
    }

    let vars: string[] = [];
    try {
      const parsed = JSON.parse(r.variables_json) as unknown;
      if (Array.isArray(parsed)) vars = parsed.map(String);
    } catch {
      vars = [];
    }

    const renderedText = r.body_text
      ? renderTemplateBody(r.body_text, vars)
      : `[Template: ${r.template_name}] ${vars.join(' • ')}`;

    let succeeded = false;
    let metaMessageId = '';
    let errorMessage = '';
    let msgDeliveryStatus: 'queued' | 'sent' | 'failed' = 'queued';

    let resolved = tokenCache.get(r.tenant_id);
    if (!resolved) {
      resolved = await resolveTenantWhatsAppToken(env, r.tenant_id, r.whatsapp_token_enc);
      tokenCache.set(r.tenant_id, resolved);
    }
    const useLiveMeta = Boolean(
      r.whatsapp_phone_number_id && (resolved.token || resolved.source === 'decrypt_error')
    );

    if (useLiveMeta && resolved.source === 'decrypt_error') {
      errorMessage = 'Tenant WhatsApp credential vault decryption failed';
      msgDeliveryStatus = 'failed';
    } else if (useLiveMeta) {
      try {
        const components =
          vars.length > 0
            ? [
                {
                  type: 'body',
                  parameters: vars.map((v) => ({ type: 'text', text: v })),
                },
              ]
            : [];
        const res = await fetchFn(
          `https://graph.facebook.com/${graphVer}/${encodeURIComponent(r.whatsapp_phone_number_id)}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${resolved.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              ...(isWhatsAppBsuid(r.phone_e164) ? { recipient: r.phone_e164 } : { to: r.phone_e164 }),
              type: 'template',
              template: {
                name: r.template_name,
                language: { code: r.language_code || 'en' },
                ...(components.length > 0 ? { components } : {}),
              },
            }),
            signal: AbortSignal.timeout(10_000),
          }
        );
        const json = (await res.json().catch(() => ({}))) as {
          messages?: Array<{ id?: string }>;
          error?: { message?: string };
        };
        if (res.ok) {
          succeeded = true;
          metaMessageId = String(json.messages?.[0]?.id || '');
          msgDeliveryStatus = 'sent';
        } else {
          errorMessage = String(json.error?.message || `Meta HTTP ${res.status}`).slice(0, 220);
          msgDeliveryStatus = 'failed';
        }
      } catch (err) {
        errorMessage = err instanceof Error ? err.message.slice(0, 220) : 'Meta template send error';
        msgDeliveryStatus = 'failed';
      }
    } else {
      // Sandbox / Connector Outbox mode (zero unsolicited real messages when Meta token isn't bound)
      succeeded = true;
      metaMessageId = `outbox_${r.id}`;
      msgDeliveryStatus = 'queued';
    }

    const msgId = `wmsg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE whatsapp_campaign_recipients
         SET status = ?, meta_message_id = ?, error_message = ?, sent_at = ?
         WHERE id = ?`
      ).bind(succeeded ? 'sent' : 'failed', metaMessageId, errorMessage, succeeded ? nowIso : null, r.id),
      env.DB.prepare(
        `INSERT OR IGNORE INTO whatsapp_messages (
           id, tenant_id, guest_id, phone_e164, direction, sender_type, external_message_id,
           message_type, body, template_name, delivery_status, error_message, created_at
         ) VALUES (?, ?, ?, ?, 'outbound', 'broadcast', ?, 'template', ?, ?, ?, ?, ?)`
      ).bind(
        msgId,
        r.tenant_id,
        r.guest_id,
        r.phone_e164,
        metaMessageId,
        renderedText,
        r.template_name,
        msgDeliveryStatus,
        errorMessage,
        nowIso
      ),
    ];

    if (succeeded && r.guest_id) {
      stmts.push(
        env.DB.prepare(
          `UPDATE guests SET last_broadcast_at = ?, last_message_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
        ).bind(nowIso, nowIso, nowIso, r.guest_id, r.tenant_id)
      );
    }

    if (!useLiveMeta && succeeded) {
      stmts.push(
        buildOutboxStatement(env.DB, {
          tenantId: asTenantId(r.tenant_id),
          eventType: 'whatsapp.broadcast_template',
          aggregateId: r.id,
          payload: {
            campaignId: r.campaign_id,
            phoneE164: r.phone_e164,
            guestName: r.guest_name,
            templateName: r.template_name,
            languageCode: r.language_code,
            variables: vars,
            renderedText,
          },
        })
      );
    }

    await env.DB.batch(stmts);
    if (succeeded) summary.sent++;
    else summary.failed++;
  }

  // Recompute aggregates for every touched campaign and finalize completed ones
  for (const campaignId of touchedCampaigns) {
    const counts = await env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_cnt,
         SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_cnt,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt,
         SUM(CASE WHEN status = 'skipped_opt_out' THEN 1 ELSE 0 END) AS skipped_opt_out_cnt
       FROM whatsapp_campaign_recipients
       WHERE campaign_id = ?`
    )
      .bind(campaignId)
      .first<{
        pending_cnt: number | null;
        sent_cnt: number | null;
        failed_cnt: number | null;
        skipped_opt_out_cnt: number | null;
      }>();

    const pendingCnt = Number(counts?.pending_cnt ?? 0);
    const sentCnt = Number(counts?.sent_cnt ?? 0);
    const failedCnt = Number(counts?.failed_cnt ?? 0);
    const newStatus =
      pendingCnt > 0 ? 'sending' : failedCnt > 0 && sentCnt === 0 ? 'partial_failed' : failedCnt > 0 ? 'partial_failed' : 'completed';
    const completedAt = pendingCnt === 0 ? new Date().toISOString() : null;

    await env.DB.prepare(
      `UPDATE whatsapp_campaigns
       SET sent_count = ?, failed_count = ?, status = ?, completed_at = COALESCE(completed_at, ?)
       WHERE id = ?`
    )
      .bind(sentCnt, failedCnt, newStatus, completedAt, campaignId)
      .run();

    if (pendingCnt === 0) summary.campaignsCompleted++;
  }

  return summary;
}

export async function listCampaigns(env: AppEnv, tenantId: TenantId, limit = 40) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const [rows, quota] = await Promise.all([
    env.DB.prepare(
      `SELECT c.*, s.username AS created_by_username
       FROM whatsapp_campaigns c
       LEFT JOIN staff_users s ON s.id = c.created_by_staff_id
       WHERE c.tenant_id = ?
       ORDER BY c.created_at DESC
       LIMIT ?`
    )
      .bind(tenantId, safeLimit)
      .all(),
    getDailyQuotaUsage(env, tenantId),
  ]);

  return {
    quota,
    campaigns: rows.results,
  };
}

export async function cancelCampaign(
  env: AppEnv,
  principal: AuthPrincipal,
  campaignId: string,
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, status FROM whatsapp_campaigns WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(campaignId, principal.tenantId)
    .first<{ id: string; status: string }>();

  if (!existing) {
    throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Broadcast campaign not found.');
  }

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE whatsapp_campaigns SET status = 'cancelled', completed_at = ? WHERE id = ? AND tenant_id = ?`
    ).bind(new Date().toISOString(), campaignId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'broadcast.campaign_cancelled',
      resourceType: 'whatsapp_campaign',
      resourceId: campaignId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { previousStatus: existing.status },
    }),
  ]);

  return { campaignId, status: 'cancelled' as const };
}

// ---------------------------------------------------------------------------
// Automated Daily Birthday VIP & Win-Back Rules
// ---------------------------------------------------------------------------
export async function listAutomationRules(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT id, rule_type, enabled, template_name, trigger_days, cooldown_days, last_run_at, total_sent, updated_at
     FROM whatsapp_automation_rules
     WHERE tenant_id = ?
     ORDER BY rule_type ASC`
  )
    .bind(tenantId)
    .all();

  return res.results;
}

export async function updateAutomationRule(
  env: AppEnv,
  principal: AuthPrincipal,
  ruleType: 'birthday_vip' | 'winback_inactive',
  input: {
    enabled: boolean;
    templateName?: string;
    triggerDays?: number;
    cooldownDays?: number;
  },
  meta: RequestMeta
) {
  const nowIso = new Date().toISOString();
  const existing = await env.DB.prepare(
    `SELECT id, template_name, trigger_days, cooldown_days
     FROM whatsapp_automation_rules WHERE tenant_id = ? AND rule_type = ? LIMIT 1`
  )
    .bind(principal.tenantId, ruleType)
    .first<{ id: string; template_name: string; trigger_days: number; cooldown_days: number }>();

  const isLegacyTribe = principal.tenantId === 'tenant_the_tribe';
  const defaultTemplate =
    ruleType === 'birthday_vip'
      ? isLegacyTribe
        ? 'tribe_birthday_vip'
        : 'vip_birthday_offer'
      : isLegacyTribe
        ? 'tribe_winback_vip'
        : 'vip_winback_invite';
  const templateName = input.templateName ?? existing?.template_name ?? defaultTemplate;
  const triggerDays = input.triggerDays ?? existing?.trigger_days ?? (ruleType === 'birthday_vip' ? 7 : 21);
  const cooldownDays = input.cooldownDays ?? existing?.cooldown_days ?? (ruleType === 'birthday_vip' ? 330 : 30);

  if (existing) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE whatsapp_automation_rules
         SET enabled = ?, template_name = ?, trigger_days = ?, cooldown_days = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(input.enabled ? 1 : 0, templateName, triggerDays, cooldownDays, nowIso, existing.id, principal.tenantId),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'broadcast.automation_updated',
        resourceType: 'whatsapp_automation_rule',
        resourceId: existing.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { ruleType, enabled: input.enabled, templateName, triggerDays, cooldownDays },
      }),
    ]);
  } else {
    const newId = `auto_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO whatsapp_automation_rules (
           id, tenant_id, rule_type, enabled, template_name, trigger_days, cooldown_days, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(newId, principal.tenantId, ruleType, input.enabled ? 1 : 0, templateName, triggerDays, cooldownDays, nowIso),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'broadcast.automation_created',
        resourceType: 'whatsapp_automation_rule',
        resourceId: newId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { ruleType, enabled: input.enabled, templateName, triggerDays, cooldownDays },
      }),
    ]);
  }

  return { ruleType, enabled: input.enabled, templateName, triggerDays, cooldownDays };
}

interface AutomationRuleRow {
  id: string;
  tenant_id: string;
  tenant_slug: string;
  rule_type: 'birthday_vip' | 'winback_inactive';
  template_name: string;
  trigger_days: number;
  cooldown_days: number;
  last_run_at: string | null;
}

export async function runDueBroadcastAutomations(
  env: AppEnv,
  options?: {
    tenantId?: TenantId;
    nowMs?: number;
    forceRun?: boolean;
  }
) {
  const nowMs = options?.nowMs ?? Date.now();
  const nairobiNow = getNairobiDate(nowMs);
  const nairobiHour = nairobiNow.getUTCHours();
  const todayNairobi = formatIsoDateUtc(nairobiNow);

  // Respect quiet hours unless explicitly triggered (send daily automations from 10:00 AM EAT onwards)
  if (!options?.forceRun && nairobiHour < 10) {
    return { checkedRules: 0, campaignsTriggered: 0, totalRecipientsQueued: 0, skippedQuietHours: true };
  }

  const query = options?.tenantId
    ? env.DB.prepare(
        `SELECT r.id, r.tenant_id, t.slug AS tenant_slug, r.rule_type, r.template_name,
                r.trigger_days, r.cooldown_days, r.last_run_at
         FROM whatsapp_automation_rules r
         JOIN tenants t ON t.id = r.tenant_id
         WHERE r.tenant_id = ? AND r.enabled = 1 AND t.status = 'active'`
      ).bind(options.tenantId)
    : env.DB.prepare(
        `SELECT r.id, r.tenant_id, t.slug AS tenant_slug, r.rule_type, r.template_name,
                r.trigger_days, r.cooldown_days, r.last_run_at
         FROM whatsapp_automation_rules r
         JOIN tenants t ON t.id = r.tenant_id
         WHERE r.enabled = 1 AND t.status = 'active'`
      );

  const rules = await query.all<AutomationRuleRow>();
  let checkedRules = 0;
  let campaignsTriggered = 0;
  let totalRecipientsQueued = 0;
  const nowIso = new Date(nowMs).toISOString();

  for (const rule of rules.results) {
    checkedRules++;
    // Idempotent per day: skip if already executed today in Nairobi time
    if (!options?.forceRun && rule.last_run_at && formatIsoDateUtc(getNairobiDate(Date.parse(rule.last_run_at))) === todayNairobi) {
      continue;
    }

    const template = await env.DB.prepare(
      `SELECT id FROM whatsapp_templates
       WHERE tenant_id = ? AND template_name = ? AND meta_status != 'rejected'
       LIMIT 1`
    )
      .bind(rule.tenant_id, rule.template_name)
      .first<{ id: string }>();

    if (!template) {
      await env.DB.prepare(`UPDATE whatsapp_automation_rules SET last_run_at = ?, updated_at = ? WHERE id = ?`)
        .bind(nowIso, nowIso, rule.id)
        .run();
      continue;
    }

    const segmentType: BroadcastSegmentType =
      rule.rule_type === 'birthday_vip' ? 'upcoming_birthdays' : 'inactive_winback';

    const params: SegmentParams = {
      minSpendKes: 0,
      inactiveDays: rule.trigger_days,
      birthdayWindowDays: rule.trigger_days,
      cooldownHours: rule.cooldown_days * 24,
    };

    const audience = await resolveBroadcastAudience(env, asTenantId(rule.tenant_id), segmentType, params, nowMs);
    if (audience.eligible.length === 0) {
      await env.DB.prepare(`UPDATE whatsapp_automation_rules SET last_run_at = ?, updated_at = ? WHERE id = ?`)
        .bind(nowIso, nowIso, rule.id)
        .run();
      continue;
    }

    const systemPrincipal: AuthPrincipal = {
      staffId: 'stf_automation' as AuthPrincipal['staffId'],
      tenantId: asTenantId(rule.tenant_id),
      tenantSlug: rule.tenant_slug,
      username: 'automation',
      fullName: '7Star VIP Automation',
      role: 'manager',
      stationScope: null,
      sessionId: 'auto',
    };

    try {
      const launched = await launchBroadcastCampaign(
        env,
        systemPrincipal,
        {
          name: `${rule.rule_type === 'birthday_vip' ? 'Auto Birthday VIP' : 'Auto Win-Back'} (${todayNairobi})`,
          templateId: template.id,
          segmentType,
          segmentParams: params,
        },
        { requestId: `auto_${todayNairobi}`, ipHash: 'cron' },
        { nowMs, isSystemAutomation: true }
      );
      campaignsTriggered++;
      totalRecipientsQueued += launched.totalRecipients;
      await env.DB.prepare(
        `UPDATE whatsapp_automation_rules
         SET last_run_at = ?, total_sent = total_sent + ?, updated_at = ?
         WHERE id = ?`
      )
        .bind(nowIso, launched.totalRecipients, nowIso, rule.id)
        .run();
    } catch {
      // Respect daily cap or rejected template gracefully without crashing Cron
      await env.DB.prepare(`UPDATE whatsapp_automation_rules SET last_run_at = ?, updated_at = ? WHERE id = ?`)
        .bind(nowIso, nowIso, rule.id)
        .run();
    }
  }

  return { checkedRules, campaignsTriggered, totalRecipientsQueued, skippedQuietHours: false };
}
