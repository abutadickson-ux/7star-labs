import {
  normalizePhoneE164,
  type AuthPrincipal,
  type OrderAttributionChannel,
  type PaymentMethod,
  type StationType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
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

interface StationTicketRow {
  id: string;
  order_id: string;
  order_ref: string;
  station: StationType;
  table_label: string;
  items_summary: string;
  status: 'open' | 'preparing' | 'dispatched';
  fifo_seq: number;
  dispatched_by_staff_id: string | null;
  dispatched_at: string | null;
  created_at: string;
}

function generateOrderRef(): string {
  const num = (crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000 + 100000;
  return `ORD-${num}`;
}

async function getNextFifoSeq(db: D1Database, tenantId: TenantId): Promise<number> {
  const row = await db
    .prepare(`SELECT COALESCE(MAX(fifo_seq), 0) AS max_seq FROM station_tickets WHERE tenant_id = ?`)
    .bind(tenantId)
    .first<{ max_seq: number }>();
  return (row?.max_seq ?? 0) + 1;
}

function groupItemsByStation(
  items: Array<{ itemName: string; quantity: number; station: StationType; notes: string }>
): Map<StationType, string> {
  const map = new Map<StationType, string[]>();
  for (const item of items) {
    const list = map.get(item.station) ?? [];
    const notePart = item.notes ? ` (${item.notes})` : '';
    list.push(`${item.quantity}x ${item.itemName}${notePart}`);
    map.set(item.station, list);
  }
  const summaryMap = new Map<StationType, string>();
  for (const [station, parts] of map.entries()) {
    summaryMap.set(station, parts.join(', '));
  }
  return summaryMap;
}

export async function createOrder(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    idempotencyKey: string;
    tableLabel: string;
    guestName: string;
    guestPhone?: string;
    items: Array<{ menuItemId: string; quantity: number; notes?: string }>;
    adCampaignRef?: string;
    attributionChannel?: OrderAttributionChannel;
    immediatePayment?: {
      paymentMethod: PaymentMethod;
      paidAmountKes: number;
      providerReceipt: string;
    };
  },
  meta: RequestMeta
) {
  // 1. Idempotency replay check (safe offline sync & network retries)
  const existingOrder = await env.DB.prepare(
    `SELECT * FROM orders WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first<OrderRow>();

  if (existingOrder) {
    const [itemsRes, ticketsRes] = await Promise.all([
      env.DB.prepare(`SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ?`)
        .bind(existingOrder.id, principal.tenantId)
        .all<OrderItemRow>(),
      env.DB.prepare(`SELECT * FROM station_tickets WHERE order_id = ? AND tenant_id = ? ORDER BY fifo_seq ASC`)
        .bind(existingOrder.id, principal.tenantId)
        .all<StationTicketRow>(),
    ]);
    return {
      idempotentReplay: true,
      order: existingOrder,
      items: itemsRes.results,
      tickets: ticketsRes.results,
    };
  }

  // 2. Fetch tenant kitchen gate + menu items strictly scoped by tenantId (SERVER-SIDE PRICING!)
  const tenantRow = await env.DB.prepare(`SELECT kitchen_open FROM tenants WHERE id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<{ kitchen_open: number }>();

  const uniqueItemIds = Array.from(new Set(input.items.map((i) => i.menuItemId)));
  const placeholders = uniqueItemIds.map(() => '?').join(', ');
  const menuRes = await env.DB.prepare(
    `SELECT id, name, price_kes, station, available, stock_qty
     FROM menu_items
     WHERE tenant_id = ? AND id IN (${placeholders})`
  )
    .bind(principal.tenantId, ...uniqueItemIds)
    .all<MenuItemRow>();

  const menuById = new Map<string, MenuItemRow>();
  for (const m of menuRes.results) {
    menuById.set(m.id, m);
  }

  let subtotalKes = 0;
  let hasKitchenItem = false;
  const resolvedItems: Array<{
    id: string;
    menuItemId: string;
    itemName: string;
    station: StationType;
    unitPriceKes: number;
    quantity: number;
    lineTotalKes: number;
    notes: string;
  }> = [];

  const requestedQtyById = new Map<string, number>();
  for (const reqItem of input.items) {
    requestedQtyById.set(reqItem.menuItemId, (requestedQtyById.get(reqItem.menuItemId) ?? 0) + reqItem.quantity);
  }

  for (const reqItem of input.items) {
    const menu = menuById.get(reqItem.menuItemId);
    if (!menu) {
      throw new AppError(422, 'MENU_ITEM_NOT_FOUND', `Menu item '${reqItem.menuItemId}' does not exist in this venue.`);
    }
    if (menu.available !== 1) {
      throw new AppError(422, 'MENU_ITEM_UNAVAILABLE', `'${menu.name}' is currently marked out of stock.`);
    }
    const totalRequested = requestedQtyById.get(menu.id) ?? reqItem.quantity;
    if (menu.stock_qty !== null && menu.stock_qty !== undefined && totalRequested > menu.stock_qty) {
      throw new AppError(
        409,
        'INSUFFICIENT_STOCK',
        `'${menu.name}' only has ${menu.stock_qty} remaining in stock (requested ${totalRequested}).`,
        { menuItemId: menu.id, availableStock: menu.stock_qty, requestedQty: totalRequested }
      );
    }
    if (menu.station === 'kitchen') hasKitchenItem = true;
    const lineTotalKes = menu.price_kes * reqItem.quantity;
    subtotalKes += lineTotalKes;
    resolvedItems.push({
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

  if (hasKitchenItem && tenantRow?.kitchen_open === 0) {
    throw new AppError(409, 'KITCHEN_CLOSED', 'Kitchen is currently closed. Remove kitchen items or reopen the kitchen.');
  }

  const totalKes = subtotalKes;

  // 3. Enforce Pay-First Financial Gate if immediatePayment is supplied
  if (input.immediatePayment) {
    if (input.immediatePayment.paidAmountKes < totalKes) {
      throw new AppError(
        422,
        'UNDERPAYMENT_REJECTED',
        `Pay-first rule violated: paid KES ${input.immediatePayment.paidAmountKes} is less than server-calculated total KES ${totalKes}.`,
        { expectedAmountKes: totalKes, paidAmountKes: input.immediatePayment.paidAmountKes }
      );
    }
    const dupReceipt = await env.DB.prepare(
      `SELECT id, order_id FROM payment_ledger WHERE tenant_id = ? AND provider_receipt = ? LIMIT 1`
    )
      .bind(principal.tenantId, input.immediatePayment.providerReceipt)
      .first<{ id: string; order_id: string }>();
    if (dupReceipt) {
      throw new AppError(
        409,
        'DUPLICATE_RECEIPT',
        `Payment receipt '${input.immediatePayment.providerReceipt}' has already been recorded on order '${dupReceipt.order_id}'.`
      );
    }
  }

  // 4. Optional guest lookup by normalized phone
  const normalizedPhone = input.guestPhone ? normalizePhoneE164(input.guestPhone) : '';
  let guestId: string | null = null;
  let isRepeatGuest = false;
  if (normalizedPhone.length >= 9) {
    const guest = await env.DB.prepare(
      `SELECT id, visits_count, total_spend_kes FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`
    )
      .bind(principal.tenantId, normalizedPhone)
      .first<{ id: string; visits_count: number; total_spend_kes: number }>();
    guestId = guest?.id ?? null;
    isRepeatGuest = Boolean(guest && (guest.visits_count >= 1 || guest.total_spend_kes > 0));
  }

  const attr = classifyOrderAttribution({
    adCampaignRef: input.adCampaignRef,
    attributionChannel: input.attributionChannel,
    createdByStaffId: principal.staffId,
    isRepeatGuest,
  });

  const orderId = `ord_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const orderRef = generateOrderRef();
  const nowIso = new Date().toISOString();
  const isPaidNow = Boolean(input.immediatePayment);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO orders (
        id, tenant_id, order_ref, idempotency_key, table_label, guest_id, guest_name, guest_phone,
        subtotal_kes, total_kes, paid_kes, status, mpesa_receipt, created_by_staff_id,
        ad_campaign_ref, attribution_channel, paid_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      orderId,
      principal.tenantId,
      orderRef,
      input.idempotencyKey,
      input.tableLabel,
      guestId,
      input.guestName,
      normalizedPhone,
      subtotalKes,
      totalKes,
      input.immediatePayment ? input.immediatePayment.paidAmountKes : 0,
      isPaidNow ? 'paid' : 'pending_payment',
      input.immediatePayment ? input.immediatePayment.providerReceipt : null,
      principal.staffId,
      attr.adCampaignRef,
      attr.attributionChannel,
      isPaidNow ? nowIso : null,
      nowIso,
      nowIso
    ),
  ];

  for (const item of resolvedItems) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO order_items (id, order_id, tenant_id, menu_item_id, item_name, station, unit_price_kes, quantity, line_total_kes, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        item.id,
        orderId,
        principal.tenantId,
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

  const createdTickets: StationTicketRow[] = [];

  if (input.immediatePayment) {
    const ledgerId = `led_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO payment_ledger (
          id, tenant_id, order_id, entry_type, direction, expected_amount_kes, amount_kes,
          provider_receipt, idempotency_key, verified_by_server, actor_staff_id, note, created_at
        ) VALUES (?, ?, ?, ?, 'credit', ?, ?, ?, ?, 1, ?, 'Counter immediate settlement', ?)`
      ).bind(
        ledgerId,
        principal.tenantId,
        orderId,
        input.immediatePayment.paymentMethod,
        totalKes,
        input.immediatePayment.paidAmountKes,
        input.immediatePayment.providerReceipt,
        `settle:${orderId}:${input.immediatePayment.providerReceipt}`,
        principal.staffId,
        nowIso
      )
    );

    let nextSeq = await getNextFifoSeq(env.DB, principal.tenantId);
    const byStation = groupItemsByStation(resolvedItems);
    for (const [station, summary] of byStation.entries()) {
      const ticketId = `tkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
      const seq = nextSeq++;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO station_tickets (id, tenant_id, order_id, order_ref, station, table_label, items_summary, status, fifo_seq, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
        ).bind(ticketId, principal.tenantId, orderId, orderRef, station, input.tableLabel, summary, seq, nowIso)
      );
      createdTickets.push({
        id: ticketId,
        order_id: orderId,
        order_ref: orderRef,
        station,
        table_label: input.tableLabel,
        items_summary: summary,
        status: 'open',
        fifo_seq: seq,
        dispatched_by_staff_id: null,
        dispatched_at: null,
        created_at: nowIso,
      });
    }

    if (guestId) {
      const earnedPoints = Math.max(1, Math.floor(totalKes / 100));
      stmts.push(
        env.DB.prepare(
          `UPDATE guests
           SET total_spend_kes = total_spend_kes + ?, loyalty_points = loyalty_points + ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        ).bind(totalKes, earnedPoints, nowIso, guestId, principal.tenantId)
      );
    }

    const invDeduct = await buildInventoryDeductionStatements(
      env.DB,
      principal.tenantId,
      resolvedItems.map((it) => ({ menuItemId: it.menuItemId, itemName: it.itemName, quantity: it.quantity })),
      orderId,
      orderRef,
      principal.staffId,
      nowIso
    );
    stmts.push(...invDeduct.statements);

    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'order.paid',
        aggregateId: orderId,
        payload: {
          orderId,
          orderRef,
          tableLabel: input.tableLabel,
          totalKes,
          paidAmountKes: input.immediatePayment.paidAmountKes,
          paymentMethod: input.immediatePayment.paymentMethod,
          providerReceipt: input.immediatePayment.providerReceipt,
          stations: createdTickets.map((t) => ({ ticketId: t.id, station: t.station, fifoSeq: t.fifo_seq })),
        },
      })
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: isPaidNow ? 'order.created_and_settled' : 'order.created_pending',
      resourceType: 'order',
      resourceId: orderId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { orderRef, totalKes, itemCount: resolvedItems.length, paidImmediately: isPaidNow },
    })
  );

  await env.DB.batch(stmts);

  if (isPaidNow) {
    await creditSettledOrderAttribution(env, principal.tenantId, orderId);
  }

  const createdOrder: OrderRow = {
    id: orderId,
    tenant_id: principal.tenantId,
    order_ref: orderRef,
    idempotency_key: input.idempotencyKey,
    table_label: input.tableLabel,
    guest_id: guestId,
    guest_name: input.guestName,
    guest_phone: normalizedPhone,
    subtotal_kes: subtotalKes,
    total_kes: totalKes,
    paid_kes: input.immediatePayment ? input.immediatePayment.paidAmountKes : 0,
    status: isPaidNow ? 'paid' : 'pending_payment',
    mpesa_receipt: input.immediatePayment ? input.immediatePayment.providerReceipt : null,
    paid_at: isPaidNow ? nowIso : null,
    created_at: nowIso,
  };

  return {
    idempotentReplay: false,
    order: createdOrder,
    items: resolvedItems,
    tickets: createdTickets,
  };
}

export async function settleOrderPayment(
  env: AppEnv,
  principal: AuthPrincipal,
  orderId: string,
  input: {
    paymentMethod: PaymentMethod;
    paidAmountKes: number;
    providerReceipt: string;
    checkoutRequestId?: string;
  },
  meta: RequestMeta
) {
  // 1. Strict tenant-scoped order lookup
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(orderId, principal.tenantId)
    .first<OrderRow>();

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found in this venue.');
  }

  // 2. Idempotent duplicate receipt replay handling
  const existingLedger = await env.DB.prepare(
    `SELECT * FROM payment_ledger WHERE tenant_id = ? AND provider_receipt = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.providerReceipt)
    .first<{ id: string; order_id: string; amount_kes: number; provider_receipt: string; created_at: string }>();

  if (existingLedger) {
    if (existingLedger.order_id === orderId) {
      const ticketsRes = await env.DB.prepare(
        `SELECT * FROM station_tickets WHERE order_id = ? AND tenant_id = ? ORDER BY fifo_seq ASC`
      )
        .bind(orderId, principal.tenantId)
        .all<StationTicketRow>();
      return {
        idempotentReplay: true,
        order,
        ledgerEntry: existingLedger,
        tickets: ticketsRes.results,
      };
    }
    throw new AppError(
      409,
      'RECEIPT_ALREADY_USED',
      `Receipt '${input.providerReceipt}' was already settled on order '${existingLedger.order_id}'.`
    );
  }

  if (order.status !== 'pending_payment') {
    throw new AppError(
      409,
      'ORDER_NOT_SETTLEABLE',
      `Order '${order.order_ref}' is already in status '${order.status}'.`
    );
  }

  // 3. Pay-First Invariant: Reject underpayment BEFORE touching ledger or stations
  if (input.paidAmountKes < order.total_kes) {
    await env.DB.batch([
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'payment.underpayment_rejected',
        resourceType: 'order',
        resourceId: orderId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: {
          orderRef: order.order_ref,
          expectedAmountKes: order.total_kes,
          paidAmountKes: input.paidAmountKes,
          providerReceipt: input.providerReceipt,
        },
      }),
    ]);
    throw new AppError(
      422,
      'UNDERPAYMENT_REJECTED',
      `Pay-first rule violated: received KES ${input.paidAmountKes}, expected at least KES ${order.total_kes}.`,
      { expectedAmountKes: order.total_kes, paidAmountKes: input.paidAmountKes }
    );
  }

  // 4. Load items and atomically commit immutable ledger + order update + FIFO station tickets + outbox
  const itemsRes = await env.DB.prepare(
    `SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ?`
  )
    .bind(orderId, principal.tenantId)
    .all<OrderItemRow>();

  const nowIso = new Date().toISOString();
  const ledgerId = `led_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const byStation = groupItemsByStation(
    itemsRes.results.map((i) => ({
      itemName: i.item_name,
      quantity: i.quantity,
      station: i.station,
      notes: i.notes,
    }))
  );
  let nextSeq = await getNextFifoSeq(env.DB, principal.tenantId);

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO payment_ledger (
        id, tenant_id, order_id, entry_type, direction, expected_amount_kes, amount_kes,
        provider_receipt, idempotency_key, verified_by_server, actor_staff_id, note, created_at
      ) VALUES (?, ?, ?, ?, 'credit', ?, ?, ?, ?, 1, ?, ?, ?)`
    ).bind(
      ledgerId,
      principal.tenantId,
      orderId,
      input.paymentMethod,
      order.total_kes,
      input.paidAmountKes,
      input.providerReceipt,
      `settle:${orderId}:${input.providerReceipt}`,
      principal.staffId,
      input.checkoutRequestId ? `checkout:${input.checkoutRequestId}` : 'Verified server settlement',
      nowIso
    ),
    env.DB.prepare(
      `UPDATE orders
       SET status = 'paid', paid_kes = ?, mpesa_receipt = ?, paid_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND status = 'pending_payment'`
    ).bind(input.paidAmountKes, input.providerReceipt, nowIso, nowIso, orderId, principal.tenantId),
  ];

  const tickets: StationTicketRow[] = [];
  for (const [station, summary] of byStation.entries()) {
    const ticketId = `tkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    const seq = nextSeq++;
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO station_tickets (id, tenant_id, order_id, order_ref, station, table_label, items_summary, status, fifo_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
      ).bind(ticketId, principal.tenantId, orderId, order.order_ref, station, order.table_label, summary, seq, nowIso)
    );
    tickets.push({
      id: ticketId,
      order_id: orderId,
      order_ref: order.order_ref,
      station,
      table_label: order.table_label,
      items_summary: summary,
      status: 'open',
      fifo_seq: seq,
      dispatched_by_staff_id: null,
      dispatched_at: null,
      created_at: nowIso,
    });
  }

  if (order.guest_id) {
    const earnedPoints = Math.max(1, Math.floor(order.total_kes / 100));
    stmts.push(
      env.DB.prepare(
        `UPDATE guests
         SET total_spend_kes = total_spend_kes + ?, loyalty_points = loyalty_points + ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(order.total_kes, earnedPoints, nowIso, order.guest_id, principal.tenantId)
    );
  }

  const invDeduct = await buildInventoryDeductionStatements(
    env.DB,
    principal.tenantId,
    itemsRes.results.map((it) => ({ menuItemId: it.menu_item_id, itemName: it.item_name, quantity: it.quantity })),
    orderId,
    order.order_ref,
    principal.staffId,
    nowIso
  );
  stmts.push(...invDeduct.statements);

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'order.paid',
      aggregateId: orderId,
      payload: {
        orderId,
        orderRef: order.order_ref,
        tableLabel: order.table_label,
        totalKes: order.total_kes,
        paidAmountKes: input.paidAmountKes,
        paymentMethod: input.paymentMethod,
        providerReceipt: input.providerReceipt,
        stations: tickets.map((t) => ({ ticketId: t.id, station: t.station, fifoSeq: t.fifo_seq })),
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'payment.settled',
      resourceType: 'order',
      resourceId: orderId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        ledgerId,
        orderRef: order.order_ref,
        paidAmountKes: input.paidAmountKes,
        providerReceipt: input.providerReceipt,
        stationCount: tickets.length,
      },
    })
  );

  await env.DB.batch(stmts);
  await creditSettledOrderAttribution(env, principal.tenantId, orderId);

  return {
    idempotentReplay: false,
    order: {
      ...order,
      status: 'paid',
      paid_kes: input.paidAmountKes,
      mpesa_receipt: input.providerReceipt,
      paid_at: nowIso,
    },
    ledgerEntry: {
      id: ledgerId,
      order_id: orderId,
      amount_kes: input.paidAmountKes,
      provider_receipt: input.providerReceipt,
      created_at: nowIso,
    },
    tickets,
  };
}

export async function flagOrderRefund(
  env: AppEnv,
  principal: AuthPrincipal,
  orderId: string,
  input: { reason: string; idempotencyKey: string },
  meta: RequestMeta
) {
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(orderId, principal.tenantId)
    .first<OrderRow>();
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found in this venue.');
  }

  const existingFlag = await env.DB.prepare(
    `SELECT * FROM payment_ledger WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first();

  if (existingFlag) {
    return { idempotentReplay: true, ledgerEntry: existingFlag, orderStatus: order.status };
  }

  const nowIso = new Date().toISOString();
  const ledgerId = `led_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const receiptKey = `RFLG-${order.order_ref}-${ledgerId.slice(-6).toUpperCase()}`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO payment_ledger (
        id, tenant_id, order_id, entry_type, direction, expected_amount_kes, amount_kes,
        provider_receipt, idempotency_key, verified_by_server, actor_staff_id, note, created_at
      ) VALUES (?, ?, ?, 'refund_flag', 'flag', ?, ?, ?, ?, 1, ?, ?, ?)`
    ).bind(
      ledgerId,
      principal.tenantId,
      orderId,
      order.total_kes,
      order.paid_kes,
      receiptKey,
      input.idempotencyKey,
      principal.staffId,
      input.reason,
      nowIso
    ),
    env.DB.prepare(`UPDATE orders SET status = 'refund_flagged', updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(
      nowIso,
      orderId,
      principal.tenantId
    ),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'refund.flagged',
      aggregateId: orderId,
      payload: {
        orderId,
        orderRef: order.order_ref,
        paidKes: order.paid_kes,
        reason: input.reason,
        flaggedBy: principal.username,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'payment.refund_flagged',
      resourceType: 'order',
      resourceId: orderId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { ledgerId, reason: input.reason },
    }),
  ]);

  return {
    idempotentReplay: false,
    ledgerEntry: { id: ledgerId, provider_receipt: receiptKey, entry_type: 'refund_flag', note: input.reason },
    orderStatus: 'refund_flagged',
    policyNotice: 'Flagged for owner/manager review (no automated cash/M-Pesa reversal executed).',
  };
}

export async function getOrderById(env: AppEnv, tenantId: TenantId, orderId: string) {
  const order = await env.DB.prepare(`SELECT * FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(orderId, tenantId)
    .first<OrderRow>();
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found in this venue.');
  }

  const [itemsRes, ticketsRes, latestAttempt] = await Promise.all([
    env.DB.prepare(`SELECT * FROM order_items WHERE order_id = ? AND tenant_id = ?`)
      .bind(orderId, tenantId)
      .all<OrderItemRow>(),
    env.DB.prepare(`SELECT * FROM station_tickets WHERE order_id = ? AND tenant_id = ? ORDER BY fifo_seq ASC`)
      .bind(orderId, tenantId)
      .all<StationTicketRow>(),
    env.DB.prepare(
      `SELECT id, checkout_request_id, phone_e164, expected_amount_kes, paid_amount_kes, mpesa_receipt,
              status, result_code, result_desc, created_at, updated_at
       FROM payment_attempts
       WHERE order_id = ? AND tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 1`
    )
      .bind(orderId, tenantId)
      .first<Record<string, unknown>>(),
  ]);

  return {
    order,
    items: itemsRes.results,
    tickets: ticketsRes.results,
    latestPaymentAttempt: latestAttempt ?? null,
  };
}

export async function listOrders(env: AppEnv, tenantId: TenantId, statusFilter?: string, limit = 50) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  if (statusFilter) {
    const res = await env.DB.prepare(
      `SELECT * FROM orders WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?`
    )
      .bind(tenantId, statusFilter, safeLimit)
      .all<OrderRow>();
    return res.results;
  }
  const res = await env.DB.prepare(
    `SELECT * FROM orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<OrderRow>();
  return res.results;
}

export async function listLedger(env: AppEnv, tenantId: TenantId, limit = 100) {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const res = await env.DB.prepare(
    `SELECT l.*, o.order_ref, o.table_label, o.guest_name, s.username AS actor_username
     FROM payment_ledger l
     JOIN orders o ON o.id = l.order_id
     LEFT JOIN staff_users s ON s.id = l.actor_staff_id
     WHERE l.tenant_id = ?
     ORDER BY l.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all();
  return res.results;
}

export async function listStationTickets(
  env: AppEnv,
  principal: AuthPrincipal,
  requestedStation?: StationType,
  statusFilter?: 'open' | 'preparing' | 'dispatched' | 'active'
) {
  // Enforce station scope for station-bound staff (kitchen/bar/dj)
  const effectiveStation = principal.stationScope ?? requestedStation;
  if (principal.stationScope && requestedStation && requestedStation !== principal.stationScope) {
    throw new AppError(
      403,
      'STATION_SCOPE_DENIED',
      `Your account is scoped exclusively to station '${principal.stationScope}'.`
    );
  }

  const clauses = ['tenant_id = ?'];
  const binds: unknown[] = [principal.tenantId];

  if (effectiveStation) {
    clauses.push('station = ?');
    binds.push(effectiveStation);
  }
  if (statusFilter === 'active') {
    clauses.push(`status IN ('open', 'preparing')`);
  } else if (statusFilter) {
    clauses.push('status = ?');
    binds.push(statusFilter);
  }

  const res = await env.DB.prepare(
    `SELECT * FROM station_tickets
     WHERE ${clauses.join(' AND ')}
     ORDER BY fifo_seq ASC
     LIMIT 100`
  )
    .bind(...binds)
    .all<StationTicketRow>();

  return res.results;
}

export async function updateStationTicket(
  env: AppEnv,
  principal: AuthPrincipal,
  ticketId: string,
  input: { status: 'preparing' | 'dispatched'; note?: string },
  meta: RequestMeta
) {
  const ticket = await env.DB.prepare(
    `SELECT * FROM station_tickets WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(ticketId, principal.tenantId)
    .first<StationTicketRow>();

  if (!ticket) {
    throw new AppError(404, 'TICKET_NOT_FOUND', 'Station ticket not found in this venue.');
  }
  if (principal.stationScope && ticket.station !== principal.stationScope) {
    throw new AppError(
      403,
      'STATION_SCOPE_DENIED',
      `Cannot update '${ticket.station}' ticket with '${principal.stationScope}' station credentials.`
    );
  }

  const nowIso = new Date().toISOString();
  const isDispatched = input.status === 'dispatched';

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE station_tickets
       SET status = ?, dispatched_by_staff_id = ?, dispatched_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      input.status,
      isDispatched ? principal.staffId : ticket.dispatched_by_staff_id,
      isDispatched ? nowIso : ticket.dispatched_at,
      ticketId,
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `station.ticket_${input.status}`,
      resourceType: 'station_ticket',
      resourceId: ticketId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { station: ticket.station, orderRef: ticket.order_ref, fifoSeq: ticket.fifo_seq, note: input.note ?? '' },
    }),
  ]);

  // Roll up parent order status when all station tickets are dispatched
  const remaining = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM station_tickets WHERE order_id = ? AND tenant_id = ? AND status != 'dispatched'`
  )
    .bind(ticket.order_id, principal.tenantId)
    .first<{ cnt: number }>();

  const nextOrderStatus = (remaining?.cnt ?? 1) === 0 ? 'dispatched' : 'preparing';
  await env.DB.prepare(
    `UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status IN ('paid', 'preparing')`
  )
    .bind(nextOrderStatus, nowIso, ticket.order_id, principal.tenantId)
    .run();

  return {
    ticketId,
    station: ticket.station,
    orderRef: ticket.order_ref,
    status: input.status,
    orderStatus: nextOrderStatus,
    dispatchedAt: isDispatched ? nowIso : null,
  };
}
