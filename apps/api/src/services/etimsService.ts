import { renderSVG } from 'uqr';
import {
  type AuthPrincipal,
  type EtimsTaxType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { sealTenantSecret, unsealTenantSecret } from '../lib/vault.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { buildCsv } from './shiftReportService.ts';

interface EtimsConfigRow {
  tenant_id: string;
  kra_pin: string;
  bhf_id: string;
  device_serial: string;
  cmc_key_sealed: string;
  environment: 'sandbox' | 'production';
  oscu_base_url: string;
  default_tax_type: EtimsTaxType;
  auto_fiscalize_paid_orders: number;
  next_invoice_seq: number;
  updated_by_staff_id: string | null;
  updated_at: string;
}

export interface EtimsInvoiceRow {
  id: string;
  tenant_id: string;
  order_id: string;
  order_ref: string;
  doc_type: 'sale' | 'credit_note';
  invc_no: number;
  org_invc_no: number;
  cu_invoice_number: string;
  seller_kra_pin: string;
  bhf_id: string;
  buyer_kra_pin: string;
  buyer_name: string;
  payment_type_code: string;
  tax_type_code: EtimsTaxType;
  tax_rate_pct: number;
  gross_amount_kes: number;
  taxable_amount_kes: number;
  vat_amount_kes: number;
  oscu_status: 'transmitted_oscu' | 'queued_oscu' | 'failed_oscu';
  rcpt_sign: string;
  intrl_data: string;
  sdc_id: string;
  mrc_no: string;
  qr_verification_url: string;
  oscu_error: string;
  raw_oscu_payload_json: string;
  issued_by_staff_id: string | null;
  transmitted_at: string | null;
  created_at: string;
}

export function assertSafeOscuBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(422, 'INVALID_OSCU_URL', 'OSCU Base URL must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new AppError(422, 'SSRF_BLOCKED', 'KRA eTIMS OSCU endpoint must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host === '[::1]' ||
    host === '0.0.0.0'
  ) {
    throw new AppError(422, 'SSRF_BLOCKED', 'Private, loopback, and link-local OSCU URLs are blocked.');
  }
  return trimmed;
}

export function computeInclusiveVatBreakdown(
  grossAmountKes: number,
  taxType: EtimsTaxType
): { taxRatePct: number; taxableAmountKes: number; vatAmountKes: number } {
  const gross = Math.max(0, Math.round(grossAmountKes));
  const taxRatePct = taxType === 'B' ? 16 : taxType === 'E' ? 8 : 0;
  if (taxRatePct === 0) {
    return { taxRatePct: 0, taxableAmountKes: gross, vatAmountKes: 0 };
  }
  const taxableAmountKes = Math.round((gross * 100) / (100 + taxRatePct));
  const vatAmountKes = Math.max(0, gross - taxableAmountKes);
  return { taxRatePct, taxableAmountKes, vatAmountKes };
}

function formatKraEatTimestamps(date = new Date()): { cfmDt: string; salesDt: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const eat = new Date(date.getTime() + 3 * 3600 * 1000);
  const yyyy = String(eat.getUTCFullYear());
  const mm = pad(eat.getUTCMonth() + 1);
  const dd = pad(eat.getUTCDate());
  const hh = pad(eat.getUTCHours());
  const mi = pad(eat.getUTCMinutes());
  const ss = pad(eat.getUTCSeconds());
  return {
    salesDt: `${yyyy}${mm}${dd}`,
    cfmDt: `${yyyy}${mm}${dd}${hh}${mi}${ss}`,
  };
}

function mapPaymentMethodToKraCode(method: string | null | undefined): string {
  if (method === 'cash') return '01';
  if (method === 'card_pdq') return '05';
  return '04'; // Mobile Money (M-Pesa)
}

function buildQrSvgDataUri(url: string): string {
  if (!url) return '';
  const svg = renderSVG(url, {
    ecc: 'M',
    border: 2,
    pixelSize: 6,
    blackColor: '#0B0D12',
    whiteColor: '#FFFFFF',
  });
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export async function getEtimsConfig(env: AppEnv, tenantId: TenantId) {
  const row = await env.DB.prepare(`SELECT * FROM tenant_etims_configs WHERE tenant_id = ? LIMIT 1`)
    .bind(tenantId)
    .first<EtimsConfigRow>();

  if (!row) {
    return {
      configured: false,
      kraPin: '',
      bhfId: '00',
      deviceSerial: '',
      hasCmcKey: false,
      environment: 'sandbox',
      oscuBaseUrl: '',
      defaultTaxType: 'B' as EtimsTaxType,
      autoFiscalizePaidOrders: true,
      nextInvoiceSeq: 1,
    };
  }

  return {
    configured: true,
    kraPin: row.kra_pin,
    bhfId: row.bhf_id,
    deviceSerial: row.device_serial,
    hasCmcKey: Boolean(row.cmc_key_sealed),
    environment: row.environment,
    oscuBaseUrl: row.oscu_base_url,
    defaultTaxType: row.default_tax_type,
    autoFiscalizePaidOrders: row.auto_fiscalize_paid_orders === 1,
    nextInvoiceSeq: row.next_invoice_seq,
    updatedAt: row.updated_at,
  };
}

export async function upsertEtimsConfig(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    kraPin: string;
    bhfId: string;
    deviceSerial: string;
    cmcKey?: string;
    environment: 'sandbox' | 'production';
    oscuBaseUrl: string;
    defaultTaxType: EtimsTaxType;
    autoFiscalizePaidOrders: boolean;
  },
  meta: RequestMeta
) {
  const safeOscuUrl = assertSafeOscuBaseUrl(input.oscuBaseUrl);
  const existing = await env.DB.prepare(`SELECT * FROM tenant_etims_configs WHERE tenant_id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<EtimsConfigRow>();

  let nextSealedCmc = existing?.cmc_key_sealed ?? '';
  if (input.cmcKey !== undefined) {
    nextSealedCmc = input.cmcKey.trim()
      ? await sealTenantSecret(env, input.cmcKey.trim(), `etims_cmc:${principal.tenantId}`)
      : '';
  }

  const nowIso = new Date().toISOString();
  if (existing) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE tenant_etims_configs
         SET kra_pin = ?, bhf_id = ?, device_serial = ?, cmc_key_sealed = ?,
             environment = ?, oscu_base_url = ?, default_tax_type = ?,
             auto_fiscalize_paid_orders = ?, updated_by_staff_id = ?, updated_at = ?
         WHERE tenant_id = ?`
      ).bind(
        input.kraPin,
        input.bhfId,
        input.deviceSerial,
        nextSealedCmc,
        input.environment,
        safeOscuUrl,
        input.defaultTaxType,
        input.autoFiscalizePaidOrders ? 1 : 0,
        principal.staffId,
        nowIso,
        principal.tenantId
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'etims.config_updated',
        resourceType: 'tenant_etims_config',
        resourceId: principal.tenantId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: {
          kraPin: input.kraPin,
          bhfId: input.bhfId,
          environment: input.environment,
          hasCmcKey: Boolean(nextSealedCmc),
          hasOscuUrl: Boolean(safeOscuUrl),
        },
      }),
    ]);
  } else {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tenant_etims_configs (
          tenant_id, kra_pin, bhf_id, device_serial, cmc_key_sealed, environment,
          oscu_base_url, default_tax_type, auto_fiscalize_paid_orders, next_invoice_seq,
          updated_by_staff_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).bind(
        principal.tenantId,
        input.kraPin,
        input.bhfId,
        input.deviceSerial,
        nextSealedCmc,
        input.environment,
        safeOscuUrl,
        input.defaultTaxType,
        input.autoFiscalizePaidOrders ? 1 : 0,
        principal.staffId,
        nowIso
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'etims.config_created',
        resourceType: 'tenant_etims_config',
        resourceId: principal.tenantId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: {
          kraPin: input.kraPin,
          bhfId: input.bhfId,
          environment: input.environment,
          hasCmcKey: Boolean(nextSealedCmc),
        },
      }),
    ]);
  }

  return getEtimsConfig(env, principal.tenantId);
}

async function transmitInvoiceToKraOscu(
  env: AppEnv,
  cfg: EtimsConfigRow,
  invoice: EtimsInvoiceRow,
  orderItems: Array<{
    menu_item_id: string;
    item_name: string;
    unit_price_kes: number;
    quantity: number;
    line_total_kes: number;
  }>,
  fetchImpl: typeof fetch
): Promise<EtimsInvoiceRow> {
  const { cfmDt, salesDt } = formatKraEatTimestamps(new Date(invoice.created_at));
  const taxType = invoice.tax_type_code;
  const taxRate = invoice.tax_rate_pct;

  const itemList = orderItems.map((it, idx) => {
    const lineVat = computeInclusiveVatBreakdown(it.line_total_kes, taxType);
    return {
      itemSeq: idx + 1,
      itemCd: `KE2NTXU${String(idx + 1).padStart(7, '0')}`,
      itemClsCd: '90101501', // Hospitality / Restaurant & Beverage services UNSPSC
      itemNm: it.item_name.slice(0, 90),
      pkgUnitCd: 'NT',
      pkg: it.quantity,
      qtyUnitCd: 'U',
      qty: it.quantity,
      prc: it.unit_price_kes,
      splyAmt: it.line_total_kes,
      dcRt: 0,
      dcAmt: 0,
      taxTyCd: taxType,
      taxblAmt: lineVat.taxableAmountKes,
      taxAmt: lineVat.vatAmountKes,
      totAmt: it.line_total_kes,
    };
  });

  // Official KRA eTIMS OSCU saveTrnsSalesOsdc payload structure (cmcKey injected only over wire, never stored in raw_oscu_payload_json!)
  const sanitizedOscuPayload = {
    tin: cfg.kra_pin,
    bhfId: cfg.bhf_id,
    invcNo: invoice.invc_no,
    orgInvcNo: invoice.org_invc_no,
    custTin: invoice.buyer_kra_pin || null,
    custNm: invoice.buyer_name || 'Walk-In Guest',
    salesTyCd: 'N',
    rcptTyCd: invoice.doc_type === 'credit_note' ? 'R' : 'S',
    pmtTyCd: invoice.payment_type_code,
    salesSttsCd: '02',
    cfmDt,
    salesDt,
    totItemCnt: itemList.length,
    taxblAmtA: taxType === 'A' ? invoice.taxable_amount_kes : 0,
    taxblAmtB: taxType === 'B' ? invoice.taxable_amount_kes : 0,
    taxblAmtC: taxType === 'C' ? invoice.taxable_amount_kes : 0,
    taxblAmtD: taxType === 'D' ? invoice.taxable_amount_kes : 0,
    taxblAmtE: taxType === 'E' ? invoice.taxable_amount_kes : 0,
    taxRtA: 0,
    taxRtB: 16,
    taxRtC: 0,
    taxRtD: 0,
    taxRtE: 8,
    taxAmtA: 0,
    taxAmtB: taxType === 'B' ? invoice.vat_amount_kes : 0,
    taxAmtC: 0,
    taxAmtD: 0,
    taxAmtE: taxType === 'E' ? invoice.vat_amount_kes : 0,
    totTaxblAmt: invoice.taxable_amount_kes,
    totTaxAmt: invoice.vat_amount_kes,
    totAmt: invoice.gross_amount_kes,
    prchrAcptcYn: 'N',
    regrId: '7STAROS',
    regrNm: '7Star Hospitality OS',
    modrId: '7STAROS',
    modrNm: '7Star Hospitality OS',
    taxRateApplied: taxRate,
    itemList,
  };

  const payloadJson = JSON.stringify(sanitizedOscuPayload).slice(0, 7500);
  const nowIso = new Date().toISOString();

  // If live OSCU endpoint + CMC key are configured, transmit synchronously with bounded 8s timeout
  if (cfg.oscu_base_url && cfg.cmc_key_sealed) {
    try {
      const cmcKey = await unsealTenantSecret(env, cfg.cmc_key_sealed, `etims_cmc:${cfg.tenant_id}`);
      const res = await fetchImpl(`${cfg.oscu_base_url}/saveTrnsSalesOsdc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          tin: cfg.kra_pin,
          bhfId: cfg.bhf_id,
          cmcKey,
        },
        body: JSON.stringify({ ...sanitizedOscuPayload, cmcKey }),
        signal: AbortSignal.timeout(8000),
      });

      const body = (await res.json().catch(() => ({}))) as {
        resultCd?: string;
        resultMsg?: string;
        data?: {
          rcptNo?: number;
          intrlData?: string;
          rcptSign?: string;
          sdcDateTime?: string;
          sdcId?: string;
          mrcNo?: string;
        };
      };

      if (res.ok && (body.resultCd === '000' || body.data?.rcptSign)) {
        const rcptSign = String(body.data?.rcptSign ?? '').trim();
        const intrlData = String(body.data?.intrlData ?? '').trim();
        const sdcId = String(body.data?.sdcId || cfg.device_serial || `KRACU${cfg.bhf_id}`).trim();
        const mrcNo = String(body.data?.mrcNo || cfg.device_serial || '').trim();
        const cuInvoiceNo = `${sdcId}/${invoice.invc_no}`;
        const portalHost =
          cfg.environment === 'production' ? 'https://etims.kra.go.ke' : 'https://etims-sbx.kra.go.ke';
        const qrUrl = `${portalHost}/common/link/etims/receipt/indexEtimsReceiptData?Data=${encodeURIComponent(
          `${cfg.kra_pin}${cfg.bhf_id}${rcptSign}`
        )}`;

        await env.DB.prepare(
          `UPDATE etims_fiscal_invoices
           SET cu_invoice_number = ?, oscu_status = 'transmitted_oscu', rcpt_sign = ?, intrl_data = ?,
               sdc_id = ?, mrc_no = ?, qr_verification_url = ?, oscu_error = '',
               raw_oscu_payload_json = ?, transmitted_at = ?
           WHERE id = ? AND tenant_id = ?`
        )
          .bind(
            cuInvoiceNo,
            rcptSign,
            intrlData,
            sdcId,
            mrcNo,
            qrUrl,
            payloadJson,
            nowIso,
            invoice.id,
            cfg.tenant_id
          )
          .run();

        const updated = await env.DB.prepare(`SELECT * FROM etims_fiscal_invoices WHERE id = ? LIMIT 1`)
          .bind(invoice.id)
          .first<EtimsInvoiceRow>();
        return updated!;
      }

      const errMsg = `OSCU ${res.status}: ${body.resultCd ?? 'ERR'} ${body.resultMsg ?? 'Gateway rejected payload'}`.slice(0, 260);
      await env.DB.prepare(
        `UPDATE etims_fiscal_invoices
         SET oscu_status = 'queued_oscu', oscu_error = ?, raw_oscu_payload_json = ?
         WHERE id = ? AND tenant_id = ?`
      )
        .bind(errMsg, payloadJson, invoice.id, cfg.tenant_id)
        .run();
    } catch (err) {
      const errMsg = `OSCU unreachable (queued for automatic retry): ${err instanceof Error ? err.message : 'timeout'}`.slice(0, 260);
      await env.DB.prepare(
        `UPDATE etims_fiscal_invoices
         SET oscu_status = 'queued_oscu', oscu_error = ?, raw_oscu_payload_json = ?
         WHERE id = ? AND tenant_id = ?`
      )
        .bind(errMsg, payloadJson, invoice.id, cfg.tenant_id)
        .run();
    }
  } else {
    // Queued offline fiscal invoice (ready for instant OSCU flush once CMC key + endpoint are bound)
    const localSig = (await sha256Hex(`${cfg.kra_pin}|${cfg.bhf_id}|${invoice.invc_no}|${invoice.gross_amount_kes}|${cfmDt}`))
      .slice(0, 16)
      .toUpperCase();
    const sdcId = cfg.device_serial || `OSCU-${cfg.bhf_id}`;
    const cuInvoiceNo = `${sdcId}/${invoice.invc_no}`;
    const portalHost =
      cfg.environment === 'production' ? 'https://etims.kra.go.ke' : 'https://etims-sbx.kra.go.ke';
    const qrUrl = `${portalHost}/common/link/etims/receipt/indexEtimsReceiptData?Data=${encodeURIComponent(
      `${cfg.kra_pin}${cfg.bhf_id}${localSig}`
    )}`;

    await env.DB.prepare(
      `UPDATE etims_fiscal_invoices
       SET cu_invoice_number = ?, oscu_status = 'queued_oscu', rcpt_sign = ?, sdc_id = ?,
           qr_verification_url = ?, raw_oscu_payload_json = ?
       WHERE id = ? AND tenant_id = ?`
    )
      .bind(cuInvoiceNo, localSig, sdcId, qrUrl, payloadJson, invoice.id, cfg.tenant_id)
      .run();
  }

  const finalRow = await env.DB.prepare(`SELECT * FROM etims_fiscal_invoices WHERE id = ? LIMIT 1`)
    .bind(invoice.id)
    .first<EtimsInvoiceRow>();
  return finalRow!;
}

export async function issueEtimsFiscalInvoice(
  env: AppEnv,
  principal: AuthPrincipal,
  orderId: string,
  input: { buyerKraPin?: string; buyerName?: string },
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const fetchFn = options?.fetchImpl ?? fetch;
  const cfg = await env.DB.prepare(`SELECT * FROM tenant_etims_configs WHERE tenant_id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<EtimsConfigRow>();

  if (!cfg) {
    throw new AppError(
      422,
      'ETIMS_NOT_CONFIGURED',
      'Configure your venue KRA PIN in the KRA eTIMS Settings panel before issuing fiscal tax invoices.'
    );
  }

  const order = await env.DB.prepare(
    `SELECT id, order_ref, guest_name, total_kes, paid_kes, status FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(orderId, principal.tenantId)
    .first<{
      id: string;
      order_ref: string;
      guest_name: string;
      total_kes: number;
      paid_kes: number;
      status: string;
    }>();

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found in this venue.');
  }

  // Strict Pay-First Tax Gate: NEVER issue a KRA fiscal tax invoice on an unpaid or void order!
  if (order.status === 'pending_payment' || order.status === 'void' || order.paid_kes < order.total_kes) {
    throw new AppError(
      409,
      'ORDER_NOT_PAID',
      `Cannot issue a KRA eTIMS tax invoice for unpaid order '${order.order_ref}' (status: ${order.status}).`
    );
  }

  const orderItemsRes = await env.DB.prepare(
    `SELECT menu_item_id, item_name, unit_price_kes, quantity, line_total_kes
     FROM order_items WHERE order_id = ? AND tenant_id = ?`
  )
    .bind(order.id, principal.tenantId)
    .all<{
      menu_item_id: string;
      item_name: string;
      unit_price_kes: number;
      quantity: number;
      line_total_kes: number;
    }>();

  // Check existing sale invoice for this order (idempotent & retry-safe without creating gaps in invc_no!)
  const existing = await env.DB.prepare(
    `SELECT * FROM etims_fiscal_invoices WHERE tenant_id = ? AND order_id = ? AND doc_type = 'sale' LIMIT 1`
  )
    .bind(principal.tenantId, order.id)
    .first<EtimsInvoiceRow>();

  if (existing) {
    if (existing.oscu_status === 'transmitted_oscu') {
      return {
        idempotentReplay: true,
        invoice: existing,
        qrDataUri: buildQrSvgDataUri(existing.qr_verification_url),
      };
    }
    // Allow updating buyer KRA PIN while still queued_oscu before transmission!
    const nextPin = (input.buyerKraPin ?? '').trim().toUpperCase() || existing.buyer_kra_pin;
    const nextName = (input.buyerName ?? '').trim() || existing.buyer_name;
    if (nextPin !== existing.buyer_kra_pin || nextName !== existing.buyer_name) {
      await env.DB.prepare(
        `UPDATE etims_fiscal_invoices SET buyer_kra_pin = ?, buyer_name = ? WHERE id = ? AND tenant_id = ?`
      )
        .bind(nextPin, nextName, existing.id, principal.tenantId)
        .run();
      existing.buyer_kra_pin = nextPin;
      existing.buyer_name = nextName;
    }
    const retried = await transmitInvoiceToKraOscu(env, cfg, existing, orderItemsRes.results, fetchFn);
    return {
      idempotentReplay: true,
      invoice: retried,
      qrDataUri: buildQrSvgDataUri(retried.qr_verification_url),
    };
  }

  const ledgerRow = await env.DB.prepare(
    `SELECT entry_type FROM payment_ledger WHERE tenant_id = ? AND order_id = ? AND direction = 'credit' ORDER BY created_at DESC LIMIT 1`
  )
    .bind(principal.tenantId, order.id)
    .first<{ entry_type: string }>();

  const pmtCode = mapPaymentMethodToKraCode(ledgerRow?.entry_type);
  const vat = computeInclusiveVatBreakdown(order.total_kes, cfg.default_tax_type);
  const invcNo = Number(cfg.next_invoice_seq);
  const invId = `etm_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();
  const buyerPin = (input.buyerKraPin ?? '').trim().toUpperCase();
  const buyerName = (input.buyerName ?? '').trim() || order.guest_name || 'Walk-In Guest';
  const initialCuNo = `${cfg.device_serial || `OSCU-${cfg.bhf_id}`}/${invcNo}`;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE tenant_etims_configs SET next_invoice_seq = next_invoice_seq + 1, updated_at = ? WHERE tenant_id = ?`
    ).bind(nowIso, principal.tenantId),
    env.DB.prepare(
      `INSERT INTO etims_fiscal_invoices (
        id, tenant_id, order_id, order_ref, doc_type, invc_no, org_invc_no, cu_invoice_number,
        seller_kra_pin, bhf_id, buyer_kra_pin, buyer_name, payment_type_code,
        tax_type_code, tax_rate_pct, gross_amount_kes, taxable_amount_kes, vat_amount_kes,
        oscu_status, issued_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, 'sale', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued_oscu', ?, ?)`
    ).bind(
      invId,
      principal.tenantId,
      order.id,
      order.order_ref,
      invcNo,
      initialCuNo,
      cfg.kra_pin,
      cfg.bhf_id,
      buyerPin,
      buyerName,
      pmtCode,
      cfg.default_tax_type,
      vat.taxRatePct,
      order.total_kes,
      vat.taxableAmountKes,
      vat.vatAmountKes,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'etims.invoice_issued',
      resourceType: 'etims_fiscal_invoice',
      resourceId: invId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        orderId: order.id,
        orderRef: order.order_ref,
        invcNo,
        buyerKraPin: buyerPin,
        grossAmountKes: order.total_kes,
        vatAmountKes: vat.vatAmountKes,
      },
    }),
  ]);

  const inserted = await env.DB.prepare(`SELECT * FROM etims_fiscal_invoices WHERE id = ? LIMIT 1`)
    .bind(invId)
    .first<EtimsInvoiceRow>();

  const transmitted = await transmitInvoiceToKraOscu(env, cfg, inserted!, orderItemsRes.results, fetchFn);

  await env.DB.batch([
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'etims.invoice_fiscalized',
      aggregateId: transmitted.id,
      payload: {
        invoiceId: transmitted.id,
        orderId: order.id,
        orderRef: order.order_ref,
        invcNo: transmitted.invc_no,
        cuInvoiceNumber: transmitted.cu_invoice_number,
        sellerKraPin: transmitted.seller_kra_pin,
        buyerKraPin: transmitted.buyer_kra_pin,
        grossAmountKes: transmitted.gross_amount_kes,
        taxableAmountKes: transmitted.taxable_amount_kes,
        vatAmountKes: transmitted.vat_amount_kes,
        oscuStatus: transmitted.oscu_status,
        qrVerificationUrl: transmitted.qr_verification_url,
      },
    }),
  ]);

  return {
    idempotentReplay: false,
    invoice: transmitted,
    qrDataUri: buildQrSvgDataUri(transmitted.qr_verification_url),
  };
}

export async function issueEtimsCreditNote(
  env: AppEnv,
  principal: AuthPrincipal,
  orderId: string,
  reason: string,
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const fetchFn = options?.fetchImpl ?? fetch;
  const cfg = await env.DB.prepare(`SELECT * FROM tenant_etims_configs WHERE tenant_id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<EtimsConfigRow>();

  if (!cfg) {
    throw new AppError(422, 'ETIMS_NOT_CONFIGURED', 'KRA eTIMS is not configured for this venue.');
  }

  const order = await env.DB.prepare(
    `SELECT id, order_ref, status FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(orderId, principal.tenantId)
    .first<{ id: string; order_ref: string; status: string }>();
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found in this venue.');
  }
  if (order.status !== 'refund_flagged') {
    throw new AppError(
      409,
      'REFUND_FLAG_REQUIRED',
      'Order must be flagged for manager refund review before issuing a KRA eTIMS Credit Note.'
    );
  }

  const origSale = await env.DB.prepare(
    `SELECT * FROM etims_fiscal_invoices WHERE tenant_id = ? AND order_id = ? AND doc_type = 'sale' LIMIT 1`
  )
    .bind(principal.tenantId, order.id)
    .first<EtimsInvoiceRow>();
  if (!origSale) {
    throw new AppError(
      409,
      'ORIGINAL_ETIMS_SALE_MISSING',
      'Cannot issue a KRA Credit Note because no original eTIMS sale invoice exists for this order.'
    );
  }

  const existingCn = await env.DB.prepare(
    `SELECT * FROM etims_fiscal_invoices WHERE tenant_id = ? AND order_id = ? AND doc_type = 'credit_note' LIMIT 1`
  )
    .bind(principal.tenantId, order.id)
    .first<EtimsInvoiceRow>();

  if (existingCn) {
    return {
      idempotentReplay: true,
      creditNote: existingCn,
      qrDataUri: buildQrSvgDataUri(existingCn.qr_verification_url),
    };
  }

  const orderItemsRes = await env.DB.prepare(
    `SELECT menu_item_id, item_name, unit_price_kes, quantity, line_total_kes
     FROM order_items WHERE order_id = ? AND tenant_id = ?`
  )
    .bind(order.id, principal.tenantId)
    .all<{
      menu_item_id: string;
      item_name: string;
      unit_price_kes: number;
      quantity: number;
      line_total_kes: number;
    }>();

  const invcNo = Number(cfg.next_invoice_seq);
  const cnId = `etm_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();
  const initialCuNo = `${cfg.device_serial || `OSCU-${cfg.bhf_id}`}/${invcNo}`;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE tenant_etims_configs SET next_invoice_seq = next_invoice_seq + 1, updated_at = ? WHERE tenant_id = ?`
    ).bind(nowIso, principal.tenantId),
    env.DB.prepare(
      `INSERT INTO etims_fiscal_invoices (
        id, tenant_id, order_id, order_ref, doc_type, invc_no, org_invc_no, cu_invoice_number,
        seller_kra_pin, bhf_id, buyer_kra_pin, buyer_name, payment_type_code,
        tax_type_code, tax_rate_pct, gross_amount_kes, taxable_amount_kes, vat_amount_kes,
        oscu_status, issued_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, 'credit_note', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued_oscu', ?, ?)`
    ).bind(
      cnId,
      principal.tenantId,
      order.id,
      order.order_ref,
      invcNo,
      origSale.invc_no,
      initialCuNo,
      origSale.seller_kra_pin,
      origSale.bhf_id,
      origSale.buyer_kra_pin,
      origSale.buyer_name,
      origSale.payment_type_code,
      origSale.tax_type_code,
      origSale.tax_rate_pct,
      origSale.gross_amount_kes,
      origSale.taxable_amount_kes,
      origSale.vat_amount_kes,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'etims.credit_note_issued',
      resourceType: 'etims_fiscal_invoice',
      resourceId: cnId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        orderId: order.id,
        orderRef: order.order_ref,
        invcNo,
        orgInvcNo: origSale.invc_no,
        reason,
      },
    }),
  ]);

  const inserted = await env.DB.prepare(`SELECT * FROM etims_fiscal_invoices WHERE id = ? LIMIT 1`)
    .bind(cnId)
    .first<EtimsInvoiceRow>();

  const transmitted = await transmitInvoiceToKraOscu(env, cfg, inserted!, orderItemsRes.results, fetchFn);

  return {
    idempotentReplay: false,
    creditNote: transmitted,
    qrDataUri: buildQrSvgDataUri(transmitted.qr_verification_url),
  };
}

export async function retryQueuedEtimsInvoices(
  env: AppEnv,
  principal: AuthPrincipal,
  options?: { fetchImpl?: typeof fetch; limit?: number }
) {
  const fetchFn = options?.fetchImpl ?? fetch;
  const safeLimit = Math.min(Math.max(options?.limit ?? 20, 1), 50);

  const cfg = await env.DB.prepare(`SELECT * FROM tenant_etims_configs WHERE tenant_id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<EtimsConfigRow>();

  if (!cfg || !cfg.oscu_base_url || !cfg.cmc_key_sealed) {
    throw new AppError(
      422,
      'OSCU_CREDENTIALS_MISSING',
      'Bind both OSCU Base URL and OSCU Communication Key (cmcKey) before flushing queued eTIMS invoices to KRA.'
    );
  }

  const queued = await env.DB.prepare(
    `SELECT * FROM etims_fiscal_invoices
     WHERE tenant_id = ? AND oscu_status != 'transmitted_oscu'
     ORDER BY invc_no ASC
     LIMIT ?`
  )
    .bind(principal.tenantId, safeLimit)
    .all<EtimsInvoiceRow>();

  let transmittedCount = 0;
  let stillQueuedCount = 0;

  for (const inv of queued.results) {
    const itemsRes = await env.DB.prepare(
      `SELECT menu_item_id, item_name, unit_price_kes, quantity, line_total_kes
       FROM order_items WHERE order_id = ? AND tenant_id = ?`
    )
      .bind(inv.order_id, principal.tenantId)
      .all<{
        menu_item_id: string;
        item_name: string;
        unit_price_kes: number;
        quantity: number;
        line_total_kes: number;
      }>();
    const updated = await transmitInvoiceToKraOscu(env, cfg, inv, itemsRes.results, fetchFn);
    if (updated.oscu_status === 'transmitted_oscu') transmittedCount++;
    else stillQueuedCount++;
  }

  return {
    attempted: queued.results.length,
    transmittedCount,
    stillQueuedCount,
  };
}

export async function listEtimsInvoices(env: AppEnv, tenantId: TenantId, limit = 40) {
  const safeLimit = Math.min(Math.max(limit, 1), 150);
  const [rows, summary] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM etims_fiscal_invoices
       WHERE tenant_id = ?
       ORDER BY invc_no DESC
       LIMIT ?`
    )
      .bind(tenantId, safeLimit)
      .all<EtimsInvoiceRow>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total_docs,
         SUM(CASE WHEN oscu_status = 'transmitted_oscu' THEN 1 ELSE 0 END) AS transmitted_count,
         SUM(CASE WHEN oscu_status != 'transmitted_oscu' THEN 1 ELSE 0 END) AS queued_count,
         COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN vat_amount_kes ELSE -vat_amount_kes END), 0) AS net_output_vat_kes,
         COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN gross_amount_kes ELSE -gross_amount_kes END), 0) AS net_fiscal_sales_kes
       FROM etims_fiscal_invoices
       WHERE tenant_id = ?`
    )
      .bind(tenantId)
      .first<{
        total_docs: number;
        transmitted_count: number | null;
        queued_count: number | null;
        net_output_vat_kes: number;
        net_fiscal_sales_kes: number;
      }>(),
  ]);

  const inputVatAgg = await env.DB.prepare(
    `SELECT COALESCE(SUM(input_vat_kes), 0) AS claimable_input_vat_kes
     FROM goods_received_notes WHERE tenant_id = ?`
  )
    .bind(tenantId)
    .first<{ claimable_input_vat_kes: number }>();

  const outputVatKes = Number(summary?.net_output_vat_kes ?? 0);
  const inputVatKes = Number(inputVatAgg?.claimable_input_vat_kes ?? 0);

  return {
    summary: {
      totalDocs: Number(summary?.total_docs ?? 0),
      transmittedCount: Number(summary?.transmitted_count ?? 0),
      queuedCount: Number(summary?.queued_count ?? 0),
      netFiscalSalesKes: Number(summary?.net_fiscal_sales_kes ?? 0),
      outputVatKes,
      claimableInputVatKes: inputVatKes,
      netVatPayableKes: Math.max(0, outputVatKes - inputVatKes),
    },
    invoices: rows.results,
  };
}

export async function exportKraVatReturnCsv(env: AppEnv, tenantId: TenantId, limit = 1000) {
  const safeLimit = Math.min(Math.max(limit, 1), 5000);
  const [salesRes, grnsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT created_at, doc_type, invc_no, cu_invoice_number, order_ref, seller_kra_pin,
              buyer_kra_pin, buyer_name, tax_type_code, tax_rate_pct,
              gross_amount_kes, taxable_amount_kes, vat_amount_kes, oscu_status, rcpt_sign
       FROM etims_fiscal_invoices
       WHERE tenant_id = ?
       ORDER BY invc_no ASC
       LIMIT ?`
    )
      .bind(tenantId, safeLimit)
      .all<EtimsInvoiceRow>(),
    env.DB.prepare(
      `SELECT g.created_at, g.grn_number, s.name AS supplier_name, s.kra_pin AS supplier_kra_pin,
              g.supplier_invoice_ref, g.supplier_etims_cu_no, g.total_cost_kes, g.input_vat_kes
       FROM goods_received_notes g
       JOIN suppliers s ON s.id = g.supplier_id
       WHERE g.tenant_id = ?
       ORDER BY g.created_at ASC
       LIMIT ?`
    )
      .bind(tenantId, safeLimit)
      .all<{
        created_at: string;
        grn_number: string;
        supplier_name: string;
        supplier_kra_pin: string;
        supplier_invoice_ref: string;
        supplier_etims_cu_no: string;
        total_cost_kes: number;
        input_vat_kes: number;
      }>(),
  ]);

  const headers = [
    'ledger_section',
    'timestamp_utc',
    'doc_number',
    'cu_invoice_no',
    'reference',
    'counterparty_name',
    'counterparty_kra_pin',
    'tax_code',
    'tax_rate_pct',
    'gross_kes',
    'taxable_kes',
    'vat_kes',
    'oscu_status',
    'rcpt_signature',
  ];

  const csvRows: unknown[][] = [];

  for (const s of salesRes.results) {
    const sign = s.doc_type === 'credit_note' ? -1 : 1;
    csvRows.push([
      s.doc_type === 'credit_note' ? 'OUTPUT_CREDIT_NOTE' : 'OUTPUT_SALE',
      s.created_at,
      `INV-${s.invc_no}`,
      s.cu_invoice_number,
      s.order_ref,
      s.buyer_name,
      s.buyer_kra_pin,
      s.tax_type_code,
      s.tax_rate_pct,
      sign * s.gross_amount_kes,
      sign * s.taxable_amount_kes,
      sign * s.vat_amount_kes,
      s.oscu_status,
      s.rcpt_sign,
    ]);
  }

  for (const g of grnsRes.results) {
    const taxable = g.input_vat_kes > 0 ? g.total_cost_kes - g.input_vat_kes : g.total_cost_kes;
    csvRows.push([
      g.input_vat_kes > 0 ? 'INPUT_PURCHASE_CLAIMABLE' : 'INPUT_PURCHASE_NON_ETIMS',
      g.created_at,
      g.grn_number,
      g.supplier_etims_cu_no,
      g.supplier_invoice_ref,
      g.supplier_name,
      g.supplier_kra_pin,
      g.input_vat_kes > 0 ? 'B' : 'NON_CLAIMABLE',
      g.input_vat_kes > 0 ? 16 : 0,
      g.total_cost_kes,
      taxable,
      g.input_vat_kes,
      g.input_vat_kes > 0 ? 'verified_supplier_cu' : 'missing_supplier_cu_or_pin',
      '',
    ]);
  }

  return {
    filename: `kra-etims-vat-return-${new Date().toISOString().slice(0, 10)}.csv`,
    csv: buildCsv(headers, csvRows),
  };
}

/**
 * Non-blocking helper invoked after Pay-First settlement when a tenant has enabled
 * auto_fiscalize_paid_orders = 1 on tenant_etims_configs. Never throws into checkout!
 */
export async function tryAutoFiscalizeSettledOrder(
  env: AppEnv,
  tenantId: TenantId,
  orderId: string,
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
): Promise<void> {
  try {
    const cfg = await env.DB.prepare(
      `SELECT auto_fiscalize_paid_orders FROM tenant_etims_configs WHERE tenant_id = ? LIMIT 1`
    )
      .bind(tenantId)
      .first<{ auto_fiscalize_paid_orders: number }>();
    if (!cfg || cfg.auto_fiscalize_paid_orders !== 1) return;

    const systemPrincipal: AuthPrincipal = {
      staffId: '' as AuthPrincipal['staffId'],
      tenantId,
      tenantSlug: '',
      username: 'etims_auto',
      fullName: 'KRA eTIMS Auto-Fiscalizer',
      role: 'super_admin',
      stationScope: null,
      sessionId: 'sys_etims',
    };
    // Ensure issued_by_staff_id is null on system auto-fiscalize by passing null-safe check
    await issueEtimsFiscalInvoiceWithOptionalActor(env, tenantId, null, 'etims_auto', orderId, {}, meta, options);
    void systemPrincipal;
  } catch {
    // Fail-safe: never disrupt hospitality checkout if OSCU or auto-fiscalize encounters an error
  }
}

export async function issueEtimsFiscalInvoiceWithOptionalActor(
  env: AppEnv,
  tenantId: TenantId,
  actorStaffId: AuthPrincipal['staffId'] | null,
  actorRole: string,
  orderId: string,
  input: { buyerKraPin?: string; buyerName?: string },
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const fetchFn = options?.fetchImpl ?? fetch;
  const cfg = await env.DB.prepare(`SELECT * FROM tenant_etims_configs WHERE tenant_id = ? LIMIT 1`)
    .bind(tenantId)
    .first<EtimsConfigRow>();
  if (!cfg) return null;

  const existing = await env.DB.prepare(
    `SELECT id FROM etims_fiscal_invoices WHERE tenant_id = ? AND order_id = ? AND doc_type = 'sale' LIMIT 1`
  )
    .bind(tenantId, orderId)
    .first<{ id: string }>();
  if (existing) return null;

  const order = await env.DB.prepare(
    `SELECT id, order_ref, guest_name, total_kes, paid_kes, status FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(orderId, tenantId)
    .first<{
      id: string;
      order_ref: string;
      guest_name: string;
      total_kes: number;
      paid_kes: number;
      status: string;
    }>();
  if (!order || order.status === 'pending_payment' || order.status === 'void' || order.paid_kes < order.total_kes) {
    return null;
  }

  const orderItemsRes = await env.DB.prepare(
    `SELECT menu_item_id, item_name, unit_price_kes, quantity, line_total_kes
     FROM order_items WHERE order_id = ? AND tenant_id = ?`
  )
    .bind(order.id, tenantId)
    .all<{
      menu_item_id: string;
      item_name: string;
      unit_price_kes: number;
      quantity: number;
      line_total_kes: number;
    }>();

  const ledgerRow = await env.DB.prepare(
    `SELECT entry_type FROM payment_ledger WHERE tenant_id = ? AND order_id = ? AND direction = 'credit' ORDER BY created_at DESC LIMIT 1`
  )
    .bind(tenantId, order.id)
    .first<{ entry_type: string }>();

  const pmtCode = mapPaymentMethodToKraCode(ledgerRow?.entry_type);
  const vat = computeInclusiveVatBreakdown(order.total_kes, cfg.default_tax_type);
  const invcNo = Number(cfg.next_invoice_seq);
  const invId = `etm_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();
  const buyerPin = (input.buyerKraPin ?? '').trim().toUpperCase();
  const buyerName = (input.buyerName ?? '').trim() || order.guest_name || 'Walk-In Guest';
  const initialCuNo = `${cfg.device_serial || `OSCU-${cfg.bhf_id}`}/${invcNo}`;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE tenant_etims_configs SET next_invoice_seq = next_invoice_seq + 1, updated_at = ? WHERE tenant_id = ?`
    ).bind(nowIso, tenantId),
    env.DB.prepare(
      `INSERT INTO etims_fiscal_invoices (
        id, tenant_id, order_id, order_ref, doc_type, invc_no, org_invc_no, cu_invoice_number,
        seller_kra_pin, bhf_id, buyer_kra_pin, buyer_name, payment_type_code,
        tax_type_code, tax_rate_pct, gross_amount_kes, taxable_amount_kes, vat_amount_kes,
        oscu_status, issued_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, 'sale', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued_oscu', ?, ?)`
    ).bind(
      invId,
      tenantId,
      order.id,
      order.order_ref,
      invcNo,
      initialCuNo,
      cfg.kra_pin,
      cfg.bhf_id,
      buyerPin,
      buyerName,
      pmtCode,
      cfg.default_tax_type,
      vat.taxRatePct,
      order.total_kes,
      vat.taxableAmountKes,
      vat.vatAmountKes,
      actorStaffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId,
      actorRole,
      action: 'etims.invoice_auto_issued',
      resourceType: 'etims_fiscal_invoice',
      resourceId: invId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        orderId: order.id,
        orderRef: order.order_ref,
        invcNo,
        grossAmountKes: order.total_kes,
        vatAmountKes: vat.vatAmountKes,
      },
    }),
  ]);

  const inserted = await env.DB.prepare(`SELECT * FROM etims_fiscal_invoices WHERE id = ? LIMIT 1`)
    .bind(invId)
    .first<EtimsInvoiceRow>();

  return transmitInvoiceToKraOscu(env, cfg, inserted!, orderItemsRes.results, fetchFn);
}
