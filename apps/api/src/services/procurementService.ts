import {
  type AuthPrincipal,
  type StationType,
  type StockBaseUnit,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { computeQtyCostKes } from './stockErpService.ts';

export interface SupplierRow {
  id: string;
  tenant_id: string;
  name: string;
  kra_pin: string;
  contact_name: string;
  phone: string;
  email: string;
  payment_terms_days: number;
  active: number;
  created_at: string;
  updated_at: string;
}

interface RawStockLookupRow {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  barcode: string;
  station: StationType;
  base_unit: StockBaseUnit;
  pack_size: number;
  pack_cost_kes: number;
  retail_value_per_pack_kes: number;
  current_qty: number;
}

function generateDocNumber(prefix: 'PO' | 'GRN'): string {
  const num = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000) + 100000;
  return `${prefix}-${num}`;
}

export async function listSuppliers(env: AppEnv, tenantId: TenantId) {
  const [supRes, grnAggRes, poAggRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM suppliers
       WHERE tenant_id = ? AND active = 1
       ORDER BY name ASC`
    )
      .bind(tenantId)
      .all<SupplierRow>(),
    env.DB.prepare(
      `SELECT
         supplier_id,
         COUNT(*) AS grn_count,
         COALESCE(SUM(total_cost_kes), 0) AS total_purchased_kes,
         COALESCE(SUM(paid_kes), 0) AS total_paid_kes,
         COALESCE(SUM(input_vat_kes), 0) AS total_input_vat_kes
       FROM goods_received_notes
       WHERE tenant_id = ?
       GROUP BY supplier_id`
    )
      .bind(tenantId)
      .all<{
        supplier_id: string;
        grn_count: number;
        total_purchased_kes: number;
        total_paid_kes: number;
        total_input_vat_kes: number;
      }>(),
    env.DB.prepare(
      `SELECT supplier_id, COUNT(*) AS open_pos_count
       FROM purchase_orders
       WHERE tenant_id = ? AND status IN ('open', 'partially_received')
       GROUP BY supplier_id`
    )
      .bind(tenantId)
      .all<{ supplier_id: string; open_pos_count: number }>(),
  ]);

  const grnBySup = new Map(grnAggRes.results.map((r) => [r.supplier_id, r]));
  const poBySup = new Map(poAggRes.results.map((r) => [r.supplier_id, r.open_pos_count]));

  return supRes.results.map((s) => {
    const g = grnBySup.get(s.id);
    const purchased = Number(g?.total_purchased_kes ?? 0);
    const paid = Number(g?.total_paid_kes ?? 0);
    return {
      ...s,
      openPosCount: Number(poBySup.get(s.id) ?? 0),
      grnCount: Number(g?.grn_count ?? 0),
      totalPurchasedKes: purchased,
      totalPaidKes: paid,
      outstandingPayableKes: Math.max(0, purchased - paid),
      claimableInputVatKes: Number(g?.total_input_vat_kes ?? 0),
    };
  });
}

export async function upsertSupplier(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    name: string;
    kraPin: string;
    contactName: string;
    phone: string;
    email: string;
    paymentTermsDays: number;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM suppliers WHERE tenant_id = ? AND LOWER(name) = LOWER(?) LIMIT 1`
  )
    .bind(principal.tenantId, input.name.trim())
    .first<SupplierRow>();

  const nowIso = new Date().toISOString();

  if (existing) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE suppliers
         SET name = ?, kra_pin = ?, contact_name = ?, phone = ?, email = ?, payment_terms_days = ?, active = 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(
        input.name.trim(),
        input.kraPin,
        input.contactName,
        input.phone,
        input.email,
        input.paymentTermsDays,
        nowIso,
        existing.id,
        principal.tenantId
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'procurement.supplier_updated',
        resourceType: 'supplier',
        resourceId: existing.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { name: input.name.trim(), kraPin: input.kraPin },
      }),
    ]);
    const updated = await env.DB.prepare(`SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?`)
      .bind(existing.id, principal.tenantId)
      .first<SupplierRow>();
    return { created: false, supplier: updated };
  }

  const id = `sup_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO suppliers (
        id, tenant_id, name, kra_pin, contact_name, phone, email, payment_terms_days, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      input.name.trim(),
      input.kraPin,
      input.contactName,
      input.phone,
      input.email,
      input.paymentTermsDays,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'procurement.supplier_created',
      resourceType: 'supplier',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { name: input.name.trim(), kraPin: input.kraPin },
    }),
  ]);

  const created = await env.DB.prepare(`SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?`)
    .bind(id, principal.tenantId)
    .first<SupplierRow>();
  return { created: true, supplier: created };
}

export async function lookupStockItemByBarcodeOrCode(
  env: AppEnv,
  tenantId: TenantId,
  rawQuery: string
) {
  const q = rawQuery.trim();
  if (!q) {
    throw new AppError(400, 'EMPTY_LOOKUP_QUERY', 'Provide a scanned EAN/case barcode or stock code.');
  }

  const exact = await env.DB.prepare(
    `SELECT id, tenant_id, code, name, barcode, station, base_unit, pack_size, pack_cost_kes, retail_value_per_pack_kes, current_qty
     FROM stock_items
     WHERE tenant_id = ? AND active = 1
       AND (barcode = ? OR UPPER(code) = UPPER(?) OR id = ?)
     LIMIT 1`
  )
    .bind(tenantId, q, q, q)
    .first<RawStockLookupRow>();

  if (!exact) {
    throw new AppError(404, 'STOCK_BARCODE_NOT_FOUND', `No raw stock item matched barcode or code '${q}'.`);
  }

  return exact;
}

export async function createPurchaseOrder(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    supplierId: string;
    notes: string;
    lines: Array<{ stockItemId: string; orderedPacks: number; agreedPackCostKes: number }>;
  },
  meta: RequestMeta
) {
  const supplier = await env.DB.prepare(
    `SELECT * FROM suppliers WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`
  )
    .bind(input.supplierId, principal.tenantId)
    .first<SupplierRow>();
  if (!supplier) {
    throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Supplier was not found in this venue.');
  }

  // Merge duplicate stockItemIds
  const merged = new Map<string, { orderedPacks: number; agreedPackCostKes: number }>();
  for (const l of input.lines) {
    const prev = merged.get(l.stockItemId);
    if (prev) {
      prev.orderedPacks += l.orderedPacks;
      prev.agreedPackCostKes = l.agreedPackCostKes;
    } else {
      merged.set(l.stockItemId, { orderedPacks: l.orderedPacks, agreedPackCostKes: l.agreedPackCostKes });
    }
  }

  const stockIds = Array.from(merged.keys());
  const ph = stockIds.map(() => '?').join(', ');
  const foundStock = await env.DB.prepare(
    `SELECT id, code, name, pack_size, base_unit FROM stock_items WHERE tenant_id = ? AND active = 1 AND id IN (${ph})`
  )
    .bind(principal.tenantId, ...stockIds)
    .all<{ id: string; code: string; name: string; pack_size: number; base_unit: string }>();

  if (foundStock.results.length !== stockIds.length) {
    throw new AppError(422, 'STOCK_ITEM_NOT_FOUND', 'One or more Purchase Order stock items do not exist.');
  }

  let expectedTotalKes = 0;
  for (const l of merged.values()) {
    expectedTotalKes += l.orderedPacks * l.agreedPackCostKes;
  }

  const poId = `po_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const poNumber = generateDocNumber('PO');
  const nowIso = new Date().toISOString();

  // Phase 20 (B3): Enforce owner maker-checker approval limit on non-owner POs
  const policy = await env.DB.prepare(
    `SELECT po_maker_checker_threshold_kes FROM tenant_approval_policies WHERE tenant_id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{ po_maker_checker_threshold_kes: number }>();

  const thresholdKes = policy?.po_maker_checker_threshold_kes ?? 0;
  const requiresOwnerApproval =
    thresholdKes > 0 && expectedTotalKes > thresholdKes && !['venue_owner', 'super_admin'].includes(principal.role);
  const approvalStatus = requiresOwnerApproval ? 'pending_owner' : 'approved';
  const approvalRequestId = requiresOwnerApproval
    ? `apr_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`
    : null;

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO purchase_orders (
        id, tenant_id, po_number, supplier_id, status, approval_status, expected_total_kes, notes, created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`
    ).bind(
      poId,
      principal.tenantId,
      poNumber,
      supplier.id,
      approvalStatus,
      expectedTotalKes,
      input.notes,
      principal.staffId,
      nowIso,
      nowIso
    ),
  ];

  if (requiresOwnerApproval && approvalRequestId) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO purchase_approval_requests (
          id, tenant_id, resource_type, resource_id, reference_label, requested_amount_kes, requested_by_staff_id, status
        ) VALUES (?, ?, 'purchase_order', ?, ?, ?, ?, 'pending_owner')`
      ).bind(
        approvalRequestId,
        principal.tenantId,
        poId,
        `${poNumber} (${supplier.name})`,
        expectedTotalKes,
        principal.staffId
      )
    );
  }

  for (const [stockId, line] of merged.entries()) {
    const lineId = `pol_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO purchase_order_lines (
          id, po_id, tenant_id, stock_item_id, ordered_packs, received_packs, agreed_pack_cost_kes
        ) VALUES (?, ?, ?, ?, ?, 0, ?)`
      ).bind(lineId, poId, principal.tenantId, stockId, line.orderedPacks, line.agreedPackCostKes)
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'procurement.po_created',
      resourceType: 'purchase_order',
      resourceId: poId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { poNumber, supplierName: supplier.name, expectedTotalKes, lineCount: merged.size },
    })
  );

  await env.DB.batch(stmts);

  return {
    id: poId,
    poNumber,
    supplierId: supplier.id,
    supplierName: supplier.name,
    status: 'open',
    approvalStatus,
    approvalRequestId,
    expectedTotalKes,
    lineCount: merged.size,
    createdAt: nowIso,
  };
}

export async function listPurchaseOrders(env: AppEnv, tenantId: TenantId, limit = 30) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const posRes = await env.DB.prepare(
    `SELECT po.*, s.name AS supplier_name, s.kra_pin AS supplier_kra_pin
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     WHERE po.tenant_id = ?
     ORDER BY po.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<Record<string, unknown>>();

  if (!posRes.results.length) return [];

  const poIds = posRes.results.map((p) => String(p.id));
  const ph = poIds.map(() => '?').join(', ');
  const linesRes = await env.DB.prepare(
    `SELECT pol.*, si.code AS stock_code, si.name AS stock_name, si.barcode, si.base_unit, si.pack_size
     FROM purchase_order_lines pol
     JOIN stock_items si ON si.id = pol.stock_item_id
     WHERE pol.tenant_id = ? AND pol.po_id IN (${ph})`
  )
    .bind(tenantId, ...poIds)
    .all<Record<string, unknown>>();

  const byPo = new Map<string, Array<Record<string, unknown>>>();
  for (const ln of linesRes.results) {
    const pid = String(ln.po_id);
    const arr = byPo.get(pid) ?? [];
    arr.push(ln);
    byPo.set(pid, arr);
  }

  return posRes.results.map((p) => ({
    ...p,
    lines: byPo.get(String(p.id)) ?? [],
  }));
}

export async function receiveGoodsNoteGrn(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    idempotencyKey: string;
    supplierId: string;
    poId?: string;
    supplierInvoiceRef: string;
    supplierEtimsCuNo: string;
    paidAmountKes: number;
    notes: string;
    lines: Array<{
      stockItemId?: string;
      barcode?: string;
      stockCode?: string;
      receivedPacks: number;
      looseUnits: number;
      receivedPackCostKes: number;
    }>;
  },
  meta: RequestMeta
) {
  // 1. Idempotency check
  const existingGrn = await env.DB.prepare(
    `SELECT * FROM goods_received_notes WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first<Record<string, unknown>>();

  if (existingGrn) {
    const existingLines = await env.DB.prepare(
      `SELECT * FROM goods_received_lines WHERE tenant_id = ? AND grn_id = ?`
    )
      .bind(principal.tenantId, String(existingGrn.id))
      .all();
    return {
      idempotentReplay: true,
      grn: existingGrn,
      lines: existingLines.results,
    };
  }

  // 2. Verify Supplier
  const supplier = await env.DB.prepare(
    `SELECT * FROM suppliers WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`
  )
    .bind(input.supplierId, principal.tenantId)
    .first<SupplierRow>();
  if (!supplier) {
    throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Supplier was not found in this venue.');
  }

  // 3. Optional Purchase Order verification & agreed cost baseline map
  const cleanPoId = (input.poId ?? '').trim();
  const poAgreedByStock = new Map<string, { lineId: string; orderedPacks: number; receivedPacks: number; agreedPackCostKes: number }>();

  if (cleanPoId) {
    const po = await env.DB.prepare(
      `SELECT id, supplier_id, status, COALESCE(approval_status, 'approved') AS approval_status
       FROM purchase_orders WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(cleanPoId, principal.tenantId)
      .first<{ id: string; supplier_id: string; status: string; approval_status: string }>();
    if (!po) {
      throw new AppError(404, 'PO_NOT_FOUND', 'Referenced Purchase Order does not exist in this venue.');
    }
    if (po.supplier_id !== supplier.id) {
      throw new AppError(422, 'PO_SUPPLIER_MISMATCH', 'Referenced Purchase Order belongs to a different supplier.');
    }
    if (po.status === 'cancelled') {
      throw new AppError(409, 'PO_CANCELLED', 'Cannot receive goods against a cancelled Purchase Order.');
    }
    if (po.approval_status !== 'approved') {
      throw new AppError(
        409,
        'PO_PENDING_OWNER_APPROVAL',
        po.approval_status === 'rejected'
          ? 'This Purchase Order was rejected by the business owner.'
          : 'This Purchase Order exceeds the approval limit and must be approved by the business owner before receiving goods.'
      );
    }
    const poLines = await env.DB.prepare(
      `SELECT id, stock_item_id, ordered_packs, received_packs, agreed_pack_cost_kes
       FROM purchase_order_lines WHERE po_id = ? AND tenant_id = ?`
    )
      .bind(cleanPoId, principal.tenantId)
      .all<{
        id: string;
        stock_item_id: string;
        ordered_packs: number;
        received_packs: number;
        agreed_pack_cost_kes: number;
      }>();
    for (const pl of poLines.results) {
      poAgreedByStock.set(pl.stock_item_id, {
        lineId: pl.id,
        orderedPacks: pl.ordered_packs,
        receivedPacks: pl.received_packs,
        agreedPackCostKes: pl.agreed_pack_cost_kes,
      });
    }
  }

  // 4. Load all active raw stock items for tenant so barcode / stockCode / stockItemId resolve cleanly
  const allStockRes = await env.DB.prepare(
    `SELECT id, tenant_id, code, name, barcode, station, base_unit, pack_size, pack_cost_kes, retail_value_per_pack_kes, current_qty
     FROM stock_items WHERE tenant_id = ? AND active = 1`
  )
    .bind(principal.tenantId)
    .all<RawStockLookupRow>();

  const byId = new Map<string, RawStockLookupRow>();
  const byBarcode = new Map<string, RawStockLookupRow>();
  const byCode = new Map<string, RawStockLookupRow>();
  for (const s of allStockRes.results) {
    byId.set(s.id, s);
    if (s.barcode) byBarcode.set(s.barcode.trim(), s);
    byCode.set(s.code.trim().toUpperCase(), s);
  }

  // Merge duplicate resolved stock items in the same GRN
  const mergedLines = new Map<
    string,
    { stock: RawStockLookupRow; receivedPacks: number; looseUnits: number; receivedPackCostKes: number }
  >();

  for (const rawLine of input.lines) {
    const resolved =
      (rawLine.stockItemId ? byId.get(rawLine.stockItemId.trim()) : undefined) ??
      (rawLine.barcode ? byBarcode.get(rawLine.barcode.trim()) : undefined) ??
      (rawLine.stockCode ? byCode.get(rawLine.stockCode.trim().toUpperCase()) : undefined);

    if (!resolved) {
      const label = rawLine.barcode || rawLine.stockCode || rawLine.stockItemId || 'unknown';
      throw new AppError(422, 'STOCK_ITEM_NOT_FOUND', `Raw stock item '${label}' was not found in this venue.`);
    }

    const existing = mergedLines.get(resolved.id);
    if (existing) {
      existing.receivedPacks += rawLine.receivedPacks;
      existing.looseUnits += rawLine.looseUnits;
      existing.receivedPackCostKes = rawLine.receivedPackCostKes;
    } else {
      mergedLines.set(resolved.id, {
        stock: resolved,
        receivedPacks: rawLine.receivedPacks,
        looseUnits: rawLine.looseUnits,
        receivedPackCostKes: rawLine.receivedPackCostKes,
      });
    }
  }

  const grnId = `grn_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const grnNumber = generateDocNumber('GRN');
  const nowIso = new Date().toISOString();

  let totalCostKes = 0;
  let priceCreepLinesCount = 0;
  let priceCreepTotalKes = 0;

  const computedLines: Array<{
    id: string;
    stock: RawStockLookupRow;
    receivedPacks: number;
    looseUnits: number;
    totalRawQtyAdded: number;
    prevPackCostKes: number;
    receivedPackCostKes: number;
    newWeightedPackCostKes: number;
    priceCreepPerPackKes: number;
    lineTotalCostKes: number;
    qtyBefore: number;
    qtyAfter: number;
  }> = [];

  for (const entry of mergedLines.values()) {
    const st = entry.stock;
    const totalRawQtyAdded = entry.receivedPacks * st.pack_size + entry.looseUnits;
    if (totalRawQtyAdded <= 0) {
      throw new AppError(400, 'ZERO_GRN_QTY', `GRN line for '${st.name}' must add a positive quantity.`);
    }

    const lineTotalCostKes = computeQtyCostKes(totalRawQtyAdded, st.pack_size, entry.receivedPackCostKes);
    totalCostKes += lineTotalCostKes;

    const poBaseline = poAgreedByStock.get(st.id)?.agreedPackCostKes;
    const baselinePackCostKes = poBaseline !== undefined ? poBaseline : Number(st.pack_cost_kes);
    const priceCreepPerPackKes =
      baselinePackCostKes > 0 && entry.receivedPackCostKes > baselinePackCostKes
        ? entry.receivedPackCostKes - baselinePackCostKes
        : 0;

    if (priceCreepPerPackKes > 0) {
      priceCreepLinesCount++;
      priceCreepTotalKes += computeQtyCostKes(totalRawQtyAdded, st.pack_size, priceCreepPerPackKes);
    }

    const qtyBefore = Number(st.current_qty);
    const qtyAfter = qtyBefore + totalRawQtyAdded;

    // Weighted-average pack cost calculation (using positive on-hand balance only so negative stock anomalies never distort cost)
    const positiveOnHand = Math.max(0, qtyBefore);
    let newWeightedPackCostKes = entry.receivedPackCostKes;
    if (positiveOnHand > 0 && st.pack_cost_kes > 0 && entry.receivedPackCostKes > 0) {
      const existingValKes = (positiveOnHand * st.pack_cost_kes) / st.pack_size;
      const combinedQty = positiveOnHand + totalRawQtyAdded;
      newWeightedPackCostKes = Math.round(((existingValKes + lineTotalCostKes) * st.pack_size) / combinedQty);
    }

    computedLines.push({
      id: `grl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      stock: st,
      receivedPacks: entry.receivedPacks,
      looseUnits: entry.looseUnits,
      totalRawQtyAdded,
      prevPackCostKes: baselinePackCostKes,
      receivedPackCostKes: entry.receivedPackCostKes,
      newWeightedPackCostKes,
      priceCreepPerPackKes,
      lineTotalCostKes,
      qtyBefore,
      qtyAfter,
    });
  }

  // KRA Input VAT (16% VAT-inclusive) is claimable strictly when Supplier KRA PIN + Supplier eTIMS CU Invoice Number are captured
  const hasValidEtimsInput = Boolean(supplier.kra_pin.trim() && input.supplierEtimsCuNo.trim());
  const taxablePurchaseKes = hasValidEtimsInput ? Math.round((totalCostKes * 100) / 116) : totalCostKes;
  const inputVatKes = hasValidEtimsInput ? Math.max(0, totalCostKes - taxablePurchaseKes) : 0;

  const paidKes = Math.min(totalCostKes, Math.max(0, input.paidAmountKes));
  const paymentStatus: 'unpaid' | 'partial' | 'paid' =
    totalCostKes === 0 || paidKes >= totalCostKes ? 'paid' : paidKes > 0 ? 'partial' : 'unpaid';

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO goods_received_notes (
        id, tenant_id, idempotency_key, grn_number, supplier_id, po_id,
        supplier_invoice_ref, supplier_etims_cu_no, total_cost_kes, input_vat_kes,
        paid_kes, payment_status, price_creep_lines_count, price_creep_total_kes,
        notes, received_by_staff_id, received_by_name, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      grnId,
      principal.tenantId,
      input.idempotencyKey,
      grnNumber,
      supplier.id,
      cleanPoId || null,
      input.supplierInvoiceRef,
      input.supplierEtimsCuNo,
      totalCostKes,
      inputVatKes,
      paidKes,
      paymentStatus,
      priceCreepLinesCount,
      priceCreepTotalKes,
      input.notes,
      principal.staffId,
      principal.fullName,
      nowIso,
      nowIso
    ),
  ];

  for (const ln of computedLines) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO goods_received_lines (
          id, grn_id, tenant_id, stock_item_id, stock_code, stock_name, barcode,
          base_unit, pack_size, received_packs, loose_units, total_raw_qty_added,
          prev_pack_cost_kes, received_pack_cost_kes, new_weighted_pack_cost_kes,
          price_creep_per_pack_kes, line_total_cost_kes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        ln.id,
        grnId,
        principal.tenantId,
        ln.stock.id,
        ln.stock.code,
        ln.stock.name,
        ln.stock.barcode ?? '',
        ln.stock.base_unit,
        ln.stock.pack_size,
        ln.receivedPacks,
        ln.looseUnits,
        ln.totalRawQtyAdded,
        ln.prevPackCostKes,
        ln.receivedPackCostKes,
        ln.newWeightedPackCostKes,
        ln.priceCreepPerPackKes,
        ln.lineTotalCostKes
      ),
      env.DB.prepare(
        `UPDATE stock_items
         SET current_qty = current_qty + ?, pack_cost_kes = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(ln.totalRawQtyAdded, ln.newWeightedPackCostKes, nowIso, ln.stock.id, principal.tenantId),
      env.DB.prepare(
        `INSERT INTO stock_movements (
          id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
          unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
        ) VALUES (?, ?, ?, 'restock', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        principal.tenantId,
        ln.stock.id,
        ln.totalRawQtyAdded,
        ln.qtyBefore,
        ln.qtyAfter,
        ln.lineTotalCostKes,
        grnNumber,
        `GRN ${grnNumber} from ${supplier.name}${input.supplierInvoiceRef ? ` (Inv ${input.supplierInvoiceRef})` : ''}`,
        principal.staffId,
        nowIso
      )
    );

    const poTrack = poAgreedByStock.get(ln.stock.id);
    if (cleanPoId && poTrack && ln.receivedPacks > 0) {
      poTrack.receivedPacks += ln.receivedPacks;
      stmts.push(
        env.DB.prepare(
          `UPDATE purchase_order_lines
           SET received_packs = received_packs + ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(ln.receivedPacks, poTrack.lineId, principal.tenantId)
      );
    }
  }

  if (cleanPoId && poAgreedByStock.size > 0) {
    let allFulfilled = true;
    let anyReceived = false;
    for (const pl of poAgreedByStock.values()) {
      if (pl.receivedPacks > 0) anyReceived = true;
      if (pl.receivedPacks < pl.orderedPacks) allFulfilled = false;
    }
    const nextPoStatus = allFulfilled ? 'received' : anyReceived ? 'partially_received' : 'open';
    stmts.push(
      env.DB.prepare(`UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
        nextPoStatus,
        nowIso,
        cleanPoId,
        principal.tenantId
      )
    );
  }

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'procurement.grn_posted',
      aggregateId: grnId,
      payload: {
        grnId,
        grnNumber,
        supplierId: supplier.id,
        supplierName: supplier.name,
        supplierKraPin: supplier.kra_pin,
        supplierEtimsCuNo: input.supplierEtimsCuNo,
        totalCostKes,
        inputVatKes,
        paymentStatus,
        priceCreepLinesCount,
        priceCreepTotalKes,
      },
    })
  );

  if (priceCreepTotalKes > 0) {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'procurement.price_creep_alert',
        aggregateId: grnId,
        payload: {
          grnId,
          grnNumber,
          supplierName: supplier.name,
          priceCreepLinesCount,
          priceCreepTotalKes,
          flaggedItems: computedLines
            .filter((l) => l.priceCreepPerPackKes > 0)
            .map((l) => ({
              code: l.stock.code,
              name: l.stock.name,
              prevPackCostKes: l.prevPackCostKes,
              receivedPackCostKes: l.receivedPackCostKes,
              priceCreepPerPackKes: l.priceCreepPerPackKes,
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
      action: 'procurement.grn_received',
      resourceType: 'goods_received_note',
      resourceId: grnId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        grnNumber,
        supplierName: supplier.name,
        totalCostKes,
        inputVatKes,
        priceCreepTotalKes,
        lineCount: computedLines.length,
      },
    })
  );

  await env.DB.batch(stmts);

  const createdGrn = await env.DB.prepare(
    `SELECT * FROM goods_received_notes WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(grnId, principal.tenantId)
    .first<Record<string, unknown>>();

  return {
    idempotentReplay: false,
    grn: createdGrn,
    inputVatClaimable: hasValidEtimsInput,
    inputVatWarning: hasValidEtimsInput
      ? null
      : 'Attach Supplier KRA PIN and KRA eTIMS CU Invoice Number to claim 16% Input VAT.',
    lines: computedLines.map((l) => ({
      id: l.id,
      stockItemId: l.stock.id,
      stockCode: l.stock.code,
      stockName: l.stock.name,
      barcode: l.stock.barcode,
      receivedPacks: l.receivedPacks,
      looseUnits: l.looseUnits,
      totalRawQtyAdded: l.totalRawQtyAdded,
      qtyBefore: l.qtyBefore,
      qtyAfter: l.qtyAfter,
      prevPackCostKes: l.prevPackCostKes,
      receivedPackCostKes: l.receivedPackCostKes,
      newWeightedPackCostKes: l.newWeightedPackCostKes,
      priceCreepPerPackKes: l.priceCreepPerPackKes,
      lineTotalCostKes: l.lineTotalCostKes,
    })),
  };
}

export async function listGoodsReceivedNotes(env: AppEnv, tenantId: TenantId, limit = 30) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const grnRes = await env.DB.prepare(
    `SELECT g.*, s.name AS supplier_name, s.kra_pin AS supplier_kra_pin
     FROM goods_received_notes g
     JOIN suppliers s ON s.id = g.supplier_id
     WHERE g.tenant_id = ?
     ORDER BY g.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<Record<string, unknown>>();

  if (!grnRes.results.length) return [];

  const grnIds = grnRes.results.map((g) => String(g.id));
  const ph = grnIds.map(() => '?').join(', ');
  const linesRes = await env.DB.prepare(
    `SELECT * FROM goods_received_lines WHERE tenant_id = ? AND grn_id IN (${ph})`
  )
    .bind(tenantId, ...grnIds)
    .all<Record<string, unknown>>();

  const byGrn = new Map<string, Array<Record<string, unknown>>>();
  for (const ln of linesRes.results) {
    const gid = String(ln.grn_id);
    const arr = byGrn.get(gid) ?? [];
    arr.push(ln);
    byGrn.set(gid, arr);
  }

  return grnRes.results.map((g) => ({
    ...g,
    outstandingKes: Math.max(0, Number(g.total_cost_kes ?? 0) - Number(g.paid_kes ?? 0)),
    lines: byGrn.get(String(g.id)) ?? [],
  }));
}

export async function recordSupplierGrnPayment(
  env: AppEnv,
  principal: AuthPrincipal,
  grnId: string,
  input: { amountKes: number; paymentRef: string; note: string },
  meta: RequestMeta
) {
  const grn = await env.DB.prepare(
    `SELECT id, grn_number, total_cost_kes, paid_kes, payment_status, notes
     FROM goods_received_notes WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(grnId, principal.tenantId)
    .first<{
      id: string;
      grn_number: string;
      total_cost_kes: number;
      paid_kes: number;
      payment_status: string;
      notes: string;
    }>();

  if (!grn) {
    throw new AppError(404, 'GRN_NOT_FOUND', 'Goods Received Note was not found in this venue.');
  }

  const remaining = Math.max(0, grn.total_cost_kes - grn.paid_kes);
  if (remaining === 0) {
    throw new AppError(409, 'GRN_ALREADY_PAID', `GRN ${grn.grn_number} is already paid in full.`);
  }
  if (input.amountKes > remaining) {
    throw new AppError(
      422,
      'OVERPAYMENT_REJECTED',
      `Payment KES ${input.amountKes} exceeds remaining payable balance KES ${remaining}.`
    );
  }

  const nextPaid = grn.paid_kes + input.amountKes;
  const nextStatus = nextPaid >= grn.total_cost_kes ? 'paid' : 'partial';
  const nowIso = new Date().toISOString();
  const appendedNote = [grn.notes, `Paid KES ${input.amountKes} (${input.paymentRef}) ${input.note}`.trim()]
    .filter(Boolean)
    .join(' | ')
    .slice(0, 500);

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE goods_received_notes
       SET paid_kes = ?, payment_status = ?, notes = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextPaid, nextStatus, appendedNote, nowIso, grn.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'procurement.supplier_paid',
      resourceType: 'goods_received_note',
      resourceId: grn.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        grnNumber: grn.grn_number,
        amountKes: input.amountKes,
        paymentRef: input.paymentRef,
        nextPaidKes: nextPaid,
        paymentStatus: nextStatus,
      },
    }),
  ]);

  return {
    grnId: grn.id,
    grnNumber: grn.grn_number,
    totalCostKes: grn.total_cost_kes,
    paidKes: nextPaid,
    outstandingKes: grn.total_cost_kes - nextPaid,
    paymentStatus: nextStatus,
  };
}
