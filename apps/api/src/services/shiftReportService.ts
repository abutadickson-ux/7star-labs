import { type AuthPrincipal, type TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

export interface ShiftCloseRow {
  id: string;
  tenant_id: string;
  shift_seq: number;
  shift_label: string;
  period_start: string;
  period_end: string;
  orders_total: number;
  orders_paid: number;
  orders_unpaid: number;
  refund_flags_count: number;
  gross_settled_kes: number;
  mpesa_verified_kes: number;
  manual_till_kes: number;
  expected_cash_kes: number;
  declared_cash_kes: number;
  cash_variance_kes: number;
  expected_pdq_kes: number;
  declared_pdq_kes: number;
  pdq_variance_kes: number;
  door_admissions: number;
  door_rejections: number;
  avg_dispatch_seconds: number;
  recipe_cogs_kes: number;
  stock_shortage_cost_kes: number;
  stock_shortage_retail_kes: number;
  blind_counts_submitted: number;
  output_vat_kes: number;
  input_vat_claimable_kes: number;
  grn_deliveries_kes: number;
  notes: string;
  prev_close_hash: string;
  close_hash: string;
  closed_by_staff_id: string;
  created_at: string;
}

const GENESIS_HASH = '0'.repeat(64);

/**
 * RFC-4180 CSV cell escaping + Excel/Sheets CSV formula injection neutralization.
 * Prefixes cells starting with =, +, -, @, \t, or \r with a single quote so accountants
 * opening exported ledgers in Excel can never trigger malicious formula execution.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export async function computeShiftCloseHash(payload: {
  tenantId: string;
  shiftSeq: number;
  periodStart: string;
  periodEnd: string;
  grossSettledKes: number;
  mpesaVerifiedKes: number;
  manualTillKes: number;
  expectedCashKes: number;
  declaredCashKes: number;
  cashVarianceKes: number;
  expectedPdqKes: number;
  declaredPdqKes: number;
  pdqVarianceKes: number;
  ordersPaid: number;
  refundFlagsCount: number;
  prevCloseHash: string;
}): Promise<string> {
  const canonical = [
    payload.tenantId,
    String(payload.shiftSeq),
    payload.periodStart,
    payload.periodEnd,
    String(payload.grossSettledKes),
    String(payload.mpesaVerifiedKes),
    String(payload.manualTillKes),
    String(payload.expectedCashKes),
    String(payload.declaredCashKes),
    String(payload.cashVarianceKes),
    String(payload.expectedPdqKes),
    String(payload.declaredPdqKes),
    String(payload.pdqVarianceKes),
    String(payload.ordersPaid),
    String(payload.refundFlagsCount),
    payload.prevCloseHash,
  ].join('|');
  return sha256Hex(canonical);
}

async function aggregateShiftWindow(env: AppEnv, tenantId: TenantId, periodStart: string, periodEnd: string) {
  const [ledgerAgg, orderAgg, doorAgg, ticketSla, topItems, newGuests, cogsAgg, blindAgg, etimsAgg, grnAgg] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS gross_settled_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'mpesa_stk' THEN amount_kes ELSE 0 END), 0) AS mpesa_verified_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'manual_till' THEN amount_kes ELSE 0 END), 0) AS manual_till_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'cash' THEN amount_kes ELSE 0 END), 0) AS expected_cash_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'card_pdq' THEN amount_kes ELSE 0 END), 0) AS expected_pdq_kes,
         SUM(CASE WHEN entry_type = 'refund_flag' THEN 1 ELSE 0 END) AS refund_flags_count
       FROM payment_ledger
       WHERE tenant_id = ? AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{
        gross_settled_kes: number;
        mpesa_verified_kes: number;
        manual_till_kes: number;
        expected_cash_kes: number;
        expected_pdq_kes: number;
        refund_flags_count: number | null;
      }>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS orders_total,
         SUM(CASE WHEN status IN ('paid', 'preparing', 'dispatched', 'refund_flagged') THEN 1 ELSE 0 END) AS orders_paid,
         SUM(CASE WHEN status IN ('pending_payment', 'void') THEN 1 ELSE 0 END) AS orders_unpaid
       FROM orders
       WHERE tenant_id = ? AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ orders_total: number; orders_paid: number | null; orders_unpaid: number | null }>(),
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN admitted = 1 THEN 1 ELSE 0 END) AS admissions,
         SUM(CASE WHEN admitted = 0 THEN 1 ELSE 0 END) AS rejections
       FROM door_scans
       WHERE tenant_id = ? AND scanned_at > ? AND scanned_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ admissions: number | null; rejections: number | null }>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS dispatched_count,
         COALESCE(AVG((julianday(dispatched_at) - julianday(created_at)) * 86400.0), 0) AS avg_dispatch_sec
       FROM station_tickets
       WHERE tenant_id = ? AND status = 'dispatched' AND dispatched_at IS NOT NULL
         AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ dispatched_count: number; avg_dispatch_sec: number }>(),
    env.DB.prepare(
      `SELECT oi.item_name, oi.station, SUM(oi.quantity) AS units_sold, SUM(oi.line_total_kes) AS revenue_kes
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE oi.tenant_id = ? AND o.status IN ('paid', 'preparing', 'dispatched')
         AND o.created_at > ? AND o.created_at <= ?
       GROUP BY oi.item_name, oi.station
       ORDER BY revenue_kes DESC
       LIMIT 8`
    )
      .bind(tenantId, periodStart, periodEnd)
      .all<{ item_name: string; station: string; units_sold: number; revenue_kes: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS new_vip_count
       FROM guests
       WHERE tenant_id = ? AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ new_vip_count: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(unit_cost_impact_kes), 0) AS recipe_cogs_kes
       FROM stock_movements
       WHERE tenant_id = ? AND movement_type = 'sale_depletion'
         AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ recipe_cogs_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS blind_counts_submitted,
         COALESCE(SUM(total_shortage_cost_kes), 0) AS stock_shortage_cost_kes,
         COALESCE(SUM(total_shortage_retail_kes), 0) AS stock_shortage_retail_kes
       FROM blind_stock_counts
       WHERE tenant_id = ? AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{
        blind_counts_submitted: number;
        stock_shortage_cost_kes: number;
        stock_shortage_retail_kes: number;
      }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN vat_amount_kes ELSE -vat_amount_kes END), 0) AS output_vat_kes
       FROM etims_fiscal_invoices
       WHERE tenant_id = ? AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ output_vat_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(total_cost_kes), 0) AS grn_deliveries_kes,
         COALESCE(SUM(input_vat_kes), 0) AS input_vat_claimable_kes
       FROM goods_received_notes
       WHERE tenant_id = ? AND created_at > ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ grn_deliveries_kes: number; input_vat_claimable_kes: number }>(),
  ]);

  const grossSettledKes = Number(ledgerAgg?.gross_settled_kes ?? 0);
  const recipeCogsKes = Number(cogsAgg?.recipe_cogs_kes ?? 0);
  const stockShortageCostKes = Number(blindAgg?.stock_shortage_cost_kes ?? 0);
  const stockShortageRetailKes = Number(blindAgg?.stock_shortage_retail_kes ?? 0);
  const blindCountsSubmitted = Number(blindAgg?.blind_counts_submitted ?? 0);
  const outputVatKes = Number(etimsAgg?.output_vat_kes ?? 0);
  const inputVatClaimableKes = Number(grnAgg?.input_vat_claimable_kes ?? 0);
  const grnDeliveriesKes = Number(grnAgg?.grn_deliveries_kes ?? 0);

  return {
    periodStart,
    periodEnd,
    ordersTotal: Number(orderAgg?.orders_total ?? 0),
    ordersPaid: Number(orderAgg?.orders_paid ?? 0),
    ordersUnpaid: Number(orderAgg?.orders_unpaid ?? 0),
    refundFlagsCount: Number(ledgerAgg?.refund_flags_count ?? 0),
    grossSettledKes,
    mpesaVerifiedKes: Number(ledgerAgg?.mpesa_verified_kes ?? 0),
    manualTillKes: Number(ledgerAgg?.manual_till_kes ?? 0),
    expectedCashKes: Number(ledgerAgg?.expected_cash_kes ?? 0),
    expectedPdqKes: Number(ledgerAgg?.expected_pdq_kes ?? 0),
    recipeCogsKes,
    stockShortageCostKes,
    stockShortageRetailKes,
    blindCountsSubmitted,
    outputVatKes,
    inputVatClaimableKes,
    grnDeliveriesKes,
    netVatPayableKes: Math.max(0, outputVatKes - inputVatClaimableKes),
    grossProfitAfterCogsKes: Math.max(0, grossSettledKes - recipeCogsKes - stockShortageCostKes),
    doorAdmissions: Number(doorAgg?.admissions ?? 0),
    doorRejections: Number(doorAgg?.rejections ?? 0),
    ticketsDispatched: Number(ticketSla?.dispatched_count ?? 0),
    avgDispatchSeconds: Math.max(0, Math.round(Number(ticketSla?.avg_dispatch_sec ?? 0))),
    newVipSignups: Number(newGuests?.new_vip_count ?? 0),
    topItems: topItems.results,
  };
}

export async function getShiftPreview(
  env: AppEnv,
  tenantId: TenantId,
  customStart?: string,
  customEnd?: string
) {
  const lastClose = await env.DB.prepare(
    `SELECT shift_seq, period_end, close_hash
     FROM shift_closes
     WHERE tenant_id = ?
     ORDER BY shift_seq DESC
     LIMIT 1`
  )
    .bind(tenantId)
    .first<{ shift_seq: number; period_end: string; close_hash: string }>();

  const periodStart = customStart ?? lastClose?.period_end ?? '1970-01-01T00:00:00.000Z';
  const periodEnd = customEnd ?? new Date().toISOString();

  if (periodEnd < periodStart) {
    throw new AppError(400, 'INVALID_WINDOW', 'Shift periodEnd cannot be earlier than periodStart.');
  }

  const metrics = await aggregateShiftWindow(env, tenantId, periodStart, periodEnd);
  return {
    nextShiftSeq: (lastClose?.shift_seq ?? 0) + 1,
    prevCloseHash: lastClose?.close_hash ?? GENESIS_HASH,
    ...metrics,
  };
}

export async function closeShiftZReport(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    shiftLabel: string;
    declaredCashKes: number;
    declaredPdqKes: number;
    notes: string;
    periodStart?: string;
    periodEnd?: string;
  },
  meta: RequestMeta
) {
  const preview = await getShiftPreview(env, principal.tenantId, input.periodStart, input.periodEnd);

  const cashVarianceKes = input.declaredCashKes - preview.expectedCashKes;
  const pdqVarianceKes = input.declaredPdqKes - preview.expectedPdqKes;
  const closeHash = await computeShiftCloseHash({
    tenantId: principal.tenantId,
    shiftSeq: preview.nextShiftSeq,
    periodStart: preview.periodStart,
    periodEnd: preview.periodEnd,
    grossSettledKes: preview.grossSettledKes,
    mpesaVerifiedKes: preview.mpesaVerifiedKes,
    manualTillKes: preview.manualTillKes,
    expectedCashKes: preview.expectedCashKes,
    declaredCashKes: input.declaredCashKes,
    cashVarianceKes,
    expectedPdqKes: preview.expectedPdqKes,
    declaredPdqKes: input.declaredPdqKes,
    pdqVarianceKes,
    ordersPaid: preview.ordersPaid,
    refundFlagsCount: preview.refundFlagsCount,
    prevCloseHash: preview.prevCloseHash,
  });

  const id = `zrp_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO shift_closes (
        id, tenant_id, shift_seq, shift_label, period_start, period_end,
        orders_total, orders_paid, orders_unpaid, refund_flags_count,
        gross_settled_kes, mpesa_verified_kes, manual_till_kes,
        expected_cash_kes, declared_cash_kes, cash_variance_kes,
        expected_pdq_kes, declared_pdq_kes, pdq_variance_kes,
        door_admissions, door_rejections, avg_dispatch_seconds,
        recipe_cogs_kes, stock_shortage_cost_kes, stock_shortage_retail_kes, blind_counts_submitted,
        output_vat_kes, input_vat_claimable_kes, grn_deliveries_kes,
        notes, prev_close_hash, close_hash, closed_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      preview.nextShiftSeq,
      input.shiftLabel,
      preview.periodStart,
      preview.periodEnd,
      preview.ordersTotal,
      preview.ordersPaid,
      preview.ordersUnpaid,
      preview.refundFlagsCount,
      preview.grossSettledKes,
      preview.mpesaVerifiedKes,
      preview.manualTillKes,
      preview.expectedCashKes,
      input.declaredCashKes,
      cashVarianceKes,
      preview.expectedPdqKes,
      input.declaredPdqKes,
      pdqVarianceKes,
      preview.doorAdmissions,
      preview.doorRejections,
      preview.avgDispatchSeconds,
      preview.recipeCogsKes,
      preview.stockShortageCostKes,
      preview.stockShortageRetailKes,
      preview.blindCountsSubmitted,
      preview.outputVatKes,
      preview.inputVatClaimableKes,
      preview.grnDeliveriesKes,
      input.notes,
      preview.prevCloseHash,
      closeHash,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'finance.z_report_closed',
      resourceType: 'shift_close',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        shiftSeq: preview.nextShiftSeq,
        grossSettledKes: preview.grossSettledKes,
        recipeCogsKes: preview.recipeCogsKes,
        stockShortageCostKes: preview.stockShortageCostKes,
        stockShortageRetailKes: preview.stockShortageRetailKes,
        cashVarianceKes,
        pdqVarianceKes,
        closeHash,
      },
    }),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'shift.z_report_closed',
      aggregateId: id,
      payload: {
        shiftCloseId: id,
        shiftSeq: preview.nextShiftSeq,
        shiftLabel: input.shiftLabel,
        grossSettledKes: preview.grossSettledKes,
        recipeCogsKes: preview.recipeCogsKes,
        grossProfitAfterCogsKes: preview.grossProfitAfterCogsKes,
        stockShortageCostKes: preview.stockShortageCostKes,
        stockShortageRetailKes: preview.stockShortageRetailKes,
        blindCountsSubmitted: preview.blindCountsSubmitted,
        mpesaVerifiedKes: preview.mpesaVerifiedKes,
        expectedCashKes: preview.expectedCashKes,
        declaredCashKes: input.declaredCashKes,
        cashVarianceKes,
        pdqVarianceKes,
        doorAdmissions: preview.doorAdmissions,
        doorRejections: preview.doorRejections,
        closeHash,
      },
    }),
  ]);

  const created = await env.DB.prepare(`SELECT * FROM shift_closes WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(id, principal.tenantId)
    .first<ShiftCloseRow>();

  return {
    report: created,
    varianceAlert: cashVarianceKes !== 0 || pdqVarianceKes !== 0 || preview.stockShortageCostKes > 0,
    topItems: preview.topItems,
  };
}

export async function listShiftReports(env: AppEnv, tenantId: TenantId, limit = 50) {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const res = await env.DB.prepare(
    `SELECT sc.*, su.full_name AS closed_by_name, su.username AS closed_by_username
     FROM shift_closes sc
     LEFT JOIN staff_users su ON su.id = sc.closed_by_staff_id
     WHERE sc.tenant_id = ?
     ORDER BY sc.shift_seq DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all();
  return res.results;
}

export async function verifyShiftCloseChain(env: AppEnv, tenantId: TenantId) {
  const rows = await env.DB.prepare(
    `SELECT * FROM shift_closes WHERE tenant_id = ? ORDER BY shift_seq ASC`
  )
    .bind(tenantId)
    .all<ShiftCloseRow>();

  let expectedPrevHash = GENESIS_HASH;
  let expectedSeq = 1;
  let brokenAtSeq: number | null = null;
  let reason = '';

  for (const row of rows.results) {
    if (row.shift_seq !== expectedSeq) {
      brokenAtSeq = row.shift_seq;
      reason = `Sequence gap: expected shift_seq ${expectedSeq}, found ${row.shift_seq}.`;
      break;
    }
    if (row.prev_close_hash !== expectedPrevHash) {
      brokenAtSeq = row.shift_seq;
      reason = `Broken hash link at shift #${row.shift_seq}.`;
      break;
    }
    const recomputed = await computeShiftCloseHash({
      tenantId: row.tenant_id,
      shiftSeq: row.shift_seq,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      grossSettledKes: row.gross_settled_kes,
      mpesaVerifiedKes: row.mpesa_verified_kes,
      manualTillKes: row.manual_till_kes,
      expectedCashKes: row.expected_cash_kes,
      declaredCashKes: row.declared_cash_kes,
      cashVarianceKes: row.cash_variance_kes,
      expectedPdqKes: row.expected_pdq_kes,
      declaredPdqKes: row.declared_pdq_kes,
      pdqVarianceKes: row.pdq_variance_kes,
      ordersPaid: row.orders_paid,
      refundFlagsCount: row.refund_flags_count,
      prevCloseHash: row.prev_close_hash,
    });
    if (recomputed !== row.close_hash) {
      brokenAtSeq = row.shift_seq;
      reason = `Tampered digest at shift #${row.shift_seq}.`;
      break;
    }
    expectedPrevHash = row.close_hash;
    expectedSeq++;
  }

  return {
    chainValid: brokenAtSeq === null,
    checkedCount: rows.results.length,
    latestShiftSeq: rows.results.length ? rows.results[rows.results.length - 1]!.shift_seq : 0,
    latestCloseHash: expectedPrevHash,
    brokenAtSeq,
    reason,
  };
}

export async function exportShiftReportCsv(env: AppEnv, tenantId: TenantId, reportId: string) {
  const report = await env.DB.prepare(
    `SELECT * FROM shift_closes WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(reportId, tenantId)
    .first<ShiftCloseRow>();

  if (!report) {
    throw new AppError(404, 'SHIFT_REPORT_NOT_FOUND', 'Shift Z-Report not found for this venue.');
  }

  const ledgerRows = await env.DB.prepare(
    `SELECT pl.created_at, o.order_ref, o.table_label, o.guest_name, pl.entry_type, pl.direction,
            pl.expected_amount_kes, pl.amount_kes, pl.provider_receipt, pl.note
     FROM payment_ledger pl
     LEFT JOIN orders o ON o.id = pl.order_id
     WHERE pl.tenant_id = ? AND pl.created_at > ? AND pl.created_at <= ?
     ORDER BY pl.created_at ASC`
  )
    .bind(tenantId, report.period_start, report.period_end)
    .all<{
      created_at: string;
      order_ref: string | null;
      table_label: string | null;
      guest_name: string | null;
      entry_type: string;
      direction: string;
      expected_amount_kes: number;
      amount_kes: number;
      provider_receipt: string;
      note: string;
    }>();

  const headers = [
    'shift_seq',
    'shift_label',
    'close_hash',
    'timestamp_utc',
    'order_ref',
    'table_label',
    'guest_name',
    'entry_type',
    'direction',
    'expected_kes',
    'amount_kes',
    'provider_receipt',
    'note',
  ];

  const csvRows: unknown[][] = [
    [
      report.shift_seq,
      report.shift_label,
      report.close_hash,
      report.created_at,
      'SUMMARY',
      'ALL',
      'SHIFT_Z_REPORT',
      'gross_settled',
      'summary',
      report.expected_cash_kes + report.expected_pdq_kes + report.mpesa_verified_kes + report.manual_till_kes,
      report.gross_settled_kes,
      `CASH_VAR:${report.cash_variance_kes}|PDQ_VAR:${report.pdq_variance_kes}`,
      report.notes,
    ],
    ...ledgerRows.results.map((r) => [
      report.shift_seq,
      report.shift_label,
      report.close_hash,
      r.created_at,
      r.order_ref ?? '',
      r.table_label ?? '',
      r.guest_name ?? '',
      r.entry_type,
      r.direction,
      r.expected_amount_kes,
      r.amount_kes,
      r.provider_receipt,
      r.note,
    ]),
  ];

  return {
    filename: `z-report-shift-${report.shift_seq}-${report.id}.csv`,
    csv: buildCsv(headers, csvRows),
  };
}

export async function exportLedgerCsv(env: AppEnv, tenantId: TenantId, limit = 500) {
  const safeLimit = Math.min(Math.max(limit, 1), 5000);
  const res = await env.DB.prepare(
    `SELECT pl.id, pl.created_at, o.order_ref, o.table_label, o.guest_name, pl.entry_type,
            pl.direction, pl.expected_amount_kes, pl.amount_kes, pl.provider_receipt, pl.note
     FROM payment_ledger pl
     LEFT JOIN orders o ON o.id = pl.order_id
     WHERE pl.tenant_id = ?
     ORDER BY pl.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<{
      id: string;
      created_at: string;
      order_ref: string | null;
      table_label: string | null;
      guest_name: string | null;
      entry_type: string;
      direction: string;
      expected_amount_kes: number;
      amount_kes: number;
      provider_receipt: string;
      note: string;
    }>();

  const headers = [
    'ledger_id',
    'timestamp_utc',
    'order_ref',
    'table_label',
    'guest_name',
    'entry_type',
    'direction',
    'expected_kes',
    'amount_kes',
    'provider_receipt',
    'note',
  ];

  const rows = res.results.map((r) => [
    r.id,
    r.created_at,
    r.order_ref ?? '',
    r.table_label ?? '',
    r.guest_name ?? '',
    r.entry_type,
    r.direction,
    r.expected_amount_kes,
    r.amount_kes,
    r.provider_receipt,
    r.note,
  ]);

  return {
    filename: `payment-ledger-${new Date().toISOString().slice(0, 10)}.csv`,
    csv: buildCsv(headers, rows),
  };
}
