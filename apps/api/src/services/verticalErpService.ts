import {
  normalizePhoneE164,
  type AuthPrincipal,
  type IndustryMode,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { createOrder } from './orderLedgerService.ts';
import { computeQtyCostKes } from './stockErpService.ts';

export interface IndustryProfileConfig {
  mode: IndustryMode;
  label: string;
  badge: string;
  posTabLabel: string;
  kdsTabLabel: string;
  verticalTabLabel: string;
  locationInputLabel: string;
  locationPlaceholder: string;
  quickLocations: string[];
  guestOrderHeroTitle: string;
  guestOrderHeroSub: string;
  guestLocationLabel: string;
  guestBookingTabLabel: string;
}

export const INDUSTRY_PROFILES: Readonly<Record<IndustryMode, IndustryProfileConfig>> = {
  hospitality: {
    mode: 'hospitality',
    label: 'Hospitality (Lounge, Bar, Restaurant & Café)',
    badge: '🍸 Hospitality OS',
    posTabLabel: '⚡ Tap-POS & Tables',
    kdsTabLabel: '🍳 Kitchen & Bar',
    verticalTabLabel: '',
    locationInputLabel: 'Table / Zone',
    locationPlaceholder: 'e.g. VIP-4, Deck-2, Walk-In',
    quickLocations: ['Walk-In', 'Bar Counter', 'T-1', 'T-2', 'T-3', 'VIP-1', 'VIP-2', 'Deck-1'],
    guestOrderHeroTitle: 'Order straight to your table',
    guestOrderHeroSub: 'Tap items below, confirm your M-Pesa or Visa/Mastercard prompt, and our bar & kitchen dispatch immediately.',
    guestLocationLabel: 'Table or Zone Label',
    guestBookingTabLabel: 'VIP Booking',
  },
  retail_pharmacy: {
    mode: 'retail_pharmacy',
    label: 'Retail, Supermarket, Liquor Store & Pharmacy',
    badge: '🛒 Retail & Pharmacy OS',
    posTabLabel: '🛒 Barcode & Counter Till',
    kdsTabLabel: '📦 Packing & Dispatch',
    verticalTabLabel: '💊 Batches & Expiry (FEFO)',
    locationInputLabel: 'Channel / Counter',
    locationPlaceholder: 'e.g. Till 1, Click & Collect, Rider Delivery',
    quickLocations: ['Till 1', 'Till 2', 'Pharmacy Counter', 'Click & Collect', 'Rider Delivery', 'Wholesale Desk'],
    guestOrderHeroTitle: 'Order online for pickup or express rider delivery',
    guestOrderHeroSub: 'Add items to your basket, pay securely via M-Pesa or Visa/Mastercard, and receive instant dispatch updates.',
    guestLocationLabel: 'Pickup Counter or Delivery Address',
    guestBookingTabLabel: 'Prescription / Order Inquiry',
  },
  salon_clinic: {
    mode: 'salon_clinic',
    label: 'Salon, Barbershop, Spa & Medical/Dental Clinic',
    badge: '💈 Salon & Clinic OS',
    posTabLabel: '💈 Reception & Billing Desk',
    kdsTabLabel: '🩺 Active Rooms & Chairs',
    verticalTabLabel: '📅 Appointments & Specialists',
    locationInputLabel: 'Chair / Room',
    locationPlaceholder: 'e.g. Chair 1, Spa Suite A, Consult Room 2',
    quickLocations: ['Chair 1', 'Chair 2', 'Chair 3', 'Spa Suite A', 'Consult Room 1', 'Dental Suite 1', 'Walk-In'],
    guestOrderHeroTitle: 'Book or pay for treatments & consultations',
    guestOrderHeroSub: 'Select your treatment or package, settle effortlessly via M-Pesa or Card, and skip reception queues.',
    guestLocationLabel: 'Preferred Chair, Room, or Time Note',
    guestBookingTabLabel: 'Book Appointment',
  },
  fleet_property: {
    mode: 'fleet_property',
    label: 'Car Hire, Safari Tours, Equipment & Real Estate / BnB',
    badge: '🚗 Fleet, Tours & Property OS',
    posTabLabel: '🧾 Booking & Checkout Desk',
    kdsTabLabel: '🔑 Prep & Handover Queue',
    verticalTabLabel: '🚗 Fleet, Units & Bookings',
    locationInputLabel: 'Unit / Vehicle Ref',
    locationPlaceholder: 'e.g. KDP-441X, Suite B4, JKIA Pickup',
    quickLocations: ['Front Desk', 'JKIA Pickup', 'Westlands Yard', 'Unit Check-In', 'Safari Dispatch'],
    guestOrderHeroTitle: 'Reserve vehicles, safari packages & executive stays',
    guestOrderHeroSub: 'Select your vehicle, tour, or unit below and lock your reservation instantly via M-Pesa or Visa/Mastercard.',
    guestLocationLabel: 'Pickup Location or Check-In Note',
    guestBookingTabLabel: 'Reserve Dates',
  },
};

export function getIndustryProfile(mode?: string | null): IndustryProfileConfig {
  if (mode === 'retail_pharmacy' || mode === 'salon_clinic' || mode === 'fleet_property') {
    return INDUSTRY_PROFILES[mode];
  }
  return INDUSTRY_PROFILES.hospitality;
}

function parseTimeMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr ?? 0);
  const m = Number(mStr ?? 0);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    throw new AppError(400, 'INVALID_TIME', 'Start time must be a valid 24-hour HH:MM value.');
  }
  return h * 60 + m;
}

function diffCalendarDays(startYmd: string, endYmd: string): number {
  const startMs = Date.parse(`${startYmd}T00:00:00Z`);
  const endMs = Date.parse(`${endYmd}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    throw new AppError(400, 'INVALID_DATE_RANGE', 'endDate must be on or after startDate (YYYY-MM-DD).');
  }
  return Math.round((endMs - startMs) / 86_400_000);
}

function makeAssetMenuSku(assetCode: string): string {
  const clean = assetCode
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return `AST-${clean || 'UNIT'}`;
}

function makeServiceMenuSku(serviceName: string): string {
  const clean = serviceName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `SVC-${clean || 'TREATMENT'}`;
}

export async function getTenantIndustryMode(env: AppEnv, tenantId: TenantId): Promise<IndustryMode> {
  const row = await env.DB.prepare(`SELECT industry_mode FROM tenants WHERE id = ? LIMIT 1`)
    .bind(tenantId)
    .first<{ industry_mode?: string | null }>();
  return getIndustryProfile(row?.industry_mode).mode;
}

export async function updateTenantIndustryMode(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { industryMode: IndustryMode; seedStarterCatalogIfEmpty?: boolean },
  meta: RequestMeta
) {
  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`UPDATE tenants SET industry_mode = ?, updated_at = ? WHERE id = ?`).bind(
      input.industryMode,
      nowIso,
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'tenant.industry_mode_updated',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { industryMode: input.industryMode },
    }),
  ]);

  let seededResult: Awaited<ReturnType<typeof seedIndustryStarterBlueprint>> | null = null;
  if (input.seedStarterCatalogIfEmpty) {
    seededResult = await seedIndustryStarterBlueprint(env, principal, input.industryMode, meta);
  }

  return {
    industryMode: input.industryMode,
    profile: getIndustryProfile(input.industryMode),
    seeded: seededResult,
  };
}

/**
 * Seeds a non-destructive starter blueprint (catalog items, barcode stock/BOMs, or bookable fleet/property units)
 * for any of the 4 supported commercial industries in <1 second.
 */
export async function seedIndustryStarterBlueprint(
  env: AppEnv,
  principal: AuthPrincipal,
  industryMode: IndustryMode,
  meta: RequestMeta
) {
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  let catalogSeeded = 0;
  let stockSeeded = 0;
  let assetsSeeded = 0;

  const ensureCatalogAndStock = async (
    items: Array<{
      sku: string;
      barcode: string;
      category: string;
      name: string;
      description: string;
      priceKes: number;
      costKes: number;
      openingQty: number;
      parQty: number;
    }>
  ) => {
    for (const item of items) {
      const existingMenu = await env.DB.prepare(
        `SELECT id FROM menu_items WHERE tenant_id = ? AND UPPER(sku) = UPPER(?) LIMIT 1`
      )
        .bind(principal.tenantId, item.sku)
        .first<{ id: string }>();

      const menuId = existingMenu?.id ?? `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      if (!existingMenu) {
        catalogSeeded++;
        stmts.push(
          env.DB.prepare(
            `INSERT INTO menu_items (
              id, tenant_id, sku, category, name, description, price_kes, station, available, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'bar', 1, ?, ?)`
          ).bind(
            menuId,
            principal.tenantId,
            item.sku,
            item.category,
            item.name,
            item.description,
            item.priceKes,
            nowIso,
            nowIso
          )
        );
      }

      const stockCode = `STK-${item.sku}`;
      const existingStock = await env.DB.prepare(
        `SELECT id FROM stock_items WHERE tenant_id = ? AND UPPER(code) = UPPER(?) LIMIT 1`
      )
        .bind(principal.tenantId, stockCode)
        .first<{ id: string }>();

      const stockId = existingStock?.id ?? `stk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      if (!existingStock) {
        stockSeeded++;
        stmts.push(
          env.DB.prepare(
            `INSERT INTO stock_items (
              id, tenant_id, code, name, barcode, station, base_unit, pack_size,
              pack_cost_kes, retail_value_per_pack_kes, current_qty, par_level_qty, active, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'bar', 'unit', 1, ?, ?, ?, ?, 1, ?, ?)`
          ).bind(
            stockId,
            principal.tenantId,
            stockCode,
            item.name,
            item.barcode,
            item.costKes,
            item.priceKes,
            item.openingQty,
            item.parQty,
            nowIso,
            nowIso
          )
        );
        stmts.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO recipe_bom_items (
              id, tenant_id, menu_item_id, stock_item_id, qty_per_sale, created_at
            ) VALUES (?, ?, ?, ?, 1, ?)`
          ).bind(
            `bom_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
            principal.tenantId,
            menuId,
            stockId,
            nowIso
          )
        );
      }
    }
  };

  if (industryMode === 'retail_pharmacy') {
    await ensureCatalogAndStock([
      {
        sku: '6161100010014',
        barcode: '6161100010014',
        category: 'Pharmacy & OTC',
        name: 'Amoxicillin 500mg Capsules (Pack of 21)',
        description: 'Batch & FEFO expiry-tracked prescription pack',
        priceKes: 650,
        costKes: 380,
        openingQty: 40,
        parQty: 10,
      },
      {
        sku: '6161100010021',
        barcode: '6161100010021',
        category: 'Pharmacy & OTC',
        name: 'Panadol Advance 500mg (24 Tablets)',
        description: 'Fast-moving OTC analgesic pack',
        priceKes: 350,
        costKes: 210,
        openingQty: 60,
        parQty: 15,
      },
      {
        sku: '6161100010038',
        barcode: '6161100010038',
        category: 'Supermarket & FMCG',
        name: 'Organic Arabica Roast Coffee (500g)',
        description: 'Barcode-ready retail shelf pack',
        priceKes: 1150,
        costKes: 720,
        openingQty: 25,
        parQty: 6,
      },
      {
        sku: '6161100010045',
        barcode: '6161100010045',
        category: 'Medical Devices',
        name: 'Omron Digital Upper-Arm BP Monitor',
        description: 'Serialized medical home care device',
        priceKes: 6800,
        costKes: 4600,
        openingQty: 10,
        parQty: 3,
      },
    ]);
  } else if (industryMode === 'salon_clinic') {
    await ensureCatalogAndStock([
      {
        sku: 'SVC-KNOTLESS-BRAIDS',
        barcode: '',
        category: 'Hair & Braiding Studio',
        name: 'Knotless Box Braids (Full Session)',
        description: 'Includes wash, blow-dry, and styling',
        priceKes: 3500,
        costKes: 650,
        openingQty: 30,
        parQty: 8,
      },
      {
        sku: 'SVC-EXEC-FADE',
        barcode: '',
        category: 'Barbershop & Grooming',
        name: 'Executive Skin Fade & Hot Towel Shave',
        description: '45-min master barber grooming session',
        priceKes: 1200,
        costKes: 180,
        openingQty: 50,
        parQty: 10,
      },
      {
        sku: 'SVC-DENTAL-SCALE',
        barcode: '',
        category: 'Dental & Outpatient Clinic',
        name: 'Dental Consultation & Ultrasonic Scaling',
        description: 'Includes sterile single-use dental kit depletion',
        priceKes: 4500,
        costKes: 750,
        openingQty: 35,
        parQty: 10,
      },
      {
        sku: 'SVC-DEEP-SPA',
        barcode: '',
        category: 'Spa & Wellness',
        name: '60-Min Aromatherapy Deep Tissue Massage',
        description: 'Private spa suite session with essential oil BOM',
        priceKes: 5000,
        costKes: 550,
        openingQty: 40,
        parQty: 8,
      },
    ]);
  } else if (industryMode === 'fleet_property') {
    const sampleAssets: Array<{
      assetCode: string;
      name: string;
      assetCategory: 'vehicle' | 'safari_package' | 'property_unit' | 'equipment';
      rateKes: number;
      rateUnit: 'per_day' | 'per_night' | 'per_month' | 'fixed';
      specsSummary: string;
    }> = [
      {
        assetCode: 'KDP-441X',
        name: 'Toyota Land Cruiser Prado TX (4x4 Automatic)',
        assetCategory: 'vehicle',
        rateKes: 14500,
        rateUnit: 'per_day',
        specsSummary: '7-Seater Diesel • Comprehensive Insurance • GPS Tracked',
      },
      {
        assetCode: 'SAF-MARA-3D',
        name: '3-Day Maasai Mara Pop-Up Roof Safari Cruiser',
        assetCategory: 'safari_package',
        rateKes: 48000,
        rateUnit: 'fixed',
        specsSummary: 'Includes Driver-Guide, Fuel & Park Transfer',
      },
      {
        assetCode: 'UNIT-KILI-B4',
        name: 'Kilimani 2BR Executive Furnished Apartment',
        assetCategory: 'property_unit',
        rateKes: 9500,
        rateUnit: 'per_night',
        specsSummary: 'High-Speed Fiber • Backup Generator • Heated Pool',
      },
    ];

    for (const a of sampleAssets) {
      const existingAsset = await env.DB.prepare(
        `SELECT id FROM bookable_assets WHERE tenant_id = ? AND UPPER(asset_code) = UPPER(?) LIMIT 1`
      )
        .bind(principal.tenantId, a.assetCode)
        .first<{ id: string }>();

      if (!existingAsset) {
        assetsSeeded++;
        const assetId = `ast_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
        stmts.push(
          env.DB.prepare(
            `INSERT INTO bookable_assets (
              id, tenant_id, asset_code, name, asset_category, rate_kes, rate_unit,
              status, service_due_date, specs_summary, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'available', '', ?, ?, ?)`
          ).bind(
            assetId,
            principal.tenantId,
            a.assetCode,
            a.name,
            a.assetCategory,
            a.rateKes,
            a.rateUnit,
            a.specsSummary,
            nowIso,
            nowIso
          )
        );
      }

      const sku = makeAssetMenuSku(a.assetCode);
      const existingMenu = await env.DB.prepare(
        `SELECT id FROM menu_items WHERE tenant_id = ? AND UPPER(sku) = UPPER(?) LIMIT 1`
      )
        .bind(principal.tenantId, sku)
        .first<{ id: string }>();

      if (!existingMenu) {
        catalogSeeded++;
        stmts.push(
          env.DB.prepare(
            `INSERT INTO menu_items (
              id, tenant_id, sku, category, name, description, price_kes, station, available, created_at, updated_at
            ) VALUES (?, ?, ?, 'Fleet, Tours & Units', ?, ?, ?, 'bar', 1, ?, ?)`
          ).bind(
            `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
            principal.tenantId,
            sku,
            `${a.name} (${a.assetCode})`,
            `${a.specsSummary} [${a.rateUnit.replace('_', ' ')}]`,
            a.rateKes,
            nowIso,
            nowIso
          )
        );
      }
    }
  } else {
    await ensureCatalogAndStock([
      {
        sku: 'HSP-SIGNATURE-PLATTER',
        barcode: '',
        category: 'Kitchen Grill',
        name: 'Chef Signature Mbuzi Choma Platter',
        description: 'Served hot with ugali, kachumbari, and roast potatoes',
        priceKes: 2800,
        costKes: 980,
        openingQty: 25,
        parQty: 6,
      },
      {
        sku: 'HSP-HOUSE-DAWA',
        barcode: '',
        category: 'Cocktails & Bar',
        name: 'Classic Kenyan Dawa Cocktail',
        description: 'Fresh lime, wild honey, crushed ice, double spirit tot',
        priceKes: 850,
        costKes: 210,
        openingQty: 60,
        parQty: 12,
      },
    ]);
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'vertical.starter_blueprint_seeded',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { industryMode, catalogSeeded, stockSeeded, assetsSeeded },
    })
  );

  await env.DB.batch(stmts);

  return {
    industryMode,
    catalogSeeded,
    stockSeeded,
    assetsSeeded,
    message: `Seeded ${catalogSeeded} catalog item(s), ${stockSeeded} stock BOM(s), and ${assetsSeeded} bookable asset(s) for ${getIndustryProfile(industryMode).label}.`,
  };
}

// ===========================================================================
// 1. RETAIL, SUPERMARKET & PHARMACY: Barcode Cart Lookup + FEFO Lot/Expiry
// ===========================================================================
export async function lookupCatalogItemByBarcodeOrSku(
  env: AppEnv,
  tenantId: TenantId,
  rawCode: string
) {
  const code = rawCode.trim();
  if (!code) {
    throw new AppError(400, 'EMPTY_BARCODE', 'Scan or type a valid barcode or SKU.');
  }

  // 1) Try direct menu_items.sku match first
  let menu = await env.DB.prepare(
    `SELECT id, sku, category, name, price_kes, station, available
     FROM menu_items
     WHERE tenant_id = ? AND UPPER(sku) = UPPER(?)
     LIMIT 1`
  )
    .bind(tenantId, code)
    .first<{
      id: string;
      sku: string;
      category: string;
      name: string;
      price_kes: number;
      station: string;
      available: number;
    }>();

  let matchedStockId: string | null = null;

  // 1b) Match product_variants.barcode or product_variants.sku -> menu_items (Pack-Breaking & Size/Color Variants)
  if (!menu) {
    const variantJoin = await env.DB.prepare(
      `SELECT
         mi.id, mi.sku, mi.category, mi.name, mi.price_kes, mi.station, mi.available,
         pv.stock_item_id AS stock_id
       FROM product_variants pv
       JOIN menu_items mi ON mi.id = pv.menu_item_id AND mi.tenant_id = pv.tenant_id
       WHERE pv.tenant_id = ?
         AND ((pv.barcode != '' AND UPPER(pv.barcode) = UPPER(?)) OR UPPER(pv.sku) = UPPER(?))
       LIMIT 1`
    )
      .bind(tenantId, code, code)
      .first<{
        id: string;
        sku: string;
        category: string;
        name: string;
        price_kes: number;
        station: string;
        available: number;
        stock_id: string;
      }>();

    if (variantJoin) {
      matchedStockId = variantJoin.stock_id;
      menu = variantJoin;
    }
  }

  // 2) Otherwise match stock_items.barcode or stock_items.code -> recipe_bom_items -> menu_items
  if (!menu) {
    const stockJoin = await env.DB.prepare(
      `SELECT
         mi.id, mi.sku, mi.category, mi.name, mi.price_kes, mi.station, mi.available,
         si.id AS stock_id
       FROM stock_items si
       JOIN recipe_bom_items rb ON rb.stock_item_id = si.id AND rb.tenant_id = si.tenant_id
       JOIN menu_items mi ON mi.id = rb.menu_item_id AND mi.tenant_id = si.tenant_id
       WHERE si.tenant_id = ? AND si.active = 1
         AND (UPPER(si.barcode) = UPPER(?) OR UPPER(si.code) = UPPER(?))
       ORDER BY mi.available DESC, mi.price_kes ASC
       LIMIT 1`
    )
      .bind(tenantId, code, code)
      .first<{
        id: string;
        sku: string;
        category: string;
        name: string;
        price_kes: number;
        station: string;
        available: number;
        stock_id: string;
      }>();

    if (stockJoin) {
      matchedStockId = stockJoin.stock_id;
      menu = stockJoin;
    }
  }

  if (!menu) {
    throw new AppError(
      404,
      'BARCODE_NOT_FOUND',
      `No catalog item or barcoded stock SKU matched "${code}".`
    );
  }

  if (menu.available !== 1) {
    throw new AppError(
      409,
      'ITEM_UNAVAILABLE',
      `"${menu.name}" is currently marked unavailable / out of stock.`
    );
  }

  // Resolve any linked stock_item_ids to enforce Pharmacy / Retail FEFO expiry guardrails
  const linkedStocksRes = matchedStockId
    ? { results: [{ stock_item_id: matchedStockId }] }
    : await env.DB.prepare(
        `SELECT stock_item_id FROM recipe_bom_items WHERE tenant_id = ? AND menu_item_id = ?`
      )
        .bind(tenantId, menu.id)
        .all<{ stock_item_id: string }>();

  const stockIds = linkedStocksRes.results.map((r) => r.stock_item_id);
  let fefoBatch: {
    batchId: string;
    batchNumber: string;
    expiryDate: string;
    remainingQty: number;
    expiredLotsWarningCount: number;
  } | null = null;

  if (stockIds.length > 0) {
    const ph = stockIds.map(() => '?').join(', ');
    const batchesRes = await env.DB.prepare(
      `SELECT id, batch_number, expiry_date, remaining_qty
       FROM stock_lot_batches
       WHERE tenant_id = ? AND status = 'active' AND remaining_qty > 0
         AND stock_item_id IN (${ph})
       ORDER BY expiry_date ASC`
    )
      .bind(tenantId, ...stockIds)
      .all<{
        id: string;
        batch_number: string;
        expiry_date: string;
        remaining_qty: number;
      }>();

    if (batchesRes.results.length > 0) {
      const todayYmd = new Date().toISOString().slice(0, 10);
      const validLots = batchesRes.results.filter((b) => b.expiry_date >= todayYmd);
      const expiredLots = batchesRes.results.filter((b) => b.expiry_date < todayYmd);

      if (validLots.length === 0 && expiredLots.length > 0) {
        const worst = expiredLots[0]!;
        throw new AppError(
          409,
          'BATCH_EXPIRED_QUARANTINE',
          `SALE BLOCKED: All active stock batches for "${menu.name}" have EXPIRED (Lot ${worst.batch_number} expired on ${worst.expiry_date}). Quarantine the expired batch before selling.`
        );
      }

      if (validLots.length > 0) {
        const pick = validLots[0]!;
        fefoBatch = {
          batchId: pick.id,
          batchNumber: pick.batch_number,
          expiryDate: pick.expiry_date,
          remainingQty: pick.remaining_qty,
          expiredLotsWarningCount: expiredLots.length,
        };
      }
    }
  }

  return {
    scannedCode: code,
    menuItem: {
      id: menu.id,
      sku: menu.sku,
      category: menu.category,
      name: menu.name,
      priceKes: menu.price_kes,
      station: menu.station,
    },
    fefoBatch,
  };
}

export async function listStockLotBatches(env: AppEnv, tenantId: TenantId) {
  const todayYmd = new Date().toISOString().slice(0, 10);
  const in30dYmd = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  const res = await env.DB.prepare(
    `SELECT
       b.*,
       si.name AS stock_name,
       si.code AS stock_code,
       si.barcode AS stock_barcode,
       si.base_unit,
       si.pack_size,
       si.pack_cost_kes
     FROM stock_lot_batches b
     JOIN stock_items si ON si.id = b.stock_item_id AND si.tenant_id = b.tenant_id
     WHERE b.tenant_id = ?
     ORDER BY
       CASE WHEN b.status = 'active' THEN 0 ELSE 1 END ASC,
       b.expiry_date ASC`
  )
    .bind(tenantId)
    .all<{
      id: string;
      tenant_id: string;
      stock_item_id: string;
      batch_number: string;
      expiry_date: string;
      initial_qty: number;
      remaining_qty: number;
      status: 'active' | 'depleted' | 'expired_quarantined';
      supplier_ref: string;
      notes: string;
      created_at: string;
      stock_name: string;
      stock_code: string;
      stock_barcode: string;
      base_unit: string;
      pack_size: number;
      pack_cost_kes: number;
    }>();

  const batches = res.results.map((b) => {
    const daysUntilExpiry = Math.round(
      (Date.parse(`${b.expiry_date}T00:00:00Z`) - Date.parse(`${todayYmd}T00:00:00Z`)) / 86_400_000
    );
    const expiryState: 'expired' | 'expiring_30d' | 'healthy' | 'quarantined' | 'depleted' =
      b.status === 'expired_quarantined'
        ? 'quarantined'
        : b.status === 'depleted' || b.remaining_qty <= 0
          ? 'depleted'
          : b.expiry_date < todayYmd
            ? 'expired'
            : b.expiry_date <= in30dYmd
              ? 'expiring_30d'
              : 'healthy';

    return {
      id: b.id,
      stockItemId: b.stock_item_id,
      stockCode: b.stock_code,
      stockName: b.stock_name,
      barcode: b.stock_barcode ?? '',
      baseUnit: b.base_unit,
      batchNumber: b.batch_number,
      expiryDate: b.expiry_date,
      daysUntilExpiry,
      expiryState,
      initialQty: b.initial_qty,
      remainingQty: b.remaining_qty,
      status: b.status,
      atRiskCostKes: computeQtyCostKes(b.remaining_qty, b.pack_size, b.pack_cost_kes),
      supplierRef: b.supplier_ref,
      notes: b.notes,
      createdAt: b.created_at,
    };
  });

  return {
    todayYmd,
    summary: {
      activeCount: batches.filter((b) => b.status === 'active' && b.remainingQty > 0).length,
      expiredActiveCount: batches.filter((b) => b.expiryState === 'expired').length,
      expiring30dCount: batches.filter((b) => b.expiryState === 'expiring_30d').length,
      quarantinedCount: batches.filter((b) => b.expiryState === 'quarantined').length,
    },
    batches,
  };
}

export async function createStockLotBatch(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    stockItemId: string;
    batchNumber: string;
    expiryDate: string;
    quantity: number;
    supplierRef?: string;
    notes?: string;
    addRestockMovement?: boolean;
  },
  meta: RequestMeta
) {
  const stock = await env.DB.prepare(
    `SELECT id, code, name, base_unit, pack_size, pack_cost_kes, current_qty
     FROM stock_items WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`
  )
    .bind(input.stockItemId, principal.tenantId)
    .first<{
      id: string;
      code: string;
      name: string;
      base_unit: string;
      pack_size: number;
      pack_cost_kes: number;
      current_qty: number;
    }>();

  if (!stock) {
    throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Raw or barcoded stock item was not found.');
  }

  const cleanBatchNo = input.batchNumber.trim().toUpperCase();
  const existing = await env.DB.prepare(
    `SELECT id, initial_qty, remaining_qty FROM stock_lot_batches
     WHERE tenant_id = ? AND stock_item_id = ? AND UPPER(batch_number) = ? LIMIT 1`
  )
    .bind(principal.tenantId, stock.id, cleanBatchNo)
    .first<{ id: string; initial_qty: number; remaining_qty: number }>();

  const nowIso = new Date().toISOString();
  const batchId = existing?.id ?? `lot_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const stmts: D1PreparedStatement[] = [];

  if (existing) {
    stmts.push(
      env.DB.prepare(
        `UPDATE stock_lot_batches
         SET initial_qty = initial_qty + ?, remaining_qty = remaining_qty + ?,
             expiry_date = ?, status = 'active', supplier_ref = ?, notes = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(
        input.quantity,
        input.quantity,
        input.expiryDate,
        input.supplierRef ?? '',
        input.notes ?? '',
        nowIso,
        existing.id,
        principal.tenantId
      )
    );
  } else {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO stock_lot_batches (
          id, tenant_id, stock_item_id, batch_number, expiry_date, initial_qty, remaining_qty,
          status, supplier_ref, notes, created_by_staff_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
      ).bind(
        batchId,
        principal.tenantId,
        stock.id,
        cleanBatchNo,
        input.expiryDate,
        input.quantity,
        input.quantity,
        input.supplierRef ?? '',
        input.notes ?? '',
        principal.staffId,
        nowIso,
        nowIso
      )
    );
  }

  if (input.addRestockMovement !== false) {
    const beforeQty = Number(stock.current_qty);
    const afterQty = beforeQty + input.quantity;
    const costKes = computeQtyCostKes(input.quantity, stock.pack_size, stock.pack_cost_kes);
    stmts.push(
      env.DB.prepare(
        `UPDATE stock_items SET current_qty = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
      ).bind(afterQty, nowIso, stock.id, principal.tenantId),
      env.DB.prepare(
        `INSERT INTO stock_movements (
          id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
          unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
        ) VALUES (?, ?, ?, 'restock', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        principal.tenantId,
        stock.id,
        input.quantity,
        beforeQty,
        afterQty,
        costKes,
        batchId,
        `Received Lot ${cleanBatchNo} (Exp ${input.expiryDate})`,
        principal.staffId,
        nowIso
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'vertical.lot_batch_recorded',
      resourceType: 'stock_lot_batch',
      resourceId: batchId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        stockItemId: stock.id,
        batchNumber: cleanBatchNo,
        expiryDate: input.expiryDate,
        quantity: input.quantity,
      },
    })
  );

  await env.DB.batch(stmts);

  return {
    batchId,
    stockItemId: stock.id,
    stockName: stock.name,
    batchNumber: cleanBatchNo,
    expiryDate: input.expiryDate,
    quantityAdded: input.quantity,
  };
}

export async function quarantineStockLotBatch(
  env: AppEnv,
  principal: AuthPrincipal,
  batchId: string,
  reason: string,
  meta: RequestMeta
) {
  const row = await env.DB.prepare(
    `SELECT
       b.id, b.stock_item_id, b.batch_number, b.expiry_date, b.remaining_qty, b.status,
       si.name AS stock_name, si.current_qty, si.pack_size, si.pack_cost_kes, si.base_unit
     FROM stock_lot_batches b
     JOIN stock_items si ON si.id = b.stock_item_id AND si.tenant_id = b.tenant_id
     WHERE b.id = ? AND b.tenant_id = ? LIMIT 1`
  )
    .bind(batchId, principal.tenantId)
    .first<{
      id: string;
      stock_item_id: string;
      batch_number: string;
      expiry_date: string;
      remaining_qty: number;
      status: string;
      stock_name: string;
      current_qty: number;
      pack_size: number;
      pack_cost_kes: number;
      base_unit: string;
    }>();

  if (!row) {
    throw new AppError(404, 'LOT_BATCH_NOT_FOUND', 'Batch/lot record was not found.');
  }
  if (row.status === 'expired_quarantined') {
    return {
      alreadyQuarantined: true,
      batchId: row.id,
      batchNumber: row.batch_number,
      deductedQty: 0,
      wastageCostKes: 0,
    };
  }

  const nowIso = new Date().toISOString();
  const deductQty = Math.max(0, Math.min(Number(row.current_qty), Number(row.remaining_qty)));
  const beforeQty = Number(row.current_qty);
  const afterQty = beforeQty - deductQty;
  const wastageCostKes = computeQtyCostKes(deductQty, row.pack_size, row.pack_cost_kes);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE stock_lot_batches
       SET status = 'expired_quarantined', remaining_qty = 0, notes = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(reason, nowIso, row.id, principal.tenantId),
  ];

  if (deductQty > 0) {
    stmts.push(
      env.DB.prepare(
        `UPDATE stock_items SET current_qty = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
      ).bind(afterQty, nowIso, row.stock_item_id, principal.tenantId),
      env.DB.prepare(
        `INSERT INTO stock_movements (
          id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
          unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
        ) VALUES (?, ?, ?, 'wastage', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        principal.tenantId,
        row.stock_item_id,
        -deductQty,
        beforeQty,
        afterQty,
        wastageCostKes,
        row.id,
        `Quarantined Lot ${row.batch_number} (Exp ${row.expiry_date}): ${reason}`,
        principal.staffId,
        nowIso
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'vertical.lot_batch_quarantined',
      resourceType: 'stock_lot_batch',
      resourceId: row.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        batchNumber: row.batch_number,
        stockName: row.stock_name,
        deductedQty: deductQty,
        wastageCostKes,
        reason,
      },
    })
  );

  await env.DB.batch(stmts);

  return {
    alreadyQuarantined: false,
    batchId: row.id,
    batchNumber: row.batch_number,
    stockName: row.stock_name,
    deductedQty: deductQty,
    wastageCostKes,
    message: `Quarantined Lot ${row.batch_number} (${row.stock_name}) and wrote off ${deductQty} ${row.base_unit} (KES ${wastageCostKes.toLocaleString()}).`,
  };
}

// ===========================================================================
// 2. SALON, BARBERSHOP, SPA & MEDICAL/DENTAL CLINIC: Appointments & Rooms
// ===========================================================================
export async function listServiceAppointments(
  env: AppEnv,
  tenantId: TenantId,
  dateFilter?: string
) {
  const cleanDate = dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter) ? dateFilter : '';
  const res = cleanDate
    ? await env.DB.prepare(
        `SELECT
           a.*,
           o.order_ref AS linked_order_ref,
           o.status AS linked_order_status,
           o.paid_kes AS linked_order_paid_kes
         FROM service_appointments a
         LEFT JOIN orders o ON o.id = a.linked_order_id AND o.tenant_id = a.tenant_id
         WHERE a.tenant_id = ? AND a.appointment_date = ?
         ORDER BY a.start_time ASC`
      )
        .bind(tenantId, cleanDate)
        .all<Record<string, unknown>>()
    : await env.DB.prepare(
        `SELECT
           a.*,
           o.order_ref AS linked_order_ref,
           o.status AS linked_order_status,
           o.paid_kes AS linked_order_paid_kes
         FROM service_appointments a
         LEFT JOIN orders o ON o.id = a.linked_order_id AND o.tenant_id = a.tenant_id
         WHERE a.tenant_id = ?
         ORDER BY a.appointment_date DESC, a.start_time ASC
         LIMIT 120`
      )
        .bind(tenantId)
        .all<Record<string, unknown>>();

  return {
    appointments: res.results,
  };
}

export async function createServiceAppointment(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    clientName: string;
    clientPhone: string;
    serviceMenuItemId?: string;
    serviceName?: string;
    priceKes?: number;
    specialistStaffId?: string;
    specialistName: string;
    roomOrChair: string;
    appointmentDate: string;
    startTime: string;
    durationMins: number;
    notes?: string;
    createPayFirstOrder?: boolean;
  },
  meta: RequestMeta
) {
  const startMin = parseTimeMinutes(input.startTime);
  const endMin = startMin + input.durationMins;
  const cleanPhone = normalizePhoneE164(input.clientPhone);

  // Check specialist OR room/chair overlap on the same calendar date
  const sameDayRes = await env.DB.prepare(
    `SELECT appointment_ref, specialist_name, room_or_chair, start_time, duration_mins
     FROM service_appointments
     WHERE tenant_id = ? AND appointment_date = ? AND status IN ('scheduled', 'in_progress')`
  )
    .bind(principal.tenantId, input.appointmentDate)
    .all<{
      appointment_ref: string;
      specialist_name: string;
      room_or_chair: string;
      start_time: string;
      duration_mins: number;
    }>();

  for (const existing of sameDayRes.results) {
    const exStart = parseTimeMinutes(existing.start_time);
    const exEnd = exStart + Number(existing.duration_mins);
    const overlapsTime = exStart < endMin && exEnd > startMin;
    if (!overlapsTime) continue;

    const sameSpecialist =
      existing.specialist_name.trim().toLowerCase() === input.specialistName.trim().toLowerCase();
    const sameRoom =
      existing.room_or_chair.trim().toLowerCase() === input.roomOrChair.trim().toLowerCase();

    if (sameSpecialist || sameRoom) {
      throw new AppError(
        409,
        'APPOINTMENT_SLOT_TAKEN',
        `Schedule conflict with ${existing.appointment_ref} (${existing.start_time}, ${existing.duration_mins} mins) on ${sameSpecialist ? existing.specialist_name : existing.room_or_chair}.`
      );
    }
  }

  // Resolve service catalog item (or auto-create so Pay-First billing & eTIMS work seamlessly)
  let resolvedMenuId = input.serviceMenuItemId ?? '';
  let resolvedServiceName = (input.serviceName ?? '').trim();
  let resolvedPriceKes = input.priceKes ?? 0;

  if (resolvedMenuId) {
    const m = await env.DB.prepare(
      `SELECT id, name, price_kes FROM menu_items WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(resolvedMenuId, principal.tenantId)
      .first<{ id: string; name: string; price_kes: number }>();
    if (!m) {
      throw new AppError(404, 'SERVICE_ITEM_NOT_FOUND', 'Selected treatment/service SKU was not found.');
    }
    resolvedServiceName = m.name;
    resolvedPriceKes = input.priceKes ?? m.price_kes;
  } else {
    if (!resolvedServiceName || resolvedPriceKes < 50) {
      throw new AppError(
        400,
        'MISSING_SERVICE_DETAILS',
        'Provide either serviceMenuItemId or both serviceName and priceKes (>= 50 KES).'
      );
    }
    const sku = makeServiceMenuSku(resolvedServiceName);
    const existingMenu = await env.DB.prepare(
      `SELECT id FROM menu_items WHERE tenant_id = ? AND UPPER(sku) = UPPER(?) LIMIT 1`
    )
      .bind(principal.tenantId, sku)
      .first<{ id: string }>();

    if (existingMenu) {
      resolvedMenuId = existingMenu.id;
    } else {
      resolvedMenuId = `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO menu_items (
          id, tenant_id, sku, category, name, description, price_kes, station, available, created_at, updated_at
        ) VALUES (?, ?, ?, 'Treatments & Consultations', ?, 'Specialist appointment service', ?, 'bar', 1, ?, ?)`
      )
        .bind(resolvedMenuId, principal.tenantId, sku, resolvedServiceName, resolvedPriceKes, nowIso, nowIso)
        .run();
    }
  }

  const apptNum = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 10000) % 90000) + 10000;
  const appointmentRef = `APT-${apptNum}`;
  const appointmentId = `apt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  let linkedOrderId: string | null = null;
  let linkedOrderRef: string | null = null;

  if (input.createPayFirstOrder !== false && resolvedMenuId) {
    const billingPrincipal: AuthPrincipal = input.specialistStaffId
      ? { ...principal, staffId: input.specialistStaffId as AuthPrincipal['staffId'] }
      : principal;
    const ord = await createOrder(
      env,
      billingPrincipal,
      {
        idempotencyKey: `apt_ord_${appointmentId}`,
        tableLabel: `${input.roomOrChair} • ${input.specialistName}`.slice(0, 48),
        guestName: input.clientName,
        guestPhone: cleanPhone,
        items: [
          {
            menuItemId: resolvedMenuId,
            quantity: 1,
            notes: `${appointmentRef} (${input.appointmentDate} ${input.startTime})`,
          },
        ],
      },
      meta
    );
    linkedOrderId = ord.order.id;
    linkedOrderRef = ord.order.order_ref;
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO service_appointments (
        id, tenant_id, appointment_ref, client_name, client_phone, service_menu_item_id,
        service_name, price_kes, specialist_staff_id, specialist_name, room_or_chair,
        appointment_date, start_time, duration_mins, status, linked_order_id, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`
    ).bind(
      appointmentId,
      principal.tenantId,
      appointmentRef,
      input.clientName,
      cleanPhone,
      resolvedMenuId || null,
      resolvedServiceName,
      resolvedPriceKes,
      input.specialistStaffId || null,
      input.specialistName,
      input.roomOrChair,
      input.appointmentDate,
      input.startTime,
      input.durationMins,
      linkedOrderId,
      input.notes ?? '',
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'vertical.appointment_created',
      resourceType: 'service_appointment',
      resourceId: appointmentId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        appointmentRef,
        specialistName: input.specialistName,
        roomOrChair: input.roomOrChair,
        appointmentDate: input.appointmentDate,
        startTime: input.startTime,
        priceKes: resolvedPriceKes,
        linkedOrderRef,
      },
    }),
  ]);

  return {
    id: appointmentId,
    appointmentRef,
    clientName: input.clientName,
    clientPhone: cleanPhone,
    serviceName: resolvedServiceName,
    priceKes: resolvedPriceKes,
    specialistName: input.specialistName,
    roomOrChair: input.roomOrChair,
    appointmentDate: input.appointmentDate,
    startTime: input.startTime,
    durationMins: input.durationMins,
    status: 'scheduled' as const,
    linkedOrderId,
    linkedOrderRef,
  };
}

export async function updateServiceAppointmentStatus(
  env: AppEnv,
  principal: AuthPrincipal,
  appointmentId: string,
  input: { status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | 'no_show'; notes?: string },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, appointment_ref, notes, linked_order_id FROM service_appointments WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(appointmentId, principal.tenantId)
    .first<{ id: string; appointment_ref: string; notes: string; linked_order_id: string | null }>();

  if (!existing) {
    throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment was not found.');
  }

  const nowIso = new Date().toISOString();
  const nextNotes = input.notes !== undefined ? input.notes : existing.notes;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE service_appointments SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
    ).bind(input.status, nextNotes, nowIso, existing.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'vertical.appointment_status_updated',
      resourceType: 'service_appointment',
      resourceId: existing.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { appointmentRef: existing.appointment_ref, status: input.status },
    }),
  ]);

  return {
    id: existing.id,
    appointmentRef: existing.appointment_ref,
    status: input.status,
    linkedOrderId: existing.linked_order_id,
  };
}

// ===========================================================================
// 3. CAR HIRE, SAFARI TOURS & REAL ESTATE / BnB: Assets & Date-Range Bookings
// ===========================================================================
export async function listBookableAssetsAndBookings(env: AppEnv, tenantId: TenantId) {
  const [assetsRes, bookingsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM bookable_assets WHERE tenant_id = ? ORDER BY asset_category ASC, name ASC`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         b.*,
         a.asset_code,
         a.name AS asset_name,
         a.asset_category,
         a.rate_unit,
         o.order_ref AS linked_order_ref,
         o.status AS linked_order_status,
         o.paid_kes AS linked_order_paid_kes
       FROM asset_bookings b
       JOIN bookable_assets a ON a.id = b.asset_id AND a.tenant_id = b.tenant_id
       LEFT JOIN orders o ON o.id = b.linked_order_id AND o.tenant_id = b.tenant_id
       WHERE b.tenant_id = ?
       ORDER BY b.start_date DESC, b.created_at DESC
       LIMIT 120`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
  ]);

  return {
    assets: assetsRes.results,
    bookings: bookingsRes.results,
  };
}

export async function upsertBookableAsset(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    assetCode: string;
    name: string;
    assetCategory: 'vehicle' | 'safari_package' | 'property_unit' | 'equipment';
    rateKes: number;
    rateUnit: 'per_day' | 'per_night' | 'per_month' | 'fixed';
    status: 'available' | 'booked' | 'maintenance' | 'inactive';
    serviceDueDate?: string;
    specsSummary?: string;
  },
  meta: RequestMeta
) {
  const cleanCode = input.assetCode.trim().toUpperCase();
  const existing = await env.DB.prepare(
    `SELECT id FROM bookable_assets WHERE tenant_id = ? AND UPPER(asset_code) = ? LIMIT 1`
  )
    .bind(principal.tenantId, cleanCode)
    .first<{ id: string }>();

  const nowIso = new Date().toISOString();
  const assetId = existing?.id ?? `ast_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const stmts: D1PreparedStatement[] = [];

  if (existing) {
    stmts.push(
      env.DB.prepare(
        `UPDATE bookable_assets
         SET name = ?, asset_category = ?, rate_kes = ?, rate_unit = ?, status = ?,
             service_due_date = ?, specs_summary = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(
        input.name,
        input.assetCategory,
        input.rateKes,
        input.rateUnit,
        input.status,
        input.serviceDueDate ?? '',
        input.specsSummary ?? '',
        nowIso,
        assetId,
        principal.tenantId
      )
    );
  } else {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO bookable_assets (
          id, tenant_id, asset_code, name, asset_category, rate_kes, rate_unit,
          status, service_due_date, specs_summary, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        assetId,
        principal.tenantId,
        cleanCode,
        input.name,
        input.assetCategory,
        input.rateKes,
        input.rateUnit,
        input.status,
        input.serviceDueDate ?? '',
        input.specsSummary ?? '',
        nowIso,
        nowIso
      )
    );
  }

  // Auto-sync a payable catalog SKU so M-Pesa STK Push, Visa/Mastercard Pay@Table, and KRA eTIMS work natively
  const sku = makeAssetMenuSku(cleanCode);
  const existingMenu = await env.DB.prepare(
    `SELECT id FROM menu_items WHERE tenant_id = ? AND UPPER(sku) = ? LIMIT 1`
  )
    .bind(principal.tenantId, sku)
    .first<{ id: string }>();

  const availableInt = input.status === 'inactive' || input.status === 'maintenance' ? 0 : 1;
  const menuTitle = `${input.name} (${cleanCode})`;
  const menuDesc = `${input.specsSummary ?? ''} [${input.rateUnit.replace('_', ' ')}]`.trim();

  if (existingMenu) {
    stmts.push(
      env.DB.prepare(
        `UPDATE menu_items
         SET name = ?, description = ?, price_kes = ?, available = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(menuTitle, menuDesc, input.rateKes, availableInt, nowIso, existingMenu.id, principal.tenantId)
    );
  } else {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO menu_items (
          id, tenant_id, sku, category, name, description, price_kes, station, available, created_at, updated_at
        ) VALUES (?, ?, ?, 'Fleet, Tours & Units', ?, ?, ?, 'bar', ?, ?, ?)`
      ).bind(
        `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        principal.tenantId,
        sku,
        menuTitle,
        menuDesc,
        input.rateKes,
        availableInt,
        nowIso,
        nowIso
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: existing ? 'vertical.asset_updated' : 'vertical.asset_created',
      resourceType: 'bookable_asset',
      resourceId: assetId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        assetCode: cleanCode,
        assetCategory: input.assetCategory,
        rateKes: input.rateKes,
        rateUnit: input.rateUnit,
        status: input.status,
      },
    })
  );

  await env.DB.batch(stmts);

  return {
    id: assetId,
    assetCode: cleanCode,
    catalogSku: sku,
    name: input.name,
    assetCategory: input.assetCategory,
    rateKes: input.rateKes,
    rateUnit: input.rateUnit,
    status: input.status,
  };
}

export async function createAssetBooking(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    assetId: string;
    clientName: string;
    clientPhone: string;
    clientIdNumber?: string;
    startDate: string;
    endDate: string;
    notes?: string;
    createPayFirstOrder?: boolean;
  },
  meta: RequestMeta
) {
  const asset = await env.DB.prepare(
    `SELECT id, asset_code, name, asset_category, rate_kes, rate_unit, status
     FROM bookable_assets WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(input.assetId, principal.tenantId)
    .first<{
      id: string;
      asset_code: string;
      name: string;
      asset_category: string;
      rate_kes: number;
      rate_unit: 'per_day' | 'per_night' | 'per_month' | 'fixed';
      status: string;
    }>();

  if (!asset) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Vehicle, tour package, or property unit was not found.');
  }
  if (asset.status === 'maintenance' || asset.status === 'inactive') {
    throw new AppError(
      409,
      'ASSET_IN_MAINTENANCE',
      `${asset.name} (${asset.asset_code}) is currently marked '${asset.status}' and cannot be booked.`
    );
  }

  const spanDays = diffCalendarDays(input.startDate, input.endDate);
  const cleanPhone = normalizePhoneE164(input.clientPhone);

  // Overlap check:
  // - per_night (BnB/Hotel): checkout morning allows same-day checkin (`start_date < endDate AND end_date > startDate`, with min 1 night)
  // - per_day / per_month / fixed (Car Hire / Equipment): inclusive calendar dates (`start_date <= endDate AND end_date >= startDate`)
  const conflict =
    asset.rate_unit === 'per_night' && spanDays >= 1
      ? await env.DB.prepare(
          `SELECT booking_ref, start_date, end_date FROM asset_bookings
           WHERE tenant_id = ? AND asset_id = ? AND status IN ('reserved', 'active_checked_out')
             AND start_date < ? AND end_date > ?
           LIMIT 1`
        )
          .bind(principal.tenantId, asset.id, input.endDate, input.startDate)
          .first<{ booking_ref: string; start_date: string; end_date: string }>()
      : await env.DB.prepare(
          `SELECT booking_ref, start_date, end_date FROM asset_bookings
           WHERE tenant_id = ? AND asset_id = ? AND status IN ('reserved', 'active_checked_out')
             AND start_date <= ? AND end_date >= ?
           LIMIT 1`
        )
          .bind(principal.tenantId, asset.id, input.endDate, input.startDate)
          .first<{ booking_ref: string; start_date: string; end_date: string }>();

  if (conflict) {
    throw new AppError(
      409,
      'ASSET_DATES_UNAVAILABLE',
      `${asset.name} (${asset.asset_code}) is already booked under ${conflict.booking_ref} (${conflict.start_date} to ${conflict.end_date}).`
    );
  }

  const unitsCount =
    asset.rate_unit === 'fixed'
      ? 1
      : asset.rate_unit === 'per_month'
        ? Math.max(1, Math.ceil((spanDays + 1) / 30))
        : asset.rate_unit === 'per_night'
          ? Math.max(1, spanDays)
          : spanDays + 1;

  const totalKes = unitsCount * asset.rate_kes;
  const bkgNum = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 10000) % 90000) + 10000;
  const bookingRef = `BKG-${bkgNum}`;
  const bookingId = `abk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;

  let linkedOrderId: string | null = null;
  let linkedOrderRef: string | null = null;

  if (input.createPayFirstOrder !== false) {
    const sku = makeAssetMenuSku(asset.asset_code);
    let menu = await env.DB.prepare(
      `SELECT id, available FROM menu_items WHERE tenant_id = ? AND UPPER(sku) = ? LIMIT 1`
    )
      .bind(principal.tenantId, sku)
      .first<{ id: string; available: number }>();

    if (!menu) {
      const mId = `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO menu_items (
          id, tenant_id, sku, category, name, description, price_kes, station, available, created_at, updated_at
        ) VALUES (?, ?, ?, 'Fleet, Tours & Units', ?, 'Bookable unit/vehicle', ?, 'bar', 1, ?, ?)`
      )
        .bind(mId, principal.tenantId, sku, `${asset.name} (${asset.asset_code})`, asset.rate_kes, nowIso, nowIso)
        .run();
      menu = { id: mId, available: 1 };
    } else if (menu.available !== 1) {
      await env.DB.prepare(`UPDATE menu_items SET available = 1 WHERE id = ? AND tenant_id = ?`)
        .bind(menu.id, principal.tenantId)
        .run();
    }

    const ord = await createOrder(
      env,
      principal,
      {
        idempotencyKey: `ast_ord_${bookingId}`,
        tableLabel: `${asset.asset_code}`.slice(0, 48),
        guestName: input.clientName,
        guestPhone: cleanPhone,
        items: [
          {
            menuItemId: menu.id,
            quantity: unitsCount,
            notes: `${bookingRef}: ${input.startDate} -> ${input.endDate}`,
          },
        ],
      },
      meta
    );
    linkedOrderId = ord.order.id;
    linkedOrderRef = ord.order.order_ref;
  }

  const nowIso = new Date().toISOString();
  const todayYmd = nowIso.slice(0, 10);
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO asset_bookings (
        id, tenant_id, booking_ref, asset_id, client_name, client_phone, client_id_number,
        start_date, end_date, units_count, total_kes, deposit_paid_kes, status,
        linked_order_id, notes, created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'reserved', ?, ?, ?, ?, ?)`
    ).bind(
      bookingId,
      principal.tenantId,
      bookingRef,
      asset.id,
      input.clientName,
      cleanPhone,
      input.clientIdNumber ?? '',
      input.startDate,
      input.endDate,
      unitsCount,
      totalKes,
      linkedOrderId,
      input.notes ?? '',
      principal.staffId,
      nowIso,
      nowIso
    ),
  ];

  if (input.startDate <= todayYmd && input.endDate >= todayYmd) {
    stmts.push(
      env.DB.prepare(`UPDATE bookable_assets SET status = 'booked', updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
        nowIso,
        asset.id,
        principal.tenantId
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'vertical.asset_booking_created',
      resourceType: 'asset_booking',
      resourceId: bookingId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        bookingRef,
        assetCode: asset.asset_code,
        startDate: input.startDate,
        endDate: input.endDate,
        unitsCount,
        totalKes,
        linkedOrderRef,
      },
    })
  );

  await env.DB.batch(stmts);

  return {
    id: bookingId,
    bookingRef,
    assetId: asset.id,
    assetCode: asset.asset_code,
    assetName: asset.name,
    clientName: input.clientName,
    clientPhone: cleanPhone,
    startDate: input.startDate,
    endDate: input.endDate,
    unitsCount,
    totalKes,
    status: 'reserved' as const,
    linkedOrderId,
    linkedOrderRef,
  };
}

export async function updateAssetBookingStatus(
  env: AppEnv,
  principal: AuthPrincipal,
  bookingId: string,
  input: { status: 'reserved' | 'active_checked_out' | 'returned_closed' | 'cancelled'; notes?: string },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, booking_ref, asset_id, notes, linked_order_id
     FROM asset_bookings WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(bookingId, principal.tenantId)
    .first<{
      id: string;
      booking_ref: string;
      asset_id: string;
      notes: string;
      linked_order_id: string | null;
    }>();

  if (!existing) {
    throw new AppError(404, 'ASSET_BOOKING_NOT_FOUND', 'Asset booking was not found.');
  }

  const nowIso = new Date().toISOString();
  const nextNotes = input.notes !== undefined ? input.notes : existing.notes;
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE asset_bookings SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
    ).bind(input.status, nextNotes, nowIso, existing.id, principal.tenantId),
  ];

  if (input.status === 'active_checked_out') {
    stmts.push(
      env.DB.prepare(`UPDATE bookable_assets SET status = 'booked', updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
        nowIso,
        existing.asset_id,
        principal.tenantId
      )
    );
  } else if (input.status === 'returned_closed' || input.status === 'cancelled') {
    stmts.push(
      env.DB.prepare(
        `UPDATE bookable_assets
         SET status = CASE WHEN status = 'booked' THEN 'available' ELSE status END,
             updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(nowIso, existing.asset_id, principal.tenantId)
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'vertical.asset_booking_status_updated',
      resourceType: 'asset_booking',
      resourceId: existing.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { bookingRef: existing.booking_ref, status: input.status },
    })
  );

  await env.DB.batch(stmts);

  return {
    id: existing.id,
    bookingRef: existing.booking_ref,
    status: input.status,
    linkedOrderId: existing.linked_order_id,
  };
}
