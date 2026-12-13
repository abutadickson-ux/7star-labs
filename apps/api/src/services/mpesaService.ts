import {
  asTenantId,
  normalizePhoneE164,
  type OrderAttributionChannel,
  type StaffId,
  type StationType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { randomHex, timingSafeEqualStr } from '../lib/crypto.ts';
import {
  getDarajaAccessToken,
  invalidateDarajaAccessToken,
  isDarajaTokenExpiredResponse,
} from '../lib/darajaAuth.ts';
import { AppError } from '../lib/errors.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { inspectAndEnforcePromptShield } from './promptShieldService.ts';
import { getTenantClientOrigin, type PublicTenantRow } from './domainService.ts';
import { buildInventoryDeductionStatements } from './inventoryService.ts';
import { classifyOrderAttribution, creditSettledOrderAttribution } from './revenueVisibilityService.ts';

interface MenuItemRow {
  id: string;
  name: string;
  price_kes: number;
  station: StationType;
  available: number;
  stock_qty: number | null;
}

interface OrderRow {
  id: string;
  tenant_id: string;
  order_ref: string;
  idempotency_key: string;
  table_label: string;
  guest_id: string | null;
  guest_name: string;
  guest_phone: string;
  subtotal_kes: number;
  total_kes: number;
  paid_kes: number;
  status: string;
  mpesa_receipt: string | null;
  paid_at: string | null;
  created_at: string;
}

interface OrderItemRow {
  id: string;
  menu_item_id: string;
  item_name: string;
  station: StationType;
  unit_price_kes: number;
  quantity: number;
  line_total_kes: number;
  notes: string;
}

interface PaymentAttemptRow {
  id: string;
  tenant_id: string;
  order_id: string;
  provider: string;
  checkout_request_id: string;
  merchant_request_id: string;
  phone_e164: string;
  expected_amount_kes: number;
  paid_amount_kes: number;
  mpesa_receipt: string;
  status: string;
  result_code: number | null;
  result_desc: string;
  created_at: string;
  updated_at: string;
}

interface TenantWebhookRow {
  id: string;
  slug: string;
  business_name: string;
  custom_hostname: string | null;
  mpesa_shortcode: string;
  mpesa_webhook_secret: string;
  whatsapp_webhook_secret: string;
  status: string;
}

function generateOrderRef(): string {
  const num = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000) + 100000;
  return `ORD-${num}`;
}

function formatDarajaTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const eat = new Date(date.getTime() + 3 * 3600 * 1000);
  return (
    String(eat.getUTCFullYear()) +
    pad(eat.getUTCMonth() + 1) +
    pad(eat.getUTCDate()) +
    pad(eat.getUTCHours()) +
    pad(eat.getUTCMinutes()) +
    pad(eat.getUTCSeconds())
  );
}

function groupItemsByStation(items: Array<{ item_name: string; quantity: number; station: StationType; notes: string }>) {
  const grouped = new Map<StationType, string[]>();
  for (const it of items) {
    const arr = grouped.get(it.station) ?? [];
    const note = it.notes ? ` (${it.notes})` : '';
    arr.push(`${it.quantity}x ${it.item_name}${note}`);
    grouped.set(it.station, arr);
  }
  const out = new Map<StationType, string>();
  for (const [station, lines] of grouped.entries()) {
    out.set(station, lines.join(', '));
  }
  return out;
}

async function getNextFifoSeq(db: D1Database, tenantId: TenantId): Promise<number> {
  const row = await db
    .prepare(`SELECT COALESCE(MAX(fifo_seq), 0) AS max_seq FROM station_tickets WHERE tenant_id = ?`)
    .bind(tenantId)
    .first<{ max_seq: number }>();
  return (row?.max_seq ?? 0) + 1;
}

// ---------------------------------------------------------------------------
// 1. Public Table QR Guest Order Creation (Pay-First — Zero Unpaid Tickets!)
// ---------------------------------------------------------------------------
export async function createPublicGuestOrder(
  env: AppEnv,
  tenant: PublicTenantRow,
  input: {
    idempotencyKey: string;
    tableLabel: string;
    guestName: string;
    guestPhone: string;
    items: Array<{ menuItemId: string; quantity: number; notes?: string }>;
    adCampaignRef?: string;
    attributionChannel?: OrderAttributionChannel;
  },
  meta: RequestMeta
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `pub_ord:${meta.ipHash}`, 20, 60);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many order requests. Please wait a moment and try again.');
  }

  const tenantId = asTenantId(tenant.id);
  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');

  const existingOrder = await env.DB.prepare(
    `SELECT * FROM orders WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(tenantId, input.idempotencyKey)
    .first<OrderRow>();

  if (existingOrder) {
    const itemsRes = await env.DB.prepare(`SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ?`)
      .bind(existingOrder.id, tenantId)
      .all<OrderItemRow>();
    return {
      idempotentReplay: true,
      order: existingOrder,
      items: itemsRes.results,
      payUrl: `${clientOrigin}/pay?order=${encodeURIComponent(existingOrder.id)}`,
    };
  }

  const uniqueItemIds = Array.from(new Set(input.items.map((i) => i.menuItemId)));
  const placeholders = uniqueItemIds.map(() => '?').join(', ');
  const menuRes = await env.DB.prepare(
    `SELECT id, name, price_kes, station, available, stock_qty
     FROM menu_items
     WHERE tenant_id = ? AND id IN (${placeholders})`
  )
    .bind(tenantId, ...uniqueItemIds)
    .all<MenuItemRow>();

  const menuById = new Map<string, MenuItemRow>(menuRes.results.map((m) => [m.id, m]));

  let totalKes = 0;
  let hasKitchen = false;
  const resolved: Array<{
    id: string;
    menuItemId: string;
    itemName: string;
    station: StationType;
    unitPriceKes: number;
    quantity: number;
    lineTotalKes: number;
    notes: string;
  }> = [];

  const reqTotals = new Map<string, number>();
  for (const reqItem of input.items) {
    reqTotals.set(reqItem.menuItemId, (reqTotals.get(reqItem.menuItemId) ?? 0) + reqItem.quantity);
  }

  for (const reqItem of input.items) {
    const menu = menuById.get(reqItem.menuItemId);
    if (!menu) {
      throw new AppError(422, 'MENU_ITEM_NOT_FOUND', `Menu item '${reqItem.menuItemId}' was not found in ${tenant.business_name}.`);
    }
    if (menu.available !== 1) {
      throw new AppError(422, 'MENU_ITEM_UNAVAILABLE', `'${menu.name}' is currently sold out.`);
    }
    const needed = reqTotals.get(menu.id) ?? reqItem.quantity;
    if (menu.stock_qty !== null && menu.stock_qty !== undefined && needed > menu.stock_qty) {
      throw new AppError(
        409,
        'INSUFFICIENT_STOCK',
        `'${menu.name}' only has ${menu.stock_qty} remaining in stock (requested ${needed}).`,
        { menuItemId: menu.id, availableStock: menu.stock_qty, requestedQty: needed }
      );
    }
    if (menu.station === 'kitchen') hasKitchen = true;
    const lineTotalKes = menu.price_kes * reqItem.quantity;
    totalKes += lineTotalKes;
    resolved.push({
      id: `oit_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      menuItemId: menu.id,
      itemName: menu.name,
      station: menu.station,
      unitPriceKes: menu.price_kes,
      quantity: reqItem.quantity,
      lineTotalKes,
      notes: reqItem.notes ?? '',
    });
  }

  if (hasKitchen && tenant.kitchen_open === 0) {
    throw new AppError(409, 'KITCHEN_CLOSED', 'The kitchen is currently closed. Drinks remain available.');
  }

  const normalizedPhone = normalizePhoneE164(input.guestPhone);
  if (normalizedPhone.length < 9) {
    throw new AppError(400, 'INVALID_PHONE', 'Enter a valid M-Pesa mobile number (e.g. 0712 345 678).');
  }

  const guest = await env.DB.prepare(
    `SELECT id, visits_count, total_spend_kes FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
  )
    .bind(tenantId, normalizedPhone)
    .first<{ id: string; visits_count: number; total_spend_kes: number }>();

  const attr = classifyOrderAttribution({
    adCampaignRef: input.adCampaignRef,
    attributionChannel: input.attributionChannel,
    createdByStaffId: null,
    isRepeatGuest: Boolean(guest && (guest.visits_count >= 1 || guest.total_spend_kes > 0)),
  });

  const orderId = `ord_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const orderRef = generateOrderRef();
  const nowIso = new Date().toISOString();

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO orders (
        id, tenant_id, order_ref, idempotency_key, table_label, guest_id, guest_name, guest_phone,
        subtotal_kes, total_kes, paid_kes, status, ad_campaign_ref, attribution_channel, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending_payment', ?, ?, ?, ?)`
    ).bind(
      orderId,
      tenantId,
      orderRef,
      input.idempotencyKey,
      input.tableLabel,
      guest?.id ?? null,
      input.guestName,
      normalizedPhone,
      totalKes,
      totalKes,
      attr.adCampaignRef,
      attr.attributionChannel,
      nowIso,
      nowIso
    ),
  ];

  for (const item of resolved) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO order_items (id, order_id, tenant_id, menu_item_id, item_name, station, unit_price_kes, quantity, line_total_kes, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        item.id,
        orderId,
        tenantId,
        item.menuItemId,
        item.itemName,
        item.station,
        item.unitPriceKes,
        item.quantity,
        item.lineTotalKes,
        item.notes
      )
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: null,
      actorRole: 'guest_public',
      action: 'order.public_created',
      resourceType: 'order',
      resourceId: orderId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { orderRef, tableLabel: input.tableLabel, totalKes, itemCount: resolved.length },
    })
  );

  await env.DB.batch(stmts);

  const createdOrder = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? LIMIT 1`).bind(orderId).first<OrderRow>();
  return {
    idempotentReplay: false,
    order: createdOrder,
    items: resolved,
    payUrl: `${clientOrigin}/pay?order=${encodeURIComponent(orderId)}`,
  };
}

export async function getPublicOrderStatus(env: AppEnv, tenant: PublicTenantRow, orderId: string) {
  const tenantId = asTenantId(tenant.id);
  const order = await env.DB.prepare(
    `SELECT id, order_ref, table_label, guest_name, total_kes, paid_kes, status, mpesa_receipt, paid_at, created_at
     FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(orderId, tenantId)
    .first<Partial<OrderRow>>();

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found for this venue.');
  }

  const [itemsRes, ticketsRes, attempt] = await Promise.all([
    env.DB.prepare(
      `SELECT item_name, station, unit_price_kes, quantity, line_total_kes
       FROM order_items WHERE order_id = ? AND tenant_id = ?`
    )
      .bind(orderId, tenantId)
      .all(),
    env.DB.prepare(
      `SELECT id, station, status, fifo_seq, items_summary, dispatched_at, created_at
       FROM station_tickets WHERE order_id = ? AND tenant_id = ? ORDER BY fifo_seq ASC`
    )
      .bind(orderId, tenantId)
      .all(),
    env.DB.prepare(
      `SELECT id, checkout_request_id, status, result_code, result_desc, mpesa_receipt, created_at, updated_at
       FROM payment_attempts WHERE order_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 1`
    )
      .bind(orderId, tenantId)
      .first(),
  ]);

  return {
    order,
    items: itemsRes.results,
    tickets: ticketsRes.results,
    latestPaymentAttempt: attempt ?? null,
  };
}

// ---------------------------------------------------------------------------
// 2. Initiate M-Pesa Daraja STK Push (Fail-Closed, Traceable payment_attempts)
// ---------------------------------------------------------------------------
export async function initiateMpesaStkPush(
  env: AppEnv,
  tenant: PublicTenantRow,
  orderId: string,
  rawPhone: string,
  actorStaffId: StaffId | null,
  actorRole: string,
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const rl = await checkRateLimit(env.RATE_LIMIT_KV, `stk:${meta.ipHash}`, 12, 60);
  if (!rl.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many M-Pesa prompt attempts. Please wait 60 seconds.');
  }

  const tenantId = asTenantId(tenant.id);
  const phoneE164 = normalizePhoneE164(rawPhone);
  if (!/^254[17]\d{8}$/.test(phoneE164)) {
    throw new AppError(400, 'INVALID_MPESA_PHONE', 'Provide a valid Kenyan M-Pesa mobile number (e.g. 0712 345 678).');
  }

  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(orderId, tenantId)
    .first<OrderRow>();
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found in this venue.');
  }
  const alreadyPaidKes = Math.max(0, Number(order.paid_kes ?? 0));
  const remainingKes = Math.max(0, order.total_kes - alreadyPaidKes);
  if (order.status !== 'pending_payment' || remainingKes <= 0) {
    throw new AppError(409, 'ORDER_ALREADY_SETTLED', `Order ${order.order_ref} is already '${order.status}'.`);
  }

  const tenantSecrets = await env.DB.prepare(
    `SELECT mpesa_shortcode, mpesa_webhook_secret FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(tenantId)
    .first<{ mpesa_shortcode: string; mpesa_webhook_secret: string }>();

  const apiOrigin = env.PLATFORM_API_ORIGIN ?? 'https://api.7starlabs.com';
  const callbackUrl = `${apiOrigin}/v1/webhooks/mpesa/${encodeURIComponent(tenant.slug)}?token=${encodeURIComponent(
    tenantSecrets?.mpesa_webhook_secret ?? ''
  )}`;

  const attemptId = `payatt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  let checkoutRequestId = `ws_CO_${Date.now()}_${randomHex(4).toUpperCase()}`;
  let merchantRequestId = `MR_${randomHex(6).toUpperCase()}`;
  let mode: 'daraja_live' | 'awaiting_callback_connector' = 'awaiting_callback_connector';
  let tokenCacheHit = false;
  let tokenRetriedAfter401 = false;
  let providerMessage =
    'Payment attempt initialized and awaiting Safaricom Daraja webhook confirmation (bind DARAJA_* secrets for live STK prompt).';

  // Live Safaricom Daraja STK Push when credentials + shortcode are configured
  if (
    env.DARAJA_CONSUMER_KEY &&
    env.DARAJA_CONSUMER_SECRET &&
    env.DARAJA_PASSKEY &&
    tenantSecrets?.mpesa_shortcode
  ) {
    const fetchFn = options?.fetchImpl ?? fetch;
    const base = 'https://api.safaricom.co.ke';
    const shortCode = tenantSecrets.mpesa_shortcode.trim();
    const tokenInfo = await getDarajaAccessToken(env, {
      scopeKey: shortCode,
      consumerKey: env.DARAJA_CONSUMER_KEY,
      consumerSecret: env.DARAJA_CONSUMER_SECRET,
      baseUrl: base,
      fetchImpl: fetchFn,
      logContext: 'tenant_daraja_auth_failed',
    });
    tokenCacheHit = tokenInfo.cacheHit;

    const timestamp = formatDarajaTimestamp();
    const password = btoa(`${shortCode}${env.DARAJA_PASSKEY.trim()}${timestamp}`);
    const stkBody = JSON.stringify({
      BusinessShortCode: shortCode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: remainingKes,
      PartyA: phoneE164,
      PartyB: shortCode,
      PhoneNumber: phoneE164,
      CallBackURL: callbackUrl,
      AccountReference: order.order_ref,
      TransactionDesc: `${tenant.business_name} ${order.table_label}`.slice(0, 32),
    });

    const sendStk = async (accessToken: string) => {
      const res = await fetchFn(`${base}/mpesa/stkpush/v1/processrequest`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: stkBody,
        signal: AbortSignal.timeout(10000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        CheckoutRequestID?: string;
        MerchantRequestID?: string;
        CustomerMessage?: string;
        errorCode?: string;
        errorMessage?: string;
      };
      return { res, data };
    };

    let attempt = await sendStk(tokenInfo.accessToken);
    if (tokenInfo.cacheHit && isDarajaTokenExpiredResponse(attempt.res.status, attempt.data)) {
      await invalidateDarajaAccessToken(env, tokenInfo.cacheKey);
      const refreshed = await getDarajaAccessToken(env, {
        scopeKey: shortCode,
        consumerKey: env.DARAJA_CONSUMER_KEY,
        consumerSecret: env.DARAJA_CONSUMER_SECRET,
        baseUrl: base,
        forceRefresh: true,
        fetchImpl: fetchFn,
        logContext: 'tenant_daraja_auth_refresh_failed',
      });
      tokenCacheHit = false;
      tokenRetriedAfter401 = true;
      attempt = await sendStk(refreshed.accessToken);
    }

    const { res: stkRes, data: stkData } = attempt;
    if (!stkRes.ok || !stkData.CheckoutRequestID) {
      throw new AppError(
        502,
        'DARAJA_STK_FAILED',
        stkData.errorMessage || 'Safaricom M-Pesa STK prompt could not be dispatched.'
      );
    }

    checkoutRequestId = stkData.CheckoutRequestID;
    merchantRequestId = stkData.MerchantRequestID ?? merchantRequestId;
    mode = 'daraja_live';
    providerMessage = stkData.CustomerMessage || 'M-Pesa STK prompt sent to your phone. Enter your PIN to pay.';
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO payment_attempts (
        id, tenant_id, order_id, provider, checkout_request_id, merchant_request_id,
        phone_e164, expected_amount_kes, status, result_desc, created_at, updated_at
      ) VALUES (?, ?, ?, 'mpesa_daraja', ?, ?, ?, ?, 'initiated', ?, ?, ?)`
    ).bind(
      attemptId,
      tenantId,
      order.id,
      checkoutRequestId,
      merchantRequestId,
      phoneE164,
      remainingKes,
      providerMessage,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId,
      actorRole,
      action: 'mpesa.stk_initiated',
      resourceType: 'order',
      resourceId: order.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        attemptId,
        checkoutRequestId,
        amountKes: remainingKes,
        mode,
        tokenCacheHit,
        tokenRetriedAfter401,
      },
    }),
  ]);

  return {
    attemptId,
    orderId: order.id,
    orderRef: order.order_ref,
    checkoutRequestId,
    merchantRequestId,
    expectedAmountKes: remainingKes,
    mode,
    tokenCacheHit,
    tokenRetriedAfter401,
    message: providerMessage,
  };
}

// ---------------------------------------------------------------------------
// 3. Official Safaricom Daraja STK Callback Webhook (Zero-Trust & Idempotent)
// ---------------------------------------------------------------------------
export async function handleDarajaStkCallback(
  env: AppEnv,
  tenantSlug: string,
  providedToken: string | undefined,
  payload: {
    Body: {
      stkCallback: {
        MerchantRequestID: string;
        CheckoutRequestID: string;
        ResultCode: number;
        ResultDesc: string;
        CallbackMetadata?: { Item: Array<{ Name: string; Value?: string | number }> };
      };
    };
  },
  meta: RequestMeta
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, custom_hostname, mpesa_shortcode, mpesa_webhook_secret, whatsapp_webhook_secret, status
     FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
  )
    .bind(tenantSlug.trim().toLowerCase())
    .first<TenantWebhookRow>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found or inactive.');
  }

  if (!tenant.mpesa_webhook_secret || !providedToken || !(await timingSafeEqualStr(providedToken, tenant.mpesa_webhook_secret))) {
    throw new AppError(401, 'INVALID_WEBHOOK_TOKEN', 'Invalid M-Pesa webhook authentication token.');
  }

  const tenantId = asTenantId(tenant.id);
  const cb = payload.Body.stkCallback;
  const rawJson = JSON.stringify(payload).slice(0, 4000);
  const nowIso = new Date().toISOString();

  const attempt = await env.DB.prepare(
    `SELECT * FROM payment_attempts WHERE tenant_id = ? AND checkout_request_id = ? LIMIT 1`
  )
    .bind(tenantId, cb.CheckoutRequestID)
    .first<PaymentAttemptRow>();

  if (!attempt) {
    throw new AppError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', `CheckoutRequestID '${cb.CheckoutRequestID}' not found for venue.`);
  }

  // Idempotent replay protection — Daraja frequently retries identical callbacks
  if (attempt.status === 'settled') {
    return {
      ResultCode: 0,
      ResultDesc: 'Accepted (idempotent replay)',
      idempotentReplay: true,
      orderId: attempt.order_id,
      mpesaReceipt: attempt.mpesa_receipt,
    };
  }

  // Non-zero ResultCode -> payment failed or user cancelled -> ZERO tickets emitted!
  if (cb.ResultCode !== 0) {
    const failStatus = cb.ResultCode === 1032 ? 'cancelled' : 'failed';
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE payment_attempts
         SET status = ?, result_code = ?, result_desc = ?, raw_callback_json = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(failStatus, cb.ResultCode, cb.ResultDesc, rawJson, nowIso, attempt.id, tenantId),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: null,
        actorRole: 'mpesa_webhook',
        action: 'mpesa.callback_non_success',
        resourceType: 'order',
        resourceId: attempt.order_id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { checkoutRequestId: cb.CheckoutRequestID, resultCode: cb.ResultCode, resultDesc: cb.ResultDesc, failStatus },
      }),
    ]);

    return {
      ResultCode: 0,
      ResultDesc: `Recorded non-success callback (${failStatus})`,
      settled: false,
      status: failStatus,
      orderId: attempt.order_id,
    };
  }

  // Extract metadata values from Safaricom CallbackMetadata
  const items = cb.CallbackMetadata?.Item ?? [];
  const metaMap = new Map<string, string | number | undefined>();
  for (const it of items) {
    metaMap.set(it.Name, it.Value);
  }
  const paidAmountKes = Math.round(Number(metaMap.get('Amount') ?? 0));
  const mpesaReceipt = String(metaMap.get('MpesaReceiptNumber') ?? '').trim().toUpperCase();
  const payerPhone = normalizePhoneE164(String(metaMap.get('PhoneNumber') ?? attempt.phone_e164));

  if (!mpesaReceipt || mpesaReceipt.length < 4) {
    throw new AppError(400, 'MISSING_MPESA_RECEIPT', 'Daraja success callback is missing MpesaReceiptNumber.');
  }

  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(attempt.order_id, tenantId)
    .first<OrderRow>();
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order linked to payment attempt no longer exists.');
  }

  const alreadyPaidOnOrder = Math.max(0, Number(order.paid_kes ?? 0));
  const expectedAttemptKes = Math.max(1, Number(attempt.expected_amount_kes || (order.total_kes - alreadyPaidOnOrder)));

  // Server-side pay-first amount check — NEVER emit tickets for underpayments!
  if (paidAmountKes < expectedAttemptKes || alreadyPaidOnOrder + paidAmountKes < order.total_kes) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE payment_attempts
         SET status = 'underpaid', paid_amount_kes = ?, mpesa_receipt = ?, result_code = 0, result_desc = ?, raw_callback_json = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(
        paidAmountKes,
        mpesaReceipt,
        `Underpayment rejected: received KES ${paidAmountKes}, expected KES ${expectedAttemptKes}`,
        rawJson,
        nowIso,
        attempt.id,
        tenantId
      ),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: null,
        actorRole: 'mpesa_webhook',
        action: 'mpesa.underpayment_rejected',
        resourceType: 'order',
        resourceId: order.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { expectedAmountKes: expectedAttemptKes, paidAmountKes, mpesaReceipt, checkoutRequestId: cb.CheckoutRequestID },
      }),
    ]);

    throw new AppError(
      422,
      'UNDERPAYMENT_REJECTED',
      `Pay-first rule violated on Daraja callback: paid KES ${paidAmountKes} < expected KES ${expectedAttemptKes}.`,
      { expectedAmountKes: expectedAttemptKes, paidAmountKes, mpesaReceipt }
    );
  }

  // Check duplicate receipt replay
  const existingLedger = await env.DB.prepare(
    `SELECT id, order_id FROM payment_ledger WHERE tenant_id = ? AND provider_receipt = ? LIMIT 1`
  )
    .bind(tenantId, mpesaReceipt)
    .first<{ id: string; order_id: string }>();

  if (existingLedger) {
    if (existingLedger.order_id === order.id) {
      await env.DB.prepare(
        `UPDATE payment_attempts SET status = 'settled', paid_amount_kes = ?, mpesa_receipt = ?, result_code = 0, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      )
        .bind(paidAmountKes, mpesaReceipt, nowIso, attempt.id, tenantId)
        .run();
      return {
        ResultCode: 0,
        ResultDesc: 'Accepted (idempotent replay)',
        idempotentReplay: true,
        orderId: order.id,
        mpesaReceipt,
      };
    }
    throw new AppError(
      409,
      'DUPLICATE_RECEIPT',
      `M-Pesa receipt '${mpesaReceipt}' was already reconciled on order '${existingLedger.order_id}'.`
    );
  }

  const [orderItemsRes, nextSeq] = await Promise.all([
    env.DB.prepare(`SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ?`)
      .bind(order.id, tenantId)
      .all<OrderItemRow>(),
    getNextFifoSeq(env.DB, tenantId),
  ]);

  const stationGroups = groupItemsByStation(orderItemsRes.results);
  const ledgerId = `ldg_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const pointsEarned = Math.max(10, Math.floor(paidAmountKes / 100));

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE payment_attempts
       SET status = 'settled', paid_amount_kes = ?, mpesa_receipt = ?, result_code = 0, result_desc = ?, raw_callback_json = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(paidAmountKes, mpesaReceipt, cb.ResultDesc || 'Success', rawJson, nowIso, attempt.id, tenantId),
    env.DB.prepare(
      `INSERT INTO payment_ledger (
        id, tenant_id, order_id, entry_type, direction, expected_amount_kes, amount_kes,
        provider_receipt, idempotency_key, verified_by_server, actor_staff_id, note, created_at
      ) VALUES (?, ?, ?, 'mpesa_stk', 'credit', ?, ?, ?, ?, 1, NULL, ?, ?)`
    ).bind(
      ledgerId,
      tenantId,
      order.id,
      expectedAttemptKes,
      paidAmountKes,
      mpesaReceipt,
      `mpesa_cb:${cb.CheckoutRequestID}`,
      `Daraja callback settled (${payerPhone})`,
      nowIso
    ),
    env.DB.prepare(
      `UPDATE orders
       SET status = 'paid', paid_kes = ?, mpesa_receipt = ?, paid_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(alreadyPaidOnOrder + paidAmountKes, mpesaReceipt, nowIso, nowIso, order.id, tenantId),
  ];

  let seq = nextSeq;
  const spawnedTickets: Array<{ id: string; station: StationType; fifoSeq: number; itemsSummary: string }> = [];
  for (const [station, summary] of stationGroups.entries()) {
    const ticketId = `tkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO station_tickets (id, tenant_id, order_id, order_ref, station, table_label, items_summary, status, fifo_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
      ).bind(ticketId, tenantId, order.id, order.order_ref, station, order.table_label, summary, seq, nowIso)
    );
    spawnedTickets.push({ id: ticketId, station, fifoSeq: seq, itemsSummary: summary });
    seq++;
  }

  if (order.guest_id) {
    stmts.push(
      env.DB.prepare(
        `UPDATE guests
         SET loyalty_points = loyalty_points + ?, total_spend_kes = total_spend_kes + ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(pointsEarned, paidAmountKes, nowIso, order.guest_id, tenantId)
    );
  }

  const invDeduct = await buildInventoryDeductionStatements(
    env.DB,
    tenantId,
    orderItemsRes.results.map((oi) => ({
      menuItemId: oi.menu_item_id,
      itemName: oi.item_name,
      quantity: oi.quantity,
    })),
    order.id,
    order.order_ref,
    null,
    nowIso
  );
  stmts.push(...invDeduct.statements);

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId,
      eventType: 'order.paid',
      aggregateId: order.id,
      payload: {
        orderId: order.id,
        orderRef: order.order_ref,
        tableLabel: order.table_label,
        guestName: order.guest_name,
        guestPhone: payerPhone,
        paidAmountKes,
        mpesaReceipt,
        pointsEarned,
        tickets: spawnedTickets,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: null,
      actorRole: 'mpesa_webhook',
      action: 'mpesa.callback_settled',
      resourceType: 'order',
      resourceId: order.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        ledgerId,
        mpesaReceipt,
        paidAmountKes,
        ticketsSpawned: spawnedTickets.length,
        checkoutRequestId: cb.CheckoutRequestID,
      },
    })
  );

  await env.DB.batch(stmts);
  await creditSettledOrderAttribution(env, tenantId, order.id);

  return {
    ResultCode: 0,
    ResultDesc: 'Accepted',
    idempotentReplay: false,
    settled: true,
    tenantId,
    orderId: order.id,
    orderRef: order.order_ref,
    tableLabel: order.table_label,
    ledgerId,
    mpesaReceipt,
    paidAmountKes,
    ticketsSpawned: spawnedTickets,
  };
}

export async function listPaymentAttempts(env: AppEnv, tenantId: TenantId, limit = 50) {
  const res = await env.DB.prepare(
    `SELECT pa.*, o.order_ref, o.table_label, o.guest_name
     FROM payment_attempts pa
     LEFT JOIN orders o ON o.id = pa.order_id
     WHERE pa.tenant_id = ?
     ORDER BY pa.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, Math.min(Math.max(limit, 1), 120))
    .all();
  return res.results;
}

// ---------------------------------------------------------------------------
// 4. WhatsApp Webhook Ingress Filter (NEVER Reply to Failed/Status Events!)
// ---------------------------------------------------------------------------
const IGNORED_WHATSAPP_STATUSES = new Set([
  'failed',
  'error',
  'undelivered',
  'sent',
  'delivered',
  'read',
  'pending',
  'deleted',
  'server_ack',
  'delivery_ack',
]);

export async function handleWhatsAppIngressWebhook(
  env: AppEnv,
  tenantSlug: string,
  providedToken: string | undefined,
  payload: {
    event: string;
    status?: string;
    fromMe?: boolean;
    messageId?: string;
    senderPhone?: string;
    text?: string;
    error?: unknown;
  },
  meta: RequestMeta
) {
  const tenant = await env.DB.prepare(
    `SELECT id, slug, business_name, whatsapp_webhook_secret, status
     FROM tenants WHERE slug = ? AND status = 'active' LIMIT 1`
  )
    .bind(tenantSlug.trim().toLowerCase())
    .first<{ id: string; slug: string; business_name: string; whatsapp_webhook_secret: string; status: string }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found or inactive.');
  }
  if (!tenant.whatsapp_webhook_secret || !providedToken || !(await timingSafeEqualStr(providedToken, tenant.whatsapp_webhook_secret))) {
    throw new AppError(401, 'INVALID_WEBHOOK_TOKEN', 'Invalid WhatsApp webhook authentication token.');
  }

  const tenantId = asTenantId(tenant.id);
  const evLower = payload.event.toLowerCase();
  const statusLower = (payload.status ?? '').toLowerCase();

  // Strict guardrail: drop failed messages, outbound echoes, delivery status updates, or empty text!
  if (
    payload.fromMe === true ||
    payload.error !== undefined ||
    IGNORED_WHATSAPP_STATUSES.has(statusLower) ||
    evLower.includes('status') ||
    evLower.includes('ack') ||
    evLower.includes('error') ||
    evLower.includes('fail') ||
    evLower.includes('receipt') ||
    !payload.text?.trim()
  ) {
    return {
      accepted: true,
      ignored: true,
      reason: 'FAILED_OR_STATUS_OR_ECHO_EVENT',
      event: payload.event,
    };
  }

  const senderPhone = payload.senderPhone ? normalizePhoneE164(payload.senderPhone) : '';
  if (senderPhone.length >= 9) {
    const shield = await inspectAndEnforcePromptShield(
      env,
      {
        tenantId,
        phoneE164: senderPhone,
        messageText: payload.text.trim(),
      },
      meta
    );
    if (!shield.allowed) {
      return {
        accepted: true,
        ignored: true,
        blocked: true,
        reason:
          shield.action === 'auto_blocked_injection'
            ? 'PROMPT_INJECTION_BLOCKED'
            : 'SENDER_NUMBER_BLOCKED',
        blockReason: shield.blockReason ?? 'prompt_injection',
      };
    }

    const guest = await env.DB.prepare(
      `SELECT id, ai_paused_until FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
    )
      .bind(tenantId, senderPhone)
      .first<{ id: string; ai_paused_until: string | null }>();
    if (guest?.ai_paused_until && new Date(guest.ai_paused_until).getTime() > Date.now()) {
      return {
        accepted: true,
        ignored: true,
        reason: 'GUEST_AI_PAUSED',
        pausedUntil: guest.ai_paused_until,
      };
    }
  }

  const msgId = payload.messageId || `wa_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await env.DB.batch([
    buildOutboxStatement(env.DB, {
      tenantId,
      eventType: 'whatsapp.inbound_message',
      aggregateId: msgId,
      payload: {
        messageId: msgId,
        senderPhone,
        text: payload.text.trim(),
        event: payload.event,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: null,
      actorRole: 'whatsapp_webhook',
      action: 'whatsapp.inbound_queued',
      resourceType: 'message',
      resourceId: msgId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { hasSenderPhone: Boolean(senderPhone) },
    }),
  ]);

  return {
    accepted: true,
    ignored: false,
    queuedMessageId: msgId,
  };
}
