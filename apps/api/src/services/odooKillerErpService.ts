import {
  normalizePhoneE164,
  type AuthPrincipal,
  type B2bDocType,
  type CrmDealStage,
  type StationType,
  type StockBaseUnit,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { verifyPassword } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { buildCsv } from './shiftReportService.ts';
import { buildRecipeBomDeductionStatements, computeQtyCostKes } from './stockErpService.ts';

function makeDocRef(prefix: string): string {
  const num = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000) + 100000;
  return `${prefix}-${num}`;
}

function todayEatYmd(): string {
  // East Africa Time (UTC+3) YYYY-MM-DD
  return new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
}

function daysBetweenYmd(earlierYmd: string, laterYmd: string): number {
  const a = Date.parse(`${earlierYmd}T00:00:00Z`);
  const b = Date.parse(`${laterYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

// ============================================================================
// PILLAR 1: B2B Quotes, Proformas, Credit Invoices, Deposits & Debt Chaser (AR)
// ============================================================================
export interface B2bInvoiceRow {
  id: string;
  tenant_id: string;
  doc_number: string;
  doc_type: B2bDocType;
  client_name: string;
  client_phone: string;
  client_email: string;
  client_kra_pin: string;
  lpo_reference: string;
  subtotal_kes: number;
  vat_kes: number;
  total_kes: number;
  paid_kes: number;
  status: 'draft_quote' | 'sent' | 'partial_paid' | 'paid' | 'cancelled';
  due_date: string;
  last_reminded_at: string | null;
  notes: string;
  created_by_staff_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface B2bInvoiceLineRow {
  id: string;
  tenant_id: string;
  invoice_id: string;
  menu_item_id: string | null;
  description: string;
  quantity: number;
  unit_price_kes: number;
  line_total_kes: number;
}

export async function listB2bInvoicesAndAging(env: AppEnv, tenantId: TenantId) {
  const [invRes, lineRes, payRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM b2b_invoices
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 150`
    )
      .bind(tenantId)
      .all<B2bInvoiceRow>(),
    env.DB.prepare(
      `SELECT * FROM b2b_invoice_lines
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .all<B2bInvoiceLineRow>(),
    env.DB.prepare(
      `SELECT * FROM b2b_invoice_payments
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 200`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
  ]);

  const linesByInv = new Map<string, B2bInvoiceLineRow[]>();
  for (const ln of lineRes.results) {
    const arr = linesByInv.get(ln.invoice_id) ?? [];
    arr.push(ln);
    linesByInv.set(ln.invoice_id, arr);
  }

  const today = todayEatYmd();
  let currentNotDueKes = 0;
  let bucket1To30DaysKes = 0;
  let bucket31To60DaysKes = 0;
  let bucket61To90DaysKes = 0;
  let bucketOver90DaysKes = 0;
  let totalReceivableKes = 0;
  let overdueInvoicesCount = 0;
  let openQuotesCount = 0;
  let totalQuotesPipelineKes = 0;

  const documents = invRes.results.map((inv) => {
    const balanceKes = Math.max(0, Number(inv.total_kes) - Number(inv.paid_kes));
    const daysPastDue =
      inv.status !== 'paid' && inv.status !== 'cancelled' ? Math.max(0, daysBetweenYmd(inv.due_date, today)) : 0;

    if (inv.doc_type === 'quote' || inv.doc_type === 'proforma') {
      if (inv.status !== 'cancelled' && inv.status !== 'paid') {
        openQuotesCount++;
        totalQuotesPipelineKes += Number(inv.total_kes);
      }
    } else if (
      inv.doc_type === 'credit_invoice' &&
      (inv.status === 'sent' || inv.status === 'partial_paid') &&
      balanceKes > 0
    ) {
      totalReceivableKes += balanceKes;
      const rawOverdue = daysBetweenYmd(inv.due_date, today);
      if (rawOverdue <= 0) {
        currentNotDueKes += balanceKes;
      } else {
        overdueInvoicesCount++;
        if (rawOverdue <= 30) bucket1To30DaysKes += balanceKes;
        else if (rawOverdue <= 60) bucket31To60DaysKes += balanceKes;
        else if (rawOverdue <= 90) bucket61To90DaysKes += balanceKes;
        else bucketOver90DaysKes += balanceKes;
      }
    }

    return {
      ...inv,
      balanceKes,
      daysPastDue,
      lines: linesByInv.get(inv.id) ?? [],
    };
  });

  return {
    asOfDate: today,
    agingSummary: {
      totalReceivableKes,
      currentNotDueKes,
      bucket1To30DaysKes,
      bucket31To60DaysKes,
      bucket61To90DaysKes,
      bucketOver90DaysKes,
      overdueKes: bucket1To30DaysKes + bucket31To60DaysKes + bucket61To90DaysKes + bucketOver90DaysKes,
      overdueInvoicesCount,
      openQuotesCount,
      totalQuotesPipelineKes,
    },
    documents,
    recentPayments: payRes.results,
  };
}

export async function createB2bDocument(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    docType: B2bDocType;
    clientName: string;
    clientPhone: string;
    clientEmail: string;
    clientKraPin: string;
    lpoReference: string;
    dueDate: string;
    includeVat16: boolean;
    notes: string;
    lines: Array<{
      menuItemId?: string;
      description: string;
      quantity: number;
      unitPriceKes: number;
    }>;
  },
  meta: RequestMeta
) {
  let subtotalKes = 0;
  const computedLines = input.lines.map((ln) => {
    const lineTotalKes = ln.quantity * ln.unitPriceKes;
    subtotalKes += lineTotalKes;
    return {
      id: `bil_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      menuItemId: ln.menuItemId && ln.menuItemId.trim() ? ln.menuItemId.trim() : null,
      description: ln.description.trim(),
      quantity: ln.quantity,
      unitPriceKes: ln.unitPriceKes,
      lineTotalKes,
    };
  });

  const vatKes = input.includeVat16 ? Math.round(subtotalKes * 0.16) : 0;
  const totalKes = subtotalKes + vatKes;
  if (totalKes < 50) {
    throw new AppError(400, 'INVOICE_TOTAL_TOO_LOW', 'Document total must be at least KES 50.');
  }

  // Validate any linked menuItemIds belong to this tenant
  const linkedMenuIds = computedLines.map((l) => l.menuItemId).filter((v): v is string => Boolean(v));
  if (linkedMenuIds.length > 0) {
    const uniqueMenuIds = Array.from(new Set(linkedMenuIds));
    const ph = uniqueMenuIds.map(() => '?').join(', ');
    const foundRes = await env.DB.prepare(
      `SELECT id FROM menu_items WHERE tenant_id = ? AND id IN (${ph})`
    )
      .bind(principal.tenantId, ...uniqueMenuIds)
      .all<{ id: string }>();
    if (foundRes.results.length !== uniqueMenuIds.length) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'One or more linked catalog items do not exist in this business.');
    }
  }

  let normalizedPhone = input.clientPhone.trim();
  if (normalizedPhone) {
    try {
      normalizedPhone = normalizePhoneE164(normalizedPhone);
    } catch {
      // Keep raw international/corporate landline phone if non-standard
    }
  }

  const prefix = input.docType === 'quote' ? 'QTE' : input.docType === 'proforma' ? 'PRF' : 'INV';
  const docNumber = makeDocRef(prefix);
  const id = `b2b_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const initialStatus = input.docType === 'quote' ? 'draft_quote' : 'sent';
  const nowIso = new Date().toISOString();

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO b2b_invoices (
        id, tenant_id, doc_number, doc_type, client_name, client_phone, client_email,
        client_kra_pin, lpo_reference, subtotal_kes, vat_kes, total_kes, paid_kes,
        status, due_date, notes, created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      docNumber,
      input.docType,
      input.clientName.trim(),
      normalizedPhone,
      input.clientEmail.trim(),
      input.clientKraPin,
      input.lpoReference.trim(),
      subtotalKes,
      vatKes,
      totalKes,
      initialStatus,
      input.dueDate,
      input.notes.trim(),
      principal.staffId,
      nowIso,
      nowIso
    ),
  ];

  for (const ln of computedLines) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO b2b_invoice_lines (
          id, tenant_id, invoice_id, menu_item_id, description, quantity, unit_price_kes, line_total_kes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        ln.id,
        principal.tenantId,
        id,
        ln.menuItemId,
        ln.description,
        ln.quantity,
        ln.unitPriceKes,
        ln.lineTotalKes
      )
    );
  }

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'b2b.document_created',
      aggregateId: id,
      payload: {
        invoiceId: id,
        docNumber,
        docType: input.docType,
        clientName: input.clientName.trim(),
        clientPhone: normalizedPhone,
        totalKes,
        dueDate: input.dueDate,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'b2b.document_created',
      resourceType: 'b2b_invoice',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { docNumber, docType: input.docType, totalKes, clientName: input.clientName.trim() },
    })
  );

  await env.DB.batch(stmts);

  const created = await env.DB.prepare(`SELECT * FROM b2b_invoices WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<B2bInvoiceRow>();

  return {
    document: created,
    lines: computedLines,
  };
}

export async function convertQuoteToCreditInvoice(
  env: AppEnv,
  principal: AuthPrincipal,
  invoiceId: string,
  input: {
    targetDocType: 'proforma' | 'credit_invoice';
    lpoReference?: string;
    dueDate?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM b2b_invoices WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(invoiceId, principal.tenantId)
    .first<B2bInvoiceRow>();

  if (!existing) {
    throw new AppError(404, 'B2B_DOCUMENT_NOT_FOUND', 'Quote or proforma was not found.');
  }
  if (existing.status === 'cancelled' || existing.status === 'paid') {
    throw new AppError(409, 'INVALID_DOCUMENT_STATE', `Cannot convert a ${existing.status} document.`);
  }

  const nextPrefix = input.targetDocType === 'proforma' ? 'PRF' : 'INV';
  const nextDocNumber =
    existing.doc_type === input.targetDocType ? existing.doc_number : makeDocRef(nextPrefix);
  const nextLpo = input.lpoReference !== undefined ? input.lpoReference.trim() : existing.lpo_reference;
  const nextDue = input.dueDate ?? existing.due_date;
  const nextStatus = existing.paid_kes > 0 ? 'partial_paid' : 'sent';
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE b2b_invoices
       SET doc_type = ?, doc_number = ?, lpo_reference = ?, due_date = ?, status = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      input.targetDocType,
      nextDocNumber,
      nextLpo,
      nextDue,
      nextStatus,
      nowIso,
      existing.id,
      principal.tenantId
    ),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'b2b.quote_converted',
      aggregateId: existing.id,
      payload: {
        invoiceId: existing.id,
        previousDocNumber: existing.doc_number,
        docNumber: nextDocNumber,
        targetDocType: input.targetDocType,
        totalKes: existing.total_kes,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'b2b.quote_converted',
      resourceType: 'b2b_invoice',
      resourceId: existing.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { from: existing.doc_type, to: input.targetDocType, docNumber: nextDocNumber },
    }),
  ]);

  const updated = await env.DB.prepare(`SELECT * FROM b2b_invoices WHERE id = ? LIMIT 1`)
    .bind(existing.id)
    .first<B2bInvoiceRow>();

  return { document: updated };
}

export async function recordB2bInvoicePayment(
  env: AppEnv,
  principal: AuthPrincipal,
  invoiceId: string,
  input: {
    idempotencyKey: string;
    amountKes: number;
    paymentMethod: string;
    paymentRef: string;
  },
  meta: RequestMeta
) {
  const existingPay = await env.DB.prepare(
    `SELECT * FROM b2b_invoice_payments WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first<Record<string, unknown>>();

  if (existingPay) {
    const doc = await env.DB.prepare(`SELECT * FROM b2b_invoices WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .bind(invoiceId, principal.tenantId)
      .first<B2bInvoiceRow>();
    return { idempotentReplay: true, payment: existingPay, document: doc, stockDepletedCogsKes: 0 };
  }

  const inv = await env.DB.prepare(
    `SELECT * FROM b2b_invoices WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(invoiceId, principal.tenantId)
    .first<B2bInvoiceRow>();

  if (!inv) {
    throw new AppError(404, 'B2B_DOCUMENT_NOT_FOUND', 'Invoice was not found.');
  }
  if (inv.status === 'cancelled') {
    throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot record payment against a cancelled document.');
  }

  const remainingKes = Math.max(0, Number(inv.total_kes) - Number(inv.paid_kes));
  if (remainingKes === 0 || inv.status === 'paid') {
    throw new AppError(409, 'INVOICE_ALREADY_PAID', 'This invoice is already paid in full.');
  }
  if (input.amountKes > remainingKes) {
    throw new AppError(
      409,
      'OVERPAYMENT_REJECTED',
      `Payment of KES ${input.amountKes} exceeds remaining balance of KES ${remainingKes}.`
    );
  }

  const nextPaidKes = Number(inv.paid_kes) + input.amountKes;
  const nextStatus: 'partial_paid' | 'paid' = nextPaidKes >= Number(inv.total_kes) ? 'paid' : 'partial_paid';
  const nextDocType: B2bDocType = 'credit_invoice';
  const nextDocNumber = inv.doc_type === 'credit_invoice' ? inv.doc_number : makeDocRef('INV');
  const nowIso = new Date().toISOString();
  const payId = `bip_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO b2b_invoice_payments (
        id, tenant_id, invoice_id, idempotency_key, amount_kes, payment_method,
        payment_ref, recorded_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      payId,
      principal.tenantId,
      inv.id,
      input.idempotencyKey,
      input.amountKes,
      input.paymentMethod,
      input.paymentRef.trim().toUpperCase(),
      principal.staffId,
      nowIso
    ),
    env.DB.prepare(
      `UPDATE b2b_invoices
       SET doc_type = ?, doc_number = ?, paid_kes = ?, status = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextDocType, nextDocNumber, nextPaidKes, nextStatus, nowIso, inv.id, principal.tenantId),
    env.DB.prepare(
      `UPDATE crm_deals
       SET stage = ?, updated_at = ?
       WHERE tenant_id = ? AND linked_invoice_id = ? AND stage NOT IN ('won', 'lost')`
    ).bind(nextStatus === 'paid' ? 'won' : 'deposit_paid', nowIso, principal.tenantId, inv.id),
  ];

  // When paid in full for the first time, atomically deplete linked catalog BOM stock
  let stockDepletedCogsKes = 0;
  if (nextStatus === 'paid') {
    const linesRes = await env.DB.prepare(
      `SELECT menu_item_id, description, quantity
       FROM b2b_invoice_lines
       WHERE tenant_id = ? AND invoice_id = ? AND menu_item_id IS NOT NULL`
    )
      .bind(principal.tenantId, inv.id)
      .all<{ menu_item_id: string; description: string; quantity: number }>();

    if (linesRes.results.length > 0) {
      const bomDeduction = await buildRecipeBomDeductionStatements(
        env.DB,
        principal.tenantId,
        linesRes.results.map((l) => ({
          menuItemId: l.menu_item_id,
          itemName: l.description,
          quantity: Number(l.quantity),
        })),
        inv.id,
        nextDocNumber,
        principal.staffId,
        nowIso
      );
      stmts.push(...bomDeduction.statements);
      stockDepletedCogsKes = bomDeduction.totalRecipeCogsKes;
    }
  }

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: nextStatus === 'paid' ? 'b2b.invoice_paid' : 'b2b.invoice_deposit_received',
      aggregateId: inv.id,
      payload: {
        invoiceId: inv.id,
        docNumber: nextDocNumber,
        clientName: inv.client_name,
        clientPhone: inv.client_phone,
        clientKraPin: inv.client_kra_pin,
        amountPaidNowKes: input.amountKes,
        paidTotalKes: nextPaidKes,
        remainingBalanceKes: Math.max(0, Number(inv.total_kes) - nextPaidKes),
        paymentRef: input.paymentRef.trim().toUpperCase(),
        status: nextStatus,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'b2b.payment_recorded',
      resourceType: 'b2b_invoice',
      resourceId: inv.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        docNumber: nextDocNumber,
        amountKes: input.amountKes,
        paymentRef: input.paymentRef.trim().toUpperCase(),
        nextStatus,
        stockDepletedCogsKes,
      },
    })
  );

  await env.DB.batch(stmts);

  const [updatedDoc, createdPay] = await Promise.all([
    env.DB.prepare(`SELECT * FROM b2b_invoices WHERE id = ? LIMIT 1`).bind(inv.id).first<B2bInvoiceRow>(),
    env.DB.prepare(`SELECT * FROM b2b_invoice_payments WHERE id = ? LIMIT 1`)
      .bind(payId)
      .first<Record<string, unknown>>(),
  ]);

  return {
    idempotentReplay: false,
    document: updatedDoc,
    payment: createdPay,
    remainingBalanceKes: Math.max(0, Number(inv.total_kes) - nextPaidKes),
    stockDepletedCogsKes,
  };
}

export async function sendOverdueB2bReminders(
  env: AppEnv,
  principal: AuthPrincipal,
  meta: RequestMeta
) {
  const today = todayEatYmd();
  const overdueRes = await env.DB.prepare(
    `SELECT * FROM b2b_invoices
     WHERE tenant_id = ?
       AND doc_type = 'credit_invoice'
       AND status IN ('sent', 'partial_paid')
       AND total_kes > paid_kes
       AND due_date < ?
     ORDER BY due_date ASC
     LIMIT 50`
  )
    .bind(principal.tenantId, today)
    .all<B2bInvoiceRow>();

  if (overdueRes.results.length === 0) {
    return { remindersQueued: 0, totalOverdueChasedKes: 0, invoices: [] };
  }

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  let totalOverdueChasedKes = 0;

  for (const inv of overdueRes.results) {
    const balanceKes = Math.max(0, Number(inv.total_kes) - Number(inv.paid_kes));
    totalOverdueChasedKes += balanceKes;
    stmts.push(
      env.DB.prepare(
        `UPDATE b2b_invoices SET last_reminded_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
      ).bind(nowIso, nowIso, inv.id, principal.tenantId),
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'b2b.invoice_reminder',
        aggregateId: inv.id,
        payload: {
          invoiceId: inv.id,
          docNumber: inv.doc_number,
          clientName: inv.client_name,
          clientPhone: inv.client_phone,
          balanceDueKes: balanceKes,
          dueDate: inv.due_date,
          message: `Hello ${inv.client_name}, kind reminder that Invoice ${inv.doc_number} has an outstanding balance of KES ${balanceKes.toLocaleString('en-KE')} (due ${inv.due_date}). Thank you.`,
        },
      })
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'b2b.overdue_reminders_sent',
      resourceType: 'b2b_invoice',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { remindersQueued: overdueRes.results.length, totalOverdueChasedKes },
    })
  );

  await env.DB.batch(stmts);

  return {
    remindersQueued: overdueRes.results.length,
    totalOverdueChasedKes,
    invoices: overdueRes.results.map((r) => ({
      id: r.id,
      docNumber: r.doc_number,
      clientName: r.client_name,
      balanceKes: Math.max(0, Number(r.total_kes) - Number(r.paid_kes)),
      dueDate: r.due_date,
    })),
  };
}

// ============================================================================
// PILLAR 2: Built-In Client Sales Deals & Follow-Up Pipeline (Client CRM)
// ============================================================================
export interface CrmDealRow {
  id: string;
  tenant_id: string;
  deal_ref: string;
  client_name: string;
  client_phone: string;
  title: string;
  expected_value_kes: number;
  stage: CrmDealStage;
  follow_up_date: string;
  linked_invoice_id: string | null;
  owner_staff_id: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export async function listCrmDeals(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT * FROM crm_deals
     WHERE tenant_id = ?
     ORDER BY
       CASE WHEN stage IN ('won', 'lost') THEN 1 ELSE 0 END ASC,
       CASE WHEN follow_up_date = '' THEN '9999-12-31' ELSE follow_up_date END ASC,
       created_at DESC
     LIMIT 150`
  )
    .bind(tenantId)
    .all<CrmDealRow>();

  const today = todayEatYmd();
  let openPipelineKes = 0;
  let wonDealsKes = 0;
  let dueFollowUpsCount = 0;

  for (const d of res.results) {
    if (d.stage === 'won') {
      wonDealsKes += Number(d.expected_value_kes);
    } else if (d.stage !== 'lost') {
      openPipelineKes += Number(d.expected_value_kes);
      if (d.follow_up_date && d.follow_up_date <= today) {
        dueFollowUpsCount++;
      }
    }
  }

  return {
    summary: {
      totalDeals: res.results.length,
      openPipelineKes,
      wonDealsKes,
      dueFollowUpsCount,
    },
    deals: res.results,
  };
}

export async function createCrmDeal(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    clientName: string;
    clientPhone: string;
    title: string;
    expectedValueKes: number;
    stage: CrmDealStage;
    followUpDate: string;
    notes: string;
  },
  meta: RequestMeta
) {
  let cleanPhone = input.clientPhone.trim();
  try {
    cleanPhone = normalizePhoneE164(cleanPhone);
  } catch {
    // Allow non-Kenyan international inquiry numbers
  }

  const id = `crm_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const dealRef = makeDocRef('DEAL');
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO crm_deals (
        id, tenant_id, deal_ref, client_name, client_phone, title, expected_value_kes,
        stage, follow_up_date, owner_staff_id, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      dealRef,
      input.clientName.trim(),
      cleanPhone,
      input.title.trim(),
      input.expectedValueKes,
      input.stage,
      input.followUpDate,
      principal.staffId,
      input.notes.trim(),
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'crm.deal_created',
      resourceType: 'crm_deal',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { dealRef, clientName: input.clientName.trim(), expectedValueKes: input.expectedValueKes },
    }),
  ]);

  const deal = await env.DB.prepare(`SELECT * FROM crm_deals WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<CrmDealRow>();

  return { deal };
}

export async function updateCrmDeal(
  env: AppEnv,
  principal: AuthPrincipal,
  dealId: string,
  input: {
    stage?: CrmDealStage;
    expectedValueKes?: number;
    followUpDate?: string;
    notes?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM crm_deals WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(dealId, principal.tenantId)
    .first<CrmDealRow>();

  if (!existing) {
    throw new AppError(404, 'CRM_DEAL_NOT_FOUND', 'Client deal was not found.');
  }

  const nextStage = input.stage ?? existing.stage;
  const nextVal = input.expectedValueKes ?? existing.expected_value_kes;
  const nextFollow = input.followUpDate ?? existing.follow_up_date;
  const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE crm_deals
       SET stage = ?, expected_value_kes = ?, follow_up_date = ?, notes = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextStage, nextVal, nextFollow, nextNotes, nowIso, existing.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'crm.deal_updated',
      resourceType: 'crm_deal',
      resourceId: existing.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { dealRef: existing.deal_ref, stage: nextStage, expectedValueKes: nextVal },
    }),
  ]);

  const updated = await env.DB.prepare(`SELECT * FROM crm_deals WHERE id = ? LIMIT 1`)
    .bind(existing.id)
    .first<CrmDealRow>();

  return { deal: updated };
}

export async function convertCrmDealToQuote(
  env: AppEnv,
  principal: AuthPrincipal,
  dealId: string,
  input: {
    docType: B2bDocType;
    dueDate?: string;
    includeVat16: boolean;
  },
  meta: RequestMeta
) {
  const deal = await env.DB.prepare(
    `SELECT * FROM crm_deals WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(dealId, principal.tenantId)
    .first<CrmDealRow>();

  if (!deal) {
    throw new AppError(404, 'CRM_DEAL_NOT_FOUND', 'Client deal was not found.');
  }

  const defaultDue = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const createdDoc = await createB2bDocument(
    env,
    principal,
    {
      docType: input.docType,
      clientName: deal.client_name,
      clientPhone: deal.client_phone,
      clientEmail: '',
      clientKraPin: '',
      lpoReference: '',
      dueDate: input.dueDate ?? defaultDue,
      includeVat16: input.includeVat16,
      notes: `Generated from Deal ${deal.deal_ref}${deal.notes ? ` — ${deal.notes}` : ''}`,
      lines: [
        {
          description: deal.title,
          quantity: 1,
          unitPriceKes: Math.max(50, Number(deal.expected_value_kes)),
        },
      ],
    },
    meta
  );

  const nowIso = new Date().toISOString();
  const nextStage: CrmDealStage = deal.stage === 'new_inquiry' ? 'quote_sent' : deal.stage;
  await env.DB.prepare(
    `UPDATE crm_deals SET linked_invoice_id = ?, stage = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
  )
    .bind(createdDoc.document?.id ?? null, nextStage, nowIso, deal.id, principal.tenantId)
    .run();

  const updatedDeal = await env.DB.prepare(`SELECT * FROM crm_deals WHERE id = ? LIMIT 1`)
    .bind(deal.id)
    .first<CrmDealRow>();

  return {
    deal: updatedDeal,
    document: createdDoc.document,
    lines: createdDoc.lines,
  };
}

// ============================================================================
// PILLAR 3: Multi-Branch Group Rollup & Store-to-Counter / Inter-Branch Stock
// ============================================================================
export async function configureTenantBranchGroup(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    groupCode: string;
    branchLabel: string;
    linkSiblingSlug?: string;
    siblingOwnerUsername?: string;
    siblingOwnerPassword?: string;
    siblingBranchLabel?: string;
  },
  meta: RequestMeta
) {
  if (principal.role !== 'venue_owner' && principal.role !== 'super_admin') {
    throw new AppError(403, 'OWNER_ONLY_BRANCH_LINK', 'Only the Business Owner can link or rename multi-branch groups.');
  }

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE tenants SET parent_group_id = ?, branch_label = ?, updated_at = ? WHERE id = ?`
    ).bind(input.groupCode, input.branchLabel.trim(), nowIso, principal.tenantId),
  ];

  let linkedSibling: { id: string; slug: string; name: string; branchLabel: string } | null = null;

  if (input.linkSiblingSlug && input.linkSiblingSlug.trim()) {
    const siblingSlug = input.linkSiblingSlug.trim().toLowerCase();
    const siblingTenant = await env.DB.prepare(
      `SELECT id, slug, business_name AS name, branch_label FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
    )
      .bind(siblingSlug)
      .first<{ id: string; slug: string; name: string; branch_label: string }>();

    if (!siblingTenant) {
      throw new AppError(404, 'SIBLING_BRANCH_NOT_FOUND', `No active branch workspace matched "${siblingSlug}".`);
    }

    if (siblingTenant.id !== principal.tenantId) {
      if (principal.role !== 'super_admin') {
        if (!input.siblingOwnerUsername || !input.siblingOwnerPassword) {
          throw new AppError(
            403,
            'SIBLING_OWNER_CREDENTIALS_REQUIRED',
            'Provide the sibling branch Owner username and password to verify ownership before linking branches.'
          );
        }

        const siblingOwner = await env.DB.prepare(
          `SELECT id, password_hash FROM staff_users
           WHERE tenant_id = ? AND LOWER(username) = LOWER(?) AND role = 'venue_owner' AND active = 1
           LIMIT 1`
        )
          .bind(siblingTenant.id, input.siblingOwnerUsername.trim())
          .first<{ id: string; password_hash: string }>();

        if (!siblingOwner || !(await verifyPassword(input.siblingOwnerPassword.trim(), siblingOwner.password_hash))) {
          throw new AppError(
            403,
            'SIBLING_OWNER_AUTH_FAILED',
            'Sibling branch Owner credentials could not be verified.'
          );
        }
      }

      const sibLabel =
        input.siblingBranchLabel && input.siblingBranchLabel.trim()
          ? input.siblingBranchLabel.trim()
          : siblingTenant.branch_label || siblingTenant.name;

      stmts.push(
        env.DB.prepare(
          `UPDATE tenants SET parent_group_id = ?, branch_label = ?, updated_at = ? WHERE id = ?`
        ).bind(input.groupCode, sibLabel, nowIso, siblingTenant.id)
      );
      linkedSibling = {
        id: siblingTenant.id,
        slug: siblingTenant.slug,
        name: siblingTenant.name,
        branchLabel: sibLabel,
      };
    }
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'branches.group_configured',
      resourceType: 'tenant',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        groupCode: input.groupCode,
        branchLabel: input.branchLabel.trim(),
        linkedSiblingSlug: linkedSibling?.slug ?? null,
      },
    })
  );

  await env.DB.batch(stmts);
  return getMultiBranchGroupSummary(env, principal);
}

export async function getMultiBranchGroupSummary(env: AppEnv, principal: AuthPrincipal) {
  const selfTenant = await env.DB.prepare(
    `SELECT id, slug, business_name AS name, parent_group_id, branch_label, industry_mode
     FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{
      id: string;
      slug: string;
      name: string;
      parent_group_id: string;
      branch_label: string;
      industry_mode: string;
    }>();

  if (!selfTenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Business workspace not found.');
  }

  const branchesRes = selfTenant.parent_group_id
    ? await env.DB.prepare(
        `SELECT id, slug, business_name AS name, parent_group_id, branch_label, industry_mode
         FROM tenants
         WHERE parent_group_id = ? AND status = 'active'
         ORDER BY business_name ASC`
      )
        .bind(selfTenant.parent_group_id)
        .all<{
          id: string;
          slug: string;
          name: string;
          parent_group_id: string;
          branch_label: string;
          industry_mode: string;
        }>()
    : { results: [selfTenant] };

  const branchSummaries = await Promise.all(
    branchesRes.results.map(async (b) => {
      const [salesRow, b2bRow, opexRow, stockRes] = await Promise.all([
        env.DB.prepare(
          `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_kes ELSE 0 END), 0) AS pos_sales_kes
           FROM payment_ledger WHERE tenant_id = ?`
        )
          .bind(b.id)
          .first<{ pos_sales_kes: number }>(),
        env.DB.prepare(
          `SELECT
             COALESCE(SUM(total_kes), 0) AS b2b_billed_kes,
             COALESCE(SUM(total_kes - paid_kes), 0) AS b2b_receivable_kes
           FROM b2b_invoices
           WHERE tenant_id = ? AND doc_type = 'credit_invoice' AND status IN ('sent', 'partial_paid', 'paid')`
        )
          .bind(b.id)
          .first<{ b2b_billed_kes: number; b2b_receivable_kes: number }>(),
        env.DB.prepare(
          `SELECT COALESCE(SUM(amount_kes), 0) AS opex_kes
           FROM operating_expenses WHERE tenant_id = ?`
        )
          .bind(b.id)
          .first<{ opex_kes: number }>(),
        env.DB.prepare(
          `SELECT current_qty, par_level_qty, pack_size, pack_cost_kes
           FROM stock_items WHERE tenant_id = ? AND active = 1`
        )
          .bind(b.id)
          .all<{ current_qty: number; par_level_qty: number; pack_size: number; pack_cost_kes: number }>(),
      ]);

      let inventoryValueAtCostKes = 0;
      let belowParCount = 0;
      for (const s of stockRes.results) {
        inventoryValueAtCostKes += computeQtyCostKes(
          Math.max(0, Number(s.current_qty)),
          Number(s.pack_size),
          Number(s.pack_cost_kes)
        );
        if (Number(s.par_level_qty) > 0 && Number(s.current_qty) <= Number(s.par_level_qty)) {
          belowParCount++;
        }
      }

      const posSalesKes = Number(salesRow?.pos_sales_kes ?? 0);
      const b2bBilledKes = Number(b2bRow?.b2b_billed_kes ?? 0);
      const b2bReceivableKes = Math.max(0, Number(b2bRow?.b2b_receivable_kes ?? 0));
      const opexKes = Number(opexRow?.opex_kes ?? 0);
      const totalRevenueKes = posSalesKes + b2bBilledKes;

      return {
        tenantId: b.id,
        slug: b.slug,
        businessName: b.name,
        branchLabel: b.branch_label || 'Main Branch',
        industryMode: b.industry_mode,
        isCurrentBranch: b.id === principal.tenantId,
        posSalesKes,
        b2bBilledKes,
        b2bReceivableKes,
        totalRevenueKes,
        opexKes,
        inventoryValueAtCostKes,
        belowParCount,
      };
    })
  );

  const consolidated = branchSummaries.reduce(
    (acc, br) => {
      acc.branchCount += 1;
      acc.posSalesKes += br.posSalesKes;
      acc.b2bBilledKes += br.b2bBilledKes;
      acc.b2bReceivableKes += br.b2bReceivableKes;
      acc.totalRevenueKes += br.totalRevenueKes;
      acc.opexKes += br.opexKes;
      acc.inventoryValueAtCostKes += br.inventoryValueAtCostKes;
      acc.belowParCount += br.belowParCount;
      return acc;
    },
    {
      branchCount: 0,
      posSalesKes: 0,
      b2bBilledKes: 0,
      b2bReceivableKes: 0,
      totalRevenueKes: 0,
      opexKes: 0,
      inventoryValueAtCostKes: 0,
      belowParCount: 0,
    }
  );

  return {
    groupCode: selfTenant.parent_group_id || '',
    currentBranchLabel: selfTenant.branch_label || 'Main Branch',
    consolidated,
    branches: branchSummaries,
  };
}

export async function upsertStockLocation(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    code: string;
    name: string;
    locationType: 'storeroom' | 'counter' | 'kitchen' | 'dispensary';
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM stock_locations WHERE tenant_id = ? AND UPPER(code) = UPPER(?) LIMIT 1`
  )
    .bind(principal.tenantId, input.code)
    .first<{ id: string; code: string; name: string; location_type: string }>();

  const id = existing?.id ?? `loc_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    existing
      ? env.DB.prepare(
          `UPDATE stock_locations SET name = ?, location_type = ? WHERE id = ? AND tenant_id = ?`
        ).bind(input.name.trim(), input.locationType, id, principal.tenantId)
      : env.DB.prepare(
          `INSERT INTO stock_locations (id, tenant_id, code, name, location_type, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(id, principal.tenantId, input.code.toUpperCase(), input.name.trim(), input.locationType, nowIso),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'stock.location_upserted',
      resourceType: 'stock_location',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { code: input.code.toUpperCase(), name: input.name.trim(), locationType: input.locationType },
    }),
  ]);

  const location = await env.DB.prepare(`SELECT * FROM stock_locations WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<Record<string, unknown>>();

  return { location };
}

export async function listStockLocationsAndTransfers(env: AppEnv, tenantId: TenantId) {
  const [locRes, balRes, trfRes] = await Promise.all([
    env.DB.prepare(`SELECT * FROM stock_locations WHERE tenant_id = ? ORDER BY name ASC`)
      .bind(tenantId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT slb.*, sl.name AS location_name, sl.code AS location_code, si.name AS stock_name, si.base_unit
       FROM stock_location_balances slb
       JOIN stock_locations sl ON sl.id = slb.location_id AND sl.tenant_id = slb.tenant_id
       JOIN stock_items si ON si.id = slb.stock_item_id AND si.tenant_id = slb.tenant_id
       WHERE slb.tenant_id = ?`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT st.*, si.code AS stock_code, si.name AS stock_name, si.base_unit, t2.business_name AS target_branch_name
       FROM stock_transfers st
       JOIN stock_items si ON si.id = st.stock_item_id
       LEFT JOIN tenants t2 ON t2.id = st.target_tenant_id
       WHERE st.tenant_id = ? OR st.target_tenant_id = ?
       ORDER BY st.created_at DESC
       LIMIT 100`
    )
      .bind(tenantId, tenantId)
      .all<Record<string, unknown>>(),
  ]);

  return {
    locations: locRes.results,
    locationBalances: balRes.results,
    transfers: trfRes.results,
  };
}

export async function createStockTransfer(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    transferScope: 'internal_store' | 'inter_branch';
    fromLocationLabel: string;
    toLocationLabel: string;
    targetTenantSlug?: string;
    stockItemId: string;
    transferQty: number;
    notes: string;
  },
  meta: RequestMeta
) {
  const sourceStock = await env.DB.prepare(
    `SELECT * FROM stock_items WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`
  )
    .bind(input.stockItemId, principal.tenantId)
    .first<{
      id: string;
      code: string;
      name: string;
      barcode: string;
      station: StationType;
      base_unit: StockBaseUnit;
      pack_size: number;
      pack_cost_kes: number;
      retail_value_per_pack_kes: number;
      current_qty: number;
      par_level_qty: number;
    }>();

  if (!sourceStock) {
    throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Selected stock item was not found in this branch.');
  }

  if (Number(sourceStock.current_qty) < input.transferQty) {
    throw new AppError(
      409,
      'INSUFFICIENT_STOCK_FOR_TRANSFER',
      `Available stock (${sourceStock.current_qty} ${sourceStock.base_unit}) is less than transfer quantity (${input.transferQty} ${sourceStock.base_unit}).`
    );
  }

  const transferId = `trf_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const transferRef = makeDocRef('TRF');
  const costValueKes = computeQtyCostKes(input.transferQty, sourceStock.pack_size, sourceStock.pack_cost_kes);
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];

  if (input.transferScope === 'internal_store') {
    if (input.fromLocationLabel.trim().toLowerCase() === input.toLocationLabel.trim().toLowerCase()) {
      throw new AppError(400, 'IDENTICAL_LOCATIONS', 'Source and destination locations must be different.');
    }

    const ensureLoc = async (label: string, defaultType: 'storeroom' | 'counter') => {
      const code = label
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 28) || 'LOC';
      const found = await env.DB.prepare(
        `SELECT id, code, name FROM stock_locations WHERE tenant_id = ? AND UPPER(code) = UPPER(?) LIMIT 1`
      )
        .bind(principal.tenantId, code)
        .first<{ id: string; code: string; name: string }>();
      if (found) return found;
      const locId = `loc_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO stock_locations (id, tenant_id, code, name, location_type, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(locId, principal.tenantId, code, label.trim(), defaultType, nowIso)
      );
      return { id: locId, code, name: label.trim() };
    };

    const fromLoc = await ensureLoc(input.fromLocationLabel, 'storeroom');
    const toLoc = await ensureLoc(input.toLocationLabel, 'counter');

    const [fromBal, toBal] = await Promise.all([
      env.DB.prepare(
        `SELECT qty FROM stock_location_balances WHERE tenant_id = ? AND location_id = ? AND stock_item_id = ? LIMIT 1`
      )
        .bind(principal.tenantId, fromLoc.id, sourceStock.id)
        .first<{ qty: number }>(),
      env.DB.prepare(
        `SELECT qty FROM stock_location_balances WHERE tenant_id = ? AND location_id = ? AND stock_item_id = ? LIMIT 1`
      )
        .bind(principal.tenantId, toLoc.id, sourceStock.id)
        .first<{ qty: number }>(),
    ]);

    const startingFromQty = fromBal ? Number(fromBal.qty) : Number(sourceStock.current_qty);
    if (startingFromQty < input.transferQty) {
      throw new AppError(
        409,
        'INSUFFICIENT_STOREROOM_QTY',
        `${fromLoc.name} only holds ${startingFromQty} ${sourceStock.base_unit}.`
      );
    }

    const nextFromQty = startingFromQty - input.transferQty;
    const nextToQty = (toBal ? Number(toBal.qty) : 0) + input.transferQty;

    stmts.push(
      env.DB.prepare(
        `INSERT INTO stock_location_balances (tenant_id, location_id, stock_item_id, qty, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, location_id, stock_item_id)
         DO UPDATE SET qty = excluded.qty, updated_at = excluded.updated_at`
      ).bind(principal.tenantId, fromLoc.id, sourceStock.id, nextFromQty, nowIso),
      env.DB.prepare(
        `INSERT INTO stock_location_balances (tenant_id, location_id, stock_item_id, qty, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, location_id, stock_item_id)
         DO UPDATE SET qty = excluded.qty, updated_at = excluded.updated_at`
      ).bind(principal.tenantId, toLoc.id, sourceStock.id, nextToQty, nowIso),
      env.DB.prepare(
        `INSERT INTO stock_transfers (
          id, tenant_id, transfer_ref, transfer_scope, from_location_label, to_location_label,
          target_tenant_id, stock_item_id, transfer_qty, cost_value_kes, status, notes,
          created_by_staff_id, created_at
        ) VALUES (?, ?, ?, 'internal_store', ?, ?, NULL, ?, ?, ?, 'completed', ?, ?, ?)`
      ).bind(
        transferId,
        principal.tenantId,
        transferRef,
        fromLoc.name,
        toLoc.name,
        sourceStock.id,
        input.transferQty,
        costValueKes,
        input.notes.trim(),
        principal.staffId,
        nowIso
      )
    );
  } else {
    // Inter-Branch Transfer across sibling branches in the same verified parent_group_id
    if (!input.targetTenantSlug || !input.targetTenantSlug.trim()) {
      throw new AppError(400, 'TARGET_BRANCH_REQUIRED', 'Select the destination branch for an inter-branch transfer.');
    }

    const [srcTenant, dstTenant] = await Promise.all([
      env.DB.prepare(`SELECT id, slug, business_name AS name, parent_group_id, branch_label FROM tenants WHERE id = ? LIMIT 1`)
        .bind(principal.tenantId)
        .first<{ id: string; slug: string; name: string; parent_group_id: string; branch_label: string }>(),
      env.DB.prepare(
        `SELECT id, slug, business_name AS name, parent_group_id, branch_label FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
      )
        .bind(input.targetTenantSlug.trim().toLowerCase())
        .first<{ id: string; slug: string; name: string; parent_group_id: string; branch_label: string }>(),
    ]);

    if (!dstTenant) {
      throw new AppError(404, 'TARGET_BRANCH_NOT_FOUND', 'Destination branch was not found.');
    }
    if (dstTenant.id === principal.tenantId) {
      throw new AppError(400, 'SAME_BRANCH_TRANSFER', 'Use Internal Store-to-Counter transfer within the same branch.');
    }
    if (!srcTenant?.parent_group_id || srcTenant.parent_group_id !== dstTenant.parent_group_id) {
      throw new AppError(
        403,
        'BRANCH_GROUP_MISMATCH',
        'Both branches must belong to the same verified Business Group before transferring stock.'
      );
    }

    const dstStock = await env.DB.prepare(
      `SELECT id, current_qty FROM stock_items WHERE tenant_id = ? AND UPPER(code) = UPPER(?) LIMIT 1`
    )
      .bind(dstTenant.id, sourceStock.code)
      .first<{ id: string; current_qty: number }>();

    const dstStockId = dstStock?.id ?? `stk_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    const dstBeforeQty = dstStock ? Number(dstStock.current_qty) : 0;
    const dstAfterQty = dstBeforeQty + input.transferQty;
    const srcBeforeQty = Number(sourceStock.current_qty);
    const srcAfterQty = srcBeforeQty - input.transferQty;

    stmts.push(
      env.DB.prepare(`UPDATE stock_items SET current_qty = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
        srcAfterQty,
        nowIso,
        sourceStock.id,
        principal.tenantId
      ),
      env.DB.prepare(
        `INSERT INTO stock_movements (
          id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
          unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
        ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        principal.tenantId,
        sourceStock.id,
        -input.transferQty,
        srcBeforeQty,
        srcAfterQty,
        costValueKes,
        transferRef,
        `Inter-branch transfer OUT to ${dstTenant.branch_label || dstTenant.name}`,
        principal.staffId,
        nowIso
      )
    );

    if (dstStock) {
      stmts.push(
        env.DB.prepare(`UPDATE stock_items SET current_qty = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
          dstAfterQty,
          nowIso,
          dstStockId,
          dstTenant.id
        )
      );
    } else {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO stock_items (
            id, tenant_id, code, name, barcode, station, base_unit, pack_size,
            pack_cost_kes, retail_value_per_pack_kes, current_qty, par_level_qty, active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        ).bind(
          dstStockId,
          dstTenant.id,
          sourceStock.code,
          sourceStock.name,
          sourceStock.barcode ?? '',
          sourceStock.station,
          sourceStock.base_unit,
          sourceStock.pack_size,
          sourceStock.pack_cost_kes,
          sourceStock.retail_value_per_pack_kes,
          dstAfterQty,
          sourceStock.par_level_qty,
          nowIso,
          nowIso
        )
      );
    }

    stmts.push(
      env.DB.prepare(
        `INSERT INTO stock_movements (
          id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
          unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
        ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?, ?, NULL, ?)`
      ).bind(
        `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        dstTenant.id,
        dstStockId,
        input.transferQty,
        dstBeforeQty,
        dstAfterQty,
        costValueKes,
        transferRef,
        `Inter-branch transfer IN from ${srcTenant.branch_label || srcTenant.name}`,
        nowIso
      ),
      env.DB.prepare(
        `INSERT INTO stock_transfers (
          id, tenant_id, transfer_ref, transfer_scope, from_location_label, to_location_label,
          target_tenant_id, stock_item_id, transfer_qty, cost_value_kes, status, notes,
          created_by_staff_id, created_at
        ) VALUES (?, ?, ?, 'inter_branch', ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`
      ).bind(
        transferId,
        principal.tenantId,
        transferRef,
        srcTenant.branch_label || srcTenant.name,
        dstTenant.branch_label || dstTenant.name,
        dstTenant.id,
        sourceStock.id,
        input.transferQty,
        costValueKes,
        input.notes.trim(),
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
      action: 'stock.transfer_completed',
      resourceType: 'stock_transfer',
      resourceId: transferId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        transferRef,
        transferScope: input.transferScope,
        stockCode: sourceStock.code,
        transferQty: input.transferQty,
        costValueKes,
      },
    })
  );

  await env.DB.batch(stmts);

  const transfer = await env.DB.prepare(`SELECT * FROM stock_transfers WHERE id = ? LIMIT 1`)
    .bind(transferId)
    .first<Record<string, unknown>>();

  return { transfer, costValueKes };
}

// ============================================================================
// PILLAR 4: Product Variants / Pack-Breaking (Box -> Strip -> Single) & Batch Prep
// ============================================================================
export async function listVariantsAndBatchRuns(env: AppEnv, tenantId: TenantId) {
  const [varRes, batchRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         pv.*,
         si.code AS stock_code,
         si.name AS stock_name,
         si.base_unit,
         si.current_qty AS shared_stock_qty,
         mi.name AS menu_item_name,
         mi.category AS menu_category
       FROM product_variants pv
       JOIN stock_items si ON si.id = pv.stock_item_id AND si.tenant_id = pv.tenant_id
       JOIN menu_items mi ON mi.id = pv.menu_item_id AND mi.tenant_id = pv.tenant_id
       WHERE pv.tenant_id = ?
       ORDER BY si.name ASC, pv.deplete_stock_qty ASC`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         bpr.*,
         s_in.name AS input_stock_name,
         s_in.base_unit AS input_unit,
         s_out.name AS output_stock_name,
         s_out.base_unit AS output_unit
       FROM batch_production_runs bpr
       JOIN stock_items s_in ON s_in.id = bpr.input_stock_item_id
       JOIN stock_items s_out ON s_out.id = bpr.output_stock_item_id
       WHERE bpr.tenant_id = ?
       ORDER BY bpr.created_at DESC
       LIMIT 80`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
  ]);

  return {
    variants: varRes.results,
    batchRuns: batchRes.results,
  };
}

export async function createProductVariant(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    stockItemId: string;
    variantLabel: string;
    sku: string;
    barcode: string;
    category: string;
    depleteStockQty: number;
    priceKes: number;
  },
  meta: RequestMeta
) {
  const stock = await env.DB.prepare(
    `SELECT id, code, name, station, base_unit FROM stock_items WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`
  )
    .bind(input.stockItemId, principal.tenantId)
    .first<{ id: string; code: string; name: string; station: StationType; base_unit: StockBaseUnit }>();

  if (!stock) {
    throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Parent stock pool was not found.');
  }

  const existingMenu = await env.DB.prepare(
    `SELECT id FROM menu_items WHERE tenant_id = ? AND UPPER(sku) = UPPER(?) LIMIT 1`
  )
    .bind(principal.tenantId, input.sku)
    .first<{ id: string }>();

  const menuId = existingMenu?.id ?? `mnu_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const variantId = `var_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const bomId = `bom_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const fullDisplayName = `${stock.name} (${input.variantLabel.trim()})`;
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    existingMenu
      ? env.DB.prepare(
          `UPDATE menu_items
           SET category = ?, name = ?, price_kes = ?, station = ?, available = 1, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(input.category.trim(), fullDisplayName, input.priceKes, stock.station, nowIso, menuId, principal.tenantId)
      : env.DB.prepare(
          `INSERT INTO menu_items (
            id, tenant_id, sku, category, name, description, price_kes, station, available, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        ).bind(
          menuId,
          principal.tenantId,
          input.sku.toUpperCase(),
          input.category.trim(),
          fullDisplayName,
          `Deducts ${input.depleteStockQty} ${stock.base_unit} from ${stock.name}`,
          input.priceKes,
          stock.station,
          nowIso,
          nowIso
        ),
    env.DB.prepare(`DELETE FROM recipe_bom_items WHERE tenant_id = ? AND menu_item_id = ?`).bind(
      principal.tenantId,
      menuId
    ),
    env.DB.prepare(
      `INSERT INTO recipe_bom_items (id, tenant_id, menu_item_id, stock_item_id, qty_per_sale, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(bomId, principal.tenantId, menuId, stock.id, input.depleteStockQty, nowIso),
    env.DB.prepare(
      `INSERT INTO product_variants (
        id, tenant_id, stock_item_id, menu_item_id, variant_label, sku, barcode, deplete_stock_qty, price_kes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (tenant_id, sku) DO UPDATE SET
        stock_item_id = excluded.stock_item_id,
        menu_item_id = excluded.menu_item_id,
        variant_label = excluded.variant_label,
        barcode = excluded.barcode,
        deplete_stock_qty = excluded.deplete_stock_qty,
        price_kes = excluded.price_kes`
    ).bind(
      variantId,
      principal.tenantId,
      stock.id,
      menuId,
      input.variantLabel.trim(),
      input.sku.toUpperCase(),
      input.barcode.trim(),
      input.depleteStockQty,
      input.priceKes,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'catalog.variant_created',
      resourceType: 'product_variant',
      resourceId: variantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        sku: input.sku.toUpperCase(),
        barcode: input.barcode.trim(),
        depleteStockQty: input.depleteStockQty,
        priceKes: input.priceKes,
      },
    }),
  ]);

  const variant = await env.DB.prepare(
    `SELECT * FROM product_variants WHERE tenant_id = ? AND UPPER(sku) = UPPER(?) LIMIT 1`
  )
    .bind(principal.tenantId, input.sku)
    .first<Record<string, unknown>>();

  return { variant, menuItemId: menuId };
}

export async function runBatchProduction(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    inputStockItemId: string;
    consumedQty: number;
    outputStockItemId: string;
    producedQty: number;
    notes: string;
  },
  meta: RequestMeta
) {
  if (input.inputStockItemId === input.outputStockItemId) {
    throw new AppError(400, 'IDENTICAL_BATCH_STOCK', 'Raw input stock and finished output stock must be different.');
  }

  const [inStock, outStock] = await Promise.all([
    env.DB.prepare(`SELECT * FROM stock_items WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`)
      .bind(input.inputStockItemId, principal.tenantId)
      .first<{
        id: string;
        code: string;
        name: string;
        base_unit: StockBaseUnit;
        pack_size: number;
        pack_cost_kes: number;
        current_qty: number;
      }>(),
    env.DB.prepare(`SELECT * FROM stock_items WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`)
      .bind(input.outputStockItemId, principal.tenantId)
      .first<{
        id: string;
        code: string;
        name: string;
        base_unit: StockBaseUnit;
        pack_size: number;
        pack_cost_kes: number;
        current_qty: number;
      }>(),
  ]);

  if (!inStock || !outStock) {
    throw new AppError(404, 'STOCK_ITEM_NOT_FOUND', 'Both raw input and finished output stock items must exist.');
  }

  if (Number(inStock.current_qty) < input.consumedQty) {
    throw new AppError(
      409,
      'INSUFFICIENT_RAW_INPUT',
      `Only ${inStock.current_qty} ${inStock.base_unit} of ${inStock.name} available (need ${input.consumedQty}).`
    );
  }

  const transferredCostKes = computeQtyCostKes(input.consumedQty, inStock.pack_size, inStock.pack_cost_kes);
  const inBefore = Number(inStock.current_qty);
  const inAfter = inBefore - input.consumedQty;
  const outBefore = Math.max(0, Number(outStock.current_qty));
  const outAfter = outBefore + input.producedQty;

  // Preserve exact inventory valuation across batch transformation!
  const existingOutValueKes = computeQtyCostKes(outBefore, outStock.pack_size, outStock.pack_cost_kes);
  const nextOutPackCostKes =
    outAfter > 0
      ? Math.round(((existingOutValueKes + transferredCostKes) * Math.max(1, Number(outStock.pack_size))) / outAfter)
      : outStock.pack_cost_kes;

  const id = `bat_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const batchRef = makeDocRef('BAT');
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(`UPDATE stock_items SET current_qty = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
      inAfter,
      nowIso,
      inStock.id,
      principal.tenantId
    ),
    env.DB.prepare(
      `UPDATE stock_items SET current_qty = ?, pack_cost_kes = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
    ).bind(outAfter, nextOutPackCostKes, nowIso, outStock.id, principal.tenantId),
    env.DB.prepare(
      `INSERT INTO stock_movements (
        id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
        unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
      ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      principal.tenantId,
      inStock.id,
      -input.consumedQty,
      inBefore,
      inAfter,
      transferredCostKes,
      batchRef,
      `Batch prep ${batchRef}: consumed into ${outStock.name}`,
      principal.staffId,
      nowIso
    ),
    env.DB.prepare(
      `INSERT INTO stock_movements (
        id, tenant_id, stock_item_id, movement_type, delta_qty, qty_before, qty_after,
        unit_cost_impact_kes, reference_id, note, actor_staff_id, created_at
      ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      `smv_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      principal.tenantId,
      outStock.id,
      input.producedQty,
      outBefore,
      outAfter,
      transferredCostKes,
      batchRef,
      `Batch prep ${batchRef}: produced from ${inStock.name}`,
      principal.staffId,
      nowIso
    ),
    env.DB.prepare(
      `INSERT INTO batch_production_runs (
        id, tenant_id, batch_ref, input_stock_item_id, consumed_qty,
        output_stock_item_id, produced_qty, transferred_cost_kes, notes, created_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      batchRef,
      inStock.id,
      input.consumedQty,
      outStock.id,
      input.producedQty,
      transferredCostKes,
      input.notes.trim(),
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'production.batch_completed',
      resourceType: 'batch_production_run',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        batchRef,
        inputStock: inStock.code,
        consumedQty: input.consumedQty,
        outputStock: outStock.code,
        producedQty: input.producedQty,
        transferredCostKes,
      },
    }),
  ]);

  const batchRun = await env.DB.prepare(`SELECT * FROM batch_production_runs WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<Record<string, unknown>>();

  return { batchRun, transferredCostKes, nextOutPackCostKes };
}

// ============================================================================
// PILLAR 5: Accountant-Ready CPA Double-Entry Pack & Statement Auto-Matcher
// ============================================================================
export interface TrialBalanceLine {
  code: string;
  name: string;
  category: 'Asset' | 'Liability' | 'Equity' | 'Revenue' | 'Expense';
  debitKes: number;
  creditKes: number;
}

export async function getCpaAccountantPack(env: AppEnv, tenantId: TenantId) {
  const [
    ledgerAgg,
    etimsAgg,
    b2bAgg,
    stockRes,
    movAgg,
    shrinkAgg,
    grnAgg,
    opexAgg,
    payrollAgg,
    adhocB2cAgg,
    reconRes,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_kes WHEN direction = 'debit' THEN -amount_kes ELSE 0 END), 0) AS net_pos_cash_kes
       FROM payment_ledger
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ net_pos_cash_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN vat_amount_kes ELSE -vat_amount_kes END), 0) AS pos_output_vat_kes
       FROM etims_fiscal_invoices
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ pos_output_vat_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(total_kes), 0) AS b2b_total_kes,
         COALESCE(SUM(CASE WHEN paid_kes > total_kes THEN total_kes ELSE paid_kes END), 0) AS b2b_paid_kes,
         COALESCE(SUM(CASE WHEN vat_kes > total_kes THEN total_kes ELSE vat_kes END), 0) AS b2b_vat_kes
       FROM b2b_invoices
       WHERE tenant_id = ? AND doc_type = 'credit_invoice' AND status IN ('sent', 'partial_paid', 'paid')`
    )
      .bind(tenantId)
      .first<{ b2b_total_kes: number; b2b_paid_kes: number; b2b_vat_kes: number }>(),
    env.DB.prepare(
      `SELECT current_qty, pack_size, pack_cost_kes
       FROM stock_items WHERE tenant_id = ? AND active = 1`
    )
      .bind(tenantId)
      .all<{ current_qty: number; pack_size: number; pack_cost_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN movement_type = 'sale_depletion' THEN unit_cost_impact_kes ELSE 0 END), 0) AS cogs_kes,
         COALESCE(SUM(CASE WHEN movement_type = 'wastage' THEN unit_cost_impact_kes ELSE 0 END), 0) AS wastage_kes
       FROM stock_movements
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ cogs_kes: number; wastage_kes: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(total_shortage_cost_kes), 0) AS shrinkage_kes
       FROM blind_stock_counts
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ shrinkage_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(total_cost_kes), 0) AS grn_total_kes,
         COALESCE(SUM(CASE WHEN input_vat_kes > total_cost_kes THEN total_cost_kes ELSE input_vat_kes END), 0) AS grn_vat_kes,
         COALESCE(SUM(CASE WHEN paid_kes > total_cost_kes THEN total_cost_kes ELSE paid_kes END), 0) AS grn_paid_kes
       FROM goods_received_notes
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ grn_total_kes: number; grn_vat_kes: number; grn_paid_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(amount_kes), 0) AS opex_total_kes,
         COALESCE(SUM(CASE WHEN input_vat_kes > amount_kes THEN amount_kes ELSE input_vat_kes END), 0) AS opex_vat_kes,
         COALESCE(SUM(CASE WHEN paid_kes > amount_kes THEN amount_kes ELSE paid_kes END), 0) AS opex_paid_kes
       FROM operating_expenses
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ opex_total_kes: number; opex_vat_kes: number; opex_paid_kes: number }>(),
    env.DB.prepare(
      `SELECT
         COALESCE(SUM(total_employer_cost_kes), 0) AS employer_cost_kes,
         COALESCE(SUM(total_net_pay_kes), 0) AS net_wages_kes,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN total_net_pay_kes ELSE 0 END), 0) AS paid_net_wages_kes
       FROM payroll_runs
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{ employer_cost_kes: number; net_wages_kes: number; paid_net_wages_kes: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(amount_kes), 0) AS adhoc_b2c_kes
       FROM b2c_payouts
       WHERE tenant_id = ? AND payout_type = 'adhoc_vendor' AND status = 'disbursed'`
    )
      .bind(tenantId)
      .first<{ adhoc_b2c_kes: number }>(),
    env.DB.prepare(
      `SELECT * FROM statement_reconciliations
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 15`
    )
      .bind(tenantId)
      .all<Record<string, unknown>>(),
  ]);

  // 1. POS Walk-In & Digital Revenue
  const posCashCollectedKes = Math.max(0, Number(ledgerAgg?.net_pos_cash_kes ?? 0));
  const posOutputVatKes = Math.min(posCashCollectedKes, Math.max(0, Number(etimsAgg?.pos_output_vat_kes ?? 0)));
  const posNetRevenueKes = posCashCollectedKes - posOutputVatKes;

  // 2. B2B Corporate & Credit Invoices (AR)
  const b2bTotalBilledKes = Math.max(0, Number(b2bAgg?.b2b_total_kes ?? 0));
  const b2bCashCollectedKes = Math.min(b2bTotalBilledKes, Math.max(0, Number(b2bAgg?.b2b_paid_kes ?? 0)));
  const b2bAccountsReceivableKes = b2bTotalBilledKes - b2bCashCollectedKes;
  const b2bOutputVatKes = Math.min(b2bTotalBilledKes, Math.max(0, Number(b2bAgg?.b2b_vat_kes ?? 0)));
  const b2bNetRevenueKes = b2bTotalBilledKes - b2bOutputVatKes;

  // 3. Inventory, GRNs, COGS & Shrinkage
  let inventoryAssetAtCostKes = 0;
  for (const s of stockRes.results) {
    inventoryAssetAtCostKes += computeQtyCostKes(
      Math.max(0, Number(s.current_qty)),
      Number(s.pack_size),
      Number(s.pack_cost_kes)
    );
  }
  const cogsExpenseKes = Math.max(0, Number(movAgg?.cogs_kes ?? 0));
  const wastageAndShrinkageKes =
    Math.max(0, Number(movAgg?.wastage_kes ?? 0)) + Math.max(0, Number(shrinkAgg?.shrinkage_kes ?? 0));

  const grnTotalKes = Math.max(0, Number(grnAgg?.grn_total_kes ?? 0));
  const grnInputVatKes = Math.min(grnTotalKes, Math.max(0, Number(grnAgg?.grn_vat_kes ?? 0)));
  const grnPaidCashKes = Math.min(grnTotalKes, Math.max(0, Number(grnAgg?.grn_paid_kes ?? 0)));
  const grnAccountsPayableKes = grnTotalKes - grnPaidCashKes;
  const grnNetInventoryAcquiredKes = grnTotalKes - grnInputVatKes;

  const openingCapitalDiffKes =
    inventoryAssetAtCostKes + cogsExpenseKes + wastageAndShrinkageKes - grnNetInventoryAcquiredKes;
  const ownerOpeningReserveCreditKes = openingCapitalDiffKes > 0 ? openingCapitalDiffKes : 0;
  const inventoryValuationVarianceDebitKes = openingCapitalDiffKes < 0 ? Math.abs(openingCapitalDiffKes) : 0;

  // 4. Operating Expenses
  const opexTotalKes = Math.max(0, Number(opexAgg?.opex_total_kes ?? 0));
  const opexInputVatKes = Math.min(opexTotalKes, Math.max(0, Number(opexAgg?.opex_vat_kes ?? 0)));
  const opexExpenseExVatKes = opexTotalKes - opexInputVatKes;
  const opexCashPaidKes = Math.min(opexTotalKes, Math.max(0, Number(opexAgg?.opex_paid_kes ?? 0)));
  const opexAccruedPayableKes = opexTotalKes - opexCashPaidKes;

  // 5. Payroll & Statutory Remittances
  const payrollEmployerCostKes = Math.max(0, Number(payrollAgg?.employer_cost_kes ?? 0));
  const payrollTotalNetWagesKes = Math.min(
    payrollEmployerCostKes,
    Math.max(0, Number(payrollAgg?.net_wages_kes ?? 0))
  );
  const payrollCashPaidKes = Math.min(
    payrollTotalNetWagesKes,
    Math.max(0, Number(payrollAgg?.paid_net_wages_kes ?? 0))
  );
  const unpaidWagesPayableKes = payrollTotalNetWagesKes - payrollCashPaidKes;
  const statutoryPayrollPayableKes = payrollEmployerCostKes - payrollTotalNetWagesKes;

  // 6. Direct Ad-Hoc Vendor B2C Payouts
  const adhocB2cExpenseKes = Math.max(0, Number(adhocB2cAgg?.adhoc_b2c_kes ?? 0));

  // 7. Consolidated Cash / M-Pesa Treasury Position
  const netTreasuryKes =
    posCashCollectedKes +
    b2bCashCollectedKes -
    (grnPaidCashKes + opexCashPaidKes + payrollCashPaidKes + adhocB2cExpenseKes);

  const cashAssetDebitKes = netTreasuryKes >= 0 ? netTreasuryKes : 0;
  const workingCapitalAdvanceCreditKes = netTreasuryKes < 0 ? Math.abs(netTreasuryKes) : 0;

  const claimableInputVatAssetKes = grnInputVatKes + opexInputVatKes;
  const supplierAndExpensePayablesKes = grnAccountsPayableKes + opexAccruedPayableKes;
  const outputVatLiabilityKes = posOutputVatKes + b2bOutputVatKes;

  const rawLines: TrialBalanceLine[] = [
    {
      code: '1000',
      name: 'Cash, M-Pesa Till & Bank Balances',
      category: 'Asset',
      debitKes: cashAssetDebitKes,
      creditKes: 0,
    },
    {
      code: '1200',
      name: 'Accounts Receivable (Client Credit Invoices)',
      category: 'Asset',
      debitKes: b2bAccountsReceivableKes,
      creditKes: 0,
    },
    {
      code: '1300',
      name: 'Inventory & Stock on Hand (At Cost)',
      category: 'Asset',
      debitKes: inventoryAssetAtCostKes,
      creditKes: 0,
    },
    {
      code: '1400',
      name: 'Claimable KRA Input VAT Asset',
      category: 'Asset',
      debitKes: claimableInputVatAssetKes,
      creditKes: 0,
    },
    {
      code: '2000',
      name: 'Accounts Payable (Suppliers & Bills)',
      category: 'Liability',
      debitKes: 0,
      creditKes: supplierAndExpensePayablesKes,
    },
    {
      code: '2050',
      name: 'Owner Working Capital Advance',
      category: 'Liability',
      debitKes: 0,
      creditKes: workingCapitalAdvanceCreditKes,
    },
    {
      code: '2100',
      name: 'KRA Output VAT Payable',
      category: 'Liability',
      debitKes: 0,
      creditKes: outputVatLiabilityKes,
    },
    {
      code: '2200',
      name: 'Staff Net Salaries Payable',
      category: 'Liability',
      debitKes: 0,
      creditKes: unpaidWagesPayableKes,
    },
    {
      code: '2250',
      name: 'Statutory Payroll Liabilities (PAYE, SHIF, NSSF, Housing Levy)',
      category: 'Liability',
      debitKes: 0,
      creditKes: statutoryPayrollPayableKes,
    },
    {
      code: '3000',
      name: 'Owner Capital & Opening Stock Reserve',
      category: 'Equity',
      debitKes: 0,
      creditKes: ownerOpeningReserveCreditKes,
    },
    {
      code: '4000',
      name: 'Direct Counter & Online Sales Revenue (Ex-VAT)',
      category: 'Revenue',
      debitKes: 0,
      creditKes: posNetRevenueKes,
    },
    {
      code: '4100',
      name: 'B2B Corporate & Credit Invoice Revenue (Ex-VAT)',
      category: 'Revenue',
      debitKes: 0,
      creditKes: b2bNetRevenueKes,
    },
    {
      code: '5000',
      name: 'Cost of Goods Sold (Sold Stock & Recipes)',
      category: 'Expense',
      debitKes: cogsExpenseKes,
      creditKes: 0,
    },
    {
      code: '5100',
      name: 'Stock Wastage & Shift Count Shrinkage',
      category: 'Expense',
      debitKes: wastageAndShrinkageKes,
      creditKes: 0,
    },
    {
      code: '5150',
      name: 'Inventory Valuation & Count Adjustments',
      category: 'Expense',
      debitKes: inventoryValuationVarianceDebitKes,
      creditKes: 0,
    },
    {
      code: '6000',
      name: 'Operating Expenses (Rent, Power, Operations Ex-VAT)',
      category: 'Expense',
      debitKes: opexExpenseExVatKes,
      creditKes: 0,
    },
    {
      code: '6100',
      name: 'Staff Payroll & Employer Statutory Contributions',
      category: 'Expense',
      debitKes: payrollEmployerCostKes,
      creditKes: 0,
    },
    {
      code: '6200',
      name: 'Direct Vendor Mobile Payouts',
      category: 'Expense',
      debitKes: adhocB2cExpenseKes,
      creditKes: 0,
    },
  ];

  // Keep non-zero accounts plus core summary lines (1000, 1200, 1300, 2000, 4000) so empty businesses still show clean structure
  const coreCodes = new Set(['1000', '1200', '1300', '2000', '4000']);
  const accounts = rawLines.filter((l) => l.debitKes > 0 || l.creditKes > 0 || coreCodes.has(l.code));

  const totalDebitsKes = rawLines.reduce((s, l) => s + l.debitKes, 0);
  const totalCreditsKes = rawLines.reduce((s, l) => s + l.creditKes, 0);

  const retainedEarningsKes =
    posNetRevenueKes +
    b2bNetRevenueKes -
    (cogsExpenseKes +
      wastageAndShrinkageKes +
      inventoryValuationVarianceDebitKes +
      opexExpenseExVatKes +
      payrollEmployerCostKes +
      adhocB2cExpenseKes);

  const assets = [
    { code: '1000', name: 'Cash, M-Pesa Till & Bank Balances', amountKes: cashAssetDebitKes },
    { code: '1200', name: 'Accounts Receivable (Client Invoices)', amountKes: b2bAccountsReceivableKes },
    { code: '1300', name: 'Inventory & Stock on Hand (At Cost)', amountKes: inventoryAssetAtCostKes },
    { code: '1400', name: 'Claimable KRA Input VAT Asset', amountKes: claimableInputVatAssetKes },
  ];
  const liabilities = [
    { code: '2000', name: 'Accounts Payable (Suppliers & Bills)', amountKes: supplierAndExpensePayablesKes },
    ...(workingCapitalAdvanceCreditKes > 0
      ? [{ code: '2050', name: 'Owner Working Capital Advance', amountKes: workingCapitalAdvanceCreditKes }]
      : []),
    { code: '2100', name: 'KRA Output VAT Payable', amountKes: outputVatLiabilityKes },
    { code: '2200', name: 'Unpaid Staff Net Salaries', amountKes: unpaidWagesPayableKes },
    { code: '2250', name: 'Statutory Payroll Payable (PAYE / SHIF / NSSF / AHL)', amountKes: statutoryPayrollPayableKes },
  ];
  const equity = [
    { code: '3000', name: 'Owner Capital & Opening Stock Reserve', amountKes: ownerOpeningReserveCreditKes },
    { code: '3100', name: 'Retained Earnings / Net Profit (Loss)', amountKes: retainedEarningsKes },
  ];

  const totalAssetsKes = assets.reduce((s, a) => s + a.amountKes, 0);
  const totalLiabilitiesKes = liabilities.reduce((s, l) => s + l.amountKes, 0);
  const totalEquityKes = equity.reduce((s, e) => s + e.amountKes, 0);
  const totalLiabilitiesAndEquityKes = totalLiabilitiesKes + totalEquityKes;

  return {
    asOf: new Date().toISOString(),
    currency: 'KES',
    trialBalance: {
      accounts,
      totalDebitsKes,
      totalCreditsKes,
      isBalanced: totalDebitsKes === totalCreditsKes,
    },
    balanceSheet: {
      assets,
      liabilities,
      equity,
      totalAssetsKes,
      totalLiabilitiesKes,
      totalEquityKes,
      totalLiabilitiesAndEquityKes,
      isBalanced: totalAssetsKes === totalLiabilitiesAndEquityKes,
    },
    recentReconciliations: reconRes.results,
  };
}

export async function exportCpaAccountantPackCsv(env: AppEnv, tenantId: TenantId) {
  const pack = await getCpaAccountantPack(env, tenantId);
  const headers = ['Statement', 'Account Code', 'Account Name', 'Category', 'Debit (KES)', 'Credit / Balance (KES)'];
  const rows: Array<Array<string | number>> = [];

  for (const acc of pack.trialBalance.accounts) {
    rows.push(['TRIAL_BALANCE', acc.code, acc.name, acc.category, acc.debitKes, acc.creditKes]);
  }
  rows.push([
    'TRIAL_BALANCE_TOTAL',
    'TOTAL',
    'Total Trial Balance',
    pack.trialBalance.isBalanced ? 'BALANCED' : 'UNBALANCED',
    pack.trialBalance.totalDebitsKes,
    pack.trialBalance.totalCreditsKes,
  ]);

  for (const a of pack.balanceSheet.assets) {
    rows.push(['BALANCE_SHEET', a.code, a.name, 'Asset', a.amountKes, 0]);
  }
  for (const l of pack.balanceSheet.liabilities) {
    rows.push(['BALANCE_SHEET', l.code, l.name, 'Liability', 0, l.amountKes]);
  }
  for (const e of pack.balanceSheet.equity) {
    rows.push(['BALANCE_SHEET', e.code, e.name, 'Equity', 0, e.amountKes]);
  }
  rows.push([
    'BALANCE_SHEET_TOTAL',
    'TOTAL',
    'Assets vs Liabilities + Equity',
    pack.balanceSheet.isBalanced ? 'BALANCED' : 'UNBALANCED',
    pack.balanceSheet.totalAssetsKes,
    pack.balanceSheet.totalLiabilitiesAndEquityKes,
  ]);

  return {
    filename: `cpa-trial-balance-sheet-${todayEatYmd()}.csv`,
    csv: buildCsv(headers, rows),
  };
}

export async function reconcileBankOrMpesaStatementCsv(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    statementSource: 'mpesa_till' | 'bank_account';
    rawCsvText: string;
  },
  meta: RequestMeta
) {
  const rawRows = input.rawCsvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const parsedLines: Array<{ externalRef: string; amountKes: number; description: string }> = [];
  for (const line of rawRows) {
    const cols = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cols.length < 2) continue;
    const refCandidate = (cols[0] ?? '').trim().toUpperCase();
    const rawAmt = (cols[1] ?? '').replace(/[^0-9.-]/g, '');
    const numAmt = Math.round(Math.abs(Number(rawAmt)));
    if (
      !refCandidate ||
      refCandidate === 'RECEIPT' ||
      refCandidate === 'REF' ||
      refCandidate === 'REFERENCE' ||
      refCandidate === 'RECEIPT_NO' ||
      !Number.isFinite(numAmt) ||
      numAmt <= 0
    ) {
      continue;
    }
    parsedLines.push({
      externalRef: refCandidate.slice(0, 64),
      amountKes: numAmt,
      description: cols.slice(2).join(' ').slice(0, 180),
    });
  }

  if (parsedLines.length === 0) {
    throw new AppError(
      400,
      'NO_VALID_STATEMENT_ROWS',
      'No valid statement rows found. Paste rows as: ReceiptCode, AmountKES, Description'
    );
  }

  // Load verified book transactions across all ledgers
  const [ledgerRes, ordersRes, b2bPayRes, opexRes, b2cRes] = await Promise.all([
    env.DB.prepare(`SELECT provider_receipt, amount_kes FROM payment_ledger WHERE tenant_id = ?`)
      .bind(principal.tenantId)
      .all<{ provider_receipt: string; amount_kes: number }>(),
    env.DB.prepare(
      `SELECT mpesa_receipt, paid_kes FROM orders WHERE tenant_id = ? AND mpesa_receipt IS NOT NULL AND mpesa_receipt != ''`
    )
      .bind(principal.tenantId)
      .all<{ mpesa_receipt: string; paid_kes: number }>(),
    env.DB.prepare(`SELECT payment_ref, amount_kes FROM b2b_invoice_payments WHERE tenant_id = ?`)
      .bind(principal.tenantId)
      .all<{ payment_ref: string; amount_kes: number }>(),
    env.DB.prepare(
      `SELECT payment_ref, paid_kes FROM operating_expenses WHERE tenant_id = ? AND payment_ref != ''`
    )
      .bind(principal.tenantId)
      .all<{ payment_ref: string; paid_kes: number }>(),
    env.DB.prepare(`SELECT payout_ref, mpesa_conversation_id, amount_kes FROM b2c_payouts WHERE tenant_id = ?`)
      .bind(principal.tenantId)
      .all<{ payout_ref: string; mpesa_conversation_id: string; amount_kes: number }>(),
  ]);

  const bookMap = new Map<string, { source: string; amountKes: number }>();
  for (const r of ordersRes.results) {
    bookMap.set(r.mpesa_receipt.trim().toUpperCase(), { source: 'Sales Order', amountKes: Number(r.paid_kes) });
  }
  for (const r of ledgerRes.results) {
    bookMap.set(r.provider_receipt.trim().toUpperCase(), { source: 'Sales Receipt', amountKes: Number(r.amount_kes) });
  }
  for (const r of b2bPayRes.results) {
    bookMap.set(r.payment_ref.trim().toUpperCase(), { source: 'Client Invoice Payment', amountKes: Number(r.amount_kes) });
  }
  for (const r of opexRes.results) {
    bookMap.set(r.payment_ref.trim().toUpperCase(), { source: 'Recorded Expense', amountKes: Number(r.paid_kes) });
  }
  for (const r of b2cRes.results) {
    bookMap.set(r.payout_ref.trim().toUpperCase(), { source: 'Owner Payout', amountKes: Number(r.amount_kes) });
    if (r.mpesa_conversation_id) {
      bookMap.set(r.mpesa_conversation_id.trim().toUpperCase(), {
        source: 'Owner Payout',
        amountKes: Number(r.amount_kes),
      });
    }
  }

  const reconId = `rec_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const reconRef = makeDocRef('REC');
  const nowIso = new Date().toISOString();

  let matchedLines = 0;
  let unmatchedLines = 0;
  let matchedAmountKes = 0;
  let unmatchedAmountKes = 0;

  const evaluatedLines = parsedLines.map((ln) => {
    const bookHit = bookMap.get(ln.externalRef);
    let matchStatus: 'matched' | 'amount_mismatch' | 'unmatched_in_books' = 'unmatched_in_books';
    let matchedSource = '';
    let bookAmountKes = 0;

    if (bookHit) {
      matchedSource = bookHit.source;
      bookAmountKes = bookHit.amountKes;
      if (bookHit.amountKes === ln.amountKes) {
        matchStatus = 'matched';
        matchedLines++;
        matchedAmountKes += ln.amountKes;
      } else {
        matchStatus = 'amount_mismatch';
        unmatchedLines++;
        unmatchedAmountKes += Math.abs(ln.amountKes - bookHit.amountKes);
      }
    } else {
      unmatchedLines++;
      unmatchedAmountKes += ln.amountKes;
    }

    return {
      id: `rl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      externalRef: ln.externalRef,
      statementAmountKes: ln.amountKes,
      matchStatus,
      matchedSource,
      bookAmountKes,
      description: ln.description,
    };
  });

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO statement_reconciliations (
        id, tenant_id, recon_ref, statement_source, total_lines, matched_lines,
        unmatched_lines, matched_amount_kes, unmatched_amount_kes, created_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      reconId,
      principal.tenantId,
      reconRef,
      input.statementSource,
      evaluatedLines.length,
      matchedLines,
      unmatchedLines,
      matchedAmountKes,
      unmatchedAmountKes,
      principal.staffId,
      nowIso
    ),
  ];

  for (const el of evaluatedLines) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO statement_reconciliation_lines (
          id, tenant_id, reconciliation_id, external_ref, statement_amount_kes,
          match_status, matched_source, book_amount_kes, description
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        el.id,
        principal.tenantId,
        reconId,
        el.externalRef,
        el.statementAmountKes,
        el.matchStatus,
        el.matchedSource,
        el.bookAmountKes,
        el.description
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'accounting.statement_reconciled',
      resourceType: 'statement_reconciliation',
      resourceId: reconId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        reconRef,
        statementSource: input.statementSource,
        totalLines: evaluatedLines.length,
        matchedLines,
        unmatchedLines,
      },
    })
  );

  await env.DB.batch(stmts);

  return {
    reconId,
    reconRef,
    statementSource: input.statementSource,
    totalLines: evaluatedLines.length,
    matchedLines,
    unmatchedLines,
    matchedAmountKes,
    unmatchedAmountKes,
    lines: evaluatedLines,
  };
}

// ============================================================================
// PILLAR 6: Owner-Approved 1-Tap M-Pesa B2C Payouts (Salaries & Supplier Bills)
// ============================================================================
export async function listB2cPayouts(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT * FROM b2c_payouts
     WHERE tenant_id = ?
     ORDER BY created_at DESC
     LIMIT 100`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();
  return res.results;
}

export async function executeOwnerB2cPayout(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    idempotencyKey: string;
    payoutType: 'payroll_run' | 'supplier_bill' | 'adhoc_vendor';
    sourceRecordId: string;
    recipientName: string;
    recipientPhone: string;
    amountKes: number;
    notes: string;
  },
  meta: RequestMeta
) {
  if (principal.role !== 'venue_owner' && principal.role !== 'super_admin') {
    throw new AppError(
      403,
      'OWNER_APPROVAL_REQUIRED',
      'Only the Business Owner can approve and disburse M-Pesa B2C payouts.'
    );
  }

  const existing = await env.DB.prepare(
    `SELECT * FROM b2c_payouts WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first<Record<string, unknown>>();

  if (existing) {
    return { idempotentReplay: true, payout: existing };
  }

  const normalizedPhone = normalizePhoneE164(input.recipientPhone.trim());
  const sourceId = input.sourceRecordId.trim();

  let linkedPayroll: { id: string; run_number: string; status: string } | null = null;
  let linkedGrn: { id: string; grn_number: string; total_cost_kes: number; paid_kes: number } | null = null;

  if (input.payoutType === 'payroll_run' && sourceId) {
    linkedPayroll = await env.DB.prepare(
      `SELECT id, run_number, status FROM payroll_runs WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(sourceId, principal.tenantId)
      .first<{ id: string; run_number: string; status: string }>();
    if (!linkedPayroll) {
      throw new AppError(404, 'PAYROLL_RUN_NOT_FOUND', 'Linked payroll run was not found.');
    }
    if (linkedPayroll.status === 'paid') {
      throw new AppError(409, 'PAYROLL_ALREADY_PAID', 'This payroll run is already marked paid.');
    }
  } else if (input.payoutType === 'supplier_bill' && sourceId) {
    linkedGrn = await env.DB.prepare(
      `SELECT id, grn_number, total_cost_kes, paid_kes FROM goods_received_notes WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(sourceId, principal.tenantId)
      .first<{ id: string; grn_number: string; total_cost_kes: number; paid_kes: number }>();
    if (!linkedGrn) {
      throw new AppError(404, 'SUPPLIER_GRN_NOT_FOUND', 'Linked supplier delivery bill was not found.');
    }
    const grnRemaining = Math.max(0, Number(linkedGrn.total_cost_kes) - Number(linkedGrn.paid_kes));
    if (grnRemaining === 0) {
      throw new AppError(409, 'SUPPLIER_BILL_ALREADY_PAID', 'This supplier delivery bill is already settled.');
    }
  }

  const id = `b2c_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const payoutRef = makeDocRef('B2C');
  const nowIso = new Date().toISOString();

  let mode: 'daraja_b2c_live' | 'ledger_recorded' = 'ledger_recorded';
  let status: 'queued_approval' | 'disbursed' | 'failed' = 'disbursed';
  let mpesaConversationId = payoutRef;

  const hasLiveDarajaB2c = Boolean(
    env.DARAJA_CONSUMER_KEY &&
      env.DARAJA_CONSUMER_SECRET &&
      env.DARAJA_B2C_SHORTCODE &&
      env.DARAJA_B2C_INITIATOR_NAME &&
      env.DARAJA_B2C_SECURITY_CREDENTIAL &&
      env.DARAJA_B2C_RESULT_URL
  );

  if (hasLiveDarajaB2c) {
    mode = 'daraja_b2c_live';
    const baseUrl =
      env.DARAJA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
    const basicAuth = btoa(`${env.DARAJA_CONSUMER_KEY}:${env.DARAJA_CONSUMER_SECRET}`);
    const tokenRes = await fetch(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${basicAuth}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!tokenRes.ok) {
      throw new AppError(502, 'DARAJA_B2C_AUTH_ERROR', 'Unable to authenticate M-Pesa B2C payout gateway.');
    }
    const tokenBody = (await tokenRes.json()) as { access_token?: string };
    const b2cRes = await fetch(`${baseUrl}/mpesa/b2c/v3/paymentrequest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenBody.access_token ?? ''}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        OriginatorConversationID: payoutRef,
        InitiatorName: env.DARAJA_B2C_INITIATOR_NAME,
        SecurityCredential: env.DARAJA_B2C_SECURITY_CREDENTIAL,
        CommandID: input.payoutType === 'payroll_run' ? 'SalaryPayment' : 'BusinessPayment',
        Amount: input.amountKes,
        PartyA: env.DARAJA_B2C_SHORTCODE,
        PartyB: normalizedPhone.replace(/^\+/, ''),
        Remarks: input.notes.trim() || `Payout ${payoutRef}`,
        QueueTimeOutURL: env.DARAJA_B2C_RESULT_URL,
        ResultURL: env.DARAJA_B2C_RESULT_URL,
        Occasion: payoutRef,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    const b2cJson = (await b2cRes.json().catch(() => ({}))) as {
      ConversationID?: string;
      ResponseCode?: string;
      errorMessage?: string;
    };
    if (!b2cRes.ok || (b2cJson.ResponseCode && b2cJson.ResponseCode !== '0')) {
      status = 'failed';
      throw new AppError(
        502,
        'DARAJA_B2C_DISBURSE_FAILED',
        b2cJson.errorMessage || 'M-Pesa B2C disbursement was rejected by provider.'
      );
    }
    mpesaConversationId = b2cJson.ConversationID || payoutRef;
  }

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO b2c_payouts (
        id, tenant_id, idempotency_key, payout_ref, payout_type, source_record_id,
        recipient_name, recipient_phone, amount_kes, status, mode, mpesa_conversation_id,
        approved_by_staff_id, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      input.idempotencyKey,
      payoutRef,
      input.payoutType,
      sourceId,
      input.recipientName.trim(),
      normalizedPhone,
      input.amountKes,
      status,
      mode,
      mpesaConversationId,
      principal.staffId,
      input.notes.trim(),
      nowIso,
      nowIso
    ),
  ];

  if (linkedPayroll) {
    stmts.push(
      env.DB.prepare(
        `UPDATE payroll_runs SET status = 'paid', payment_ref = ?, paid_at = ? WHERE id = ? AND tenant_id = ?`
      ).bind(payoutRef, nowIso, linkedPayroll.id, principal.tenantId)
    );
  }

  if (linkedGrn) {
    const nextGrnPaid = Math.min(Number(linkedGrn.total_cost_kes), Number(linkedGrn.paid_kes) + input.amountKes);
    const nextGrnStatus = nextGrnPaid >= Number(linkedGrn.total_cost_kes) ? 'paid' : 'partial';
    stmts.push(
      env.DB.prepare(
        `UPDATE goods_received_notes SET paid_kes = ?, payment_status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
      ).bind(nextGrnPaid, nextGrnStatus, nowIso, linkedGrn.id, principal.tenantId)
    );
  }

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'finance.b2c_payout_disbursed',
      aggregateId: id,
      payload: {
        payoutId: id,
        payoutRef,
        payoutType: input.payoutType,
        recipientName: input.recipientName.trim(),
        recipientPhone: normalizedPhone,
        amountKes: input.amountKes,
        mode,
        mpesaConversationId,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'finance.b2c_payout_disbursed',
      resourceType: 'b2c_payout',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        payoutRef,
        payoutType: input.payoutType,
        recipientName: input.recipientName.trim(),
        amountKes: input.amountKes,
        mode,
      },
    })
  );

  await env.DB.batch(stmts);

  const created = await env.DB.prepare(`SELECT * FROM b2c_payouts WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<Record<string, unknown>>();

  return {
    idempotentReplay: false,
    payout: created,
  };
}
