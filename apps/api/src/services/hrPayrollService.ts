import {
  normalizePhoneE164,
  type AuthPrincipal,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';
import { buildCsv } from './shiftReportService.ts';

export interface AttendanceShiftRow {
  id: string;
  tenant_id: string;
  staff_id: string;
  staff_name: string;
  staff_role: string;
  station_scope: string | null;
  status: 'open' | 'completed' | 'auto_closed';
  clock_in_at: string;
  clock_out_at: string | null;
  worked_minutes: number;
  clock_in_lat: number | null;
  clock_in_lng: number | null;
  distance_meters: number | null;
  geofence_status: 'verified_onsite' | 'outside_geofence' | 'gps_unavailable';
  device_label: string;
  notes: string;
  created_at: string;
}

export function computeHaversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * Computes exact integer KES Kenyan statutory payroll deductions:
 * - NSSF (6% capped at KES 4,320 employee + 4,320 employer match)
 * - SHIF (2.75% of gross, minimum KES 300)
 * - Affordable Housing Levy (1.5% employee + 1.5% employer match)
 * - KRA PAYE (progressive monthly bands after allowable NSSF/SHIF/AHL relief, minus KES 2,400 Personal Relief)
 */
export function computeKenyanStatutoryPayroll(
  grossPayKes: number,
  employmentType: 'monthly_salaried' | 'casual_daily',
  advanceDeductionKes = 0
) {
  const gross = Math.max(0, Math.round(grossPayKes));
  const advance = Math.max(0, Math.round(advanceDeductionKes));

  if (employmentType === 'casual_daily' || gross === 0) {
    const netPayKes = Math.max(0, gross - advance);
    return {
      grossPayKes: gross,
      nssfEmployeeKes: 0,
      nssfEmployerKes: 0,
      shifEmployeeKes: 0,
      ahlEmployeeKes: 0,
      ahlEmployerKes: 0,
      taxablePayKes: gross,
      payeKes: 0,
      advanceDeductionKes: Math.min(gross, advance),
      netPayKes,
      employerTotalCostKes: gross,
    };
  }

  const nssfEmployeeKes = Math.min(Math.round(gross * 0.06), 4320);
  const nssfEmployerKes = nssfEmployeeKes;
  const shifEmployeeKes = Math.max(300, Math.round(gross * 0.0275));
  const ahlEmployeeKes = Math.round(gross * 0.015);
  const ahlEmployerKes = ahlEmployeeKes;

  const taxablePayKes = Math.max(0, gross - nssfEmployeeKes - shifEmployeeKes - ahlEmployeeKes);

  let payeKes = 0;
  if (taxablePayKes > 24_000) {
    const b1 = Math.min(taxablePayKes, 24_000) * 0.1;
    const b2 = Math.max(0, Math.min(taxablePayKes, 32_333) - 24_000) * 0.25;
    const b3 = Math.max(0, Math.min(taxablePayKes, 500_000) - 32_333) * 0.3;
    const b4 = Math.max(0, Math.min(taxablePayKes, 800_000) - 500_000) * 0.325;
    const b5 = Math.max(0, taxablePayKes - 800_000) * 0.35;
    payeKes = Math.max(0, Math.round(b1 + b2 + b3 + b4 + b5 - 2_400));
  }

  const afterStatutory = Math.max(
    0,
    gross - nssfEmployeeKes - shifEmployeeKes - ahlEmployeeKes - payeKes
  );
  const effectiveAdvance = Math.min(afterStatutory, advance);
  const netPayKes = Math.max(0, afterStatutory - effectiveAdvance);
  const employerTotalCostKes = gross + nssfEmployerKes + ahlEmployerKes;

  return {
    grossPayKes: gross,
    nssfEmployeeKes,
    nssfEmployerKes,
    shifEmployeeKes,
    ahlEmployeeKes,
    ahlEmployerKes,
    taxablePayKes,
    payeKes,
    advanceDeductionKes: effectiveAdvance,
    netPayKes,
    employerTotalCostKes,
  };
}

export async function getMyAttendanceStatus(env: AppEnv, principal: AuthPrincipal) {
  const [activeShift, recentRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM staff_attendance_shifts
       WHERE tenant_id = ? AND staff_id = ? AND status = 'open'
       ORDER BY clock_in_at DESC LIMIT 1`
    )
      .bind(principal.tenantId, principal.staffId)
      .first<AttendanceShiftRow>(),
    env.DB.prepare(
      `SELECT * FROM staff_attendance_shifts
       WHERE tenant_id = ? AND staff_id = ?
       ORDER BY clock_in_at DESC LIMIT 12`
    )
      .bind(principal.tenantId, principal.staffId)
      .all<AttendanceShiftRow>(),
  ]);

  return {
    activeShift: activeShift ?? null,
    recentShifts: recentRes.results,
  };
}

export async function clockInStaffShift(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    latitude?: number;
    longitude?: number;
    strictGeofence: boolean;
    deviceLabel: string;
    notes: string;
  },
  meta: RequestMeta
) {
  const existingOpen = await env.DB.prepare(
    `SELECT id, clock_in_at FROM staff_attendance_shifts
     WHERE tenant_id = ? AND staff_id = ? AND status = 'open' LIMIT 1`
  )
    .bind(principal.tenantId, principal.staffId)
    .first<{ id: string; clock_in_at: string }>();

  if (existingOpen) {
    throw new AppError(
      409,
      'SHIFT_ALREADY_OPEN',
      `You are already clocked in since ${existingOpen.clock_in_at}. Clock out first before starting a new shift.`
    );
  }

  const venue = await env.DB.prepare(
    `SELECT latitude, longitude, geofence_radius_m, business_name FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<{ latitude: number; longitude: number; geofence_radius_m: number; business_name: string }>();

  const radiusM = Math.max(30, Number(venue?.geofence_radius_m ?? 120));
  let distanceMeters: number | null = null;
  let geofenceStatus: 'verified_onsite' | 'outside_geofence' | 'gps_unavailable' = 'gps_unavailable';

  if (input.latitude !== undefined && input.longitude !== undefined && venue) {
    distanceMeters = computeHaversineMeters(venue.latitude, venue.longitude, input.latitude, input.longitude);
    const inside = distanceMeters <= radiusM;
    geofenceStatus = inside ? 'verified_onsite' : 'outside_geofence';

    if (!inside && input.strictGeofence) {
      throw new AppError(
        403,
        'GEOFENCE_OUTSIDE_VENUE',
        `Clock-in blocked: you are ${distanceMeters}m away from ${venue.business_name} (allowed geofence radius: ${radiusM}m).`
      );
    }
  } else if (input.strictGeofence) {
    throw new AppError(
      403,
      'GPS_REQUIRED_FOR_GEOFENCE',
      'Enable device location to verify onsite venue geofence before clocking in.'
    );
  }

  const shiftId = `att_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const nowIso = new Date().toISOString();

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO staff_attendance_shifts (
        id, tenant_id, staff_id, staff_name, staff_role, station_scope, status,
        clock_in_at, worked_minutes, clock_in_lat, clock_in_lng, distance_meters,
        geofence_status, device_label, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, 0, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      shiftId,
      principal.tenantId,
      principal.staffId,
      principal.fullName,
      principal.role,
      principal.stationScope,
      nowIso,
      input.latitude ?? null,
      input.longitude ?? null,
      distanceMeters,
      geofenceStatus,
      input.deviceLabel,
      input.notes,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'hr.shift_clock_in',
      resourceType: 'staff_attendance_shift',
      resourceId: shiftId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { geofenceStatus, distanceMeters, deviceLabel: input.deviceLabel },
    }),
  ];

  if (geofenceStatus === 'outside_geofence') {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'hr.geofence_anomaly',
        aggregateId: shiftId,
        payload: {
          shiftId,
          staffId: principal.staffId,
          staffName: principal.fullName,
          staffRole: principal.role,
          distanceMeters,
          allowedRadiusMeters: radiusM,
          clockInAt: nowIso,
        },
      })
    );
  }

  await env.DB.batch(stmts);

  const created = await env.DB.prepare(`SELECT * FROM staff_attendance_shifts WHERE id = ? LIMIT 1`)
    .bind(shiftId)
    .first<AttendanceShiftRow>();
  return created!;
}

export async function clockOutStaffShift(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { notes: string },
  meta: RequestMeta
) {
  const openShift = await env.DB.prepare(
    `SELECT * FROM staff_attendance_shifts
     WHERE tenant_id = ? AND staff_id = ? AND status = 'open'
     ORDER BY clock_in_at DESC LIMIT 1`
  )
    .bind(principal.tenantId, principal.staffId)
    .first<AttendanceShiftRow>();

  if (!openShift) {
    throw new AppError(404, 'NO_OPEN_SHIFT', 'You do not have an active clocked-in shift.');
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const elapsedMinutes = Math.round((now.getTime() - Date.parse(openShift.clock_in_at)) / 60_000);
  const workedMinutes = Math.min(1440, Math.max(1, elapsedMinutes));
  const combinedNotes = [openShift.notes, input.notes].filter(Boolean).join(' | ').slice(0, 300);

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE staff_attendance_shifts
       SET status = 'completed', clock_out_at = ?, worked_minutes = ?, notes = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nowIso, workedMinutes, combinedNotes, openShift.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'hr.shift_clock_out',
      resourceType: 'staff_attendance_shift',
      resourceId: openShift.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { workedMinutes, geofenceStatus: openShift.geofence_status },
    }),
  ]);

  const updated = await env.DB.prepare(`SELECT * FROM staff_attendance_shifts WHERE id = ? LIMIT 1`)
    .bind(openShift.id)
    .first<AttendanceShiftRow>();
  return updated!;
}

export async function listVenueAttendanceShifts(env: AppEnv, tenantId: TenantId, limit = 50) {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const rows = await env.DB.prepare(
    `SELECT * FROM staff_attendance_shifts
     WHERE tenant_id = ?
     ORDER BY clock_in_at DESC
     LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<AttendanceShiftRow>();

  const onDutyCount = rows.results.filter((r) => r.status === 'open').length;
  const outsideGeofenceCount = rows.results.filter((r) => r.geofence_status === 'outside_geofence').length;

  return {
    onDutyCount,
    outsideGeofenceCount,
    shifts: rows.results,
  };
}

export async function listStaffCompProfiles(env: AppEnv, tenantId: TenantId) {
  const rows = await env.DB.prepare(
    `SELECT
       su.id AS staff_id,
       su.username,
       su.full_name,
       su.role,
       su.station_scope,
       su.active,
       COALESCE(cp.employment_type, 'monthly_salaried') AS employment_type,
       COALESCE(cp.base_rate_kes, 0) AS base_rate_kes,
       COALESCE(cp.commission_bps, 0) AS commission_bps,
       COALESCE(cp.mpesa_payout_phone, '') AS mpesa_payout_phone,
       COALESCE(cp.kra_pin, '') AS kra_pin,
       cp.updated_at
     FROM staff_users su
     LEFT JOIN staff_comp_profiles cp ON cp.staff_id = su.id AND cp.tenant_id = su.tenant_id
     WHERE su.tenant_id = ? AND su.active = 1
     ORDER BY su.role ASC, su.full_name ASC`
  )
    .bind(tenantId)
    .all<Record<string, unknown>>();

  return rows.results;
}

export async function upsertStaffCompProfile(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    staffId: string;
    employmentType: 'monthly_salaried' | 'casual_daily';
    baseRateKes: number;
    commissionBps: number;
    mpesaPayoutPhone: string;
    kraPin: string;
  },
  meta: RequestMeta
) {
  const targetStaff = await env.DB.prepare(
    `SELECT id, full_name, role FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(input.staffId, principal.tenantId)
    .first<{ id: string; full_name: string; role: string }>();

  if (!targetStaff) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff member was not found in this venue.');
  }

  const normalizedPhone = input.mpesaPayoutPhone.trim() ? normalizePhoneE164(input.mpesaPayoutPhone) : '';
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO staff_comp_profiles (
        staff_id, tenant_id, employment_type, base_rate_kes, commission_bps, mpesa_payout_phone, kra_pin, updated_by_staff_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(staff_id) DO UPDATE SET
        employment_type = excluded.employment_type,
        base_rate_kes = excluded.base_rate_kes,
        commission_bps = excluded.commission_bps,
        mpesa_payout_phone = excluded.mpesa_payout_phone,
        kra_pin = excluded.kra_pin,
        updated_by_staff_id = excluded.updated_by_staff_id,
        updated_at = excluded.updated_at`
    ).bind(
      targetStaff.id,
      principal.tenantId,
      input.employmentType,
      input.baseRateKes,
      input.commissionBps,
      normalizedPhone,
      input.kraPin,
      principal.staffId,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'hr.comp_profile_updated',
      resourceType: 'staff_comp_profile',
      resourceId: targetStaff.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        staffName: targetStaff.full_name,
        employmentType: input.employmentType,
        baseRateKes: input.baseRateKes,
        commissionBps: input.commissionBps,
      },
    }),
  ]);

  return {
    staffId: targetStaff.id,
    staffName: targetStaff.full_name,
    role: targetStaff.role,
    employmentType: input.employmentType,
    baseRateKes: input.baseRateKes,
    commissionBps: input.commissionBps,
    mpesaPayoutPhone: normalizedPhone,
    kraPin: input.kraPin,
  };
}

export async function generatePayrollRun(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    idempotencyKey: string;
    periodLabel: string;
    periodStart: string;
    periodEnd: string;
    adjustments: Array<{
      staffId: string;
      bonusKes: number;
      advanceDeductionKes: number;
      overrideDaysWorked?: number;
    }>;
  },
  meta: RequestMeta
) {
  if (input.periodEnd <= input.periodStart) {
    throw new AppError(400, 'INVALID_PAYROLL_PERIOD', 'Payroll periodEnd must be after periodStart.');
  }

  const existing = await env.DB.prepare(
    `SELECT * FROM payroll_runs WHERE tenant_id = ? AND idempotency_key = ? LIMIT 1`
  )
    .bind(principal.tenantId, input.idempotencyKey)
    .first<Record<string, unknown>>();

  if (existing) {
    const lines = await env.DB.prepare(
      `SELECT * FROM payroll_run_lines WHERE tenant_id = ? AND run_id = ? ORDER BY gross_pay_kes DESC`
    )
      .bind(principal.tenantId, String(existing.id))
      .all();
    return { idempotentReplay: true, run: existing, lines: lines.results };
  }

  // Pull active configured compensation profiles + verified attendance + verified settled POS sales attribution
  const [profilesRes, attAggRes, salesAggRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         su.id AS staff_id,
         su.full_name,
         su.role,
         cp.employment_type,
         cp.base_rate_kes,
         cp.commission_bps,
         cp.mpesa_payout_phone,
         cp.kra_pin
       FROM staff_comp_profiles cp
       JOIN staff_users su ON su.id = cp.staff_id AND su.tenant_id = cp.tenant_id
       WHERE cp.tenant_id = ? AND su.active = 1`
    )
      .bind(principal.tenantId)
      .all<{
        staff_id: string;
        full_name: string;
        role: string;
        employment_type: 'monthly_salaried' | 'casual_daily';
        base_rate_kes: number;
        commission_bps: number;
        mpesa_payout_phone: string;
        kra_pin: string;
      }>(),
    env.DB.prepare(
      `SELECT
         staff_id,
         COUNT(*) AS shifts_worked,
         COALESCE(SUM(worked_minutes), 0) AS total_minutes
       FROM staff_attendance_shifts
       WHERE tenant_id = ? AND status IN ('completed', 'auto_closed')
         AND clock_in_at >= ? AND clock_in_at <= ?
       GROUP BY staff_id`
    )
      .bind(principal.tenantId, input.periodStart, input.periodEnd)
      .all<{ staff_id: string; shifts_worked: number; total_minutes: number }>(),
    env.DB.prepare(
      `SELECT
         created_by_staff_id AS staff_id,
         COALESCE(SUM(paid_kes), 0) AS settled_sales_kes
       FROM orders
       WHERE tenant_id = ? AND created_by_staff_id IS NOT NULL
         AND status IN ('paid', 'preparing', 'dispatched')
         AND created_at >= ? AND created_at <= ?
       GROUP BY created_by_staff_id`
    )
      .bind(principal.tenantId, input.periodStart, input.periodEnd)
      .all<{ staff_id: string; settled_sales_kes: number }>(),
  ]);

  if (profilesRes.results.length === 0) {
    throw new AppError(
      422,
      'NO_COMP_PROFILES_CONFIGURED',
      'Configure at least one staff compensation profile before generating a payroll run.'
    );
  }

  const attByStaff = new Map(attAggRes.results.map((r) => [r.staff_id, r]));
  const salesByStaff = new Map(salesAggRes.results.map((r) => [r.staff_id, Number(r.settled_sales_kes)]));
  const adjByStaff = new Map(input.adjustments.map((a) => [a.staffId, a]));

  const runId = `pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const runNum = `PAY-${((crypto.getRandomValues(new Uint32Array(1))[0] ?? 100000) % 900000) + 100000}`;
  const nowIso = new Date().toISOString();

  let totalGrossKes = 0;
  let totalPayeKes = 0;
  let totalShifKes = 0;
  let totalNssfEmployeeKes = 0;
  let totalNssfEmployerKes = 0;
  let totalAhlEmployeeKes = 0;
  let totalAhlEmployerKes = 0;
  let totalNetPayKes = 0;
  let totalEmployerCostKes = 0;

  const computedLines: Array<Record<string, unknown>> = [];

  for (const prof of profilesRes.results) {
    const att = attByStaff.get(prof.staff_id);
    const adj = adjByStaff.get(prof.staff_id);
    const autoShifts = Number(att?.shifts_worked ?? 0);
    const effectiveShifts = adj?.overrideDaysWorked !== undefined ? adj.overrideDaysWorked : autoShifts;
    const hoursWorked = Math.round((Number(att?.total_minutes ?? 0) / 60) * 100) / 100;
    const attributedSalesKes = salesByStaff.get(prof.staff_id) ?? 0;

    const basePayKes =
      prof.employment_type === 'casual_daily'
        ? effectiveShifts * prof.base_rate_kes
        : prof.base_rate_kes;
    const commissionKes = Math.round((attributedSalesKes * prof.commission_bps) / 10_000);
    const bonusKes = adj?.bonusKes ?? 0;
    const grossPay = basePayKes + commissionKes + bonusKes;

    const calc = computeKenyanStatutoryPayroll(
      grossPay,
      prof.employment_type,
      adj?.advanceDeductionKes ?? 0
    );

    totalGrossKes += calc.grossPayKes;
    totalPayeKes += calc.payeKes;
    totalShifKes += calc.shifEmployeeKes;
    totalNssfEmployeeKes += calc.nssfEmployeeKes;
    totalNssfEmployerKes += calc.nssfEmployerKes;
    totalAhlEmployeeKes += calc.ahlEmployeeKes;
    totalAhlEmployerKes += calc.ahlEmployerKes;
    totalNetPayKes += calc.netPayKes;
    totalEmployerCostKes += calc.employerTotalCostKes;

    computedLines.push({
      id: `prl_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
      staff_id: prof.staff_id,
      staff_name: prof.full_name,
      staff_role: prof.role,
      kra_pin: prof.kra_pin,
      mpesa_payout_phone: prof.mpesa_payout_phone,
      employment_type: prof.employment_type,
      shifts_worked: effectiveShifts,
      hours_worked: hoursWorked,
      attributed_sales_kes: attributedSalesKes,
      base_pay_kes: basePayKes,
      commission_kes: commissionKes,
      bonus_kes: bonusKes,
      ...calc,
    });
  }

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO payroll_runs (
        id, tenant_id, idempotency_key, run_number, period_label, period_start, period_end,
        status, staff_count, total_gross_kes, total_paye_kes, total_shif_kes,
        total_nssf_employee_kes, total_nssf_employer_kes, total_ahl_employee_kes, total_ahl_employer_kes,
        total_net_pay_kes, total_employer_cost_kes, created_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      runId,
      principal.tenantId,
      input.idempotencyKey,
      runNum,
      input.periodLabel,
      input.periodStart,
      input.periodEnd,
      computedLines.length,
      totalGrossKes,
      totalPayeKes,
      totalShifKes,
      totalNssfEmployeeKes,
      totalNssfEmployerKes,
      totalAhlEmployeeKes,
      totalAhlEmployerKes,
      totalNetPayKes,
      totalEmployerCostKes,
      principal.staffId,
      nowIso
    ),
  ];

  for (const ln of computedLines) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO payroll_run_lines (
          id, run_id, tenant_id, staff_id, staff_name, staff_role, kra_pin, mpesa_payout_phone,
          employment_type, shifts_worked, hours_worked, attributed_sales_kes, base_pay_kes,
          commission_kes, bonus_kes, gross_pay_kes, nssf_employee_kes, nssf_employer_kes,
          shif_employee_kes, ahl_employee_kes, ahl_employer_kes, taxable_pay_kes, paye_kes,
          advance_deduction_kes, net_pay_kes, employer_total_cost_kes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        ln.id,
        runId,
        principal.tenantId,
        ln.staff_id,
        ln.staff_name,
        ln.staff_role,
        ln.kra_pin,
        ln.mpesa_payout_phone,
        ln.employment_type,
        ln.shifts_worked,
        ln.hours_worked,
        ln.attributed_sales_kes,
        ln.base_pay_kes,
        ln.commission_kes,
        ln.bonus_kes,
        ln.grossPayKes,
        ln.nssfEmployeeKes,
        ln.nssfEmployerKes,
        ln.shifEmployeeKes,
        ln.ahlEmployeeKes,
        ln.ahlEmployerKes,
        ln.taxablePayKes,
        ln.payeKes,
        ln.advanceDeductionKes,
        ln.netPayKes,
        ln.employerTotalCostKes
      )
    );
  }

  stmts.push(
    buildOutboxStatement(env.DB, {
      tenantId: principal.tenantId,
      eventType: 'hr.payroll_run_approved',
      aggregateId: runId,
      payload: {
        runId,
        runNumber: runNum,
        periodLabel: input.periodLabel,
        staffCount: computedLines.length,
        totalGrossKes,
        totalPayeKes,
        totalShifKes,
        totalNetPayKes,
        totalEmployerCostKes,
      },
    }),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'hr.payroll_run_generated',
      resourceType: 'payroll_run',
      resourceId: runId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        runNumber: runNum,
        periodLabel: input.periodLabel,
        staffCount: computedLines.length,
        totalGrossKes,
        totalNetPayKes,
        totalEmployerCostKes,
      },
    })
  );

  await env.DB.batch(stmts);

  const createdRun = await env.DB.prepare(`SELECT * FROM payroll_runs WHERE id = ? LIMIT 1`)
    .bind(runId)
    .first<Record<string, unknown>>();
  const createdLines = await env.DB.prepare(
    `SELECT * FROM payroll_run_lines WHERE tenant_id = ? AND run_id = ? ORDER BY gross_pay_kes DESC`
  )
    .bind(principal.tenantId, runId)
    .all();

  return {
    idempotentReplay: false,
    run: createdRun,
    lines: createdLines.results,
  };
}

export async function listPayrollRuns(env: AppEnv, tenantId: TenantId, limit = 20) {
  const safeLimit = Math.min(Math.max(limit, 1), 60);
  const runsRes = await env.DB.prepare(
    `SELECT * FROM payroll_runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all<Record<string, unknown>>();

  if (!runsRes.results.length) return [];

  const ids = runsRes.results.map((r) => String(r.id));
  const ph = ids.map(() => '?').join(', ');
  const linesRes = await env.DB.prepare(
    `SELECT * FROM payroll_run_lines WHERE tenant_id = ? AND run_id IN (${ph}) ORDER BY gross_pay_kes DESC`
  )
    .bind(tenantId, ...ids)
    .all<Record<string, unknown>>();

  const byRun = new Map<string, Array<Record<string, unknown>>>();
  for (const l of linesRes.results) {
    const rid = String(l.run_id);
    const arr = byRun.get(rid) ?? [];
    arr.push(l);
    byRun.set(rid, arr);
  }

  return runsRes.results.map((r) => ({
    ...r,
    lines: byRun.get(String(r.id)) ?? [],
  }));
}

export async function markPayrollRunPaid(
  env: AppEnv,
  principal: AuthPrincipal,
  runId: string,
  paymentRef: string,
  meta: RequestMeta
) {
  const run = await env.DB.prepare(
    `SELECT id, run_number, status, total_net_pay_kes FROM payroll_runs WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(runId, principal.tenantId)
    .first<{ id: string; run_number: string; status: string; total_net_pay_kes: number }>();

  if (!run) {
    throw new AppError(404, 'PAYROLL_RUN_NOT_FOUND', 'Payroll run was not found in this venue.');
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE payroll_runs SET status = 'paid', payment_ref = ?, paid_at = ? WHERE id = ? AND tenant_id = ?`
    ).bind(paymentRef, nowIso, run.id, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'hr.payroll_run_paid',
      resourceType: 'payroll_run',
      resourceId: run.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { runNumber: run.run_number, paymentRef, totalNetPayKes: run.total_net_pay_kes },
    }),
  ]);

  return { runId: run.id, runNumber: run.run_number, status: 'paid', paymentRef, paidAt: nowIso };
}

export async function exportPayrollRunCsv(env: AppEnv, tenantId: TenantId, runId: string) {
  const run = await env.DB.prepare(
    `SELECT * FROM payroll_runs WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(runId, tenantId)
    .first<Record<string, unknown>>();

  if (!run) {
    throw new AppError(404, 'PAYROLL_RUN_NOT_FOUND', 'Payroll run was not found.');
  }

  const lines = await env.DB.prepare(
    `SELECT * FROM payroll_run_lines WHERE tenant_id = ? AND run_id = ? ORDER BY staff_name ASC`
  )
    .bind(tenantId, runId)
    .all<Record<string, unknown>>();

  const headers = [
    'run_number',
    'period_label',
    'staff_name',
    'role',
    'employment_type',
    'kra_pin',
    'mpesa_payout_phone',
    'shifts_worked',
    'hours_worked',
    'attributed_sales_kes',
    'base_pay_kes',
    'commission_kes',
    'bonus_kes',
    'gross_pay_kes',
    'nssf_employee_kes',
    'nssf_employer_kes',
    'shif_employee_kes',
    'ahl_employee_kes',
    'ahl_employer_kes',
    'taxable_pay_kes',
    'kra_paye_kes',
    'advance_deduction_kes',
    'net_mpesa_disbursement_kes',
    'employer_total_cost_kes',
  ];

  const rows = lines.results.map((l) => [
    run.run_number,
    run.period_label,
    l.staff_name,
    l.staff_role,
    l.employment_type,
    l.kra_pin,
    l.mpesa_payout_phone,
    l.shifts_worked,
    l.hours_worked,
    l.attributed_sales_kes,
    l.base_pay_kes,
    l.commission_kes,
    l.bonus_kes,
    l.gross_pay_kes,
    l.nssf_employee_kes,
    l.nssf_employer_kes,
    l.shif_employee_kes,
    l.ahl_employee_kes,
    l.ahl_employer_kes,
    l.taxable_pay_kes,
    l.paye_kes,
    l.advance_deduction_kes,
    l.net_pay_kes,
    l.employer_total_cost_kes,
  ]);

  return {
    filename: `payroll-${String(run.run_number).toLowerCase()}-kra-mpesa.csv`,
    csv: buildCsv(headers, rows),
  };
}
