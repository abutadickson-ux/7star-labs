import {
  hasPermission,
  type AuthPrincipal,
  type StaffId,
  type StationType,
  type StockBaseUnit,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

export interface StockItemRow {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  barcode?: string;
  station: StationType;
  base_unit: StockBaseUnit;
  pack_size: number;
  pack_cost_kes: number;
  retail_value_per_pack_kes: number;
  current_qty: number;
  par_level_qty: number;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface BlindSheetItemView {
  id: string;
  code: string;
  name: string;
  station: StationType;
  baseUnit: StockBaseUnit;
  packSize: number;
}

interface RecipeJoinRow {
  menu_item_id: string;
  qty_per_sale: number;
  stock_id: string;
  stock_code: string;
  stock_name: string;
  base_unit: StockBaseUnit;
  pack_size: number;
  pack_cost_kes: number;
  current_qty: number;
  par_level_qty: number;
}

export function computeQtyCostKes(qty: number, packSize: number, packCostKes: number): number {
  const safePack = Math.max(1, Number(packSize || 1));
  const safeCost = Math.max(0, Number(packCostKes || 0));
  return Math.round((Math.abs(qty) * safeCost) / safePack);
}

/**
 * Builds atomic D1 statements to deplete raw liquid/kitchen/packaged stock_items
 * according to each sold menu item's Recipe Bill of Materials (BOM), recording
 * exact integer KES COGS on stock_movements and emitting stock.below_par alerts.
 */
export async function buildRecipeBomDeductionStatements(
  db: D1Database,
  tenantId: TenantId,
  items: Array<{ menuItemId: string; itemName: string; quantity: number }>,
  orderId: string,
  orderRef: string,
  actorStaffId: StaffId | null,
  nowIso: string
): Promise<{ statements: D1PreparedStatement[]; totalRecipeCogsKes: number; belowParItems: string[] }> {
  const qtyByMenu = new Map<string, number>();
  for (const it of items) {
    qtyByMenu.set(it.menuItemId, (qtyByMenu.get(it.menuItemId) ?? 0) + it.quantity);
  }
  const menuIds = Array.from(qtyByMenu.keys());
  if (menuIds.length === 0) {
    return { statements: [], totalRecipeCogsKes: 0, belowParItems: [] };
  }

  const placeholders = menuIds.map(() => '?').join(', ');
  const bomRes = await db
    .prepare(
      `SELECT
         rb.menu_item_id,
         rb.qty_per_sale,
         si.id AS stock_id,
         si.code AS stock_code,
         si.name AS stock_name,
         si.base_unit,
         si.pack_size,
         si.pack_cost_kes,
         si.current_qty,
         si.par_level_qty
       FROM recipe_bom_items rb
       JOIN stock_items si ON si.id = rb.stock_item_id AND si.tenant_id = rb.tenant_id
       WHERE rb.tenant_id = ? AND si.active = 1 AND rb.menu_item_id IN (${placeholders})`
    )
    .bind(tenantId, ...menuIds)
    .all<RecipeJoinRow>();

  if (bomRes.results.length === 0) {
    return { statements: [], totalRecipeCogsKes: 0, belowParItems: [] };
  }

  // Aggregate total raw depletion per stock_item_id across all items in the order
  const depletionByStock = new Map<
    string,
    { row: RecipeJoinRow; totalDepleteQty: number }
  >();

  for (const row of bomRes.results) {
    const soldMenuQty = qtyByMenu.get(row.menu_item_id) ?? 0;
    if (soldMenuQty <= 0) continue;
    const rawDeplete = soldMenuQty * Number(row.qty_per_sale);
    const existing = depletionByStock.get(row.stock_id);
    if (existing) {
      existing.totalDepleteQty += rawDeplete;
    } else {
      depletionByStock.set(row.stock_id, { row, totalDepleteQty: rawDeplete });
    }
  }

  const statements: D1PreparedStatement[] = [];
  const belowParItems: string[] = [];
  let totalRecipeCogsKes = 0;

  for (const { row, totalDepleteQty } of depletionByStock.values()) {
    if (totalDepleteQty <= 0) continue;
    const beforeQty = Number(row.current_qty);
    const afterQty = beforeQty - totalDepleteQty;
    const cogsKes = computeQtyCostKes(totalDepleteQty, row.pack_size, row.pack_cost_kes);
    totalRecipeCogsKes += cogsKes;

    statements.push(
      db
        .prepare(
          `UPDATE stock_items
           SET current_qty = current_qty - ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        )
        .bind(totalDepleteQty, nowIso, row.stock_id, tenantId)
    );

    const movId = `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    statements.push(
      db
        .prepare(
          `INSERT INTO stock_movements (
            id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
            unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
          ) VALUES (?, ?, ?, 'sale_depletion', ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          movId,
          tenantId,
          row.stock_id,
          -totalDepleteQty,
          beforeQty,
          afterQty,
          cogsKes,
          orderId,
          `BOM depletion for settled order ${orderRef} (-${totalDepleteQty} ${row.base_unit})`,
          actorStaffId,
          nowIso
        )
    );

    if (row.par_level_qty > 0 && beforeQty > row.par_level_qty && afterQty <= row.par_level_qty) {
      belowParItems.push(row.stock_name);
      statements.push(
        buildOutboxStatement(db, {
          tenantId,
          eventType: 'stock.below_par',
          aggregateId: row.stock_id,
          payload: {
            stockItemId: row.stock_id,
            code: row.stock_code,
            name: row.stock_name,
            baseUnit: row.base_unit,
            remainingQty: afterQty,
            parLevelQty: row.par_level_qty,
            orderRef,
          },
        })
      );
    }
  }

  return { statements, totalRecipeCogsKes, belowParItems };
}

export async function listManagerStockItems(env: AppEnv, tenantId: TenantId) {
  const [itemsRes, bomRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM stock_items
       WHERE tenant_id = ? AND active = 1
       ORDER BY station ASC, name ASC`
    )
      .bind(tenantId)
      .all<StockItemRow>(),
    env.DB.prepare(
      `SELECT rb.id, rb.menu_item_id, rb.stock_item_id, rb.qty_per_sale, mi.name AS menu_name, mi.sku AS menu_sku
       FROM recipe_bom_items rb
       JOIN menu_items mi ON mi.id = rb.menu_item_id AND mi.tenant_id = rb.tenant_id
       WHERE rb.tenant_id = ?
       ORDER BY mi.name ASC`
    )
      .bind(tenantId)
      .all<{
        id: string;
        menu_item_id: string;
        stock_item_id: string;
        qty_per_sale: number;
        menu_name: string;
        menu_sku: string;
      }>(),
  ]);

  const usageByStock = new Map<string, Array<{ menuItemId: string; menuSku: string; menuName: string; qtyPerSale: number }>>();
  for (const b of bomRes.results) {
    const arr = usageByStock.get(b.stock_item_id) ?? [];
    arr.push({
      menuItemId: b.menu_item_id,
      menuSku: b.menu_sku,
      menuName: b.menu_name,
      qtyPerSale: b.qty_per_sale,
    });
    usageByStock.set(b.stock_item_id, arr);
  }

  return itemsRes.results.map((s) => ({
    ...s,
    belowPar: s.par_level_qty > 0 && s.current_qty <= s.par_level_qty,
    fullPacksEquivalent: Math.floor(Math.max(0, s.current_qty) / Math.max(1, s.pack_size)),
    looseUnitsEquivalent: Math.max(0, s.current_qty) % Math.max(1, s.pack_size),
    stockCostValueKes: computeQtyCostKes(Math.max(0, s.current_qty), s.pack_size, s.pack_cost_kes),
    linkedMenuRecipes: usageByStock.get(s.id) ?? [],
  }));
}

export async function upsertStockItem(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    code: string;
    name: string;
    barcode?: string;
    station: StationType;
    baseUnit: StockBaseUnit;
    packSize: number;
    packCostKes: number;
    retailValuePerPackKes: number;
    initialQty?: number;
    parLevelQty: number;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM stock_items WHERE tenant_id = ? AND code = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.code)
    .first<StockItemRow>();

  const nowIso = new Date().toISOString();
  const cleanBarcode = (input.barcode ?? '').trim();
  const retailPerPack =
    input.retailValuePerPackKes > 0 ? input.retailValuePerPackKes : input.packCostKes;

  if (existing) {
    const effectiveBarcode = cleanBarcode || (existing.barcode ?? '');
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE stock_items
         SET name = ?, barcode = ?, station = ?, base_unit = ?, pack_size = ?, pack_cost_kes = ?,
             retail_value_per_pack_kes = ?, par_level_qty = ?, active = 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(
        input.name,
        effectiveBarcode,
        input.station,
        input.baseUnit,
        input.packSize,
        input.packCostKes,
        retailPerPack,
        input.parLevelQty,
        nowIso,
        existing.id,
        principal.tenantId
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'stock.item_updated',
        resourceType: 'stock_item',
        resourceId: existing.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { code: input.code, barcode: effectiveBarcode, packSize: input.packSize, packCostKes: input.packCostKes },
      }),
    ]);
    const updated = await env.DB.prepare(`SELECT * FROM stock_items WHERE id = ? AND tenant_id = ?`)
      .bind(existing.id, principal.tenantId)
      .first<StockItemRow>();
    return { created: false, item: updated };
  }

  const id = `stk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const openingQty = input.initialQty ?? 0;
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO stock_items (
        id, tenant_id, code, name, barcode, station, base_unit, pack_size, pack_cost_kes,
        retail_value_per_pack_kes, current_qty, par_level_qty, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      input.code,
      input.name,
      cleanBarcode,
      input.station,
      input.baseUnit,
      input.packSize,
      input.packCostKes,
      retailPerPack,
      openingQty,
      input.parLevelQty,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'stock.item_created',
      resourceType: 'stock_item',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        code: input.code,
        name: input.name,
        baseUnit: input.baseUnit,
        packSize: input.packSize,
        packCostKes: input.packCostKes,
        openingQty,
      },
    }),
  ];

  if (openingQty > 0) {
    const movId = `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO stock_movements (
          id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
          unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
        ) VALUES (?, ?, ?, 'restock', ?, 0, ?, ?, 'opening_balance', 'Initial opening stock', ?, ?)`
      ).bind(
        movId,
        principal.tenantId,
        id,
        openingQty,
        openingQty,
        computeQtyCostKes(openingQty, input.packSize, input.packCostKes),
        principal.staffId,
        nowIso
      )
    );
  }

  await env.DB.batch(stmts);
  const created = await env.DB.prepare(`SELECT * FROM stock_items WHERE id = ? AND tenant_id = ?`)
    .bind(id, principal.tenantId)
    .first<StockItemRow>();
  return { created: true, item: created };
}

export async function recordStockItemMovement(
  env: AppEnv,
  principal: AuthPrincipal,
  stockItemId: string,
  input: {
    movementType: 'restock' | 'wastage' | 'adjustment';
    deltaQty?: number;
    packCount?: number;
    setAbsoluteQty?: number;
    packCostKes?: number;
    note: string;
  },
  meta: RequestMeta
) {
  const item = await env.DB.prepare(
    `SELECT * FROM stock_items WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`
  )
    .bind(stockItemId, principal.tenantId)
    .first<StockItemRow>();

  if (!item) {
    throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Raw stock item was not found in this venue.');
  }

  const nextPackCost = input.packCostKes ?? item.pack_cost_kes;
  const beforeQty = Number(item.current_qty);
  let delta: number;
  let afterQty: number;

  if (input.setAbsoluteQty !== undefined) {
    afterQty = input.setAbsoluteQty;
    delta = afterQty - beforeQty;
  } else if (input.packCount !== undefined) {
    const rawUnits = input.packCount * item.pack_size;
    delta = input.movementType === 'wastage' ? -Math.abs(rawUnits) : Math.abs(rawUnits);
    afterQty = beforeQty + delta;
  } else if (input.deltaQty !== undefined && input.deltaQty !== 0) {
    delta = input.movementType === 'wastage' ? -Math.abs(input.deltaQty) : input.deltaQty;
    afterQty = beforeQty + delta;
  } else {
    throw new AppError(400, 'INVALID_STOCK_MOVEMENT', 'Provide packCount, deltaQty, or setAbsoluteQty.');
  }

  if (afterQty < 0 && input.movementType === 'wastage') {
    throw new AppError(
      422,
      'NEGATIVE_STOCK_REJECTED',
      `Cannot record wastage exceeding current recorded stock (${beforeQty} ${item.base_unit}).`
    );
  }

  const nowIso = new Date().toISOString();
  const movId = `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const costImpactKes = computeQtyCostKes(delta, item.pack_size, nextPackCost);

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE stock_items
       SET current_qty = ?, pack_cost_kes = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(afterQty, nextPackCost, nowIso, item.id, principal.tenantId),
    env.DB.prepare(
      `INSERT INTO stock_movements (
        id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
        unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`
    ).bind(
      movId,
      principal.tenantId,
      item.id,
      input.movementType,
      delta,
      beforeQty,
      afterQty,
      costImpactKes,
      input.note,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `stock.${input.movementType}`,
      resourceType: 'stock_item',
      resourceId: item.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        code: item.code,
        qtyBefore: beforeQty,
        qtyAfter: afterQty,
        deltaQty: delta,
        costImpactKes,
      },
    }),
  ]);

  return {
    stockItemId: item.id,
    code: item.code,
    name: item.name,
    baseUnit: item.base_unit,
    qtyBefore: beforeQty,
    qtyAfter: afterQty,
    deltaQty: delta,
    costImpactKes,
    movementId: movId,
  };
}

export async function setMenuItemRecipeBom(
  env: AppEnv,
  principal: AuthPrincipal,
  menuItemId: string,
  lines: Array<{ stockItemId: string; qtyPerSale: number }>,
  meta: RequestMeta
) {
  const menu = await env.DB.prepare(
    `SELECT id, sku, name, price_kes FROM menu_items WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(menuItemId, principal.tenantId)
    .first<{ id: string; sku: string; name: string; price_kes: number }>();

  if (!menu) {
    throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item was not found in this venue.');
  }

  // Deduplicate stockItemIds & verify all belong to this tenant
  const merged = new Map<string, number>();
  for (const l of lines) {
    merged.set(l.stockItemId, (merged.get(l.stockItemId) ?? 0) + l.qtyPerSale);
  }
  const stockIds = Array.from(merged.keys());
  let recipeUnitCogsKes = 0;

  if (stockIds.length > 0) {
    const ph = stockIds.map(() => '?').join(', ');
    const found = await env.DB.prepare(
      `SELECT id, pack_size, pack_cost_kes FROM stock_items
       WHERE tenant_id = ? AND active = 1 AND id IN (${ph})`
    )
      .bind(principal.tenantId, ...stockIds)
      .all<{ id: string; pack_size: number; pack_cost_kes: number }>();

    if (found.results.length !== stockIds.length) {
      throw new AppError(422, 'STOCK_ITEM_NOT_FOUND', 'One or more BOM stock items do not exist in this venue.');
    }
    for (const s of found.results) {
      const q = merged.get(s.id) ?? 0;
      recipeUnitCogsKes += computeQtyCostKes(q, s.pack_size, s.pack_cost_kes);
    }
  }

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(`DELETE FROM recipe_bom_items WHERE tenant_id = ? AND menu_item_id = ?`).bind(
      principal.tenantId,
      menu.id
    ),
  ];

  for (const [stockId, qtyPerSale] of merged.entries()) {
    const bomId = `bom_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO recipe_bom_items (id, tenant_id, menu_item_id, stock_item_id, qty_per_sale, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(bomId, principal.tenantId, menu.id, stockId, qtyPerSale, nowIso)
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'stock.recipe_bom_updated',
      resourceType: 'menu_item',
      resourceId: menu.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        sku: menu.sku,
        name: menu.name,
        ingredientCount: stockIds.length,
        recipeUnitCogsKes,
        grossMarginKes: menu.price_kes - recipeUnitCogsKes,
      },
    })
  );

  await env.DB.batch(stmts);

  return {
    menuItemId: menu.id,
    sku: menu.sku,
    name: menu.name,
    priceKes: menu.price_kes,
    recipeUnitCogsKes,
    grossMarginKes: menu.price_kes - recipeUnitCogsKes,
    grossMarginPct: menu.price_kes > 0 ? Math.round(((menu.price_kes - recipeUnitCogsKes) / menu.price_kes) * 100) : 0,
    lines: Array.from(merged.entries()).map(([stockItemId, qtyPerSale]) => ({ stockItemId, qtyPerSale })),
  };
}

export async function listMenuRecipesWithMargins(env: AppEnv, tenantId: TenantId) {
  const [menusRes, bomsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, sku, category, name, price_kes, station, available
       FROM menu_items WHERE tenant_id = ? ORDER BY category ASC, name ASC`
    )
      .bind(tenantId)
      .all<{
        id: string;
        sku: string;
        category: string;
        name: string;
        price_kes: number;
        station: StationType;
        available: number;
      }>(),
    env.DB.prepare(
      `SELECT rb.menu_item_id, rb.stock_item_id, rb.qty_per_sale,
              si.code AS stock_code, si.name AS stock_name, si.base_unit, si.pack_size, si.pack_cost_kes
       FROM recipe_bom_items rb
       JOIN stock_items si ON si.id = rb.stock_item_id AND si.tenant_id = rb.tenant_id
       WHERE rb.tenant_id = ?`
    )
      .bind(tenantId)
      .all<{
        menu_item_id: string;
        stock_item_id: string;
        qty_per_sale: number;
        stock_code: string;
        stock_name: string;
        base_unit: StockBaseUnit;
        pack_size: number;
        pack_cost_kes: number;
      }>(),
  ]);

  const linesByMenu = new Map<
    string,
    Array<{
      stockItemId: string;
      stockCode: string;
      stockName: string;
      baseUnit: StockBaseUnit;
      qtyPerSale: number;
      lineCostKes: number;
    }>
  >();

  for (const b of bomsRes.results) {
    const arr = linesByMenu.get(b.menu_item_id) ?? [];
    arr.push({
      stockItemId: b.stock_item_id,
      stockCode: b.stock_code,
      stockName: b.stock_name,
      baseUnit: b.base_unit,
      qtyPerSale: b.qty_per_sale,
      lineCostKes: computeQtyCostKes(b.qty_per_sale, b.pack_size, b.pack_cost_kes),
    });
    linesByMenu.set(b.menu_item_id, arr);
  }

  return menusRes.results.map((m) => {
    const bomLines = linesByMenu.get(m.id) ?? [];
    const cogsKes = bomLines.reduce((sum, l) => sum + l.lineCostKes, 0);
    return {
      menuItemId: m.id,
      sku: m.sku,
      category: m.category,
      name: m.name,
      station: m.station,
      available: m.available === 1,
      priceKes: m.price_kes,
      recipeUnitCogsKes: cogsKes,
      grossMarginKes: m.price_kes - cogsKes,
      grossMarginPct: m.price_kes > 0 && bomLines.length > 0 ? Math.round(((m.price_kes - cogsKes) / m.price_kes) * 100) : null,
      bomLines,
    };
  });
}

/**
 * Returns the BLIND count sheet for frontline staff:
 * strictly omits current_qty, pack_cost_kes, retail_value_per_pack_kes, and par_level_qty
 * so bartenders/chefs/cashiers can NEVER peek at expected system stock before counting.
 */
export async function getBlindStockCountSheet(
  env: AppEnv,
  principal: AuthPrincipal,
  stationFilter?: string
): Promise<{ station: string; items: BlindSheetItemView[] }> {
  const effectiveStation =
    principal.stationScope ??
    (stationFilter === 'bar' || stationFilter === 'kitchen' || stationFilter === 'dj' ? stationFilter : 'all');

  const res =
    effectiveStation === 'all'
      ? await env.DB.prepare(
          `SELECT id, code, name, station, base_unit, pack_size
           FROM stock_items
           WHERE tenant_id = ? AND active = 1
           ORDER BY station ASC, name ASC`
        )
          .bind(principal.tenantId)
          .all<{
            id: string;
            code: string;
            name: string;
            station: StationType;
            base_unit: StockBaseUnit;
            pack_size: number;
          }>()
      : await env.DB.prepare(
          `SELECT id, code, name, station, base_unit, pack_size
           FROM stock_items
           WHERE tenant_id = ? AND active = 1 AND station = ?
           ORDER BY name ASC`
        )
          .bind(principal.tenantId, effectiveStation)
          .all<{
            id: string;
            code: string;
            name: string;
            station: StationType;
            base_unit: StockBaseUnit;
            pack_size: number;
          }>();

  return {
    station: effectiveStation,
    items: res.results.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      station: r.station,
      baseUnit: r.base_unit,
      packSize: r.pack_size,
    })),
  };
}

export async function submitBlindStockCount(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    idempotencyKey: string;
    station: 'bar' | 'kitchen' | 'dj' | 'all';
    shiftLabel: string;
    reconcileStock: boolean;
    notes: string;
    lines: Array<{
      stockItemId: string;
      fullPacks?: number;
      looseUnits?: number;
      countedQty?: number;
    }>;
  },
  meta: RequestMeta
) {
  // Enforce station scope if staff member is station-locked (e.g. kitchen chef cannot submit bar count)
  if (principal.stationScope && input.station !== 'all' && input.station !== principal.stationScope) {
    throw new AppError(
      403,
      'STATION_SCOPE_VIOLATION',
      `Your account is scoped to '${principal.stationScope}' and cannot submit counts for '${input.station}'.`
    );
  }
  const effectiveStation = principal.stationScope ?? input.station;
  const canViewVariance = hasPermission(principal.role, 'inventory:write');

  // Idempotency check
  const existing = await env.DB.prepare(
    `SELECT * FROM blind_stock_counts WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first<Record<string, unknown>>();

  if (existing) {
    if (!canViewVariance) {
      return {
        idempotentReplay: true,
        countId: String(existing.id),
        shiftLabel: String(existing.shift_label),
        itemsCounted: Number(existing.items_counted),
        varianceRedacted: true,
        message: 'Blind count already logged for Manager & Owner Z-Report review.',
      };
    }
    const existingLines = await env.DB.prepare(
      `SELECT * FROM blind_stock_count_lines WHERE tenant_id = ? AND count_id = ?`
    )
      .bind(principal.tenantId, String(existing.id))
      .all();
    return {
      idempotentReplay: true,
      countId: String(existing.id),
      varianceRedacted: false,
      summary: existing,
      lines: existingLines.results,
    };
  }

  const uniqueIds = Array.from(new Set(input.lines.map((l) => l.stockItemId)));
  const ph = uniqueIds.map(() => '?').join(', ');
  const stockRes = await env.DB.prepare(
    `SELECT * FROM stock_items WHERE tenant_id = ? AND active = 1 AND id IN (${ph})`
  )
    .bind(principal.tenantId, ...uniqueIds)
    .all<StockItemRow>();

  const stockById = new Map<string, StockItemRow>();
  for (const s of stockRes.results) {
    if (principal.stationScope && s.station !== principal.stationScope) {
      throw new AppError(
        403,
        'STATION_SCOPE_VIOLATION',
        `Cannot submit blind count for '${s.name}' (${s.station}) from a '${principal.stationScope}' account.`
      );
    }
    stockById.set(s.id, s);
  }

  if (stockById.size !== uniqueIds.length) {
    throw new AppError(422, 'STOCK_ITEM_NOT_FOUND', 'One or more counted stock items do not exist in this venue.');
  }

  // Merge duplicate line submissions cleanly
  const countedByStock = new Map<string, number>();
  for (const l of input.lines) {
    const st = stockById.get(l.stockItemId);
    if (!st) continue;
    const computed =
      l.countedQty !== undefined
        ? l.countedQty
        : (l.fullPacks ?? 0) * st.pack_size + (l.looseUnits ?? 0);
    countedByStock.set(st.id, computed);
  }

  const countId = `bsc_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  let shortageLinesCount = 0;
  let surplusLinesCount = 0;
  let totalShortageCostKes = 0;
  let totalShortageRetailKes = 0;
  let totalSurplusCostKes = 0;

  const computedLines: Array<{
    id: string;
    stockItemId: string;
    stockCode: string;
    stockName: string;
    station: StationType;
    baseUnit: StockBaseUnit;
    packSize: number;
    expectedQty: number;
    countedQty: number;
    varianceQty: number;
    varianceCostKes: number;
    varianceRetailKes: number;
  }> = [];

  for (const [stockId, countedQty] of countedByStock.entries()) {
    const st = stockById.get(stockId);
    if (!st) continue;
    const expectedQty = Number(st.current_qty);
    const varianceQty = countedQty - expectedQty;
    const absCost = computeQtyCostKes(varianceQty, st.pack_size, st.pack_cost_kes);
    const retailPerPack = st.retail_value_per_pack_kes > 0 ? st.retail_value_per_pack_kes : st.pack_cost_kes;
    const absRetail = computeQtyCostKes(varianceQty, st.pack_size, retailPerPack);

    const signedCost = varianceQty < 0 ? -absCost : varianceQty > 0 ? absCost : 0;
    const signedRetail = varianceQty < 0 ? -absRetail : varianceQty > 0 ? absRetail : 0;

    if (varianceQty < 0) {
      shortageLinesCount++;
      totalShortageCostKes += absCost;
      totalShortageRetailKes += absRetail;
    } else if (varianceQty > 0) {
      surplusLinesCount++;
      totalSurplusCostKes += absCost;
    }

    computedLines.push({
      id: `bsl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      stockItemId: st.id,
      stockCode: st.code,
      stockName: st.name,
      station: st.station,
      baseUnit: st.base_unit,
      packSize: st.pack_size,
      expectedQty,
      countedQty,
      varianceQty,
      varianceCostKes: signedCost,
      varianceRetailKes: signedRetail,
    });
  }

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO blind_stock_counts (
        id, tenant_id, idempotency_key, station, shift_label,
        submitted_by_staff_id, submitted_by_name, submitted_by_role,
        items_counted, shortage_lines_count, surplus_lines_count,
        total_shortage_cost_kes, total_shortage_retail_kes, total_surplus_cost_kes,
        reconciled_stock, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      countId,
      principal.tenantId,
      input.idempotencyKey,
      effectiveStation,
      input.shiftLabel,
      principal.staffId,
      principal.fullName,
      principal.role,
      computedLines.length,
      shortageLinesCount,
      surplusLinesCount,
      totalShortageCostKes,
      totalShortageRetailKes,
      totalSurplusCostKes,
      input.reconcileStock ? 1 : 0,
      input.notes,
      nowIso
    ),
  ];

  for (const ln of computedLines) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO blind_stock_count_lines (
          id, count_id, tenant_id, stock_item_id, stock_code, stock_name, station,
          base_unit, pack_size, expected_qty, counted_qty, variance_qty,
          variance_cost_kes, variance_retail_kes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        ln.id,
        countId,
        principal.tenantId,
        ln.stockItemId,
        ln.stockCode,
        ln.stockName,
        ln.station,
        ln.baseUnit,
        ln.packSize,
        ln.expectedQty,
        ln.countedQty,
        ln.varianceQty,
        ln.varianceCostKes,
        ln.varianceRetailKes
      )
    );

    if (input.reconcileStock && ln.varianceQty !== 0) {
      stmts.push(
        env.DB.prepare(
          `UPDATE stock_items SET current_qty = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
        ).bind(ln.countedQty, nowIso, ln.stockItemId, principal.tenantId)
      );
      const movId = `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO stock_movements (
            id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
            unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
          ) VALUES (?, ?, ?, 'blind_count_reconcile', ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          movId,
          principal.tenantId,
          ln.stockItemId,
          ln.varianceQty,
          ln.expectedQty,
          ln.countedQty,
          Math.abs(ln.varianceCostKes),
          countId,
          `Blind count ${input.shiftLabel}: expected ${ln.expectedQty} ${ln.baseUnit}, counted ${ln.countedQty} ${ln.baseUnit}`,
          principal.staffId,
          nowIso
        )
      );
    }
  }

  if (totalShortageCostKes > 0 || totalSurplusCostKes > 0) {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'stock.blind_count_variance',
        aggregateId: countId,
        payload: {
          countId,
          station: effectiveStation,
          shiftLabel: input.shiftLabel,
          submittedBy: principal.fullName,
          submittedByRole: principal.role,
          shortageLinesCount,
          surplusLinesCount,
          totalShortageCostKes,
          totalShortageRetailKes,
          totalSurplusCostKes,
          flaggedLines: computedLines
            .filter((l) => l.varianceQty !== 0)
            .map((l) => ({
              code: l.stockCode,
              name: l.stockName,
              baseUnit: l.baseUnit,
              expectedQty: l.expectedQty,
              countedQty: l.countedQty,
              varianceQty: l.varianceQty,
              varianceCostKes: l.varianceCostKes,
              varianceRetailKes: l.varianceRetailKes,
            })),
        },
      })
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'stock.blind_count_submitted',
      resourceType: 'blind_stock_count',
      resourceId: countId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        station: effectiveStation,
        shiftLabel: input.shiftLabel,
        itemsCounted: computedLines.length,
        shortageLinesCount,
        totalShortageCostKes,
        totalShortageRetailKes,
      },
    })
  );

  await env.DB.batch(stmts);

  // CRITICAL ANTI-COLLUSION RULE: Never leak expected_qty or variance back to frontline counter/bar/kitchen staff!
  if (!canViewVariance) {
    return {
      idempotentReplay: false,
      countId,
      station: effectiveStation,
      shiftLabel: input.shiftLabel,
      itemsCounted: computedLines.length,
      varianceRedacted: true,
      message: `Blind physical count (${computedLines.length} item${computedLines.length === 1 ? '' : 's'}) locked and transmitted to Manager & Owner Z-Report.`,
    };
  }

  return {
    idempotentReplay: false,
    countId,
    varianceRedacted: false,
    summary: {
      id: countId,
      station: effectiveStation,
      shiftLabel: input.shiftLabel,
      submittedByName: principal.fullName,
      submittedByRole: principal.role,
      itemsCounted: computedLines.length,
      shortageLinesCount,
      surplusLinesCount,
      totalShortageCostKes,
      totalShortageRetailKes,
      totalSurplusCostKes,
      createdAt: nowIso,
    },
    lines: computedLines,
  };
}

export async function listManagerBlindStockCounts(env: AppEnv, tenantId: TenantId, limit = 20) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const countsRes = await env.DB.prepare(
    `SELECT * FROM blind_stock_counts
     WHERE tenant_id = ?
     ORDER BY created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<Record<string, unknown>>();

  if (countsRes.results.length === 0) {
    return [];
  }

  const ids = countsRes.results.map((c) => String(c.id));
  const ph = ids.map(() => '?').join(', ');
  const linesRes = await env.DB.prepare(
    `SELECT * FROM blind_stock_count_lines
     WHERE tenant_id = ? AND count_id IN (${ph})
     ORDER BY variance_cost_kes ASC`
  )
    .bind(tenantId, ...ids)
    .all<Record<string, unknown>>();

  const linesByCount = new Map<string, Array<Record<string, unknown>>>();
  for (const ln of linesRes.results) {
    const cid = String(ln.count_id);
    const arr = linesByCount.get(cid) ?? [];
    arr.push(ln);
    linesByCount.set(cid, arr);
  }

  return countsRes.results.map((c) => ({
    ...c,
    lines: linesByCount.get(String(c.id)) ?? [],
  }));
}
