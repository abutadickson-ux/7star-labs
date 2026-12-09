import {
  asTenantId,
  normalizePhoneE164,
  type AuthPrincipal,
  type ReservationStatus,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { randomHex } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { getTenantClientOrigin, type PublicTenantRow } from './domainService.ts';
import { issueDoorPass } from './doorService.ts';

export interface ReservationRow {
  id: string;
  tenant_id: string;
  reservation_code: string;
  guest_id: string | null;
  guest_name: string;
  guest_phone: string;
  zone_name: string;
  table_label: string;
  reservation_date: string;
  time_slot: string;
  party_size: number;
  bottle_package: string;
  deposit_required_kes: number;
  deposit_paid_kes: number;
  status: ReservationStatus;
  door_pass_id: string | null;
  special_requests: string;
  handled_by_staff_id: string | null;
  created_at: string;
  updated_at: string;
}

export async function createReservation(
  env: AppEnv,
  tenant: PublicTenantRow,
  input: {
    guestName: string;
    guestPhone: string;
    zoneName: string;
    tableLabel: string;
    reservationDate: string;
    timeSlot: string;
    partySize: number;
    bottlePackage: string;
    depositRequiredKes: number;
    specialRequests: string;
  },
  actor: AuthPrincipal | null,
  meta: RequestMeta
) {
  if (!actor) {
    const rl = await checkRateLimit(env.RATE_LIMIT_KV, `pub_res:${meta.ipHash}`, 12, 60);
    if (!rl.allowed) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many booking requests. Please wait a minute and try again.');
    }
  }

  const tenantId = asTenantId(tenant.id);
  const phoneE164 = normalizePhoneE164(input.guestPhone);
  if (phoneE164.length < 9) {
    throw new AppError(400, 'INVALID_PHONE', 'Enter a valid mobile number (e.g. 0712345678).');
  }

  // Validate requested zone belongs to this venue (if venue defines zones)
  const zonesRes = await env.DB.prepare(
    `SELECT id, name, capacity, tables_csv FROM venue_zones WHERE tenant_id = ?`
  )
    .bind(tenantId)
    .all<{ id: string; name: string; capacity: number; tables_csv: string }>();

  let matchedZone = zonesRes.results.find((z) => z.name.toLowerCase() === input.zoneName.trim().toLowerCase());
  if (zonesRes.results.length > 0 && !matchedZone) {
    throw new AppError(
      422,
      'INVALID_ZONE',
      `Zone '${input.zoneName}' is not available at ${tenant.business_name}. Available zones: ${zonesRes.results.map((z) => z.name).join(', ')}.`
    );
  }

  // Prevent double-booking the exact same explicit table on the same date + slot
  const requestedTable = input.tableLabel.trim();
  if (requestedTable) {
    const conflict = await env.DB.prepare(
      `SELECT id, reservation_code
       FROM reservations
       WHERE tenant_id = ? AND reservation_date = ? AND time_slot = ? AND LOWER(table_label) = LOWER(?)
         AND status IN ('pending', 'confirmed', 'seated')
       LIMIT 1`
    )
      .bind(tenantId, input.reservationDate, input.timeSlot, requestedTable)
      .first<{ id: string; reservation_code: string }>();
    if (conflict) {
      throw new AppError(
        409,
        'TABLE_ALREADY_RESERVED',
        `Table '${requestedTable}' is already booked for ${input.reservationDate} at ${input.timeSlot}.`
      );
    }
  }

  const guest = await env.DB.prepare(`SELECT id FROM guests WHERE tenant_id = ? AND phone_e164 = ? LIMIT 1`)
    .bind(tenantId, phoneE164)
    .first<{ id: string }>();

  const id = `res_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const reservationCode = `RSV-${randomHex(3).toUpperCase()}`;
  const nowIso = new Date().toISOString();
  const canonicalZoneName = matchedZone?.name ?? input.zoneName.trim();
  const initialStatus: ReservationStatus = actor ? 'confirmed' : 'pending';

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO reservations (
        id, tenant_id, reservation_code, guest_id, guest_name, guest_phone, zone_name, table_label,
        reservation_date, time_slot, party_size, bottle_package, deposit_required_kes, deposit_paid_kes,
        status, special_requests, handled_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      tenantId,
      reservationCode,
      guest?.id ?? null,
      input.guestName,
      phoneE164,
      canonicalZoneName,
      requestedTable,
      input.reservationDate,
      input.timeSlot,
      input.partySize,
      input.bottlePackage,
      actor ? input.depositRequiredKes : 0, // Public guests cannot forge custom deposit overrides; venue staff controls deposits
      initialStatus,
      input.specialRequests,
      actor?.staffId ?? null,
      nowIso,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: actor?.staffId ?? null,
      actorRole: actor?.role ?? 'guest_public',
      action: 'reservation.created',
      resourceType: 'reservation',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        reservationCode,
        zoneName: canonicalZoneName,
        tableLabel: requestedTable,
        reservationDate: input.reservationDate,
        timeSlot: input.timeSlot,
        partySize: input.partySize,
      },
    }),
    buildOutboxStatement(env.DB, {
      tenantId,
      eventType: 'reservation.created',
      aggregateId: id,
      payload: {
        reservationId: id,
        reservationCode,
        guestName: input.guestName,
        zoneName: canonicalZoneName,
        tableLabel: requestedTable,
        reservationDate: input.reservationDate,
        timeSlot: input.timeSlot,
        partySize: input.partySize,
        bottlePackage: input.bottlePackage,
        status: initialStatus,
      },
    }),
  ]);

  const created = await env.DB.prepare(`SELECT * FROM reservations WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<ReservationRow>();

  const clientOrigin = getTenantClientOrigin(tenant, env.PLATFORM_BASE_DOMAIN ?? '7starlabs.com');
  return {
    reservation: created,
    manageUrl: `${clientOrigin}/reserve?code=${encodeURIComponent(reservationCode)}`,
  };
}

export async function listReservations(
  env: AppEnv,
  tenantId: TenantId,
  filters?: { date?: string; status?: string; limit?: number }
) {
  const safeLimit = Math.min(Math.max(filters?.limit ?? 80, 1), 200);
  const where: string[] = ['r.tenant_id = ?'];
  const binds: unknown[] = [tenantId];

  if (filters?.date) {
    where.push('r.reservation_date = ?');
    binds.push(filters.date);
  }
  if (filters?.status) {
    where.push('r.status = ?');
    binds.push(filters.status);
  }
  binds.push(safeLimit);

  const res = await env.DB.prepare(
    `SELECT r.*, dp.pass_code AS door_pass_code, dp.status AS door_pass_status
     FROM reservations r
     LEFT JOIN door_passes dp ON dp.id = r.door_pass_id
     WHERE ${where.join(' AND ')}
     ORDER BY r.reservation_date DESC, r.time_slot ASC, r.created_at DESC
     LIMIT ?`
  )
    .bind(...binds)
    .all();

  return res.results;
}

export async function updateReservation(
  env: AppEnv,
  principal: AuthPrincipal,
  reservationId: string,
  input: {
    status?: ReservationStatus;
    tableLabel?: string;
    depositPaidKes?: number;
    issueDoorPass?: boolean;
    specialRequests?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT * FROM reservations WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(reservationId, principal.tenantId)
    .first<ReservationRow>();

  if (!existing) {
    throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation was not found in this venue.');
  }

  const nextStatus = input.status ?? existing.status;
  const nextTable = input.tableLabel !== undefined ? input.tableLabel.trim() : existing.table_label;
  const nextDepositPaid = input.depositPaidKes !== undefined ? input.depositPaidKes : existing.deposit_paid_kes;
  const nextRequests = input.specialRequests !== undefined ? input.specialRequests : existing.special_requests;

  // Check table conflict if assigning a new active table
  if (
    nextTable &&
    nextTable.toLowerCase() !== existing.table_label.toLowerCase() &&
    (nextStatus === 'pending' || nextStatus === 'confirmed' || nextStatus === 'seated')
  ) {
    const conflict = await env.DB.prepare(
      `SELECT id FROM reservations
       WHERE tenant_id = ? AND id != ? AND reservation_date = ? AND time_slot = ? AND LOWER(table_label) = LOWER(?)
         AND status IN ('pending', 'confirmed', 'seated')
       LIMIT 1`
    )
      .bind(principal.tenantId, existing.id, existing.reservation_date, existing.time_slot, nextTable)
      .first<{ id: string }>();
    if (conflict) {
      throw new AppError(409, 'TABLE_ALREADY_RESERVED', `Table '${nextTable}' is already assigned to another booking.`);
    }
  }

  let issuedPass: Awaited<ReturnType<typeof issueDoorPass>> | null = null;
  let doorPassId = existing.door_pass_id;

  const shouldAutoIssuePass =
    !doorPassId && (input.issueDoorPass === true || (nextStatus === 'confirmed' && input.issueDoorPass !== false));

  if (shouldAutoIssuePass) {
    issuedPass = await issueDoorPass(
      env,
      principal,
      {
        guestName: existing.guest_name,
        guestPhone: existing.guest_phone,
        eventName: `${existing.zone_name} Booking ${existing.reservation_date} ${existing.time_slot}`,
        partySize: existing.party_size,
        boothCode: nextTable || existing.zone_name,
        expiresInHours: 48,
      },
      meta
    );
    doorPassId = issuedPass.id;
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE reservations
       SET status = ?, table_label = ?, deposit_paid_kes = ?, door_pass_id = ?, special_requests = ?,
           handled_by_staff_id = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(
      nextStatus,
      nextTable,
      nextDepositPaid,
      doorPassId,
      nextRequests,
      principal.staffId,
      nowIso,
      existing.id,
      principal.tenantId
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'reservation.updated',
      resourceType: 'reservation',
      resourceId: existing.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        reservationCode: existing.reservation_code,
        prevStatus: existing.status,
        nextStatus,
        tableLabel: nextTable,
        issuedDoorPassCode: issuedPass?.passCode ?? null,
      },
    }),
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: `reservation.${nextStatus}`,
      aggregateId: existing.id,
      payload: {
        reservationId: existing.id,
        reservationCode: existing.reservation_code,
        guestName: existing.guest_name,
        zoneName: existing.zone_name,
        tableLabel: nextTable,
        reservationDate: existing.reservation_date,
        timeSlot: existing.time_slot,
        status: nextStatus,
        doorPassCode: issuedPass?.passCode ?? null,
        qrPayloadUrl: issuedPass?.qrPayloadUrl ?? null,
      },
    }),
  ]);

  const updated = await env.DB.prepare(`SELECT * FROM reservations WHERE id = ? LIMIT 1`)
    .bind(existing.id)
    .first<ReservationRow>();

  return {
    reservation: updated,
    issuedDoorPass: issuedPass,
  };
}
