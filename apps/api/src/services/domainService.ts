import { renderSVG } from 'uqr';
import {
  asTenantId,
  buildDefaultClientHostname,
  isReservedPlatformHostname,
  sanitizeHostnameInput,
  type IndustryMode,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { moneyConfigFromTenant } from '../lib/countryProfiles.ts';
import { signRotatingDoorToken } from './doorService.ts';

export interface PublicTenantRow {
  id: string;
  slug: string;
  business_name: string;
  location: string;
  motto: string;
  brand_accent: string;
  latitude: number;
  longitude: number;
  geofence_radius_m: number;
  timezone: string;
  currency: string;
  wallet_class_id: string;
  wallet_issuer_id: string;
  door_qr_secret: string;
  kitchen_open: number;
  status: string;
  custom_hostname: string | null;
  domain_status: string;
  mpesa_shortcode: string;
  industry_mode?: IndustryMode;
  country_code?: string;
  money_exponent?: number;
  locale?: string;
  tax_label?: string;
  tax_rate_bps?: number;
  tax_inclusive?: number;
}

const ROTATION_WINDOW_MS = 120_000;

export function getTenantClientOrigin(
  tenant: { slug: string; custom_hostname?: string | null },
  baseDomain = '7starlabs.com'
): string {
  const host =
    tenant.custom_hostname && !isReservedPlatformHostname(tenant.custom_hostname)
      ? sanitizeHostnameInput(tenant.custom_hostname)
      : buildDefaultClientHostname(tenant.slug, baseDomain);
  return `https://${host}`;
}

export async function resolveTenantByHost(env: AppEnv, rawHost: string | undefined): Promise<PublicTenantRow | null> {
  if (!rawHost) return null;
  const hostname = sanitizeHostnameInput(rawHost);
  if (!hostname || isReservedPlatformHostname(hostname)) {
    return null;
  }
  const row = await env.DB.prepare(
    `SELECT id, slug, business_name, location, motto, brand_accent, latitude, longitude, geofence_radius_m,
            timezone, currency, wallet_class_id, wallet_issuer_id, door_qr_secret, kitchen_open, status,
            custom_hostname, domain_status, mpesa_shortcode,
            COALESCE(industry_mode, 'hospitality') AS industry_mode,
            country_code, money_exponent, locale, tax_label, tax_rate_bps, tax_inclusive
     FROM tenants
     WHERE custom_hostname = ? AND status = 'active'
     LIMIT 1`
  )
    .bind(hostname)
    .first<PublicTenantRow>();
  return row ?? null;
}

export async function resolveTenantBySlugOrHost(
  env: AppEnv,
  slug?: string,
  rawHost?: string
): Promise<PublicTenantRow> {
  if (slug && slug.trim()) {
    const cleanSlug = slug.trim().toLowerCase();
    const row = await env.DB.prepare(
      `SELECT id, slug, business_name, location, motto, brand_accent, latitude, longitude, geofence_radius_m,
              timezone, currency, wallet_class_id, wallet_issuer_id, door_qr_secret, kitchen_open, status,
              custom_hostname, domain_status, mpesa_shortcode,
              COALESCE(industry_mode, 'hospitality') AS industry_mode,
              country_code, money_exponent, locale, tax_label, tax_rate_bps, tax_inclusive
       FROM tenants
       WHERE slug = ? AND status = 'active'
       LIMIT 1`
    )
      .bind(cleanSlug)
      .first<PublicTenantRow>();
    if (!row) {
      throw new AppError(404, 'TENANT_NOT_FOUND', `Active venue '${cleanSlug}' was not found.`);
    }
    return row;
  }

  const byHost = await resolveTenantByHost(env, rawHost);
  if (!byHost) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'No active venue is mapped to this client subdomain.');
  }
  return byHost;
}

export async function getPublicVenueBundle(env: AppEnv, tenant: PublicTenantRow) {
  const tenantId = asTenantId(tenant.id);
  const [zonesRes, menuRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, capacity, tables_csv, sort_order
       FROM venue_zones
       WHERE tenant_id = ?
       ORDER BY sort_order ASC, name ASC`
    )
      .bind(tenantId)
      .all<{ id: string; name: string; capacity: number; tables_csv: string; sort_order: number }>(),
    env.DB.prepare(
      `SELECT id, sku, category, name, price_kes, station, available, stock_qty, low_stock_threshold
       FROM menu_items
       WHERE tenant_id = ? AND available = 1
       ORDER BY category ASC, name ASC`
    )
      .bind(tenantId)
      .all<{
        id: string;
        sku: string;
        category: string;
        name: string;
        price_kes: number;
        station: string;
        available: number;
        stock_qty: number | null;
        low_stock_threshold: number;
      }>(),
  ]);

  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  return {
    venue: {
      id: tenant.id,
      slug: tenant.slug,
      businessName: tenant.business_name,
      location: tenant.location,
      motto: tenant.motto,
      brandAccent: tenant.brand_accent,
      currency: tenant.currency,
      money: moneyConfigFromTenant(tenant),
      countryCode: tenant.country_code ?? 'KE',
      tax: {
        label: tenant.tax_label ?? 'VAT',
        rateBps: tenant.tax_rate_bps ?? 1600,
        inclusive: (tenant.tax_inclusive ?? 1) === 1,
      },
      kenyaPack: (tenant.country_code ?? 'KE') === 'KE',
      timezone: tenant.timezone,
      industryMode: tenant.industry_mode ?? 'hospitality',
      kitchenOpen: tenant.kitchen_open === 1,
      customHostname: tenant.custom_hostname ?? buildDefaultClientHostname(tenant.slug),
      domainStatus: tenant.domain_status || 'active',
      clientOrigin,
      mpesaShortcode: tenant.mpesa_shortcode || null,
      qrLinks: {
        hub: `${clientOrigin}/`,
        gateJoin: `${clientOrigin}/join`,
        sampleTableJoin: `${clientOrigin}/join?table=VIP-1`,
        reserveBooth: `${clientOrigin}/reserve`,
        payPortal: `${clientOrigin}/pay`,
        staffOps: `${clientOrigin}/ops`,
        staffPos: `${clientOrigin}/pos`,
      },
    },
    zones: zonesRes.results,
    menu: menuRes.results,
  };
}

export async function getPublicVipCardView(env: AppEnv, tenant: PublicTenantRow, cardCode: string) {
  const cleanCode = cardCode.trim().toUpperCase();
  const tenantId: TenantId = asTenantId(tenant.id);
  const guest = await env.DB.prepare(
    `SELECT id, full_name, card_code, birth_date, vip_tier, loyalty_points, loyalty_stamps, visits_count, total_spend_kes, active_table_label
     FROM guests
     WHERE tenant_id = ? AND card_code = ?
     LIMIT 1`
  )
    .bind(tenantId, cleanCode)
    .first<{
      id: string;
      full_name: string;
      card_code: string;
      birth_date: string;
      vip_tier: string;
      loyalty_points: number;
      loyalty_stamps: number;
      visits_count: number;
      total_spend_kes: number;
      active_table_label: string;
    }>();

  if (!guest) {
    throw new AppError(404, 'VIP_CARD_NOT_FOUND', `VIP card '${cleanCode}' was not found for ${tenant.business_name}.`);
  }

  const nowMs = Date.now();
  const slot = Math.floor(nowMs / ROTATION_WINDOW_MS);
  const sig = await signRotatingDoorToken(tenant.door_qr_secret, guest.card_code, slot);
  const expiresInSeconds = Math.ceil(((slot + 1) * ROTATION_WINDOW_MS - nowMs) / 1000);
  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  const verifyUrl = `${clientOrigin}/door?code=${encodeURIComponent(guest.card_code)}&t=${slot}&sig=${sig}`;
  const qrSvg = renderSVG(verifyUrl, {
    ecc: 'M',
    border: 2,
    pixelSize: 8,
    blackColor: '#0B0D12',
    whiteColor: '#FFFFFF',
  });
  const qrDataUri = `data:image/svg+xml;utf8,${encodeURIComponent(qrSvg)}`;

  return {
    venue: {
      slug: tenant.slug,
      businessName: tenant.business_name,
      location: tenant.location,
      motto: tenant.motto,
      brandAccent: tenant.brand_accent,
      clientOrigin,
    },
    guest: {
      fullName: guest.full_name,
      cardCode: guest.card_code,
      vipTier: guest.vip_tier,
      loyaltyPoints: guest.loyalty_points,
      loyaltyStamps: guest.loyalty_stamps,
      visitsCount: guest.visits_count,
      totalSpendKes: guest.total_spend_kes,
      activeTableLabel: guest.active_table_label,
      hasBirthdayOnFile: Boolean(guest.birth_date),
    },
    rotatingQr: {
      slot,
      sig,
      expiresInSeconds,
      rotationWindowSeconds: 120,
      verifyUrl,
      qrDataUri,
    },
    wallet: {
      supported: true,
      cardUrl: `${clientOrigin}/card/${encodeURIComponent(guest.card_code)}`,
      lockscreenNotificationsEnabled: Boolean(tenant.wallet_class_id || guest.birth_date),
    },
  };
}
