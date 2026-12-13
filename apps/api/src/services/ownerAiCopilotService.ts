import {
  hasPermission,
  type AiActionType,
  type AuthPrincipal,
  type OpexCategory,
  type PaymentMethod,
  type StationType,
  type StockBaseUnit,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { evaluatePromptInjection } from '../lib/promptShield.ts';
import { formatMoneyMinor, moneyConfigFromTenant } from '../lib/countryProfiles.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getEtimsConfig, retryQueuedEtimsInvoices } from './etimsService.ts';
import { getExecutivePnlStatement, recordOperatingExpense } from './financePnlService.ts';
import { createPurchaseOrder, upsertSupplier } from './procurementService.ts';
import { computeQtyCostKes, recordStockItemMovement } from './stockErpService.ts';
import { updateMenuItem } from './tenantService.ts';
import { getIndustryProfile, quarantineStockLotBatch } from './verticalErpService.ts';
import { sendOverdueB2bReminders } from './odooKillerErpService.ts';
import { dispatchOwnerWhatsAppMoneyBrief, launchSlowDayFlashBooster } from './revenueVisibilityService.ts';

export interface ProposedOwnerAiAction {
  actionType: AiActionType;
  title: string;
  summary: string;
  buttonLabel: string;
  params: Record<string, unknown>;
}

export interface AutonomousExceptionCard {
  id: string;
  code:
    | 'BOOTSTRAP_RECIPES_NEEDED'
    | 'LOW_STOCK_AUTO_PO_READY'
    | 'THEFT_SHRINKAGE_DETECTED'
    | 'SUPPLIER_PRICE_CREEP'
    | 'GEOFENCE_CLOCKIN_ANOMALY'
    | 'ETIMS_QUEUE_PENDING'
    | 'UNCLAIMED_INPUT_VAT'
    | 'LOT_BATCH_EXPIRY_ALERT'
    | 'ASSET_MAINTENANCE_ALERT'
    | 'OVERDUE_B2B_RECEIVABLES'
    | 'CRM_FOLLOWUPS_DUE'
    | 'PRIVATE_CUSTOMER_RECOVERY_NEEDED'
    | 'SLOW_DAY_CASH_BOOSTER_READY';
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  impactKes: number;
  proposedAction?: ProposedOwnerAiAction;
}

function makeSkuCodeFromName(prefix: string, name: string, idx: number): string {
  const slug = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 22);
  return `${prefix}-${slug || `ITEM-${idx}`}`;
}

function classifyMenuItemForAutopilot(item: {
  name: string;
  category: string;
  station: StationType;
  price_kes: number;
}): {
  baseUnit: StockBaseUnit;
  packSize: number;
  qtyPerSale: number;
  costRatio: number;
  sharedSpiritKey: string | null;
} {
  const text = `${item.category} ${item.name}`.toLowerCase();

  if (item.station === 'kitchen') {
    if (/\b(platter|mbuzi|choma|1\s*kg|full|board|feast)\b/.test(text) || item.price_kes >= 2200) {
      return { baseUnit: 'g', packSize: 1000, qtyPerSale: 600, costRatio: 0.36, sharedSpiritKey: null };
    }
    if (/\b(wings|fries|chips|burger|steak|pork|kuku|chicken|fish|tilapia)\b/.test(text)) {
      return { baseUnit: 'g', packSize: 1000, qtyPerSale: 300, costRatio: 0.35, sharedSpiritKey: null };
    }
    return { baseUnit: 'unit', packSize: 1, qtyPerSale: 1, costRatio: 0.35, sharedSpiritKey: null };
  }

  // Bar / DJ items
  if (/\b(cocktail|dawa|mojito|margarita|martini|long\s*island|negroni|tot|shot|double)\b/.test(text)) {
    return {
      baseUnit: 'ml',
      packSize: 750,
      qtyPerSale: 60,
      costRatio: 0.24,
      sharedSpiritKey: 'STK-BAR-HOUSE-SPIRIT-750ML',
    };
  }

  const mlMatch = text.match(/\b(1000|750|700|375|350)\s*ml\b/);
  if (mlMatch || /\b(bottle|whiskey|whisky|cognac|hennessy|jameson|gin|vodka|tequila|rum|wine|champagne)\b/.test(text) || item.price_kes >= 3500) {
    const vol = mlMatch ? Number(mlMatch[1]) : /\b(hennessy|cognac)\b/.test(text) ? 700 : 750;
    return { baseUnit: 'ml', packSize: vol, qtyPerSale: vol, costRatio: 0.44, sharedSpiritKey: null };
  }

  // Beers, ciders, sodas, water, energy drinks -> tracked per bottle/can unit
  return { baseUnit: 'unit', packSize: 1, qtyPerSale: 1, costRatio: 0.48, sharedSpiritKey: null };
}

/**
 * 1-Click Autonomous Catalog -> Raw Stock & Recipe BOM Provisioner.
 * Converts unmapped menu items into tracked raw stock_items + recipe_bom_items in <2 seconds.
 */
export async function autopilotBootstrapStockAndRecipes(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { defaultOpeningPacks: number; defaultParPacks: number },
  meta: RequestMeta
) {
  const [menusRes, existingBomsRes, existingStockRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, sku, category, name, price_kes, station
       FROM menu_items WHERE tenant_id = ? ORDER BY category ASC, name ASC`
    )
      .bind(principal.tenantId)
      .all<{
        id: string;
        sku: string;
        category: string;
        name: string;
        price_kes: number;
        station: StationType;
      }>(),
    env.DB.prepare(`SELECT DISTINCT menu_item_id FROM recipe_bom_items WHERE tenant_id = ?`)
      .bind(principal.tenantId)
      .all<{ menu_item_id: string }>(),
    env.DB.prepare(`SELECT id, code, pack_size FROM stock_items WHERE tenant_id = ?`)
      .bind(principal.tenantId)
      .all<{ id: string; code: string; pack_size: number }>(),
  ]);

  const mappedMenus = new Set(existingBomsRes.results.map((b) => b.menu_item_id));
  const unmapped = menusRes.results.filter((m) => !mappedMenus.has(m.id));

  if (unmapped.length === 0) {
    return {
      alreadyBootstrapped: true,
      stockItemsCreated: 0,
      recipesMapped: 0,
      message: 'All menu items already have active Recipe BOM stock tracking.',
    };
  }

  const stockIdByCode = new Map(existingStockRes.results.map((s) => [s.code.toUpperCase(), s.id]));
  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();
  let stockItemsCreated = 0;
  let recipesMapped = 0;

  for (let i = 0; i < unmapped.length; i++) {
    const m = unmapped[i]!;
    const spec = classifyMenuItemForAutopilot(m);
    const code = (spec.sharedSpiritKey ?? makeSkuCodeFromName('RAW', m.sku || m.name, i + 1)).toUpperCase();

    let stockId = stockIdByCode.get(code);
    if (!stockId) {
      stockId = `stk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      stockIdByCode.set(code, stockId);
      stockItemsCreated++;

      const packCostKes =
        spec.sharedSpiritKey !== null
          ? 2400
          : Math.max(50, Math.round((m.price_kes * spec.costRatio * spec.packSize) / Math.max(1, spec.qtyPerSale)));
      const retailPerPackKes =
        spec.sharedSpiritKey !== null
          ? Math.round((m.price_kes * spec.packSize) / Math.max(1, spec.qtyPerSale))
          : Math.round((m.price_kes * spec.packSize) / Math.max(1, spec.qtyPerSale));

      const openingQty = input.defaultOpeningPacks * spec.packSize;
      const parQty = input.defaultParPacks * spec.packSize;
      const stockName =
        spec.sharedSpiritKey !== null
          ? 'House Cocktail Spirit Base (750ml)'
          : spec.baseUnit === 'ml'
            ? `${m.name} (${spec.packSize}ml)`
            : spec.baseUnit === 'g'
              ? `${m.name} Raw Cut (Kg)`
              : `${m.name} (Unit)`;

      stmts.push(
        env.DB.prepare(
          `INSERT INTO stock_items (
            id, tenant_id, code, name, barcode, station, base_unit, pack_size,
            pack_cost_kes, retail_value_per_pack_kes, current_qty, par_level_qty, active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        ).bind(
          stockId,
          principal.tenantId,
          code,
          stockName,
          m.station,
          spec.baseUnit,
          spec.packSize,
          packCostKes,
          retailPerPackKes,
          openingQty,
          parQty,
          nowIso,
          nowIso
        )
      );

      if (openingQty > 0) {
        stmts.push(
          env.DB.prepare(
            `INSERT INTO stock_movements (
              id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
              unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
            ) VALUES (?, ?, ?, 'restock', ?, 0, ?, ?, 'autopilot_bootstrap', 'AI Autopilot initial stock bootstrap', ?, ?)`
          ).bind(
            `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
            principal.tenantId,
            stockId,
            openingQty,
            openingQty,
            computeQtyCostKes(openingQty, spec.packSize, packCostKes),
            principal.staffId,
            nowIso
          )
        );
      }
    }

    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO recipe_bom_items (
          id, tenant_id, menu_item_id, stock_item_id, qty_per_sale, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(
        `bom_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        principal.tenantId,
        m.id,
        stockId,
        spec.qtyPerSale,
        nowIso
      )
    );
    recipesMapped++;
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'ai.autopilot_bootstrapped_stock_boms',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { stockItemsCreated, recipesMapped },
    })
  );

  await env.DB.batch(stmts);

  return {
    alreadyBootstrapped: false,
    stockItemsCreated,
    recipesMapped,
    message: `Autopilot provisioned ${stockItemsCreated} raw stock item(s) and linked ${recipesMapped} menu Recipe BOM(s) automatically.`,
  };
}

/**
 * Autonomous Low-Stock Purchase Order Drafter.
 * Groups all below-par stock items by preferred/recent supplier and creates ready-to-receive POs.
 */
export async function autoDraftLowStockPurchaseOrders(
  env: AppEnv,
  principal: AuthPrincipal,
  meta: RequestMeta
) {
  const [lowStockRes, openPoLinesRes, recentGrnSuppliersRes, fallbackSupRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, code, name, pack_size, pack_cost_kes, current_qty, par_level_qty
       FROM stock_items
       WHERE tenant_id = ? AND active = 1
         AND ((par_level_qty > 0 AND current_qty <= par_level_qty) OR (par_level_qty = 0 AND current_qty <= pack_size))`
    )
      .bind(principal.tenantId)
      .all<{
        id: string;
        code: string;
        name: string;
        pack_size: number;
        pack_cost_kes: number;
        current_qty: number;
        par_level_qty: number;
      }>(),
    env.DB.prepare(
      `SELECT DISTINCT pol.stock_item_id
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       WHERE pol.tenant_id = ? AND po.status IN ('open', 'partially_received')`
    )
      .bind(principal.tenantId)
      .all<{ stock_item_id: string }>(),
    env.DB.prepare(
      `SELECT gl.stock_item_id, g.supplier_id
       FROM goods_received_lines gl
       JOIN goods_received_notes g ON g.id = gl.grn_id
       WHERE gl.tenant_id = ?
       ORDER BY g.created_at DESC`
    )
      .bind(principal.tenantId)
      .all<{ stock_item_id: string; supplier_id: string }>(),
    env.DB.prepare(
      `SELECT id, name FROM suppliers WHERE tenant_id = ? AND active = 1 ORDER BY created_at ASC LIMIT 1`
    )
      .bind(principal.tenantId)
      .first<{ id: string; name: string }>(),
  ]);

  const alreadyOrdered = new Set(openPoLinesRes.results.map((r) => r.stock_item_id));
  const candidates = lowStockRes.results.filter((s) => !alreadyOrdered.has(s.id));

  if (candidates.length === 0) {
    return {
      createdPosCount: 0,
      itemsCovered: 0,
      totalEstimatedKes: 0,
      purchaseOrders: [],
      message: 'No uncovered below-par stock items need a restock Purchase Order right now.',
    };
  }

  let defaultSupplierId = fallbackSupRes?.id ?? '';
  if (!defaultSupplierId) {
    const autoSup = await upsertSupplier(
      env,
      principal,
      {
        name: 'Primary Venue Distributor',
        kraPin: '',
        contactName: 'Auto-Assigned Desk',
        phone: '',
        email: '',
        paymentTermsDays: 7,
      },
      meta
    );
    defaultSupplierId = autoSup.supplier!.id;
  }

  const preferredSupByStock = new Map<string, string>();
  for (const r of recentGrnSuppliersRes.results) {
    if (!preferredSupByStock.has(r.stock_item_id)) {
      preferredSupByStock.set(r.stock_item_id, r.supplier_id);
    }
  }

  const linesBySupplier = new Map<
    string,
    Array<{ stockItemId: string; orderedPacks: number; agreedPackCostKes: number }>
  >();

  for (const st of candidates) {
    const supId = preferredSupByStock.get(st.id) ?? defaultSupplierId;
    const targetRaw = Math.max(st.par_level_qty * 2, st.pack_size * 6);
    const deficitRaw = Math.max(st.pack_size * 2, targetRaw - Math.max(0, st.current_qty));
    const orderedPacks = Math.max(2, Math.ceil(deficitRaw / Math.max(1, st.pack_size)));
    const arr = linesBySupplier.get(supId) ?? [];
    arr.push({
      stockItemId: st.id,
      orderedPacks,
      agreedPackCostKes: Math.max(0, st.pack_cost_kes),
    });
    linesBySupplier.set(supId, arr);
  }

  const createdPos = [];
  let totalEstimatedKes = 0;
  for (const [supplierId, lines] of linesBySupplier.entries()) {
    const po = await createPurchaseOrder(
      env,
      principal,
      {
        supplierId,
        notes: 'Autonomous AI Autopilot below-par restock order',
        lines,
      },
      meta
    );
    totalEstimatedKes += po.expectedTotalKes;
    createdPos.push(po);
  }

  return {
    createdPosCount: createdPos.length,
    itemsCovered: candidates.length,
    totalEstimatedKes,
    purchaseOrders: createdPos,
    message: `Auto-drafted ${createdPos.length} Purchase Order(s) covering ${candidates.length} low-stock item(s) (${totalEstimatedKes.toLocaleString()} KES).`,
  };
}

/**
 * Live Autonomous Cockpit Snapshot:
 * Surfaces Zero-Touch order ratio, bottom-line EBITDA, and ONLY unavoidable human-decision cards.
 */
export async function getAutonomousCockpitSnapshot(env: AppEnv, principal: AuthPrincipal) {
  const canViewPayroll = hasPermission(principal.role, 'staff:manage');
  const now = new Date();
  const todayYmd = now.toISOString().slice(0, 10);
  const in30dYmd = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
  const in14dYmd = new Date(now.getTime() + 14 * 86_400_000).toISOString().slice(0, 10);
  const since72h = new Date(now.getTime() - 72 * 3_600_000).toISOString();
  const since30d = new Date(now.getTime() - 30 * 86_400_000).toISOString();

  const [
    pnl,
    etimsCfg,
    orderAutoAgg,
    unmappedMenuAgg,
    lowStockRes,
    openPoStockRes,
    recentShrinkRes,
    recentCreepRes,
    recentGeoRes,
    queuedEtimsAgg,
    unclaimedVatAgg,
    tenantModeRow,
    expiringLotsRes,
    assetMaintRes,
    overdueB2bAgg,
    dueCrmAgg,
    unresolvedRevRes,
    paceSalesAgg,
  ] = await Promise.all([
    getExecutivePnlStatement(env, principal.tenantId, since30d, now.toISOString()),
    getEtimsConfig(env, principal.tenantId),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS paid_orders_total,
         SUM(CASE WHEN created_by_staff_id IS NULL THEN 1 ELSE 0 END) AS zero_touch_orders,
         COALESCE(SUM(CASE WHEN created_by_staff_id IS NULL THEN paid_kes ELSE 0 END), 0) AS zero_touch_kes
       FROM orders
       WHERE tenant_id = ? AND status IN ('paid', 'preparing', 'dispatched')
         AND created_at >= ?`
    )
      .bind(principal.tenantId, since30d)
      .first<{
        paid_orders_total: number;
        zero_touch_orders: number | null;
        zero_touch_kes: number;
      }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS unmapped_count
       FROM menu_items m
       WHERE m.tenant_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM recipe_bom_items rb WHERE rb.tenant_id = m.tenant_id AND rb.menu_item_id = m.id
         )`
    )
      .bind(principal.tenantId)
      .first<{ unmapped_count: number }>(),
    env.DB.prepare(
      `SELECT id, name, current_qty, par_level_qty, pack_size, pack_cost_kes, base_unit
       FROM stock_items
       WHERE tenant_id = ? AND active = 1
         AND ((par_level_qty > 0 AND current_qty <= par_level_qty) OR (par_level_qty = 0 AND current_qty <= pack_size))`
    )
      .bind(principal.tenantId)
      .all<{
        id: string;
        name: string;
        current_qty: number;
        par_level_qty: number;
        pack_size: number;
        pack_cost_kes: number;
        base_unit: string;
      }>(),
    env.DB.prepare(
      `SELECT DISTINCT pol.stock_item_id
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       WHERE pol.tenant_id = ? AND po.status IN ('open', 'partially_received')`
    )
      .bind(principal.tenantId)
      .all<{ stock_item_id: string }>(),
    env.DB.prepare(
      `SELECT id, shift_label, submitted_by_name, total_shortage_cost_kes, total_shortage_retail_kes, created_at
       FROM blind_stock_counts
       WHERE tenant_id = ? AND total_shortage_cost_kes > 0 AND created_at >= ?
       ORDER BY created_at DESC LIMIT 3`
    )
      .bind(principal.tenantId, since72h)
      .all<{
        id: string;
        shift_label: string;
        submitted_by_name: string;
        total_shortage_cost_kes: number;
        total_shortage_retail_kes: number;
        created_at: string;
      }>(),
    env.DB.prepare(
      `SELECT g.grn_number, s.name AS supplier_name, g.price_creep_total_kes
       FROM goods_received_notes g
       JOIN suppliers s ON s.id = g.supplier_id
       WHERE g.tenant_id = ? AND g.price_creep_total_kes > 0 AND g.created_at >= ?
       ORDER BY g.created_at DESC LIMIT 3`
    )
      .bind(principal.tenantId, since30d)
      .all<{ grn_number: string; supplier_name: string; price_creep_total_kes: number }>(),
    env.DB.prepare(
      `SELECT staff_name, staff_role, distance_meters, clock_in_at
       FROM staff_attendance_shifts
       WHERE tenant_id = ? AND geofence_status = 'outside_geofence' AND clock_in_at >= ?
       ORDER BY clock_in_at DESC LIMIT 3`
    )
      .bind(principal.tenantId, since72h)
      .all<{ staff_name: string; staff_role: string; distance_meters: number | null; clock_in_at: string }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS queued_cnt, COALESCE(SUM(vat_amount_kes), 0) AS queued_vat_kes
       FROM etims_fiscal_invoices
       WHERE tenant_id = ? AND oscu_status != 'transmitted_oscu'`
    )
      .bind(principal.tenantId)
      .first<{ queued_cnt: number; queued_vat_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE((SELECT SUM(total_cost_kes) FROM goods_received_notes WHERE tenant_id = ? AND input_vat_kes = 0 AND total_cost_kes > 0), 0) +
         COALESCE((SELECT SUM(amount_kes) FROM operating_expenses WHERE tenant_id = ? AND input_vat_kes = 0 AND amount_kes > 0), 0) AS non_etims_spend_kes`
    )
      .bind(principal.tenantId, principal.tenantId)
      .first<{ non_etims_spend_kes: number }>(),
    env.DB.prepare(`SELECT COALESCE(industry_mode, 'hospitality') AS industry_mode, country_code, currency, money_exponent, locale FROM tenants WHERE id = ? LIMIT 1`)
      .bind(principal.tenantId)
      .first<{ industry_mode: string; country_code: string; currency: string; money_exponent: number; locale: string }>(),
    env.DB.prepare(
      `SELECT
         b.id, b.batch_number, b.expiry_date, b.remaining_qty,
         si.name AS stock_name, si.pack_size, si.pack_cost_kes
       FROM stock_lot_batches b
       JOIN stock_items si ON si.id = b.stock_item_id AND si.tenant_id = b.tenant_id
       WHERE b.tenant_id = ? AND b.status = 'active' AND b.remaining_qty > 0 AND b.expiry_date <= ?
       ORDER BY b.expiry_date ASC LIMIT 5`
    )
      .bind(principal.tenantId, in30dYmd)
      .all<{
        id: string;
        batch_number: string;
        expiry_date: string;
        remaining_qty: number;
        stock_name: string;
        pack_size: number;
        pack_cost_kes: number;
      }>(),
    env.DB.prepare(
      `SELECT id, asset_code, name, rate_kes, status, service_due_date
       FROM bookable_assets
       WHERE tenant_id = ?
         AND (status = 'maintenance' OR (service_due_date != '' AND service_due_date <= ?))
       ORDER BY service_due_date ASC LIMIT 5`
    )
      .bind(principal.tenantId, in14dYmd)
      .all<{
        id: string;
        asset_code: string;
        name: string;
        rate_kes: number;
        status: string;
        service_due_date: string;
      }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(total_kes - paid_kes), 0) AS overdue_kes
       FROM b2b_invoices
       WHERE tenant_id = ? AND doc_type = 'credit_invoice'
         AND status IN ('sent', 'partial_paid') AND total_kes > paid_kes AND due_date < ?`
    )
      .bind(principal.tenantId, todayYmd)
      .first<{ cnt: number; overdue_kes: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(expected_value_kes), 0) AS pipeline_kes
       FROM crm_deals
       WHERE tenant_id = ? AND stage NOT IN ('won', 'lost')
         AND follow_up_date != '' AND follow_up_date <= ?`
    )
      .bind(principal.tenantId, todayYmd)
      .first<{ cnt: number; pipeline_kes: number }>(),
    env.DB.prepare(
      `SELECT id, guest_name, guest_phone, rating, comment, recovery_voucher_code
       FROM customer_feedback_reviews
       WHERE tenant_id = ? AND routed_to = 'private_owner_recovery' AND owner_resolved = 0
       ORDER BY created_at DESC LIMIT 3`
    )
      .bind(principal.tenantId)
      .all<{
        id: string;
        guest_name: string;
        guest_phone: string;
        rating: number;
        comment: string;
        recovery_voucher_code: string;
      }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN created_at >= ? AND direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS today_kes,
         COALESCE(SUM(CASE WHEN created_at >= ? AND direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS last_7d_kes
       FROM payment_ledger
       WHERE tenant_id = ?`
    )
      .bind(`${todayYmd}T00:00:00.000Z`, new Date(now.getTime() - 7 * 86_400_000).toISOString(), principal.tenantId)
      .first<{ today_kes: number; last_7d_kes: number }>(),
  ]);

  const paidOrdersTotal = Number(orderAutoAgg?.paid_orders_total ?? 0);
  const zeroTouchOrders = Number(orderAutoAgg?.zero_touch_orders ?? 0);
  const zeroTouchRatePct =
    paidOrdersTotal > 0 ? Math.round((zeroTouchOrders / paidOrdersTotal) * 100) : 100;

  const exceptions: AutonomousExceptionCard[] = [];
  const isKenyaTenant = (tenantModeRow?.country_code ?? 'KE') === 'KE';
  const moneyCfg = moneyConfigFromTenant(tenantModeRow ?? {});

  // 1. Theft / Shrinkage Alerts (Highest Urgency)
  for (const sh of recentShrinkRes.results) {
    exceptions.push({
      id: `exc_shrink_${sh.id}`,
      code: 'THEFT_SHRINKAGE_DETECTED',
      severity: 'critical',
      title: `Bar/Kitchen Stock Variance on "${sh.shift_label}"`,
      detail: `Blind count by ${sh.submitted_by_name} uncovered KES ${sh.total_shortage_cost_kes.toLocaleString()} wholesale shortage (KES ${sh.total_shortage_retail_kes.toLocaleString()} retail sales leakage).`,
      impactKes: sh.total_shortage_retail_kes,
    });
  }

  // 1b. Retail & Pharmacy Batch/Lot Expiry Alerts (FEFO Safety & Wastage Prevention)
  for (const lot of expiringLotsRes.results) {
    const isExpired = lot.expiry_date < todayYmd;
    const atRiskKes = computeQtyCostKes(lot.remaining_qty, lot.pack_size, lot.pack_cost_kes);
    exceptions.push({
      id: `exc_lot_${lot.id}`,
      code: 'LOT_BATCH_EXPIRY_ALERT',
      severity: isExpired ? 'critical' : 'warning',
      title: isExpired
        ? `EXPIRED Lot ${lot.batch_number}: ${lot.stock_name} (Exp ${lot.expiry_date})`
        : `Near-Expiry Lot ${lot.batch_number}: ${lot.stock_name} (Exp ${lot.expiry_date})`,
      detail: isExpired
        ? `${lot.remaining_qty} unit(s) (KES ${atRiskKes.toLocaleString()} cost) expired on ${lot.expiry_date}. Barcode sales are auto-blocked; tap once to quarantine & write off.`
        : `${lot.remaining_qty} unit(s) (KES ${atRiskKes.toLocaleString()} cost) expire on ${lot.expiry_date}. Prioritize FEFO clearance or supplier return.`,
      impactKes: atRiskKes,
      proposedAction: isExpired
        ? {
            actionType: 'quarantine_expired_batch',
            title: `Quarantine Expired Lot ${lot.batch_number}`,
            summary: `Quarantine ${lot.remaining_qty} expired unit(s) of ${lot.stock_name} and log KES ${atRiskKes.toLocaleString()} wastage.`,
            buttonLabel: `🛡️ 1-Tap Quarantine Lot ${lot.batch_number}`,
            params: {
              batchId: lot.id,
              reason: `AI CFO 1-tap quarantine (expired ${lot.expiry_date})`,
            },
          }
        : undefined,
    });
  }

  // 1c. Car Hire, Safari Fleet & Property Maintenance Alerts
  for (const ast of assetMaintRes.results) {
    exceptions.push({
      id: `exc_asset_${ast.id}`,
      code: 'ASSET_MAINTENANCE_ALERT',
      severity: ast.status === 'maintenance' ? 'warning' : 'info',
      title:
        ast.status === 'maintenance'
          ? `Asset Offline in Maintenance: ${ast.name} (${ast.asset_code})`
          : `Service Due Soon: ${ast.name} (${ast.asset_code})`,
      detail:
        ast.status === 'maintenance'
          ? `${ast.asset_code} (rate KES ${ast.rate_kes.toLocaleString()}) is blocked from bookings while in maintenance.`
          : `Scheduled service/inspection due on ${ast.service_due_date}. Complete maintenance to protect booking uptime.`,
      impactKes: ast.rate_kes,
    });
  }

  // 1d. Overdue Client Invoices (Accounts Receivable Debt Chaser)
  const overdueInvCnt = Number(overdueB2bAgg?.cnt ?? 0);
  const overdueInvKes = Number(overdueB2bAgg?.overdue_kes ?? 0);
  if (overdueInvCnt > 0 && overdueInvKes > 0) {
    exceptions.push({
      id: 'exc_overdue_b2b_ar',
      code: 'OVERDUE_B2B_RECEIVABLES',
      severity: 'warning',
      title: `${overdueInvCnt} Overdue Client Invoice(s) — KES ${overdueInvKes.toLocaleString()} Unpaid`,
      detail: `${overdueInvCnt} client credit invoice(s) passed their due date. Tap once to send polite WhatsApp payment reminders with exact balances due.`,
      impactKes: overdueInvKes,
      proposedAction: {
        actionType: 'send_overdue_invoice_reminders',
        title: 'Send Overdue Client Payment Reminders',
        summary: `Queue WhatsApp payment reminders for ${overdueInvCnt} overdue invoice(s) totaling KES ${overdueInvKes.toLocaleString()}.`,
        buttonLabel: '💬 1-Tap Remind Overdue Clients',
        params: {},
      },
    });
  }

  // 1e. Due Client Deal Follow-Ups (Sales Pipeline)
  const dueCrmCnt = Number(dueCrmAgg?.cnt ?? 0);
  const dueCrmKes = Number(dueCrmAgg?.pipeline_kes ?? 0);
  if (dueCrmCnt > 0) {
    exceptions.push({
      id: 'exc_crm_followups_due',
      code: 'CRM_FOLLOWUPS_DUE',
      severity: 'info',
      title: `${dueCrmCnt} Client Deal Follow-Up(s) Due Today (KES ${dueCrmKes.toLocaleString()})`,
      detail: `Open Quotes, Invoices & Deals to send a quote or follow up so you close KES ${dueCrmKes.toLocaleString()} in pending inquiries.`,
      impactKes: dueCrmKes,
    });
  }

  // 1f. Private 1-3 Star Customer Feedback Intercepted Before Reaching Social Media / Google
  for (const rev of unresolvedRevRes.results) {
    exceptions.push({
      id: `exc_private_rev_${rev.id}`,
      code: 'PRIVATE_CUSTOMER_RECOVERY_NEEDED',
      severity: 'warning',
      title: `Private ${rev.rating}-Star Customer Feedback Intercepted (${rev.guest_name})`,
      detail: `Caught privately before reaching Google Maps: "${rev.comment || 'No comment'}". Phone: ${rev.guest_phone || 'N/A'} • Recovery Code: ${rev.recovery_voucher_code}. Call or message the customer to win them back.`,
      impactKes: 0,
    });
  }

  // 1g. Slow-Day Instant Cash Booster Recommendation
  const todayPaceKes = Number(paceSalesAgg?.today_kes ?? 0);
  const dailyAvg7dKes = Math.round(Number(paceSalesAgg?.last_7d_kes ?? 0) / 7);
  if (dailyAvg7dKes >= 2000 && todayPaceKes < Math.round(dailyAvg7dKes * 0.75)) {
    const gapKes = Math.max(1000, dailyAvg7dKes - todayPaceKes);
    exceptions.push({
      id: 'exc_slow_day_cash_booster',
      code: 'SLOW_DAY_CASH_BOOSTER_READY',
      severity: 'info',
      title: `Today's Sales Pace Trails 7-Day Average by ${formatMoneyMinor(gapKes, moneyCfg)}`,
      detail: `Today: ${formatMoneyMinor(todayPaceKes, moneyCfg)} vs 7-day daily average ${formatMoneyMinor(dailyAvg7dKes, moneyCfg)}. Tap once to text your top opted-in regulars a 3-hour VIP Flash Offer with live revenue tracking.`,
      impactKes: gapKes,
      proposedAction: {
        actionType: 'launch_slow_day_flash_booster',
        title: 'Launch 3-Hour VIP Slow-Day Cash Booster',
        summary: `Send a 3-hour tracked VIP offer to your top regulars to close today's ${formatMoneyMinor(gapKes, moneyCfg)} sales gap.`,
        buttonLabel: '⚡ 1-Tap Boost Today\'s Sales',
        params: {
          offerHeadline: 'VIP 3-Hour Flash Treat — Order Now for Priority Bonus',
          validHours: 3,
        },
      },
    });
  }

  // 2. Uncovered Low Stock -> 1-Tap Auto-Draft Purchase Orders
  const openOrderedIds = new Set(openPoStockRes.results.map((r) => r.stock_item_id));
  const uncoveredLow = lowStockRes.results.filter((s) => !openOrderedIds.has(s.id));
  if (uncoveredLow.length > 0) {
    const estKes = uncoveredLow.reduce((sum, s) => {
      const targetRaw = Math.max(s.par_level_qty * 2, s.pack_size * 6);
      const packs = Math.max(2, Math.ceil((targetRaw - Math.max(0, s.current_qty)) / Math.max(1, s.pack_size)));
      return sum + packs * s.pack_cost_kes;
    }, 0);
    const names = uncoveredLow.slice(0, 3).map((s) => s.name).join(', ');
    exceptions.push({
      id: 'exc_low_stock_po',
      code: 'LOW_STOCK_AUTO_PO_READY',
      severity: 'warning',
      title: `${uncoveredLow.length} Item(s) Below Par Level — Auto-PO Ready`,
      detail: `${names}${uncoveredLow.length > 3 ? '...' : ''} dropped below par. Tap once to auto-draft supplier Purchase Orders.`,
      impactKes: estKes,
      proposedAction: {
        actionType: 'auto_draft_restock_pos',
        title: 'Auto-Draft Restock Purchase Orders',
        summary: `Generate open Purchase Orders for ${uncoveredLow.length} below-par stock item(s) (~KES ${estKes.toLocaleString()}).`,
        buttonLabel: '⚡ 1-Tap Approve Restock POs',
        params: {},
      },
    });
  }

  // 3. Supplier Price Creep
  for (const cr of recentCreepRes.results) {
    exceptions.push({
      id: `exc_creep_${cr.grn_number}`,
      code: 'SUPPLIER_PRICE_CREEP',
      severity: 'warning',
      title: `Supplier Price Creep on ${cr.grn_number} (${cr.supplier_name})`,
      detail: `Delivered invoice exceeded agreed baseline by KES ${cr.price_creep_total_kes.toLocaleString()}. Renegotiate or lock next PO price.`,
      impactKes: cr.price_creep_total_kes,
    });
  }

  // 4. Geofence Off-Site Clock-In Anomalies
  for (const geo of recentGeoRes.results) {
    exceptions.push({
      id: `exc_geo_${geo.clock_in_at}`,
      code: 'GEOFENCE_CLOCKIN_ANOMALY',
      severity: 'warning',
      title: `Off-Site Shift Clock-In: ${geo.staff_name} (${geo.staff_role})`,
      detail: `Clocked in ${geo.distance_meters ?? '?'}m outside venue geofence at ${geo.clock_in_at.slice(0, 16).replace('T', ' ')} UTC.`,
      impactKes: 0,
    });
  }

  // 5. Unmapped Menu Items -> 1-Tap Autopilot Stock & BOM Bootstrap
  const unmappedCnt = Number(unmappedMenuAgg?.unmapped_count ?? 0);
  if (unmappedCnt > 0) {
    exceptions.push({
      id: 'exc_bootstrap_boms',
      code: 'BOOTSTRAP_RECIPES_NEEDED',
      severity: 'info',
      title: `${unmappedCnt} Menu Item(s) Not Yet Linked to Raw Stock BOMs`,
      detail: `Eliminate manual data entry: let Autopilot classify bottles, 60ml tots, and kitchen portions and link all ${unmappedCnt} menu items in one tap.`,
      impactKes: 0,
      proposedAction: {
        actionType: 'autopilot_bootstrap_stock',
        title: 'Auto-Provision Raw Stock & Recipe BOMs',
        summary: `Automatically create raw stock items and Recipe BOMs for ${unmappedCnt} unmapped menu item(s).`,
        buttonLabel: '⚡ 1-Tap Auto-Build Stock & Recipes',
        params: { defaultOpeningPacks: 6, defaultParPacks: 2 },
      },
    });
  }

  // 6. Queued KRA eTIMS Invoices Ready to Flush
  const queuedEtims = Number(queuedEtimsAgg?.queued_cnt ?? 0);
  if (isKenyaTenant && queuedEtims > 0 && etimsCfg.configured && etimsCfg.hasCmcKey && etimsCfg.oscuBaseUrl) {
    exceptions.push({
      id: 'exc_etims_flush',
      code: 'ETIMS_QUEUE_PENDING',
      severity: 'info',
      title: `${queuedEtims} Queued KRA eTIMS Fiscal Invoice(s) Ready to Sync`,
      detail: `OSCU vault credentials are active. Tap once to transmit queued invoices in sequential order.`,
      impactKes: Number(queuedEtimsAgg?.queued_vat_kes ?? 0),
      proposedAction: {
        actionType: 'flush_queued_etims',
        title: 'Transmit Queued KRA eTIMS Invoices',
        summary: `Flush ${queuedEtims} queued fiscal invoice(s) to KRA OSCU.`,
        buttonLabel: '🧾 1-Tap Sync to KRA OSCU',
        params: {},
      },
    });
  }

  // 7. Unclaimed 16% Input VAT Opportunity
  const nonEtimsSpend = Number(unclaimedVatAgg?.non_etims_spend_kes ?? 0);
  if (isKenyaTenant && nonEtimsSpend >= 5000) {
    const recoverableVat = nonEtimsSpend - Math.round((nonEtimsSpend * 100) / 116);
    exceptions.push({
      id: 'exc_unclaimed_vat',
      code: 'UNCLAIMED_INPUT_VAT',
      severity: 'info',
      title: `KES ${recoverableVat.toLocaleString()} Potential 16% Input VAT Unclaimed`,
      detail: `KES ${nonEtimsSpend.toLocaleString()} in supplier/OPEX spend was logged without Vendor KRA PIN + eTIMS CU Invoice No. Request eTIMS invoices from suppliers to slash Net KRA VAT payable.`,
      impactKes: recoverableVat,
    });
  }

  const industryProfile = getIndustryProfile(tenantModeRow?.industry_mode);

  return {
    generatedAt: now.toISOString(),
    industryMode: industryProfile.mode,
    industryLabel: industryProfile.label,
    autonomy: {
      paidOrders30d: paidOrdersTotal,
      zeroTouchOrders30d: zeroTouchOrders,
      zeroTouchKes30d: Number(orderAutoAgg?.zero_touch_kes ?? 0),
      zeroTouchRatePct,
      humanInterventionsNeeded: exceptions.length,
      statusLabel:
        exceptions.length === 0
          ? 'ALL RUNNING SMOOTHLY — NO APPROVALS NEEDED'
          : `${exceptions.length} ITEM${exceptions.length === 1 ? '' : 'S'} READY FOR YOUR APPROVAL`,
    },
    executiveKpis: {
      grossSales30dKes: pnl.revenue.grossSalesKes,
      netRevenueExVat30dKes: pnl.revenue.netRevenueExVatKes,
      recipeCogs30dKes: pnl.cogsAndShrinkage.recipeCogsKes,
      shrinkageRetail30dKes: pnl.cogsAndShrinkage.shrinkageRetailKes,
      grossProfit30dKes: pnl.profitability.grossProfitKes,
      grossMarginPct: pnl.profitability.grossMarginPct,
      opexNet30dKes: pnl.profitability.opexNetExVatKes,
      payrollEmployerCost30dKes: canViewPayroll ? pnl.profitability.payrollEmployerCostKes : null,
      netOperatingProfit30dKes: canViewPayroll
        ? pnl.profitability.netOperatingProfitKes
        : pnl.profitability.grossProfitKes - pnl.profitability.opexNetExVatKes,
      netKraVatPayableKes: pnl.taxAndBalancePosition.netKraVatPayableKes,
      inventoryAssetCostValueKes: pnl.taxAndBalancePosition.inventoryAssetCostValueKes,
    },
    exceptions,
  };
}

function inferOpexCategoryFromText(text: string): OpexCategory {
  const t = text.toLowerCase();
  if (/\b(kplc|kenya\s*power|token|electricity|power|diesel|generator|fuel|water|nairobi\s*water)\b/.test(t)) {
    return 'utilities_power';
  }
  if (/\b(rent|landlord|lease|property)\b/.test(t)) return 'rent';
  if (/\b(dj|band|artist|mc|host|performer|entertainment|sound\s*hire)\b/.test(t)) return 'entertainment_dj';
  if (/\b(security|bouncer|guard|g4s|patrol)\b/.test(t)) return 'security';
  if (/\b(license|licence|permit|county|nema|kamp|prisk|mcsk|liquor\s*board)\b/.test(t)) return 'licenses_permits';
  if (/\b(repair|plumber|electrician|fridge|chiller|maintenance|fix)\b/.test(t)) return 'repairs_maintenance';
  if (/\b(clean|detergent|tissue|soap|sanitizer|washroom)\b/.test(t)) return 'cleaning_supplies';
  if (/\b(ads|instagram|tiktok|flyer|poster|promo|marketing)\b/.test(t)) return 'marketing';
  if (/\b(uber|bolt|rider|delivery|transport|fare)\b/.test(t)) return 'transport_logistics';
  return 'other';
}

function parseKesAmountFromFreeText(text: string): number | null {
  // Match "Ksh18,500.00", "KES 18,500", "KSh. 4500", or "18,500 bob/kes"
  const explicit = text.match(/\b(?:kshs?\.?|kes)\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{2,9})(?:\.[0-9]{1,2})?/i);
  if (explicit?.[1]) {
    return Math.round(Number(explicit[1].replace(/,/g, '')));
  }
  const trailing = text.match(/\b([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{3,8})\s*(?:kshs?|kes|bob|shillings)\b/i);
  if (trailing?.[1]) {
    return Math.round(Number(trailing[1].replace(/,/g, '')));
  }
  return null;
}

async function detectProposedActionFromPrompt(
  env: AppEnv,
  principal: AuthPrincipal,
  rawPrompt: string
): Promise<ProposedOwnerAiAction | null> {
  const text = rawPrompt.trim();
  const lower = text.toLowerCase();

  // 1. Detect pasted Safaricom M-Pesa confirmation SMS or natural-language OPEX command
  const mpesaCodeMatch = text.match(/\b([A-Z0-9]{10})\s+Confirmed\b/i) ?? text.match(/\bref(?:erence)?[:\s#-]+([A-Z0-9-]{5,24})\b/i);
  const isMpesaSms = /\bconfirmed\.?\s*(?:you\s+have\s+sent|ksh)/i.test(text);
  const isExpenseCommand = /\b(log|record|add|save|book)\b.*\b(expense|opex|bill|rent|kplc|power|diesel|fuel|dj|security|permit|repair)\b/i.test(lower);

  if (isMpesaSms || isExpenseCommand) {
    const amountKes = parseKesAmountFromFreeText(text);
    if (amountKes && amountKes >= 50) {
      const paidToMatch =
        text.match(/\b(?:paid\s+to|sent\s+to|to)\s+([A-Za-z0-9&.' -]{2,48}?)(?:\s+on\s+\d|\s+for\s+|\s+account|\s+ref|\.|$)/i);
      const kraPinMatch = text.match(/\b([AP]\d{9}[A-Z])\b/i);
      const cuMatch = text.match(/\b(KRACU[A-Z0-9/-]{4,32})\b/i);
      const category = inferOpexCategoryFromText(text);
      const vendorName = (paidToMatch?.[1] ?? (category === 'utilities_power' ? 'Kenya Power / Utilities' : 'Venue Vendor'))
        .trim()
        .slice(0, 80);
      const paymentRef = (mpesaCodeMatch?.[1] ?? `AI-${Date.now().toString().slice(-6)}`).toUpperCase();

      return {
        actionType: 'record_opex',
        title: `Auto-Parsed Operating Expense (${category})`,
        summary: `Record KES ${amountKes.toLocaleString()} paid to "${vendorName}" (Ref: ${paymentRef})${kraPinMatch && cuMatch ? ' with 16% Claimable Input VAT' : ''}.`,
        buttonLabel: `✅ Confirm & Log KES ${amountKes.toLocaleString()} Expense`,
        params: {
          category,
          vendorName,
          amountKes,
          paymentMethod: 'mpesa_stk' as PaymentMethod,
          paymentRef,
          vendorKraPin: kraPinMatch?.[1]?.toUpperCase() ?? '',
          vendorEtimsCuNo: cuMatch?.[1]?.toUpperCase() ?? '',
          description: text.slice(0, 200),
        },
      };
    }
  }

  // 2. Detect Autopilot Bootstrap request
  if (/\b(auto[- ]?build|bootstrap|auto[- ]?setup|auto[- ]?map|auto[- ]?create)\b.*\b(recipe|bom|stock|inventory)\b/i.test(lower)) {
    return {
      actionType: 'autopilot_bootstrap_stock',
      title: '1-Click Autopilot Stock & Recipe BOM Setup',
      summary: 'Automatically classify all unmapped menu items into raw ml/g/unit stock items and link Recipe BOMs.',
      buttonLabel: '⚡ Execute Autopilot Stock & BOM Setup',
      params: { defaultOpeningPacks: 6, defaultParPacks: 2 },
    };
  }

  // 3. Detect Auto-Draft Restock Purchase Orders request
  if (/\b(draft|create|generate|auto|order)\b.*\b(po|pos|purchase\s*order|restock)\b/i.test(lower)) {
    return {
      actionType: 'auto_draft_restock_pos',
      title: 'Auto-Draft Low-Stock Purchase Orders',
      summary: 'Scan all below-par stock items and generate supplier Purchase Orders automatically.',
      buttonLabel: '🚚 Generate Low-Stock Purchase Orders',
      params: {},
    };
  }

  // 4. Detect Menu Item 86 / Sold-Out / Price Update command
  if (/\b(86|sold\s*out|unavailable|restore|available|price)\b/i.test(lower)) {
    const menus = await env.DB.prepare(
      `SELECT id, name, price_kes, available FROM menu_items WHERE tenant_id = ?`
    )
      .bind(principal.tenantId)
      .all<{ id: string; name: string; price_kes: number; available: number }>();

    const matched = menus.results.find((m) => lower.includes(m.name.toLowerCase()));
    if (matched) {
      const newPrice = parseKesAmountFromFreeText(text);
      if (/\b(86|sold\s*out|out\s*of\s*stock|disable|unavailable)\b/i.test(lower)) {
        return {
          actionType: 'update_menu_item',
          title: `Mark "${matched.name}" Sold Out (86)`,
          summary: `Immediately hide "${matched.name}" from Table QR, Tap-POS, and WhatsApp ordering.`,
          buttonLabel: `🚫 Confirm 86 "${matched.name}"`,
          params: { menuItemId: matched.id, available: false },
        };
      }
      if (/\b(restore|re-?enable|back\s*in\s*stock|available)\b/i.test(lower)) {
        return {
          actionType: 'update_menu_item',
          title: `Restore "${matched.name}" Back On Sale`,
          summary: `Re-enable "${matched.name}" across Table QR, Tap-POS, and WhatsApp.`,
          buttonLabel: `✅ Restore "${matched.name}"`,
          params: { menuItemId: matched.id, available: true },
        };
      }
      if (newPrice && newPrice >= 50 && /\bprice\b/i.test(lower)) {
        return {
          actionType: 'update_menu_item',
          title: `Update "${matched.name}" Price to KES ${newPrice.toLocaleString()}`,
          summary: `Change "${matched.name}" from KES ${matched.price_kes.toLocaleString()} to KES ${newPrice.toLocaleString()}.`,
          buttonLabel: `✅ Update Price to KES ${newPrice.toLocaleString()}`,
          params: { menuItemId: matched.id, priceKes: newPrice },
        };
      }
    }
  }

  return null;
}

function buildDeterministicCfoReply(
  venueName: string,
  prompt: string,
  cockpit: Awaited<ReturnType<typeof getAutonomousCockpitSnapshot>>,
  topItems: Array<{ item_name: string; units_sold: number; revenue_kes: number }>,
  proposedAction: ProposedOwnerAiAction | null
): string {
  const k = cockpit.executiveKpis;
  const a = cockpit.autonomy;
  const lower = prompt.toLowerCase();

  if (proposedAction) {
    return [
      `I parsed your instruction and staged **${proposedAction.title}** below so you don't have to fill any forms:`,
      `• ${proposedAction.summary}`,
      `Tap **${proposedAction.buttonLabel}** on the action card to commit it atomically to your ledger.`,
    ].join('\n');
  }

  if (/\b(theft|shrink|steal|variance|missing|loss|blind)\b/.test(lower)) {
    const shrinkAlerts = cockpit.exceptions.filter((e) => e.code === 'THEFT_SHRINKAGE_DETECTED');
    if (shrinkAlerts.length === 0 && k.shrinkageRetail30dKes === 0) {
      return `**Anti-Theft Audit (${venueName}):** Zero unexplained bar or kitchen stock shrinkage over the last 30 days (KES 0 variance across blind shift counts). Keep enforcing 4:00 AM blind counts before closing Z-Reports.`;
    }
    return [
      `**Anti-Theft & Shrinkage Forensics (${venueName} — Last 30 Days):**`,
      `• Retail Sales Leakage from Missing Stock: **KES ${k.shrinkageRetail30dKes.toLocaleString()}**`,
      ...shrinkAlerts.map((s) => `• ⚠️ ${s.title}: ${s.detail}`),
      `Recommendation: Cross-check bartenders/chefs on those shifts and require manager sign-off on any wastage before 4:00 AM blind close.`,
    ].join('\n');
  }

  if (/\b(tax|vat|kra|etims|paye|shif|nssf)\b/.test(lower)) {
    return [
      `**KRA eTIMS & Statutory Tax Position (${venueName}):**`,
      `• Net KRA VAT Payable (after GRN & OPEX 16% Input VAT offsets): **KES ${k.netKraVatPayableKes.toLocaleString()}**`,
      k.payrollEmployerCost30dKes !== null
        ? `• 30-Day Payroll + Employer Statutory Burden (NSSF + Housing Levy): **KES ${k.payrollEmployerCost30dKes.toLocaleString()}**`
        : `• Payroll breakdown is restricted to the Venue Owner account.`,
      ...cockpit.exceptions
        .filter((e) => e.code === 'UNCLAIMED_INPUT_VAT' || e.code === 'ETIMS_QUEUE_PENDING')
        .map((e) => `• 💡 ${e.detail}`),
    ].join('\n');
  }

  const topSummary = topItems.length
    ? topItems.slice(0, 3).map((t) => `${t.item_name} (${t.units_sold}x • KES ${t.revenue_kes.toLocaleString()})`).join(', ')
    : 'No settled items in this window yet';

  return [
    `**30-Day Business Summary — ${venueName}:**`,
    `• **Customer Self-Orders:** ${a.zeroTouchRatePct}% of paid orders placed directly by customers (${a.paidOrders30d} paid orders).`,
    `• **Total Paid Sales:** KES ${k.grossSales30dKes.toLocaleString()} (Net Ex-VAT: KES ${k.netRevenueExVat30dKes.toLocaleString()})`,
    `• **Gross Profit (After Stock Costs & Shortages):** KES ${k.grossProfit30dKes.toLocaleString()} (${k.grossMarginPct}% margin)`,
    `• **30-Day Net Business Profit:** **KES ${k.netOperatingProfit30dKes.toLocaleString()}**`,
    `• **Current Stock Value:** KES ${k.inventoryAssetCostValueKes.toLocaleString()} | **Net KRA VAT Payable:** KES ${k.netKraVatPayableKes.toLocaleString()}`,
    `• **Best-Selling Items:** ${topSummary}`,
    cockpit.exceptions.length > 0
      ? `• **Items Needing Approval (${cockpit.exceptions.length}):** ${cockpit.exceptions.map((e) => e.title).join(' | ')}`
      : `• **Status:** Sales, stock, staff shifts, and KRA tax receipts are all healthy.`,
  ].join('\n');
}

export async function queryOwnerAiCopilot(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { prompt: string },
  meta: RequestMeta
) {
  const shield = evaluatePromptInjection(input.prompt);
  if (shield.blocked) {
    throw new AppError(
      403,
      'PROMPT_INJECTION_BLOCKED',
      'Prompt blocked by 7Star Security Shield: instruction override or data-exfiltration pattern detected.'
    );
  }

  const [venue, cockpit, topItemsRes, proposedAction] = await Promise.all([
    env.DB.prepare(`SELECT business_name, location FROM tenants WHERE id = ? LIMIT 1`)
      .bind(principal.tenantId)
      .first<{ business_name: string; location: string }>(),
    getAutonomousCockpitSnapshot(env, principal),
    env.DB.prepare(
      `SELECT oi.item_name, SUM(oi.quantity) AS units_sold, SUM(oi.line_total_kes) AS revenue_kes
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE oi.tenant_id = ? AND o.status IN ('paid', 'preparing', 'dispatched')
       GROUP BY oi.item_name
       ORDER BY revenue_kes DESC
       LIMIT 5`
    )
      .bind(principal.tenantId)
      .all<{ item_name: string; units_sold: number; revenue_kes: number }>(),
    detectProposedActionFromPrompt(env, principal, input.prompt),
  ]);

  const venueName = venue?.business_name ?? 'Your Venue';
  const fallbackReply = buildDeterministicCfoReply(
    venueName,
    input.prompt,
    cockpit,
    topItemsRes.results,
    proposedAction
  );

  let answer = fallbackReply;
  let provider: 'workers_ai_llama_3_3_70b' | 'deterministic_cfo_engine' = 'deterministic_cfo_engine';

  if (env.AI && !proposedAction) {
    try {
      const systemPrompt = [
        `You are the Sovereign AI CFO & Operations Co-Pilot for "${venueName}" (${venue?.location ?? 'Kenya'}).`,
        `STRICT RULES:`,
        `1. Use ONLY the verified Kenyan Shilling (KES) figures from the JSON telemetry below. NEVER invent numbers or use USD/$ symbols.`,
        `2. Lead with the direct executive answer in 3-6 crisp bullet points, highlighting margin leaks, theft/shrinkage, tax savings, or restock actions.`,
        `3. Verified Live Telemetry JSON: ${JSON.stringify({
          autonomy: cockpit.autonomy,
          kpis: cockpit.executiveKpis,
          topSellers: topItemsRes.results,
          exceptions: cockpit.exceptions.map((e) => ({ severity: e.severity, title: e.title, detail: e.detail })),
        })}`,
      ].join('\n');

      const aiRes = (await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: input.prompt },
        ],
        max_tokens: 420,
        temperature: 0.15,
      })) as { response?: string };

      const text = (aiRes?.response ?? '').trim();
      if (text.length >= 20) {
        answer = text;
        provider = 'workers_ai_llama_3_3_70b';
      }
    } catch {
      // Seamless zero-downtime fallback to deterministic CFO synthesis
    }
  }

  await env.DB.batch([
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'ai.owner_copilot_queried',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        provider,
        hasProposedAction: Boolean(proposedAction),
        proposedActionType: proposedAction?.actionType ?? null,
      },
    }),
  ]);

  return {
    provider,
    answer,
    proposedAction,
    autonomy: cockpit.autonomy,
    executiveKpis: cockpit.executiveKpis,
  };
}

export async function executeOwnerAiAction(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    idempotencyKey: string;
    actionType: AiActionType;
    params: {
      category?: OpexCategory;
      vendorName?: string;
      vendorKraPin?: string;
      vendorEtimsCuNo?: string;
      description?: string;
      amountKes?: number;
      paymentMethod?: PaymentMethod;
      paymentRef?: string;
      defaultOpeningPacks?: number;
      defaultParPacks?: number;
      menuItemId?: string;
      priceKes?: number;
      available?: boolean;
      stockItemId?: string;
      packCount?: number;
      batchId?: string;
      reason?: string;
      offerHeadline?: string;
      validHours?: number;
    };
  },
  meta: RequestMeta
) {
  switch (input.actionType) {
    case 'autopilot_bootstrap_stock': {
      return autopilotBootstrapStockAndRecipes(
        env,
        principal,
        {
          defaultOpeningPacks: input.params.defaultOpeningPacks ?? 6,
          defaultParPacks: input.params.defaultParPacks ?? 2,
        },
        meta
      );
    }
    case 'auto_draft_restock_pos': {
      return autoDraftLowStockPurchaseOrders(env, principal, meta);
    }
    case 'flush_queued_etims': {
      return retryQueuedEtimsInvoices(env, principal);
    }
    case 'record_opex': {
      if (!input.params.amountKes || !input.params.vendorName || !input.params.category) {
        throw new AppError(400, 'MISSING_OPEX_PARAMS', 'category, vendorName, and amountKes are required.');
      }
      return recordOperatingExpense(
        env,
        principal,
        {
          idempotencyKey: input.idempotencyKey,
          category: input.params.category,
          vendorName: input.params.vendorName,
          vendorKraPin: input.params.vendorKraPin ?? '',
          vendorEtimsCuNo: input.params.vendorEtimsCuNo ?? '',
          description: input.params.description ?? 'Logged via Owner AI CFO Co-Pilot',
          amountKes: input.params.amountKes,
          paymentMethod: input.params.paymentMethod ?? 'mpesa_stk',
          paymentRef: input.params.paymentRef ?? '',
        },
        meta
      );
    }
    case 'update_menu_item': {
      if (!input.params.menuItemId) {
        throw new AppError(400, 'MISSING_MENU_ID', 'menuItemId is required.');
      }
      if (!hasPermission(principal.role, 'menu:write')) {
        throw new AppError(403, 'FORBIDDEN', 'Your role does not have menu:write permission.');
      }
      return updateMenuItem(
        env,
        principal,
        input.params.menuItemId,
        {
          priceKes: input.params.priceKes,
          available: input.params.available,
        },
        meta
      );
    }
    case 'quick_restock_packs': {
      if (!input.params.stockItemId || !input.params.packCount) {
        throw new AppError(400, 'MISSING_RESTOCK_PARAMS', 'stockItemId and packCount are required.');
      }
      return recordStockItemMovement(
        env,
        principal,
        input.params.stockItemId,
        {
          movementType: 'restock',
          packCount: input.params.packCount,
          note: 'Quick restock via Owner AI Co-Pilot',
        },
        meta
      );
    }
    case 'quarantine_expired_batch': {
      if (!input.params.batchId) {
        throw new AppError(400, 'MISSING_BATCH_ID', 'batchId is required to quarantine an expired lot.');
      }
      return quarantineStockLotBatch(
        env,
        principal,
        input.params.batchId,
        input.params.reason ?? 'Quarantined via Owner AI CFO Co-Pilot',
        meta
      );
    }
    case 'send_overdue_invoice_reminders': {
      return sendOverdueB2bReminders(env, principal, meta);
    }
    case 'launch_slow_day_flash_booster': {
      return launchSlowDayFlashBooster(
        env,
        principal,
        {
          offerHeadline: input.params.offerHeadline?.trim() || 'VIP 3-Hour Flash Treat — Order Now for Priority Bonus',
          validHours: input.params.validHours ?? 3,
          targetSegment: 'top_regulars',
        },
        meta
      );
    }
    case 'send_owner_whatsapp_brief': {
      return dispatchOwnerWhatsAppMoneyBrief(env, principal.tenantId, { manualPulse: true });
    }
  }
}
