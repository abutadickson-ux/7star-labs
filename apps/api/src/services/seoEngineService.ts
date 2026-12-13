import type { AuthPrincipal, TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { formatMoneyMinor, moneyConfigFromTenant } from '../lib/countryProfiles.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getTenantClientOrigin, type PublicTenantRow } from './domainService.ts';
import { buildApprovedProductVisualViewerHtml } from './productVisualsService.ts';

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
}

export function slugifySeo(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'item';
}

function escHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonLd(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function cleanTsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').trim();
}

function formatDecimalAmount(minorUnits: number, exponent: number): string {
  const major = minorUnits / Math.pow(10, exponent);
  return exponent > 0 ? major.toFixed(exponent) : String(Math.round(major));
}

export interface TenantSeoProfileRow {
  tenant_id: string;
  seo_title: string;
  meta_description: string;
  business_category: string;
  city: string;
  street_address: string;
  phone_public: string;
  opening_hours_text: string;
  og_image_url: string;
  indexing_enabled: number;
  updated_at: string;
}

export interface SeoMenuItemRow {
  id: string;
  sku: string;
  category: string;
  name: string;
  description: string;
  image_url: string;
  price_kes: number;
  available: number;
  seo_slug: string;
  seo_title: string;
  seo_meta_description: string;
  updated_at: string;
}

export async function getTenantSeoProfile(env: AppEnv, tenantId: TenantId) {
  const row = await env.DB.prepare(`SELECT * FROM tenant_seo_profiles WHERE tenant_id = ? LIMIT 1`)
    .bind(tenantId)
    .first<TenantSeoProfileRow>();
  return {
    seoTitle: row?.seo_title ?? '',
    metaDescription: row?.meta_description ?? '',
    businessCategory: row?.business_category ?? '',
    city: row?.city ?? '',
    streetAddress: row?.street_address ?? '',
    phonePublic: row?.phone_public ?? '',
    openingHoursText: row?.opening_hours_text ?? '',
    ogImageUrl: row?.og_image_url ?? '',
    indexingEnabled: row ? row.indexing_enabled === 1 : true,
    updatedAt: row?.updated_at ?? null,
  };
}

export async function upsertTenantSeoProfile(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    seoTitle: string;
    metaDescription: string;
    businessCategory: string;
    city: string;
    streetAddress: string;
    phonePublic: string;
    openingHoursText: string;
    ogImageUrl: string;
    indexingEnabled: boolean;
  },
  meta: RequestMeta
) {
  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tenant_seo_profiles (
        tenant_id, seo_title, meta_description, business_category, city,
        street_address, phone_public, opening_hours_text, og_image_url,
        indexing_enabled, updated_by_staff_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        seo_title = excluded.seo_title,
        meta_description = excluded.meta_description,
        business_category = excluded.business_category,
        city = excluded.city,
        street_address = excluded.street_address,
        phone_public = excluded.phone_public,
        opening_hours_text = excluded.opening_hours_text,
        og_image_url = excluded.og_image_url,
        indexing_enabled = excluded.indexing_enabled,
        updated_by_staff_id = excluded.updated_by_staff_id,
        updated_at = excluded.updated_at`
    ).bind(
      principal.tenantId,
      input.seoTitle,
      input.metaDescription,
      input.businessCategory,
      input.city,
      input.streetAddress,
      input.phonePublic,
      input.openingHoursText,
      input.ogImageUrl,
      input.indexingEnabled ? 1 : 0,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'seo.profile_updated',
      resourceType: 'seo_profile',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { indexingEnabled: input.indexingEnabled, city: input.city },
    }),
  ]);
  return { ...input, updatedAt: nowIso };
}

function buildTemplateBusinessSeo(tenant: { business_name: string; location: string; motto: string; industry_mode?: string }) {
  const loc = tenant.location ? ` in ${tenant.location}` : '';
  const title = `${tenant.business_name}${loc} | Official Online Store`.slice(0, 68);
  const desc = (
    tenant.motto
      ? `${tenant.business_name}${loc} — ${tenant.motto}. Browse prices, check availability, and order online.`
      : `${tenant.business_name}${loc}. Browse our live catalog, transparent prices, and order directly online.`
  ).slice(0, 155);
  return { draftTitle: title, draftMeta: desc };
}

function buildTemplateItemSeo(
  item: { name: string; category: string; description: string; price_kes: number; sku: string },
  tenant: { business_name: string; location: string; currency: string; money_exponent?: number; locale?: string }
) {
  const money = moneyConfigFromTenant(tenant);
  const priceLabel = formatMoneyMinor(item.price_kes, money);
  const loc = tenant.location ? ` (${tenant.location})` : '';
  const draftSlug = slugifySeo(`${item.name}-${item.sku}`);
  const draftTitle = `${item.name} — ${priceLabel} | ${tenant.business_name}`.slice(0, 68);
  const baseDesc = item.description
    ? item.description
    : `${item.name} (${item.category}) available at ${tenant.business_name}${loc} for ${priceLabel}. Order online for pickup or delivery.`;
  const draftMeta = baseDesc.slice(0, 155);
  return { draftSlug, draftTitle, draftMeta };
}

export async function draftAiSeoMetadata(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    targetType: 'business_profile' | 'menu_item';
    menuItemIds?: string[];
    onlyMissing: boolean;
    limit: number;
  },
  meta: RequestMeta
) {
  const tenant = await env.DB.prepare(
    `SELECT id, business_name, location, motto, currency, money_exponent, locale, COALESCE(industry_mode, 'hospitality') AS industry_mode
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{
      id: string;
      business_name: string;
      location: string;
      motto: string;
      currency: string;
      money_exponent: number;
      locale: string;
      industry_mode: string;
    }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Business not found.');
  }

  const createdDrafts: Array<{
    id: string;
    targetType: 'business_profile' | 'menu_item';
    menuItemId: string | null;
    draftSlug: string;
    draftTitle: string;
    draftMetaDescription: string;
    generatorMode: 'workers_ai' | 'template';
    status: 'pending_review';
  }> = [];

  const stmts: D1PreparedStatement[] = [];

  if (input.targetType === 'business_profile') {
    const tpl = buildTemplateBusinessSeo(tenant);
    const id = genId('seod');
    stmts.push(
      env.DB.prepare(
        `INSERT INTO ai_seo_drafts (
          id, tenant_id, target_type, menu_item_id, draft_slug, draft_title,
          draft_meta_description, generator_mode, status, created_by_staff_id
        ) VALUES (?, ?, 'business_profile', NULL, '', ?, ?, 'template', 'pending_review', ?)`
      ).bind(id, principal.tenantId, tpl.draftTitle, tpl.draftMeta, principal.staffId)
    );
    createdDrafts.push({
      id,
      targetType: 'business_profile',
      menuItemId: null,
      draftSlug: '',
      draftTitle: tpl.draftTitle,
      draftMetaDescription: tpl.draftMeta,
      generatorMode: 'template',
      status: 'pending_review',
    });
  } else {
    const itemsRes = await env.DB.prepare(
      `SELECT id, sku, category, name, description, price_kes, COALESCE(seo_title, '') AS seo_title, COALESCE(seo_meta_description, '') AS seo_meta_description
       FROM menu_items
       WHERE tenant_id = ? AND available = 1
       ORDER BY name ASC
       LIMIT 100`
    )
      .bind(principal.tenantId)
      .all<{
        id: string;
        sku: string;
        category: string;
        name: string;
        description: string;
        price_kes: number;
        seo_title: string;
        seo_meta_description: string;
      }>();

    const idFilter = input.menuItemIds && input.menuItemIds.length > 0 ? new Set(input.menuItemIds) : null;
    const candidates = itemsRes.results
      .filter((it) => {
        if (idFilter && !idFilter.has(it.id)) return false;
        if (input.onlyMissing && it.seo_title.trim().length > 0 && it.seo_meta_description.trim().length > 0) return false;
        return true;
      })
      .slice(0, input.limit);

    for (const item of candidates) {
      const tpl = buildTemplateItemSeo(item, tenant);
      const id = genId('seod');
      stmts.push(
        env.DB.prepare(
          `INSERT INTO ai_seo_drafts (
            id, tenant_id, target_type, menu_item_id, draft_slug, draft_title,
            draft_meta_description, generator_mode, status, created_by_staff_id
          ) VALUES (?, ?, 'menu_item', ?, ?, ?, ?, 'template', 'pending_review', ?)`
        ).bind(id, principal.tenantId, item.id, tpl.draftSlug, tpl.draftTitle, tpl.draftMeta, principal.staffId)
      );
      createdDrafts.push({
        id,
        targetType: 'menu_item',
        menuItemId: item.id,
        draftSlug: tpl.draftSlug,
        draftTitle: tpl.draftTitle,
        draftMetaDescription: tpl.draftMeta,
        generatorMode: 'template',
        status: 'pending_review',
      });
    }
  }

  if (stmts.length > 0) {
    stmts.push(
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'seo.ai_drafts_generated',
        resourceType: 'ai_seo_draft',
        resourceId: principal.tenantId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { targetType: input.targetType, count: createdDrafts.length },
      })
    );
    await env.DB.batch(stmts);
  }

  return {
    drafts: createdDrafts,
    requiresOwnerApproval: true,
    note: 'SEO drafts stay in review until approved. Search rankings depend on search engine indexing and market competition.',
  };
}

export async function listAiSeoDrafts(env: AppEnv, tenantId: TenantId, status?: string) {
  const res = status
    ? await env.DB.prepare(
        `SELECT d.*, m.name AS item_name, m.sku AS item_sku
         FROM ai_seo_drafts d
         LEFT JOIN menu_items m ON m.id = d.menu_item_id
         WHERE d.tenant_id = ? AND d.status = ?
         ORDER BY d.created_at DESC LIMIT 100`
      )
        .bind(tenantId, status)
        .all<Record<string, unknown>>()
    : await env.DB.prepare(
        `SELECT d.*, m.name AS item_name, m.sku AS item_sku
         FROM ai_seo_drafts d
         LEFT JOIN menu_items m ON m.id = d.menu_item_id
         WHERE d.tenant_id = ?
         ORDER BY CASE d.status WHEN 'pending_review' THEN 0 ELSE 1 END, d.created_at DESC LIMIT 100`
      )
        .bind(tenantId)
        .all<Record<string, unknown>>();
  return res.results;
}

export async function decideAiSeoDraft(
  env: AppEnv,
  principal: AuthPrincipal,
  draftId: string,
  input: {
    decision: 'approve' | 'reject';
    editedSlug?: string;
    editedTitle?: string;
    editedMetaDescription?: string;
  },
  meta: RequestMeta
) {
  const draft = await env.DB.prepare(
    `SELECT * FROM ai_seo_drafts WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(draftId, principal.tenantId)
    .first<{
      id: string;
      target_type: 'business_profile' | 'menu_item';
      menu_item_id: string | null;
      draft_slug: string;
      draft_title: string;
      draft_meta_description: string;
      status: string;
    }>();

  if (!draft) {
    throw new AppError(404, 'SEO_DRAFT_NOT_FOUND', 'SEO draft was not found.');
  }
  if (draft.status !== 'pending_review') {
    throw new AppError(409, 'SEO_DRAFT_ALREADY_DECIDED', `SEO draft has already been ${draft.status}.`);
  }

  const nowIso = new Date().toISOString();
  const finalSlug = slugifySeo(input.editedSlug?.trim() || draft.draft_slug);
  const finalTitle = (input.editedTitle?.trim() || draft.draft_title).slice(0, 90);
  const finalMeta = (input.editedMetaDescription?.trim() || draft.draft_meta_description).slice(0, 180);
  const nextStatus = input.decision === 'approve' ? 'approved' : 'rejected';

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE ai_seo_drafts
       SET status = ?, draft_slug = ?, draft_title = ?, draft_meta_description = ?,
           decided_by_staff_id = ?, decided_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextStatus, finalSlug, finalTitle, finalMeta, principal.staffId, nowIso, draftId, principal.tenantId),
  ];

  if (input.decision === 'approve') {
    if (draft.target_type === 'menu_item' && draft.menu_item_id) {
      stmts.push(
        env.DB.prepare(
          `UPDATE menu_items
           SET seo_slug = ?, seo_title = ?, seo_meta_description = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(finalSlug, finalTitle, finalMeta, nowIso, draft.menu_item_id, principal.tenantId)
      );
    } else if (draft.target_type === 'business_profile') {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO tenant_seo_profiles (tenant_id, seo_title, meta_description, updated_by_staff_id, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(tenant_id) DO UPDATE SET
             seo_title = excluded.seo_title,
             meta_description = excluded.meta_description,
             updated_by_staff_id = excluded.updated_by_staff_id,
             updated_at = excluded.updated_at`
        ).bind(principal.tenantId, finalTitle, finalMeta, principal.staffId, nowIso)
      );
    }
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `seo.ai_draft_${nextStatus}`,
      resourceType: 'ai_seo_draft',
      resourceId: draftId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { targetType: draft.target_type, menuItemId: draft.menu_item_id, finalSlug },
    })
  );

  await env.DB.batch(stmts);
  return {
    id: draftId,
    status: nextStatus,
    targetType: draft.target_type,
    menuItemId: draft.menu_item_id,
    seoSlug: finalSlug,
    seoTitle: finalTitle,
    seoMetaDescription: finalMeta,
  };
}

export async function buildStorefrontSeoHeadHtml(
  env: AppEnv,
  tenant: PublicTenantRow,
  canonicalBaseUrl?: string
): Promise<string> {
  const profile = await getTenantSeoProfile(env, tenant.id as TenantId);
  const origin = canonicalBaseUrl ?? getTenantClientOrigin(tenant);
  const canonicalUrl = `${origin.replace(/\/+$/, '')}/`;
  const title = profile.seoTitle || `${tenant.business_name} — ${tenant.location}`;
  const description =
    profile.metaDescription ||
    `${tenant.business_name} in ${tenant.location}. ${tenant.motto || 'Browse our live catalog and order online.'}`.slice(0, 160);
  const robotsContent = profile.indexingEnabled ? 'index, follow' : 'noindex, nofollow';

  const schemaType =
    tenant.industry_mode === 'retail_pharmacy'
      ? 'Store'
      : tenant.industry_mode === 'salon_clinic'
        ? 'HealthAndBeautyBusiness'
        : tenant.industry_mode === 'fleet_property'
          ? 'LocalBusiness'
          : 'Restaurant';

  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': schemaType,
    name: tenant.business_name,
    description,
    url: canonicalUrl,
    currenciesAccepted: tenant.currency || 'KES',
    address: {
      '@type': 'PostalAddress',
      streetAddress: profile.streetAddress || tenant.location,
      addressLocality: profile.city || tenant.location,
      addressCountry: tenant.country_code || 'KE',
    },
  };
  if (profile.phonePublic) jsonLd.telephone = profile.phonePublic;
  if (profile.openingHoursText) jsonLd.openingHours = profile.openingHoursText;
  if (profile.ogImageUrl) jsonLd.image = profile.ogImageUrl;

  return [
    `<meta name="description" content="${escHtml(description)}" />`,
    `<meta name="robots" content="${robotsContent}" />`,
    `<link rel="canonical" href="${escHtml(canonicalUrl)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escHtml(title)}" />`,
    `<meta property="og:description" content="${escHtml(description)}" />`,
    `<meta property="og:url" content="${escHtml(canonicalUrl)}" />`,
    profile.ogImageUrl ? `<meta property="og:image" content="${escHtml(profile.ogImageUrl)}" />` : '',
    `<script type="application/ld+json">${safeJsonLd(jsonLd)}</script>`,
  ]
    .filter(Boolean)
    .join('\n  ');
}

export async function renderTenantRobotsTxt(
  env: AppEnv,
  tenant: PublicTenantRow,
  canonicalBaseUrl?: string
): Promise<string> {
  const profile = await getTenantSeoProfile(env, tenant.id as TenantId);
  const base = (canonicalBaseUrl ?? getTenantClientOrigin(tenant)).replace(/\/+$/, '');
  if (!profile.indexingEnabled) {
    return ['User-agent: *', 'Disallow: /', ''].join('\n');
  }
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /p/',
    'Disallow: /pos',
    'Disallow: /ops',
    'Disallow: /pay',
    'Disallow: /v1/',
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}

export async function renderTenantSitemapXml(
  env: AppEnv,
  tenant: PublicTenantRow,
  canonicalBaseUrl?: string
): Promise<string> {
  const base = (canonicalBaseUrl ?? getTenantClientOrigin(tenant)).replace(/\/+$/, '');
  const itemsRes = await env.DB.prepare(
    `SELECT id, sku, name, COALESCE(seo_slug, '') AS seo_slug, updated_at
     FROM menu_items
     WHERE tenant_id = ? AND available = 1
     ORDER BY name ASC
     LIMIT 500`
  )
    .bind(tenant.id)
    .all<{ id: string; sku: string; name: string; seo_slug: string; updated_at: string }>();

  const today = new Date().toISOString().slice(0, 10);
  const urls: string[] = [
    `  <url><loc>${escXml(`${base}/`)}</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>`,
  ];

  for (const item of itemsRes.results) {
    const itemKey = item.seo_slug.trim() || slugifySeo(`${item.name}-${item.sku}`);
    const lastMod = (item.updated_at || today).slice(0, 10);
    urls.push(
      `  <url><loc>${escXml(`${base}/p/${encodeURIComponent(itemKey)}`)}</loc><lastmod>${escXml(lastMod)}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
  ].join('\n');
}

export async function renderGoogleMerchantTsvFeed(
  env: AppEnv,
  tenant: PublicTenantRow
): Promise<{ filename: string; tsv: string }> {
  const origin = getTenantClientOrigin(tenant).replace(/\/+$/, '');
  const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
  const money = moneyConfigFromTenant(tenant);

  const itemsRes = await env.DB.prepare(
    `SELECT id, sku, category, name, description, image_url, price_kes, available,
            COALESCE(seo_slug, '') AS seo_slug, COALESCE(seo_meta_description, '') AS seo_meta_description
     FROM menu_items
     WHERE tenant_id = ?
     ORDER BY category ASC, name ASC
     LIMIT 1000`
  )
    .bind(tenant.id)
    .all<{
      id: string;
      sku: string;
      category: string;
      name: string;
      description: string;
      image_url: string;
      price_kes: number;
      available: number;
      seo_slug: string;
      seo_meta_description: string;
    }>();

  const header = [
    'id',
    'title',
    'description',
    'link',
    'image_link',
    'availability',
    'price',
    'brand',
    'condition',
    'product_type',
  ].join('\t');

  const lines = [header];
  for (const item of itemsRes.results) {
    const slug = item.seo_slug.trim() || slugifySeo(`${item.name}-${item.sku}`);
    const link = `${origin}/p/${encodeURIComponent(slug)}`;
    const imageLink =
      item.image_url && /^https:\/\//i.test(item.image_url)
        ? item.image_url.trim()
        : `${apiOrigin}/v1/visuals/product/${encodeURIComponent(tenant.slug)}/${encodeURIComponent(item.sku)}.png`;
    const desc = item.seo_meta_description || item.description || `${item.name} from ${tenant.business_name}`;
    const priceStr = `${formatDecimalAmount(item.price_kes, money.exponent)} ${money.currency}`;
    const availability = item.available === 1 ? 'in_stock' : 'out_of_stock';

    lines.push(
      [
        cleanTsvCell(item.sku || item.id),
        cleanTsvCell(item.name),
        cleanTsvCell(desc.slice(0, 500)),
        cleanTsvCell(link),
        cleanTsvCell(imageLink),
        availability,
        priceStr,
        cleanTsvCell(tenant.business_name),
        'new',
        cleanTsvCell(item.category),
      ].join('\t')
    );
  }

  return {
    filename: `${tenant.slug}-google-merchant.tsv`,
    tsv: lines.join('\n') + '\n',
  };
}

export async function renderProductSeoPage(
  env: AppEnv,
  tenant: PublicTenantRow,
  itemSlugOrSku: string,
  options?: { basePathPrefix?: string; canonicalOrigin?: string; visualViewerHtml?: string }
): Promise<string> {
  const rawLookup = decodeURIComponent(itemSlugOrSku).trim();
  const normalizedLookup = rawLookup.toLowerCase();

  const itemsRes = await env.DB.prepare(
    `SELECT id, sku, category, name, description, image_url, price_kes, available,
            COALESCE(seo_slug, '') AS seo_slug, COALESCE(seo_title, '') AS seo_title,
            COALESCE(seo_meta_description, '') AS seo_meta_description, updated_at
     FROM menu_items
     WHERE tenant_id = ?
     LIMIT 500`
  )
    .bind(tenant.id)
    .all<SeoMenuItemRow>();

  const item = itemsRes.results.find((row) => {
    const computedSlug = row.seo_slug.trim() || slugifySeo(`${row.name}-${row.sku}`);
    return (
      row.seo_slug.toLowerCase() === normalizedLookup ||
      computedSlug.toLowerCase() === normalizedLookup ||
      row.sku.toLowerCase() === normalizedLookup ||
      row.id.toLowerCase() === normalizedLookup
    );
  });

  if (!item) {
    throw new AppError(404, 'PRODUCT_NOT_FOUND', `Product '${rawLookup}' was not found in ${tenant.business_name}.`);
  }

  const profile = await getTenantSeoProfile(env, tenant.id as TenantId);
  const money = moneyConfigFromTenant(tenant);
  const priceDisplay = formatMoneyMinor(item.price_kes, money);
  const decimalPrice = formatDecimalAmount(item.price_kes, money.exponent);
  const itemSlug = item.seo_slug.trim() || slugifySeo(`${item.name}-${item.sku}`);
  const origin = (options?.canonicalOrigin ?? getTenantClientOrigin(tenant)).replace(/\/+$/, '');
  const prefix = (options?.basePathPrefix ?? '').replace(/\/+$/, '');
  const canonicalUrl = `${origin}${prefix}/p/${encodeURIComponent(itemSlug)}`;
  const homeHref = prefix ? `${prefix}` : '/';
  const apiOrigin = (env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com').replace(/\/+$/, '');
  const imageUrl =
    item.image_url && /^https:\/\//i.test(item.image_url)
      ? item.image_url.trim()
      : `${apiOrigin}/v1/visuals/product/${encodeURIComponent(tenant.slug)}/${encodeURIComponent(item.sku)}.png`;

  const pageTitle = item.seo_title || `${item.name} — ${priceDisplay} | ${tenant.business_name}`;
  const metaDesc =
    item.seo_meta_description ||
    item.description ||
    `${item.name} (${item.category}) at ${tenant.business_name} in ${tenant.location}. Price: ${priceDisplay}. Order directly online.`;
  const availabilityUrl = item.available === 1 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock';
  const robotsContent = profile.indexingEnabled ? 'index, follow' : 'noindex, nofollow';
  const accent = /^#[0-9a-fA-F]{6}$/.test(tenant.brand_accent) ? tenant.brand_accent : '#DC2626';

  const productJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: item.name,
    sku: item.sku,
    category: item.category,
    description: metaDesc,
    image: [imageUrl],
    brand: {
      '@type': 'Brand',
      name: tenant.business_name,
    },
    offers: {
      '@type': 'Offer',
      url: canonicalUrl,
      priceCurrency: money.currency,
      price: decimalPrice,
      availability: availabilityUrl,
      seller: {
        '@type': 'Organization',
        name: tenant.business_name,
      },
    },
  };

  const approvedVisualHtml =
    options?.visualViewerHtml ??
    (await buildApprovedProductVisualViewerHtml(env, tenant.id, item.id, item.name, imageUrl));

  const visualBlock =
    approvedVisualHtml ||
    `<div class="media-box"><img src="${escHtml(imageUrl)}" alt="${escHtml(item.name)}" loading="eager" /></div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escHtml(pageTitle)}</title>
  <meta name="description" content="${escHtml(metaDesc)}" />
  <meta name="robots" content="${robotsContent}" />
  <link rel="canonical" href="${escHtml(canonicalUrl)}" />
  <meta property="og:type" content="product" />
  <meta property="og:title" content="${escHtml(pageTitle)}" />
  <meta property="og:description" content="${escHtml(metaDesc)}" />
  <meta property="og:image" content="${escHtml(imageUrl)}" />
  <meta property="og:url" content="${escHtml(canonicalUrl)}" />
  <meta property="product:price:amount" content="${escHtml(decimalPrice)}" />
  <meta property="product:price:currency" content="${escHtml(money.currency)}" />
  <script type="application/ld+json">${safeJsonLd(productJsonLd)}</script>
  <style>
    :root { --bg:#07080C; --card:#141824; --border:rgba(255,255,255,.10); --text:#F8FAFC; --muted:#94A3B8; --accent:${accent}; --gold:#E5C07B; }
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,sans-serif; background:var(--bg); color:var(--text); line-height:1.55; }
    .wrap { max-width:940px; margin:0 auto; padding:22px 16px 56px; }
    .crumb { font-size:.84rem; color:var(--muted); margin-bottom:14px; }
    .crumb a { color:var(--gold); text-decoration:none; }
    .grid { display:grid; gap:20px; grid-template-columns:repeat(auto-fit,minmax(290px,1fr)); align-items:start; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:18px; padding:20px; }
    .media-box { border-radius:14px; overflow:hidden; background:#0F1320; border:1px solid var(--border); }
    .media-box img { display:block; width:100%; height:auto; object-fit:cover; }
    .cat { font-size:.76rem; text-transform:uppercase; letter-spacing:.08em; color:var(--gold); font-weight:700; }
    h1 { font-size:1.55rem; margin:6px 0 8px; }
    .price { font-size:1.45rem; font-weight:800; color:#86EFAC; margin:10px 0 12px; }
    .pill { display:inline-block; padding:4px 10px; border-radius:999px; font-size:.76rem; font-weight:700; background:rgba(34,197,94,.14); color:#86EFAC; border:1px solid rgba(34,197,94,.35); }
    .pill.out { background:rgba(239,68,68,.14); color:#FCA5A5; border-color:rgba(239,68,68,.35); }
    .desc { color:#CBD5E1; margin:14px 0 18px; font-size:.96rem; }
    .btn { display:inline-flex; align-items:center; justify-content:center; padding:12px 18px; border-radius:12px; background:var(--accent); color:#fff; font-weight:700; text-decoration:none; }
    .meta { margin-top:16px; font-size:.8rem; color:var(--muted); border-top:1px solid var(--border); padding-top:12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <nav class="crumb"><a href="${escHtml(homeHref)}">&larr; Back to ${escHtml(tenant.business_name)}</a> &bull; ${escHtml(item.category)}</nav>
    <main class="grid">
      <section class="card">${visualBlock}</section>
      <section class="card">
        <div class="cat">${escHtml(item.category)}</div>
        <h1>${escHtml(item.name)}</h1>
        <div class="price">${escHtml(priceDisplay)}</div>
        <span class="pill ${item.available === 1 ? '' : 'out'}">${item.available === 1 ? 'In Stock & Ready to Order' : 'Currently Out of Stock'}</span>
        <p class="desc">${escHtml(metaDesc)}</p>
        <a class="btn" href="${escHtml(homeHref)}">Order Now from ${escHtml(tenant.business_name)}</a>
        <div class="meta">
          <div>Item Code: <strong>${escHtml(item.sku)}</strong></div>
          <div>Seller: <strong>${escHtml(tenant.business_name)}</strong> &bull; ${escHtml(tenant.location)}</div>
        </div>
      </section>
    </main>
  </div>
</body>
</html>`;
}
