import {
  type AuthPrincipal,
  type OpexCategory,
  type PaymentMethod,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { buildCsv } from './shiftReportService.ts';
import { computeQtyCostKes } from './stockErpService.ts';

export async function recordOperatingExpense(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    idempotencyKey: string;
    category: OpexCategory;
    vendorName: string;
    vendorKraPin: string;
    vendorEtimsCuNo: string;
    description: string;
    amountKes: number;
    paidAmountKes?: number;
    paymentMethod: PaymentMethod;
    paymentRef: string;
    incurredAt?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM operating_expenses WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first<Record<string, unknown>>();

  if (existing) {
    return { idempotentReplay: true, expense: existing };
  }

  const nowIso = new Date().toISOString();
  const incurredAt = input.incurredAt ?? nowIso;
  const hasValidEtims = Boolean(input.vendorKraPin.trim() && input.vendorEtimsCuNo.trim());
  const taxableKes = hasValidEtims ? Math.round((input.amountKes * 100) / 116) : input.amountKes;
  const inputVatKes = hasValidEtims ? Math.max(0, input.amountKes - taxableKes) : 0;

  const effectivePaid =
    input.paidAmountKes !== undefined
      ? Math.min(input.amountKes, Math.max(0, input.paidAmountKes))
      : input.amountKes;
  const paymentStatus: 'unpaid' | 'partial' | 'paid' =
    effectivePaid >= input.amountKes ? 'paid' : effectivePaid > 0 ? 'partial' : 'unpaid';

  const id = `opx_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const expenseRef = `EXP-${((crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000) + 100000}`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO operating_expenses (
        id, tenant_id, idempotency_key, expense_ref, category, vendor_name,
        vendor_kra_pin, vendor_etims_cu_no, description, amount_kes, input_vat_kes,
        paid_kes, payment_method, payment_ref, payment_status, incurred_at,
        recorded_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      input.idempotencyKey,
      expenseRef,
      input.category,
      input.vendorName.trim(),
      input.vendorKraPin,
      input.vendorEtimsCuNo.trim(),
      input.description,
      input.amountKes,
      inputVatKes,
      effectivePaid,
      input.paymentMethod,
      input.paymentRef,
      paymentStatus,
      incurredAt,
      principal.staffId,
      nowIso
    ),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'finance.opex_recorded',
      aggregateId: id,
      payload: {
        expenseId: id,
        expenseRef,
        category: input.category,
        vendorName: input.vendorName.trim(),
        amountKes: input.amountKes,
        inputVatKes,
        paymentStatus,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'finance.opex_recorded',
      resourceType: 'operating_expense',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        expenseRef,
        category: input.category,
        vendorName: input.vendorName.trim(),
        amountKes: input.amountKes,
        inputVatKes,
      },
    }),
  ]);

  const created = await env.DB.prepare(`SELECT * FROM operating_expenses WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<Record<string, unknown>>();

  return {
    idempotentReplay: false,
    inputVatClaimable: hasValidEtims,
    expense: created,
  };
}

export async function listOperatingExpenses(env: AppEnv, tenantId: TenantId, limit = 50) {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const res = await env.DB.prepare(
    `SELECT * FROM operating_expenses
     WHERE tenant_id = ?
     ORDER BY incurred_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<Record<string, unknown>>();
  return res.results;
}

export async function getExecutivePnlStatement(
  env: AppEnv,
  tenantId: TenantId,
  customStart?: string,
  customEnd?: string
) {
  const now = new Date();
  const defaultStart = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const periodStart = customStart ?? defaultStart;
  const periodEnd = customEnd ?? now.toISOString();

  if (periodEnd < periodStart) {
    throw new AppError(400, 'INVALID_PNL_WINDOW', 'P&L periodEnd cannot be earlier than periodStart.');
  }

  const [
    revAgg,
    etimsAgg,
    cogsAgg,
    shrinkAgg,
    grnAgg,
    opexRows,
    payrollAgg,
    stockOnHandRes,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS gross_sales_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'mpesa_stk' THEN amount_kes ELSE 0 END), 0) AS mpesa_stk_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'cash' THEN amount_kes ELSE 0 END), 0) AS cash_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'card_pdq' THEN amount_kes ELSE 0 END), 0) AS card_pdq_kes,
         COALESCE(SUM(CASE WHEN direction = 'credit' AND entry_type = 'manual_till' THEN amount_kes ELSE 0 END), 0) AS manual_till_kes
       FROM payment_ledger
       WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{
        gross_sales_kes: number;
        mpesa_stk_kes: number;
        cash_kes: number;
        card_pdq_kes: number;
        manual_till_kes: number;
      }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN vat_amount_kes ELSE -vat_amount_kes END), 0) AS output_vat_kes,
         COALESCE(SUM(CASE WHEN doc_type = 'credit_note' THEN gross_amount_kes ELSE 0 END), 0) AS credit_notes_kes
       FROM etims_fiscal_invoices
       WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ output_vat_kes: number; credit_notes_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN movement_type = 'sale_depletion' THEN unit_cost_impact_kes ELSE 0 END), 0) AS recipe_cogs_kes,
         COALESCE(SUM(CASE WHEN movement_type = 'wastage' THEN unit_cost_impact_kes ELSE 0 END), 0) AS wastage_cost_kes
       FROM stock_movements
       WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ recipe_cogs_kes: number; wastage_cost_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(total_shortage_cost_kes), 0) AS shrinkage_cost_kes,
         COALESCE(SUM(total_shortage_retail_kes), 0) AS shrinkage_retail_kes
       FROM blind_stock_counts
       WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ shrinkage_cost_kes: number; shrinkage_retail_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(total_cost_kes), 0) AS grn_purchases_kes,
         COALESCE(SUM(input_vat_kes), 0) AS grn_input_vat_kes,
         COALESCE(SUM(total_cost_kes - paid_kes), 0) AS grn_unpaid_kes
       FROM goods_received_notes
       WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{ grn_purchases_kes: number; grn_input_vat_kes: number; grn_unpaid_kes: number }>(),
    env.DB.prepare(
      `SELECT
         category,
         COUNT(*) AS count,
         COALESCE(SUM(amount_kes), 0) AS total_kes,
         COALESCE(SUM(input_vat_kes), 0) AS input_vat_kes,
         COALESCE(SUM(amount_kes - paid_kes), 0) AS unpaid_kes
       FROM operating_expenses
       WHERE tenant_id = ? AND incurred_at >= ? AND incurred_at <= ?
       GROUP BY category
       ORDER BY total_kes DESC`
    )
      .bind(tenantId, periodStart, periodEnd)
      .all<{
        category: string;
        count: number;
        total_kes: number;
        input_vat_kes: number;
        unpaid_kes: number;
      }>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS runs_count,
         COALESCE(SUM(total_gross_kes), 0) AS gross_wages_kes,
         COALESCE(SUM(total_net_pay_kes), 0) AS net_wages_kes,
         COALESCE(SUM(total_employer_cost_kes), 0) AS employer_cost_kes,
         COALESCE(SUM(total_paye_kes), 0) AS paye_kes,
         COALESCE(SUM(total_shif_kes), 0) AS shif_kes,
         COALESCE(SUM(total_nssf_employee_kes + total_nssf_employer_kes), 0) AS nssf_total_kes,
         COALESCE(SUM(total_ahl_employee_kes + total_ahl_employer_kes), 0) AS ahl_total_kes
       FROM payroll_runs
       WHERE tenant_id = ? AND created_at >= ? AND created_at <= ?`
    )
      .bind(tenantId, periodStart, periodEnd)
      .first<{
        runs_count: number;
        gross_wages_kes: number;
        net_wages_kes: number;
        employer_cost_kes: number;
        paye_kes: number;
        shif_kes: number;
        nssf_total_kes: number;
        ahl_total_kes: number;
      }>(),
    env.DB.prepare(
      `SELECT current_qty, pack_size, pack_cost_kes
       FROM stock_items WHERE tenant_id = ? AND active = 1`
    )
      .bind(tenantId)
      .all<{ current_qty: number; pack_size: number; pack_cost_kes: number }>(),
  ]);

  const grossSalesKes = Number(revAgg?.gross_sales_kes ?? 0);
  const creditNotesKes = Number(etimsAgg?.credit_notes_kes ?? 0);
  const netGrossSalesKes = Math.max(0, grossSalesKes - creditNotesKes);
  const fiscalOutputVatKes = Math.max(0, Number(etimsAgg?.output_vat_kes ?? 0));
  const netRevenueExVatKes = Math.max(0, netGrossSalesKes - fiscalOutputVatKes);

  const recipeCogsKes = Number(cogsAgg?.recipe_cogs_kes ?? 0);
  const wastageCostKes = Number(cogsAgg?.wastage_cost_kes ?? 0);
  const shrinkageCostKes = Number(shrinkAgg?.shrinkage_cost_kes ?? 0);
  const shrinkageRetailKes = Number(shrinkAgg?.shrinkage_retail_kes ?? 0);
  const totalCogsAndShrinkageKes = recipeCogsKes + wastageCostKes + shrinkageCostKes;

  const grossProfitKes = netRevenueExVatKes - totalCogsAndShrinkageKes;
  const grossMarginPct =
    netRevenueExVatKes > 0 ? Math.round((grossProfitKes / netRevenueExVatKes) * 100) : 0;

  let totalOpexGrossKes = 0;
  let opexInputVatKes = 0;
  let opexUnpaidKes = 0;
  for (const r of opexRows.results) {
    totalOpexGrossKes += Number(r.total_kes);
    opexInputVatKes += Number(r.input_vat_kes);
    opexUnpaidKes += Math.max(0, Number(r.unpaid_kes));
  }
  const opexNetExVatKes = Math.max(0, totalOpexGrossKes - opexInputVatKes);

  const payrollEmployerCostKes = Number(payrollAgg?.employer_cost_kes ?? 0);
  const payrollGrossWagesKes = Number(payrollAgg?.gross_wages_kes ?? 0);
  const payrollNetWagesKes = Number(payrollAgg?.net_wages_kes ?? 0);
  const payrollPayeKes = Number(payrollAgg?.paye_kes ?? 0);
  const payrollShifKes = Number(payrollAgg?.shif_kes ?? 0);
  const payrollNssfTotalKes = Number(payrollAgg?.nssf_total_kes ?? 0);
  const payrollAhlTotalKes = Number(payrollAgg?.ahl_total_kes ?? 0);
  const totalStatutoryPayrollRemittanceKes =
    payrollPayeKes + payrollShifKes + payrollNssfTotalKes + payrollAhlTotalKes;

  const netOperatingProfitKes = grossProfitKes - opexNetExVatKes - payrollEmployerCostKes;
  const netMarginPct =
    netRevenueExVatKes > 0 ? Math.round((netOperatingProfitKes / netRevenueExVatKes) * 100) : 0;

  const grnPurchasesKes = Number(grnAgg?.grn_purchases_kes ?? 0);
  const grnInputVatKes = Number(grnAgg?.grn_input_vat_kes ?? 0);
  const grnUnpaidPayablesKes = Math.max(0, Number(grnAgg?.grn_unpaid_kes ?? 0));

  const totalClaimableInputVatKes = grnInputVatKes + opexInputVatKes;
  const netKraVatPayableKes = Math.max(0, fiscalOutputVatKes - totalClaimableInputVatKes);
  const vatCreditCarryForwardKes = Math.max(0, totalClaimableInputVatKes - fiscalOutputVatKes);

  const inventoryAssetCostValueKes = stockOnHandRes.results.reduce(
    (sum, s) => sum + computeQtyCostKes(Math.max(0, s.current_qty), s.pack_size, s.pack_cost_kes),
    0
  );

  return {
    periodStart,
    periodEnd,
    revenue: {
      grossSalesKes,
      creditNotesKes,
      netGrossSalesKes,
      fiscalOutputVatKes,
      netRevenueExVatKes,
      channels: {
        mpesaStkKes: Number(revAgg?.mpesa_stk_kes ?? 0),
        cashKes: Number(revAgg?.cash_kes ?? 0),
        cardPdqKes: Number(revAgg?.card_pdq_kes ?? 0),
        manualTillKes: Number(revAgg?.manual_till_kes ?? 0),
      },
    },
    cogsAndShrinkage: {
      recipeCogsKes,
      wastageCostKes,
      shrinkageCostKes,
      shrinkageRetailKes,
      totalCogsAndShrinkageKes,
    },
    profitability: {
      grossProfitKes,
      grossMarginPct,
      opexGrossKes: totalOpexGrossKes,
      opexNetExVatKes,
      payrollEmployerCostKes,
      netOperatingProfitKes,
      netMarginPct,
    },
    opexBreakdown: opexRows.results.map((r) => ({
      category: r.category,
      count: Number(r.count),
      grossKes: Number(r.total_kes),
      inputVatKes: Number(r.input_vat_kes),
      netExVatKes: Math.max(0, Number(r.total_kes) - Number(r.input_vat_kes)),
      unpaidKes: Math.max(0, Number(r.unpaid_kes)),
    })),
    payrollSummary: {
      runsCount: Number(payrollAgg?.runs_count ?? 0),
      grossWagesKes: payrollGrossWagesKes,
      netDisbursedKes: payrollNetWagesKes,
      employerTotalCostKes: payrollEmployerCostKes,
      kraPayeKes: payrollPayeKes,
      shifKes: payrollShifKes,
      nssfTotalKes: payrollNssfTotalKes,
      ahlTotalKes: payrollAhlTotalKes,
      totalStatutoryRemittanceKes: totalStatutoryPayrollRemittanceKes,
    },
    taxAndBalancePosition: {
      outputVatKes: fiscalOutputVatKes,
      grnInputVatKes,
      opexInputVatKes,
      totalClaimableInputVatKes,
      netKraVatPayableKes,
      vatCreditCarryForwardKes,
      inventoryAssetCostValueKes,
      grnPurchasesKes,
      supplierPayablesOutstandingKes: grnUnpaidPayablesKes,
      opexUnpaidKes,
    },
  };
}

export async function exportExecutivePnlCsv(
  env: AppEnv,
  tenantId: TenantId,
  customStart?: string,
  customEnd?: string
) {
  const pnl = await getExecutivePnlStatement(env, tenantId, customStart, customEnd);
  const headers = ['section', 'line_item', 'amount_kes', 'notes'];

  const rows: unknown[][] = [
    ['PERIOD', 'Start (UTC)', 0, pnl.periodStart],
    ['PERIOD', 'End (UTC)', 0, pnl.periodEnd],
    ['REVENUE', 'Gross Settled Sales (M-Pesa + Cash + Card + Till)', pnl.revenue.grossSalesKes, 'Verified Pay-First Ledger'],
    ['REVENUE', 'Less: KRA eTIMS Credit Notes', -pnl.revenue.creditNotesKes, 'Approved refund credit notes'],
    ['REVENUE', 'Less: Output VAT (16%)', -pnl.revenue.fiscalOutputVatKes, 'KRA eTIMS Fiscal Register'],
    ['REVENUE', 'Net Revenue (Ex-VAT)', pnl.revenue.netRevenueExVatKes, 'Top-line operating revenue'],
    ['COGS', 'Recipe BOM Cost of Goods Sold', -pnl.cogsAndShrinkage.recipeCogsKes, 'Bottle-to-Tot & Kitchen BOM depletion'],
    ['COGS', 'Logged Wastage / Breakage Cost', -pnl.cogsAndShrinkage.wastageCostKes, 'Audited wastage movements'],
    ['COGS', '4:00 AM Blind Count Stock Shrinkage (Wholesale Cost)', -pnl.cogsAndShrinkage.shrinkageCostKes, `Retail leakage equivalent: KES ${pnl.cogsAndShrinkage.shrinkageRetailKes}`],
    ['GROSS_PROFIT', 'Gross Profit After COGS & Shrinkage', pnl.profitability.grossProfitKes, `Gross Margin: ${pnl.profitability.grossMarginPct}%`],
    ...pnl.opexBreakdown.map((o) => [
      'OPEX',
      `Operating Expense: ${o.category}`,
      -o.netExVatKes,
      `Gross KES ${o.grossKes} (Claimable Input VAT KES ${o.inputVatKes})`,
    ]),
    ['PAYROLL', 'Staff Payroll & Statutory Employer Burden (NSSF + AHL)', -pnl.profitability.payrollEmployerCostKes, `${pnl.payrollSummary.runsCount} payroll run(s)`],
    ['NET_PROFIT', 'Net Operating Profit / EBITDA (KES)', pnl.profitability.netOperatingProfitKes, `Net Operating Margin: ${pnl.profitability.netMarginPct}%`],
    ['TAX_POSITION', 'Output VAT (16%)', pnl.taxAndBalancePosition.outputVatKes, ''],
    ['TAX_POSITION', 'Less: Claimable Supplier GRN Input VAT', -pnl.taxAndBalancePosition.grnInputVatKes, 'Verified supplier PIN + CU No'],
    ['TAX_POSITION', 'Less: Claimable OPEX Input VAT', -pnl.taxAndBalancePosition.opexInputVatKes, 'Verified vendor PIN + CU No'],
    ['TAX_POSITION', 'Net KRA VAT Payable', pnl.taxAndBalancePosition.netKraVatPayableKes, `VAT Credit Carry-Forward: KES ${pnl.taxAndBalancePosition.vatCreditCarryForwardKes}`],
    ['STATUTORY_PAYROLL', 'KRA PAYE Payable', pnl.payrollSummary.kraPayeKes, 'Due 9th of following month'],
    ['STATUTORY_PAYROLL', 'SHIF (2.75%) Payable', pnl.payrollSummary.shifKes, 'Social Health Insurance Fund'],
    ['STATUTORY_PAYROLL', 'NSSF (Employee + Employer) Payable', pnl.payrollSummary.nssfTotalKes, 'National Social Security Fund'],
    ['STATUTORY_PAYROLL', 'Affordable Housing Levy (Employee + Employer)', pnl.payrollSummary.ahlTotalKes, '1.5% + 1.5% match'],
    ['BALANCE_SHEET', 'Current Raw Stock Asset Value (Cost)', pnl.taxAndBalancePosition.inventoryAssetCostValueKes, 'Live D1 stock_items valuation'],
    ['BALANCE_SHEET', 'Outstanding Supplier Payables (GRNs)', pnl.taxAndBalancePosition.supplierPayablesOutstandingKes, 'Unpaid distributor balances'],
    ['BALANCE_SHEET', 'Outstanding Unpaid OPEX Bills', pnl.taxAndBalancePosition.opexUnpaidKes, 'Unpaid operating bills'],
  ];

  return {
    filename: `executive-pnl-statement-${new Date().toISOString().slice(0, 10)}.csv`,
    csv: buildCsv(headers, rows),
  };
}
