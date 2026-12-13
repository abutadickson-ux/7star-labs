import type { AuthPrincipal, TenantId } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { hmacSha256Hex, timingSafeEqualStr } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { creditSettledOrderAttribution } from './revenueVisibilityService.ts';

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
}

function generateFourDigitPin(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String((arr[0]! % 9000) + 1000);
}

function generateVoucherCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = 'GV-';
  for (let i = 0; i < bytes.length; i += 1) {
    out += chars[bytes[i]! % chars.length]!;
  }
  return out;
}

async function hashDropoffPin(env: AppEnv, dispatchId: string, pin: string): Promise<string> {
  return hmacSha256Hex(env.JWT_SIGNING_SECRET, `dropoff-pin:${dispatchId}:${pin}`);
}

function isDateWithinDays(ymd: string | null | undefined, days: number, nowMs: number): boolean {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const targetMs = Date.parse(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(targetMs)) return false;
  const diffDays = (targetMs - nowMs) / 86_400_000;
  return diffDays <= days;
}

function isDatePast(ymd: string | null | undefined, nowMs: number): boolean {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const targetMs = Date.parse(`${ymd}T23:59:59Z`);
  return Number.isFinite(targetMs) && targetMs < nowMs;
}

// ===========================================================================
// B1. Delivery Zones, Rider Dispatch & 4-Digit Drop-Off PIN
// ===========================================================================
export async function upsertDeliveryZone(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    zoneName: string;
    deliveryFeeKes: number;
    estMinutes: number;
    active: boolean;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id FROM delivery_zones WHERE tenant_id = ? AND LOWER(zone_name) = LOWER(?) LIMIT 1`
  )
    .bind(principal.tenantId, input.zoneName)
    .first<{ id: string }>();

  const id = existing?.id ?? genId('dz');
  const stmts: D1PreparedStatement[] = [];
  if (existing) {
    stmts.push(
      env.DB.prepare(
        `UPDATE delivery_zones
         SET zone_name = ?, delivery_fee_kes = ?, est_minutes = ?, active = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(input.zoneName, input.deliveryFeeKes, input.estMinutes, input.active ? 1 : 0, id, principal.tenantId)
    );
  } else {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO delivery_zones (id, tenant_id, zone_name, delivery_fee_kes, est_minutes, active)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(id, principal.tenantId, input.zoneName, input.deliveryFeeKes, input.estMinutes, input.active ? 1 : 0)
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'delivery.zone_upserted',
      resourceType: 'delivery_zone',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { zoneName: input.zoneName, deliveryFeeKes: input.deliveryFeeKes, estMinutes: input.estMinutes },
    })
  );

  await env.DB.batch(stmts);
  return {
    id,
    zoneName: input.zoneName,
    deliveryFeeKes: input.deliveryFeeKes,
    estMinutes: input.estMinutes,
    active: input.active,
  };
}

export async function listDeliveryZones(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT id, zone_name, delivery_fee_kes, est_minutes, active, created_at
     FROM delivery_zones
     WHERE tenant_id = ?
     ORDER BY active DESC, zone_name ASC`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();
  return res.results;
}

export async function createDeliveryDispatch(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    orderId: string;
    zoneId?: string;
    customerName: string;
    customerPhone: string;
    dropoffAddress: string;
    riderName: string;
    riderPhone: string;
  },
  meta: RequestMeta
) {
  const order = await env.DB.prepare(
    `SELECT id, order_ref, total_kes, status FROM orders WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(input.orderId, principal.tenantId)
    .first<{ id: string; order_ref: string; total_kes: number; status: string }>();

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found in this business.');
  }

  let zoneId: string | null = null;
  let zoneName = '';
  let deliveryFeeKes = 0;

  if (input.zoneId && input.zoneId.trim()) {
    const zone = await env.DB.prepare(
      `SELECT id, zone_name, delivery_fee_kes, active
       FROM delivery_zones
       WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(input.zoneId.trim(), principal.tenantId)
      .first<{ id: string; zone_name: string; delivery_fee_kes: number; active: number }>();

    if (!zone || zone.active !== 1) {
      throw new AppError(404, 'DELIVERY_ZONE_NOT_FOUND', 'Selected delivery zone is inactive or does not exist.');
    }
    zoneId = zone.id;
    zoneName = zone.zone_name;
    deliveryFeeKes = zone.delivery_fee_kes;
  }

  const dispatchId = genId('dsp');
  const dropoffPin = generateFourDigitPin();
  const dropoffPinHash = await hashDropoffPin(env, dispatchId, dropoffPin);
  const nowIso = new Date().toISOString();
  const hasRider = input.riderName.trim().length > 0;
  const initialStatus = hasRider ? 'assigned' : 'awaiting_rider';

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO delivery_dispatches (
        id, tenant_id, order_id, zone_id, zone_name, delivery_fee_kes,
        customer_name, customer_phone, dropoff_address,
        rider_name, rider_phone, dropoff_pin_hash, pin_attempts, status,
        assigned_at, created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`
    ).bind(
      dispatchId,
      principal.tenantId,
      order.id,
      zoneId,
      zoneName,
      deliveryFeeKes,
      input.customerName,
      input.customerPhone,
      input.dropoffAddress,
      input.riderName.trim(),
      input.riderPhone.trim(),
      dropoffPinHash,
      initialStatus,
      hasRider ? nowIso : null,
      principal.staffId,
      nowIso,
      nowIso
    ),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'delivery.dispatch_created',
      aggregateId: dispatchId,
      payload: {
        dispatchId,
        orderId: order.id,
        orderRef: order.order_ref,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        zoneName,
        deliveryFeeKes,
        dropoffPin,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'delivery.dispatch_created',
      resourceType: 'delivery_dispatch',
      resourceId: dispatchId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { orderRef: order.order_ref, zoneName, deliveryFeeKes, status: initialStatus },
    }),
  ]);

  return {
    id: dispatchId,
    orderId: order.id,
    orderRef: order.order_ref,
    zoneId,
    zoneName,
    deliveryFeeKes,
    status: initialStatus,
    dropoffPinOnce: dropoffPin,
    createdAt: nowIso,
  };
}

export async function assignDeliveryRider(
  env: AppEnv,
  principal: AuthPrincipal,
  dispatchId: string,
  input: { riderName: string; riderPhone: string; status: 'assigned' | 'picked_up' },
  meta: RequestMeta
) {
  const dispatch = await env.DB.prepare(
    `SELECT id, status FROM delivery_dispatches WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(dispatchId, principal.tenantId)
    .first<{ id: string; status: string }>();

  if (!dispatch) {
    throw new AppError(404, 'DISPATCH_NOT_FOUND', 'Delivery dispatch was not found.');
  }
  if (dispatch.status === 'delivered' || dispatch.status === 'failed') {
    throw new AppError(409, 'DISPATCH_CLOSED', `Cannot assign rider to a ${dispatch.status} dispatch.`);
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE delivery_dispatches
       SET rider_name = ?, rider_phone = ?, status = ?,
           assigned_at = COALESCE(assigned_at, ?),
           picked_up_at = CASE WHEN ? = 'picked_up' THEN COALESCE(picked_up_at, ?) ELSE picked_up_at END,
           updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      input.riderName,
      input.riderPhone,
      input.status,
      nowIso,
      input.status,
      nowIso,
      nowIso,
      dispatchId,
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'delivery.rider_assigned',
      resourceType: 'delivery_dispatch',
      resourceId: dispatchId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { riderName: input.riderName, status: input.status },
    }),
  ]);

  return { id: dispatchId, riderName: input.riderName, riderPhone: input.riderPhone, status: input.status };
}

export async function completeDeliveryDispatch(
  env: AppEnv,
  principal: AuthPrincipal,
  dispatchId: string,
  input: {
    dropoffPin?: string;
    managerOverride: boolean;
    overrideReason: string;
    markFailed: boolean;
    failureReason: string;
  },
  meta: RequestMeta
) {
  const dispatch = await env.DB.prepare(
    `SELECT id, order_id, status, dropoff_pin_hash, pin_attempts
     FROM delivery_dispatches
     WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(dispatchId, principal.tenantId)
    .first<{ id: string; order_id: string; status: string; dropoff_pin_hash: string; pin_attempts: number }>();

  if (!dispatch) {
    throw new AppError(404, 'DISPATCH_NOT_FOUND', 'Delivery dispatch was not found.');
  }
  if (dispatch.status === 'delivered' || dispatch.status === 'failed') {
    throw new AppError(409, 'DISPATCH_ALREADY_CLOSED', `Delivery is already marked ${dispatch.status}.`);
  }

  const nowIso = new Date().toISOString();

  if (input.markFailed) {
    const reason = input.failureReason.trim();
    if (reason.length < 4) {
      throw new AppError(400, 'FAILURE_REASON_REQUIRED', 'Provide a reason when marking a delivery failed.');
    }
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE delivery_dispatches
         SET status = 'failed', failure_reason = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(reason, nowIso, dispatchId, principal.tenantId),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'delivery.dispatch_failed',
        resourceType: 'delivery_dispatch',
        resourceId: dispatchId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { reason },
      }),
    ]);
    return { id: dispatchId, status: 'failed', failureReason: reason };
  }

  let verifiedBy: 'customer_pin' | 'manager_override' = 'customer_pin';
  if (input.managerOverride) {
    if (!['venue_owner', 'manager', 'super_admin'].includes(principal.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Only a manager or owner can override customer drop-off PIN verification.');
    }
    if (input.overrideReason.trim().length < 5) {
      throw new AppError(400, 'OVERRIDE_REASON_REQUIRED', 'Enter a short reason for the drop-off PIN override.');
    }
    verifiedBy = 'manager_override';
  } else {
    if (dispatch.pin_attempts >= 5) {
      throw new AppError(
        429,
        'DROPOFF_PIN_LOCKED',
        'Too many incorrect drop-off PIN attempts. Ask a manager or owner to verify and override.'
      );
    }
    const cleanPin = (input.dropoffPin ?? '').trim();
    if (!/^\d{4}$/.test(cleanPin)) {
      throw new AppError(400, 'DROPOFF_PIN_REQUIRED', 'Enter the customer 4-digit drop-off PIN.');
    }
    const candidateHash = await hashDropoffPin(env, dispatchId, cleanPin);
    if (!(await timingSafeEqualStr(candidateHash, dispatch.dropoff_pin_hash))) {
      await env.DB.prepare(
        `UPDATE delivery_dispatches SET pin_attempts = pin_attempts + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`
      )
        .bind(nowIso, dispatchId, principal.tenantId)
        .run();
      throw new AppError(400, 'INVALID_DROPOFF_PIN', 'Incorrect customer drop-off PIN.');
    }
  }

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE delivery_dispatches
       SET status = 'delivered', delivered_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nowIso, nowIso, dispatchId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'delivery.dispatch_delivered',
      resourceType: 'delivery_dispatch',
      resourceId: dispatchId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { verifiedBy, overrideReason: input.overrideReason || undefined },
    }),
  ]);

  return { id: dispatchId, status: 'delivered', verifiedBy, deliveredAt: nowIso };
}

export async function listDeliveryDispatches(env: AppEnv, tenantId: TenantId, limit = 50) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const res = await env.DB.prepare(
    `SELECT d.id, d.order_id, o.order_ref, d.zone_id, d.zone_name, d.delivery_fee_kes,
            d.customer_name, d.customer_phone, d.dropoff_address,
            d.rider_name, d.rider_phone, d.pin_attempts, d.status, d.failure_reason,
            d.assigned_at, d.picked_up_at, d.delivered_at, d.created_at
     FROM delivery_dispatches d
     JOIN orders o ON o.id = d.order_id
     WHERE d.tenant_id = ?
     ORDER BY d.created_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<Record<string, unknown>>();
  return res.results;
}

// ===========================================================================
// B2. Promo Codes, Scheduled Happy-Hour / Tier Pricing & Gift Vouchers
// ===========================================================================
export async function createPromoRule(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    code: string;
    title: string;
    ruleType: 'promo_code' | 'happy_hour' | 'tier_discount';
    discountType: 'percent_bps' | 'fixed_minor';
    discountValue: number;
    minOrderKes: number;
    maxDiscountKes: number;
    daysOfWeekCsv: string;
    startHourUtc: number;
    endHourUtc: number;
    startsAt?: string;
    endsAt?: string;
    maxUses: number;
    active: boolean;
  },
  meta: RequestMeta
) {
  if (input.ruleType === 'promo_code' && input.code.trim().length < 3) {
    throw new AppError(400, 'PROMO_CODE_REQUIRED', 'Promo code rules must specify a code (at least 3 characters).');
  }
  if (input.discountType === 'percent_bps' && input.discountValue > 9000) {
    throw new AppError(400, 'DISCOUNT_TOO_HIGH', 'Percentage discount cannot exceed 90% (9000 bps).');
  }

  const id = genId('prm');
  const cleanCode = input.code.trim().toUpperCase();
  const startsAt = input.startsAt?.trim() || null;
  const endsAt = input.endsAt?.trim() || null;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO promo_rules (
        id, tenant_id, code, title, rule_type, discount_type, discount_value,
        min_order_kes, max_discount_kes, days_of_week_csv, start_hour_utc, end_hour_utc,
        starts_at, ends_at, max_uses, used_count, active, created_by_staff_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      cleanCode,
      input.title,
      input.ruleType,
      input.discountType,
      input.discountValue,
      input.minOrderKes,
      input.maxDiscountKes,
      input.daysOfWeekCsv,
      input.startHourUtc,
      input.endHourUtc,
      startsAt,
      endsAt,
      input.maxUses,
      input.active ? 1 : 0,
      principal.staffId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'pricing.promo_rule_created',
      resourceType: 'promo_rule',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { code: cleanCode, ruleType: input.ruleType, discountType: input.discountType, discountValue: input.discountValue },
    }),
  ]);

  return { id, code: cleanCode, title: input.title, ruleType: input.ruleType, active: input.active };
}

export async function listPromoRules(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT * FROM promo_rules WHERE tenant_id = ? ORDER BY active DESC, created_at DESC LIMIT 100`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();
  return res.results;
}

interface PromoRuleRow {
  id: string;
  code: string;
  title: string;
  rule_type: 'promo_code' | 'happy_hour' | 'tier_discount';
  discount_type: 'percent_bps' | 'fixed_minor';
  discount_value: number;
  min_order_kes: number;
  max_discount_kes: number;
  days_of_week_csv: string;
  start_hour_utc: number;
  end_hour_utc: number;
  starts_at: string | null;
  ends_at: string | null;
  max_uses: number;
  used_count: number;
  active: number;
}

function isWithinHourWindow(hour: number, startHour: number, endHour: number): boolean {
  if (startHour <= endHour) {
    return hour >= startHour && hour <= endHour;
  }
  // Overnight wrap (e.g. 21:00 to 02:00 UTC)
  return hour >= startHour || hour <= endHour;
}

function computeRuleDiscount(rule: PromoRuleRow, baseAmount: number): number {
  let raw =
    rule.discount_type === 'percent_bps'
      ? Math.floor((baseAmount * rule.discount_value) / 10_000)
      : rule.discount_value;
  if (rule.max_discount_kes > 0) {
    raw = Math.min(raw, rule.max_discount_kes);
  }
  return Math.max(0, Math.min(raw, baseAmount));
}

export async function calculateServerPricingQuote(
  env: AppEnv,
  tenantId: TenantId,
  input: {
    subtotalKes: number;
    promoCode: string;
    deliveryZoneId?: string;
    atUtcIso?: string;
  }
) {
  const evalDate = input.atUtcIso ? new Date(input.atUtcIso) : new Date();
  if (Number.isNaN(evalDate.getTime())) {
    throw new AppError(400, 'INVALID_TIMESTAMP', 'Invalid evaluation timestamp.');
  }
  const nowIso = evalDate.toISOString();
  const utcDay = String(evalDate.getUTCDay());
  const utcHour = evalDate.getUTCHours();

  const rulesRes = await env.DB.prepare(
    `SELECT * FROM promo_rules WHERE tenant_id = ? AND active = 1`
  )
    .bind(tenantId)
    .all<PromoRuleRow>();

  const cleanCode = input.promoCode.trim().toUpperCase();
  const appliedRules: Array<{ id: string; title: string; ruleType: string; code: string; discountKes: number }> = [];

  // 1. Best automatic happy_hour / tier_discount rule
  let bestAuto: { rule: PromoRuleRow; discountKes: number } | null = null;
  let matchedPromo: PromoRuleRow | null = null;

  for (const r of rulesRes.results) {
    if (input.subtotalKes < r.min_order_kes) continue;
    if (r.max_uses > 0 && r.used_count >= r.max_uses) continue;
    if (r.starts_at && nowIso < r.starts_at) continue;
    if (r.ends_at && nowIso > r.ends_at) continue;

    const allowedDays = r.days_of_week_csv.split(',').map((d) => d.trim());
    if (!allowedDays.includes(utcDay)) continue;
    if (!isWithinHourWindow(utcHour, r.start_hour_utc, r.end_hour_utc)) continue;

    if (r.rule_type === 'promo_code') {
      if (cleanCode && r.code.toUpperCase() === cleanCode) {
        matchedPromo = r;
      }
    } else {
      const disc = computeRuleDiscount(r, input.subtotalKes);
      if (disc > 0 && (!bestAuto || disc > bestAuto.discountKes)) {
        bestAuto = { rule: r, discountKes: disc };
      }
    }
  }

  let remaining = input.subtotalKes;
  let totalDiscountKes = 0;

  if (bestAuto) {
    remaining -= bestAuto.discountKes;
    totalDiscountKes += bestAuto.discountKes;
    appliedRules.push({
      id: bestAuto.rule.id,
      title: bestAuto.rule.title,
      ruleType: bestAuto.rule.rule_type,
      code: bestAuto.rule.code,
      discountKes: bestAuto.discountKes,
    });
  }

  if (cleanCode && !matchedPromo) {
    throw new AppError(404, 'PROMO_CODE_INVALID', `Promo code '${cleanCode}' is invalid, expired, or does not apply.`);
  }

  if (matchedPromo && remaining > 0) {
    const promoDisc = computeRuleDiscount(matchedPromo, remaining);
    if (promoDisc > 0) {
      remaining -= promoDisc;
      totalDiscountKes += promoDisc;
      appliedRules.push({
        id: matchedPromo.id,
        title: matchedPromo.title,
        ruleType: matchedPromo.rule_type,
        code: matchedPromo.code,
        discountKes: promoDisc,
      });
    }
  }

  let deliveryFeeKes = 0;
  let deliveryZoneName = '';
  if (input.deliveryZoneId && input.deliveryZoneId.trim()) {
    const zone = await env.DB.prepare(
      `SELECT zone_name, delivery_fee_kes FROM delivery_zones WHERE id = ? AND tenant_id = ? AND active = 1 LIMIT 1`
    )
      .bind(input.deliveryZoneId.trim(), tenantId)
      .first<{ zone_name: string; delivery_fee_kes: number }>();
    if (!zone) {
      throw new AppError(404, 'DELIVERY_ZONE_NOT_FOUND', 'Delivery zone not found or inactive.');
    }
    deliveryFeeKes = zone.delivery_fee_kes;
    deliveryZoneName = zone.zone_name;
  }

  const netPayableKes = Math.max(0, remaining) + deliveryFeeKes;

  return {
    evaluatedAtUtc: nowIso,
    subtotalKes: input.subtotalKes,
    totalDiscountKes,
    deliveryFeeKes,
    deliveryZoneName,
    netPayableKes,
    appliedRules,
  };
}

export async function createGiftVoucher(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    code?: string;
    recipientName: string;
    recipientPhone: string;
    initialBalanceKes: number;
    expiresAt?: string;
  },
  meta: RequestMeta
) {
  const id = genId('vch');
  const code = (input.code?.trim().toUpperCase() || generateVoucherCode()).slice(0, 32);
  const expiresAt = input.expiresAt?.trim() || null;

  const dup = await env.DB.prepare(
    `SELECT id FROM gift_vouchers WHERE tenant_id = ? AND UPPER(code) = ? LIMIT 1`
  )
    .bind(principal.tenantId, code)
    .first<{ id: string }>();
  if (dup) {
    throw new AppError(409, 'VOUCHER_CODE_EXISTS', `Gift voucher code '${code}' already exists.`);
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO gift_vouchers (
        id, tenant_id, code, recipient_name, recipient_phone,
        initial_balance_kes, remaining_balance_kes, status, expires_at, issued_by_staff_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      code,
      input.recipientName,
      input.recipientPhone,
      input.initialBalanceKes,
      input.initialBalanceKes,
      expiresAt,
      principal.staffId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'pricing.voucher_issued',
      resourceType: 'gift_voucher',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { code, initialBalanceKes: input.initialBalanceKes, recipientName: input.recipientName },
    }),
  ]);

  return {
    id,
    code,
    recipientName: input.recipientName,
    initialBalanceKes: input.initialBalanceKes,
    remainingBalanceKes: input.initialBalanceKes,
    status: 'active',
    expiresAt,
  };
}

export async function listGiftVouchers(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT * FROM gift_vouchers WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();
  return res.results;
}

export async function redeemGiftVoucherOnOrder(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { orderId: string; voucherCode: string; amountKes?: number },
  meta: RequestMeta
) {
  const [order, voucher] = await Promise.all([
    env.DB.prepare(
      `SELECT id, order_ref, total_kes, paid_kes, status
       FROM orders
       WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
      .bind(input.orderId, principal.tenantId)
      .first<{ id: string; order_ref: string; total_kes: number; paid_kes: number; status: string }>(),
    env.DB.prepare(
      `SELECT * FROM gift_vouchers
       WHERE tenant_id = ? AND UPPER(code) = ? LIMIT 1`
    )
      .bind(principal.tenantId, input.voucherCode.trim().toUpperCase())
      .first<{
        id: string;
        code: string;
        remaining_balance_kes: number;
        status: string;
        expires_at: string | null;
      }>(),
  ]);

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found.');
  }
  if (order.status === 'voided' || order.status === 'cancelled') {
    throw new AppError(409, 'ORDER_NOT_PAYABLE', `Cannot apply voucher to a ${order.status} order.`);
  }
  const balanceDue = Math.max(0, order.total_kes - order.paid_kes);
  if (balanceDue <= 0) {
    throw new AppError(409, 'ORDER_ALREADY_PAID', 'Order is already fully paid.');
  }
  if (!voucher) {
    throw new AppError(404, 'VOUCHER_NOT_FOUND', 'Gift voucher code was not found.');
  }
  if (voucher.status !== 'active' || voucher.remaining_balance_kes <= 0) {
    throw new AppError(409, 'VOUCHER_INACTIVE', 'Gift voucher has already been redeemed or voided.');
  }
  const nowIso = new Date().toISOString();
  if (voucher.expires_at && nowIso > voucher.expires_at) {
    throw new AppError(409, 'VOUCHER_EXPIRED', 'Gift voucher has expired.');
  }

  const requested = input.amountKes ?? balanceDue;
  const applyAmount = Math.min(requested, balanceDue, voucher.remaining_balance_kes);
  if (applyAmount <= 0) {
    throw new AppError(400, 'INVALID_REDEMPTION_AMOUNT', 'Voucher redemption amount must be greater than zero.');
  }

  const nextVoucherBalance = voucher.remaining_balance_kes - applyAmount;
  const nextVoucherStatus = nextVoucherBalance === 0 ? 'redeemed' : 'active';
  const nextOrderPaid = order.paid_kes + applyAmount;
  const fullyPaid = nextOrderPaid >= order.total_kes;
  const nextOrderStatus = fullyPaid && order.status === 'pending_payment' ? 'paid' : order.status;

  const redemptionId = genId('vred');
  const ledgerId = genId('led');
  const providerReceipt = `VCH-${voucher.code}-${redemptionId.slice(-6).toUpperCase()}`;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE gift_vouchers
       SET remaining_balance_kes = ?, status = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND remaining_balance_kes >= ?`
    ).bind(nextVoucherBalance, nextVoucherStatus, nowIso, voucher.id, principal.tenantId, applyAmount),
    env.DB.prepare(
      `INSERT INTO voucher_redemptions (id, tenant_id, voucher_id, order_id, amount_kes, actor_staff_id)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(redemptionId, principal.tenantId, voucher.id, order.id, applyAmount, principal.staffId),
    env.DB.prepare(
      `INSERT INTO payment_ledger (
        id, tenant_id, order_id, entry_type, direction, expected_amount_kes, amount_kes,
        provider_receipt, idempotency_key, verified_by_server, actor_staff_id, note, created_at
      ) VALUES (?, ?, ?, 'bar_credit_adjustment', 'credit', ?, ?, ?, ?, 1, ?, ?, ?)`
    ).bind(
      ledgerId,
      principal.tenantId,
      order.id,
      balanceDue,
      applyAmount,
      providerReceipt,
      `voucher:${redemptionId}`,
      principal.staffId,
      `Gift voucher redeemed (${voucher.code})`,
      nowIso
    ),
    env.DB.prepare(
      `UPDATE orders
       SET paid_kes = ?, status = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextOrderPaid, nextOrderStatus, nowIso, order.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'pricing.voucher_redeemed',
      resourceType: 'gift_voucher',
      resourceId: voucher.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        voucherCode: voucher.code,
        orderId: order.id,
        orderRef: order.order_ref,
        appliedKes: applyAmount,
        remainingVoucherKes: nextVoucherBalance,
        orderFullyPaid: fullyPaid,
      },
    }),
  ]);

  if (fullyPaid) {
    await creditSettledOrderAttribution(env, principal.tenantId, order.id);
  }

  return {
    redemptionId,
    voucherCode: voucher.code,
    appliedKes: applyAmount,
    remainingVoucherBalanceKes: nextVoucherBalance,
    voucherStatus: nextVoucherStatus,
    orderId: order.id,
    orderPaidKes: nextOrderPaid,
    orderBalanceDueKes: Math.max(0, order.total_kes - nextOrderPaid),
    orderStatus: nextOrderStatus,
  };
}

// ===========================================================================
// B3. Owner Purchase Approval Limits (Maker-Checker) & Fixed Asset Register
// ===========================================================================
export async function getApprovalPolicy(env: AppEnv, tenantId: TenantId) {
  const row = await env.DB.prepare(
    `SELECT po_maker_checker_threshold_kes, expense_approval_threshold_kes, updated_at
     FROM tenant_approval_policies
     WHERE tenant_id = ? LIMIT 1`
  )
    .bind(tenantId)
    .first<{
      po_maker_checker_threshold_kes: number;
      expense_approval_threshold_kes: number;
      updated_at: string;
    }>();

  return {
    poMakerCheckerThresholdKes: row?.po_maker_checker_threshold_kes ?? 0,
    expenseApprovalThresholdKes: row?.expense_approval_threshold_kes ?? 0,
    updatedAt: row?.updated_at ?? null,
  };
}

export async function upsertApprovalPolicy(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { poMakerCheckerThresholdKes: number; expenseApprovalThresholdKes: number },
  meta: RequestMeta
) {
  if (!['venue_owner', 'super_admin'].includes(principal.role)) {
    throw new AppError(403, 'OWNER_ONLY', 'Only the business owner can configure purchase approval thresholds.');
  }
  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tenant_approval_policies (
        tenant_id, po_maker_checker_threshold_kes, expense_approval_threshold_kes, updated_by_staff_id, updated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        po_maker_checker_threshold_kes = excluded.po_maker_checker_threshold_kes,
        expense_approval_threshold_kes = excluded.expense_approval_threshold_kes,
        updated_by_staff_id = excluded.updated_by_staff_id,
        updated_at = excluded.updated_at`
    ).bind(
      principal.tenantId,
      input.poMakerCheckerThresholdKes,
      input.expenseApprovalThresholdKes,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'approvals.policy_updated',
      resourceType: 'approval_policy',
      resourceId: principal.tenantId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: input,
    }),
  ]);

  return {
    poMakerCheckerThresholdKes: input.poMakerCheckerThresholdKes,
    expenseApprovalThresholdKes: input.expenseApprovalThresholdKes,
    updatedAt: nowIso,
  };
}

export async function listPurchaseApprovalRequests(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT r.*, su.full_name AS requested_by_name, du.full_name AS decided_by_name
     FROM purchase_approval_requests r
     LEFT JOIN staff_users su ON su.id = r.requested_by_staff_id
     LEFT JOIN staff_users du ON du.id = r.decided_by_staff_id
     WHERE r.tenant_id = ?
     ORDER BY CASE r.status WHEN 'pending_owner' THEN 0 ELSE 1 END, r.created_at DESC
     LIMIT 100`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();
  return res.results;
}

export async function decidePurchaseApprovalRequest(
  env: AppEnv,
  principal: AuthPrincipal,
  approvalId: string,
  input: { decision: 'approve' | 'reject'; decisionNote: string },
  meta: RequestMeta
) {
  if (!['venue_owner', 'super_admin'].includes(principal.role)) {
    throw new AppError(403, 'OWNER_ONLY', 'Only the business owner can approve or reject purchase approval requests.');
  }

  const reqRow = await env.DB.prepare(
    `SELECT * FROM purchase_approval_requests WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(approvalId, principal.tenantId)
    .first<{
      id: string;
      resource_type: 'purchase_order' | 'expense';
      resource_id: string;
      reference_label: string;
      requested_amount_kes: number;
      requested_by_staff_id: string;
      status: string;
    }>();

  if (!reqRow) {
    throw new AppError(404, 'APPROVAL_REQUEST_NOT_FOUND', 'Purchase approval request was not found.');
  }
  if (reqRow.status !== 'pending_owner') {
    throw new AppError(409, 'APPROVAL_ALREADY_DECIDED', `Request has already been ${reqRow.status}.`);
  }
  if (reqRow.requested_by_staff_id === principal.staffId) {
    throw new AppError(403, 'MAKER_CHECKER_VIOLATION', 'Maker-checker rule: you cannot approve your own purchase request.');
  }

  const nextStatus = input.decision === 'approve' ? 'approved' : 'rejected';
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE purchase_approval_requests
       SET status = ?, decided_by_staff_id = ?, decision_note = ?, decided_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nextStatus, principal.staffId, input.decisionNote, nowIso, approvalId, principal.tenantId),
  ];

  if (reqRow.resource_type === 'purchase_order') {
    stmts.push(
      env.DB.prepare(
        `UPDATE purchase_orders
         SET approval_status = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(nextStatus, nowIso, reqRow.resource_id, principal.tenantId)
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `approvals.purchase_${nextStatus}`,
      resourceType: reqRow.resource_type,
      resourceId: reqRow.resource_id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        approvalId,
        referenceLabel: reqRow.reference_label,
        requestedAmountKes: reqRow.requested_amount_kes,
        decisionNote: input.decisionNote,
      },
    })
  );

  await env.DB.batch(stmts);
  return {
    id: approvalId,
    resourceType: reqRow.resource_type,
    resourceId: reqRow.resource_id,
    status: nextStatus,
    decidedAt: nowIso,
  };
}

export async function createFixedAsset(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    assetTag: string;
    name: string;
    category: string;
    serialNumber: string;
    location: string;
    purchaseDate: string;
    purchaseCostKes: number;
    salvageValueKes: number;
    usefulLifeMonths: number;
    status: 'active' | 'maintenance' | 'disposed';
    nextMaintenanceDate: string;
    warrantyExpiryDate: string;
    notes: string;
  },
  meta: RequestMeta
) {
  if (input.salvageValueKes > input.purchaseCostKes) {
    throw new AppError(400, 'INVALID_SALVAGE_VALUE', 'Salvage value cannot exceed original purchase cost.');
  }
  const dup = await env.DB.prepare(
    `SELECT id FROM fixed_assets WHERE tenant_id = ? AND UPPER(asset_tag) = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.assetTag.toUpperCase())
    .first<{ id: string }>();
  if (dup) {
    throw new AppError(409, 'ASSET_TAG_EXISTS', `Asset tag '${input.assetTag}' already exists.`);
  }

  const id = genId('ast');
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO fixed_assets (
        id, tenant_id, asset_tag, name, category, serial_number, location,
        purchase_date, purchase_cost_kes, salvage_value_kes, useful_life_months,
        status, next_maintenance_date, warranty_expiry_date, notes, created_by_staff_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      input.assetTag.toUpperCase(),
      input.name,
      input.category,
      input.serialNumber,
      input.location,
      input.purchaseDate,
      input.purchaseCostKes,
      input.salvageValueKes,
      input.usefulLifeMonths,
      input.status,
      input.nextMaintenanceDate || null,
      input.warrantyExpiryDate || null,
      input.notes,
      principal.staffId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'assets.fixed_asset_created',
      resourceType: 'fixed_asset',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { assetTag: input.assetTag.toUpperCase(), name: input.name, purchaseCostKes: input.purchaseCostKes },
    }),
  ]);

  return { id, assetTag: input.assetTag.toUpperCase(), name: input.name };
}

export async function updateFixedAsset(
  env: AppEnv,
  principal: AuthPrincipal,
  assetId: string,
  input: {
    location?: string;
    status?: 'active' | 'maintenance' | 'disposed';
    nextMaintenanceDate?: string;
    warrantyExpiryDate?: string;
    notes?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM fixed_assets WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(assetId, principal.tenantId)
    .first<Record<string, unknown>>();
  if (!existing) {
    throw new AppError(404, 'FIXED_ASSET_NOT_FOUND', 'Fixed asset was not found.');
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE fixed_assets
       SET location = ?, status = ?, next_maintenance_date = ?, warranty_expiry_date = ?, notes = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      input.location ?? String(existing.location ?? ''),
      input.status ?? String(existing.status ?? 'active'),
      input.nextMaintenanceDate !== undefined ? input.nextMaintenanceDate || null : (existing.next_maintenance_date ?? null),
      input.warrantyExpiryDate !== undefined ? input.warrantyExpiryDate || null : (existing.warranty_expiry_date ?? null),
      input.notes ?? String(existing.notes ?? ''),
      nowIso,
      assetId,
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'assets.fixed_asset_updated',
      resourceType: 'fixed_asset',
      resourceId: assetId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: input,
    }),
  ]);

  return { id: assetId, status: input.status ?? String(existing.status ?? 'active'), updatedAt: nowIso };
}

export async function listFixedAssets(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT * FROM fixed_assets WHERE tenant_id = ? ORDER BY status ASC, created_at DESC LIMIT 200`
  )
    .bind(tenantId)
    .all<{
      id: string;
      asset_tag: string;
      name: string;
      category: string;
      serial_number: string;
      location: string;
      purchase_date: string;
      purchase_cost_kes: number;
      salvage_value_kes: number;
      useful_life_months: number;
      status: string;
      next_maintenance_date: string | null;
      warranty_expiry_date: string | null;
      notes: string;
      created_at: string;
    }>();

  const nowMs = Date.now();
  let totalCostKes = 0;
  let totalNetBookValueKes = 0;
  let maintenanceDueCount = 0;
  let warrantyExpiringCount = 0;

  const assets = res.results.map((a) => {
    const purchaseMs = Date.parse(`${a.purchase_date}T00:00:00Z`);
    const elapsedMonths = Number.isFinite(purchaseMs)
      ? Math.max(0, Math.floor((nowMs - purchaseMs) / (30.4375 * 86_400_000)))
      : 0;
    const depreciableBase = Math.max(0, a.purchase_cost_kes - a.salvage_value_kes);
    const monthlyDepreciationKes = Math.round(depreciableBase / Math.max(1, a.useful_life_months));
    const cappedMonths = Math.min(elapsedMonths, a.useful_life_months);
    const accumulatedDepreciationKes =
      cappedMonths >= a.useful_life_months ? depreciableBase : Math.min(depreciableBase, monthlyDepreciationKes * cappedMonths);
    const netBookValueKes = Math.max(a.salvage_value_kes, a.purchase_cost_kes - accumulatedDepreciationKes);

    const maintenanceDueSoon = a.status !== 'disposed' && isDateWithinDays(a.next_maintenance_date, 30, nowMs);
    const warrantyExpiringSoon = a.status !== 'disposed' && isDateWithinDays(a.warranty_expiry_date, 30, nowMs);

    if (a.status !== 'disposed') {
      totalCostKes += a.purchase_cost_kes;
      totalNetBookValueKes += netBookValueKes;
      if (maintenanceDueSoon) maintenanceDueCount += 1;
      if (warrantyExpiringSoon) warrantyExpiringCount += 1;
    }

    return {
      ...a,
      elapsedMonths,
      monthlyDepreciationKes,
      accumulatedDepreciationKes,
      netBookValueKes,
      maintenanceDueSoon,
      warrantyExpiringSoon,
    };
  });

  return {
    summary: {
      assetCount: assets.length,
      totalCostKes,
      totalNetBookValueKes,
      totalAccumulatedDepreciationKes: Math.max(0, totalCostKes - totalNetBookValueKes),
      maintenanceDueCount,
      warrantyExpiringCount,
    },
    assets,
  };
}

// ===========================================================================
// B4. Staff Leave Requests & Employment Contract / Compliance Documents
// ===========================================================================
export async function requestStaffLeave(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    staffId?: string;
    leaveType: 'annual' | 'sick' | 'compassionate' | 'maternity' | 'paternity' | 'unpaid';
    startDate: string;
    endDate: string;
    daysCount: number;
    reason: string;
  },
  meta: RequestMeta
) {
  if (input.endDate < input.startDate) {
    throw new AppError(400, 'INVALID_LEAVE_RANGE', 'Leave end date cannot be earlier than start date.');
  }

  const targetStaffId =
    input.staffId && input.staffId.trim() && ['venue_owner', 'manager', 'super_admin'].includes(principal.role)
      ? input.staffId.trim()
      : principal.staffId;

  const staff = await env.DB.prepare(
    `SELECT id, full_name FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(targetStaffId, principal.tenantId)
    .first<{ id: string; full_name: string }>();
  if (!staff) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff member was not found in this business.');
  }

  const id = genId('lvr');
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO staff_leave_requests (
        id, tenant_id, staff_id, leave_type, start_date, end_date, days_count, reason, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    ).bind(id, principal.tenantId, staff.id, input.leaveType, input.startDate, input.endDate, input.daysCount, input.reason),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'hr.leave_requested',
      resourceType: 'staff_leave',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { staffId: staff.id, leaveType: input.leaveType, startDate: input.startDate, endDate: input.endDate, daysCount: input.daysCount },
    }),
  ]);

  return {
    id,
    staffId: staff.id,
    staffName: staff.full_name,
    leaveType: input.leaveType,
    startDate: input.startDate,
    endDate: input.endDate,
    daysCount: input.daysCount,
    status: 'pending',
  };
}

export async function listStaffLeaveRequests(env: AppEnv, principal: AuthPrincipal) {
  const isManager = ['venue_owner', 'manager', 'super_admin'].includes(principal.role);
  const res = isManager
    ? await env.DB.prepare(
        `SELECT lr.*, su.full_name AS staff_name, su.role AS staff_role, ru.full_name AS reviewed_by_name
         FROM staff_leave_requests lr
         JOIN staff_users su ON su.id = lr.staff_id
         LEFT JOIN staff_users ru ON ru.id = lr.reviewed_by_staff_id
         WHERE lr.tenant_id = ?
         ORDER BY CASE lr.status WHEN 'pending' THEN 0 ELSE 1 END, lr.start_date DESC
         LIMIT 100`
      )
        .bind(principal.tenantId)
        .all<Record<string, unknown>>()
    : await env.DB.prepare(
        `SELECT lr.*, su.full_name AS staff_name, su.role AS staff_role, ru.full_name AS reviewed_by_name
         FROM staff_leave_requests lr
         JOIN staff_users su ON su.id = lr.staff_id
         LEFT JOIN staff_users ru ON ru.id = lr.reviewed_by_staff_id
         WHERE lr.tenant_id = ? AND lr.staff_id = ?
         ORDER BY lr.start_date DESC
         LIMIT 50`
      )
        .bind(principal.tenantId, principal.staffId)
        .all<Record<string, unknown>>();
  return res.results;
}

export async function decideStaffLeaveRequest(
  env: AppEnv,
  principal: AuthPrincipal,
  leaveId: string,
  input: { decision: 'approved' | 'rejected' | 'cancelled'; reviewNote: string },
  meta: RequestMeta
) {
  const leave = await env.DB.prepare(
    `SELECT id, staff_id, status FROM staff_leave_requests WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(leaveId, principal.tenantId)
    .first<{ id: string; staff_id: string; status: string }>();

  if (!leave) {
    throw new AppError(404, 'LEAVE_REQUEST_NOT_FOUND', 'Leave request was not found.');
  }
  if (leave.status !== 'pending') {
    throw new AppError(409, 'LEAVE_ALREADY_DECIDED', `Leave request is already ${leave.status}.`);
  }

  if (input.decision === 'cancelled') {
    const canCancel =
      leave.staff_id === principal.staffId || ['venue_owner', 'manager', 'super_admin'].includes(principal.role);
    if (!canCancel) {
      throw new AppError(403, 'FORBIDDEN', 'You can only cancel your own leave request.');
    }
  } else {
    if (!['venue_owner', 'manager', 'super_admin'].includes(principal.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Only a manager or owner can approve or reject staff leave.');
    }
    if (leave.staff_id === principal.staffId && principal.role !== 'venue_owner' && principal.role !== 'super_admin') {
      throw new AppError(403, 'MAKER_CHECKER_VIOLATION', 'Managers cannot approve their own leave request.');
    }
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE staff_leave_requests
       SET status = ?, reviewed_by_staff_id = ?, review_note = ?, reviewed_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(input.decision, principal.staffId, input.reviewNote, nowIso, leaveId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: `hr.leave_${input.decision}`,
      resourceType: 'staff_leave',
      resourceId: leaveId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { staffId: leave.staff_id, reviewNote: input.reviewNote },
    }),
  ]);

  return { id: leaveId, status: input.decision, reviewedAt: nowIso };
}

export async function createStaffDocument(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    staffId: string;
    docType: 'employment_contract' | 'national_id' | 'tax_pin' | 'food_handler_cert' | 'license' | 'other';
    title: string;
    documentRef: string;
    issuedDate: string;
    expiryDate: string;
    fileUrl: string;
    notes: string;
  },
  meta: RequestMeta
) {
  const staff = await env.DB.prepare(
    `SELECT id, full_name FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(input.staffId, principal.tenantId)
    .first<{ id: string; full_name: string }>();
  if (!staff) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff member was not found.');
  }

  const id = genId('sdoc');
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO staff_documents (
        id, tenant_id, staff_id, doc_type, title, document_ref,
        issued_date, expiry_date, file_url, notes, uploaded_by_staff_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      staff.id,
      input.docType,
      input.title,
      input.documentRef,
      input.issuedDate || null,
      input.expiryDate || null,
      input.fileUrl,
      input.notes,
      principal.staffId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'hr.staff_document_added',
      resourceType: 'staff_document',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { staffId: staff.id, docType: input.docType, title: input.title, expiryDate: input.expiryDate || null },
    }),
  ]);

  return { id, staffId: staff.id, staffName: staff.full_name, docType: input.docType, title: input.title };
}

export async function listStaffDocuments(env: AppEnv, tenantId: TenantId, staffId?: string) {
  const res = staffId
    ? await env.DB.prepare(
        `SELECT d.*, su.full_name AS staff_name, su.role AS staff_role
         FROM staff_documents d
         JOIN staff_users su ON su.id = d.staff_id
         WHERE d.tenant_id = ? AND d.staff_id = ?
         ORDER BY d.expiry_date ASC, d.created_at DESC
         LIMIT 200`
      )
        .bind(tenantId, staffId)
        .all<Record<string, unknown>>()
    : await env.DB.prepare(
        `SELECT d.*, su.full_name AS staff_name, su.role AS staff_role
         FROM staff_documents d
         JOIN staff_users su ON su.id = d.staff_id
         WHERE d.tenant_id = ?
         ORDER BY d.expiry_date ASC, d.created_at DESC
         LIMIT 200`
      )
        .bind(tenantId)
        .all<Record<string, unknown>>();

  const nowMs = Date.now();
  let expiredCount = 0;
  let expiringWithin30DaysCount = 0;

  const documents = res.results.map((doc) => {
    const exp = typeof doc.expiry_date === 'string' ? doc.expiry_date : null;
    const expired = isDatePast(exp, nowMs);
    const expiringSoon = !expired && isDateWithinDays(exp, 30, nowMs);
    if (expired) expiredCount += 1;
    if (expiringSoon) expiringWithin30DaysCount += 1;
    return {
      ...doc,
      expired,
      expiringSoon,
    };
  });

  return {
    summary: {
      totalDocuments: documents.length,
      expiredCount,
      expiringWithin30DaysCount,
    },
    documents,
  };
}
