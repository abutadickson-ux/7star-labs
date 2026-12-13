import { type AuthPrincipal, type StaffId, type TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { buildRecipeBomDeductionStatements } from './stockErpService.ts';

interface StockMenuItemRow {
  id: string;
  name: string;
  sku: string;
  available: number;
  stock_qty: number | null;
  low_stock_threshold: number;
}

/**
 * Aggregates duplicate menu item quantities in a single order and builds atomic D1 statements
 * to decrement tracked stock_qty, Auto-86 (available = 0) when stock reaches 0, append immutable
 * inventory_movements audit rows, and enqueue inventory.low_stock / inventory.auto_86 outbox alerts.
 */
export async function buildInventoryDeductionStatements(
  db: D1Database,
  tenantId: TenantId,
  items: Array<{ menuItemId: string; itemName: string; quantity: number }>,
  orderId: string,
  orderRef: string,
  actorStaffId: StaffId | null,
  nowIso: string
): Promise<{ statements: D1PreparedStatement[]; auto86Items: string[]; lowStockItems: string[] }> {
  const qtyByItem = new Map<string, number>();
  for (const it of items) {
    qtyByItem.set(it.menuItemId, (qtyByItem.get(it.menuItemId) ?? 0) + it.quantity);
  }
  const ids = Array.from(qtyByItem.keys());
  if (!ids.length) {
    return { statements: [], auto86Items: [], lowStockItems: [] };
  }

  const placeholders = ids.map(() => '?').join(', ');
  const rows = await db
    .prepare(
      `SELECT id, name, sku, available, stock_qty, low_stock_threshold
       FROM menu_items
       WHERE tenant_id = ? AND id IN (${placeholders})`
    )
    .bind(tenantId, ...ids)
    .all<StockMenuItemRow>();

  const statements: D1PreparedStatement[] = [];
  const auto86Items: string[] = [];
  const lowStockItems: string[] = [];

  for (const row of rows.results) {
    if (row.stock_qty === null || row.stock_qty === undefined) {
      continue; // Untracked (unlimited) menu item
    }
    const soldQty = qtyByItem.get(row.id) ?? 0;
    if (soldQty <= 0) continue;

    const beforeQty = Number(row.stock_qty);
    const afterQty = Math.max(0, beforeQty - soldQty);
    const hitZero = afterQty === 0;
    const hitLow = afterQty > 0 && afterQty <= Number(row.low_stock_threshold ?? 3);

    statements.push(
      db
        .prepare(
          `UPDATE menu_items
           SET stock_qty = MAX(0, stock_qty - ?),
               available = CASE WHEN MAX(0, stock_qty - ?) <= 0 THEN 0 ELSE available END,
               updated_at = ?
           WHERE id = ? AND tenant_id = ? AND stock_qty IS NOT NULL`
        )
        .bind(soldQty, soldQty, nowIso, row.id, tenantId)
    );

    const saleMovId = `inv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    statements.push(
      db
        .prepare(
          `INSERT INTO inventory_movements (
            id, tenant_id, menu_item_id, movement_type, delta_qty, qty_before, qty_after,
            reference_id, note, actor_staff_id, created_at
          ) VALUES (?, ?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          saleMovId,
          tenantId,
          row.id,
          -soldQty,
          beforeQty,
          afterQty,
          orderId,
          `Settled order ${orderRef}`,
          actorStaffId,
          nowIso
        )
    );

    if (hitZero) {
      auto86Items.push(row.name);
      const autoMovId = `inv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      statements.push(
        db
          .prepare(
            `INSERT INTO inventory_movements (
              id, tenant_id, menu_item_id, movement_type, delta_qty, qty_before, qty_after,
              reference_id, note, actor_staff_id, created_at
            ) VALUES (?, ?, ?, 'auto_86', 0, 0, 0, ?, ?, ?, ?)`
          )
          .bind(
            autoMovId,
            tenantId,
            row.id,
            orderId,
            `Auto-86 triggered: ${row.name} reached 0 stock`,
            actorStaffId,
            nowIso
          )
      );
      statements.push(
        buildOutboxStatement(db, {
          tenantId,
          eventType: 'inventory.auto_86',
          aggregateId: row.id,
          payload: {
            menuItemId: row.id,
            sku: row.sku,
            name: row.name,
            orderId,
            orderRef,
            remainingQty: 0,
          },
        })
      );
    } else if (hitLow) {
      lowStockItems.push(row.name);
      statements.push(
        buildOutboxStatement(db, {
          tenantId,
          eventType: 'inventory.low_stock',
          aggregateId: row.id,
          payload: {
            menuItemId: row.id,
            sku: row.sku,
            name: row.name,
            remainingQty: afterQty,
            lowStockThreshold: row.low_stock_threshold,
          },
        })
      );
    }
  }

  // Phase 10: Atomically deplete raw liquid/kitchen/packaged stock_items via Recipe BOMs & record exact KES COGS
  const bomDeduction = await buildRecipeBomDeductionStatements(
    db,
    tenantId,
    items,
    orderId,
    orderRef,
    actorStaffId,
    nowIso
  );
  statements.push(...bomDeduction.statements);

  return { statements, auto86Items, lowStockItems };
}

export async function adjustMenuItemInventory(
  env: AppEnv,
  principal: AuthPrincipal,
  menuItemId: string,
  input: {
    movementType: 'restock' | 'wastage' | 'adjustment';
    deltaQty?: number;
    setAbsoluteQty?: number | null;
    lowStockThreshold?: number;
    note: string;
  },
  meta: RequestMeta
) {
  const item = await env.DB.prepare(
    `SELECT id, name, sku, available, stock_qty, low_stock_threshold
     FROM menu_items
     WHERE id = ? AND tenant_id = ?
     LIMIT 1`
  )
    .bind(menuItemId, principal.tenantId)
    .first<StockMenuItemRow>();

  if (!item) {
    throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found in this venue.');
  }

  const nowIso = new Date().toISOString();
  const prevQty = item.stock_qty === null || item.stock_qty === undefined ? null : Number(item.stock_qty);
  const nextThreshold = input.lowStockThreshold ?? Number(item.low_stock_threshold ?? 3);

  let nextQty: number | null;
  let effectiveDelta: number;

  if (input.setAbsoluteQty !== undefined) {
    nextQty = input.setAbsoluteQty;
    effectiveDelta = nextQty === null ? 0 : nextQty - (prevQty ?? 0);
  } else if (input.deltaQty !== undefined && input.deltaQty !== 0) {
    const base = prevQty ?? 0;
    const signedDelta = input.movementType === 'wastage' ? -Math.abs(input.deltaQty) : input.deltaQty;
    const computed = base + signedDelta;
    if (computed < 0) {
      throw new AppError(
        422,
        'NEGATIVE_STOCK_REJECTED',
        `Cannot reduce '${item.name}' stock below 0 (current stock: ${base}, delta: ${signedDelta}).`
      );
    }
    nextQty = computed;
    effectiveDelta = signedDelta;
  } else if (input.lowStockThreshold !== undefined) {
    nextQty = prevQty;
    effectiveDelta = 0;
  } else {
    throw new AppError(400, 'INVALID_STOCK_ADJUSTMENT', 'Provide either deltaQty, setAbsoluteQty, or lowStockThreshold.');
  }

  // Auto-86 if tracked stock reaches 0; automatically restore availability when restocking above 0!
  let nextAvailable = item.available;
  if (nextQty === 0) {
    nextAvailable = 0;
  } else if (nextQty !== null && nextQty > 0 && input.movementType === 'restock' && item.available === 0) {
    nextAvailable = 1;
  } else if (nextQty === null && item.available === 0 && input.movementType === 'restock') {
    nextAvailable = 1;
  }

  const movId = `inv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE menu_items
       SET stock_qty = ?, low_stock_threshold = ?, available = ?, updated_by = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextQty, nextThreshold, nextAvailable, principal.staffId, nowIso, item.id, principal.tenantId),
    env.DB.prepare(
      `INSERT INTO inventory_movements (
        id, tenant_id, menu_item_id, movement_type, delta_qty, qty_before, qty_after,
        reference_id, note, actor_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`
    ).bind(
      movId,
      principal.tenantId,
      item.id,
      input.movementType,
      effectiveDelta,
      prevQty,
      nextQty,
      input.note || `${input.movementType} by ${principal.username}`,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `inventory.${input.movementType}`,
      resourceType: 'menu_item',
      resourceId: item.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        sku: item.sku,
        name: item.name,
        qtyBefore: prevQty,
        qtyAfter: nextQty,
        deltaQty: effectiveDelta,
        available: nextAvailable === 1,
        lowStockThreshold: nextThreshold,
      },
    }),
  ];

  if (nextQty !== null && nextQty === 0) {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'inventory.auto_86',
        aggregateId: item.id,
        payload: { menuItemId: item.id, sku: item.sku, name: item.name, remainingQty: 0 },
      })
    );
  } else {
    if (input.movementType === 'restock' || nextAvailable !== item.available) {
      stmts.push(
        buildOutboxStatement(env.DB, {
          tenantId: principal.tenantId,
          eventType: 'inventory.restocked',
          aggregateId: item.id,
          payload: {
            menuItemId: item.id,
            sku: item.sku,
            name: item.name,
            remainingQty: nextQty,
            available: nextAvailable === 1,
          },
        })
      );
    }
    if (nextQty !== null && nextQty <= nextThreshold) {
      stmts.push(
        buildOutboxStatement(env.DB, {
          tenantId: principal.tenantId,
          eventType: 'inventory.low_stock',
          aggregateId: item.id,
          payload: { menuItemId: item.id, sku: item.sku, name: item.name, remainingQty: nextQty, lowStockThreshold: nextThreshold },
        })
      );
    }
  }

  await env.DB.batch(stmts);

  return {
    id: item.id,
    sku: item.sku,
    name: item.name,
    qtyBefore: prevQty,
    qtyAfter: nextQty,
    deltaQty: effectiveDelta,
    available: nextAvailable === 1,
    lowStockThreshold: nextThreshold,
    movementId: movId,
  };
}

export async function listInventoryMovements(env: AppEnv, tenantId: TenantId, limit = 80) {
  const safeLimit = Math.min(Math.max(limit, 1), 300);
  const res = await env.DB.prepare(
    `SELECT im.*, mi.name AS item_name, mi.sku, su.full_name AS actor_name
     FROM inventory_movements im
     LEFT JOIN menu_items mi ON mi.id = im.menu_item_id
     LEFT JOIN staff_users su ON su.id = im.actor_staff_id
     WHERE im.tenant_id = ?
     ORDER BY im.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all();
  return res.results;
}
