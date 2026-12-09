import {
  buildDefaultClientHostname,
  isReservedPlatformHostname,
  normalizePhoneE164,
  type AuthPrincipal,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { hmacSha256Hex, timingSafeEqualStr } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

const ROTATION_WINDOW_MS = 120_000;

interface ParsedQrToken {
  code: string;
  slot: number | null;
  mode: string | null;
  sig: string | null;
}

interface TenantSecretRow {
  door_qr_secret: string;
  slug: string;
  business_name: string;
  custom_hostname?: string | null;
}

function getDoorOrigin(tenant: TenantSecretRow): string {
  if (tenant.custom_hostname && !isReservedPlatformHostname(tenant.custom_hostname)) {
    return `https://${tenant.custom_hostname}`;
  }
  return `https://${buildDefaultClientHostname(tenant.slug)}`;
}

interface GuestRow {
  id: string;
  full_name: string;
  phone_e164: string;
  card_code: string;
  birth_date: string;
  vip_tier: string;
  loyalty_points: number;
  visits_count: number;
  last_checkin_day: string;
}

interface DoorPassRow {
  id: string;
  pass_code: string;
  guest_name: string;
  guest_phone: string;
  event_name: string;
  party_size: number;
  booth_code: string;
  status: 'issued' | 'checked_in' | 'revoked' | 'expired';
  checked_in_at: string | null;
  expires_at: string;
}

function getNairobiDayString(date = new Date()): string {
  const nairobi = new Date(date.getTime() + 3 * 3600 * 1000);
  return nairobi.toISOString().slice(0, 10);
}

function isBirthdayWeek(birthDate: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return false;
  const [, mStr, dStr] = birthDate.split('-');
  const month = Number(mStr);
  const day = Number(dStr);
  if (!month || !day) return false;
  const nairobi = new Date(now.getTime() + 3 * 3600 * 1000);
  const bdayThisYear = new Date(Date.UTC(nairobi.getUTCFullYear(), month - 1, day));
  const diffDays = Math.abs((nairobi.getTime() - bdayThisYear.getTime()) / 86_400_000);
  return diffDays <= 3.5 || Math.abs(diffDays - 365) <= 3.5;
}

export function parseDoorScanInput(rawInput: string): ParsedQrToken {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { code: '', slot: null, mode: null, sig: null };
  }

  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const u = new URL(trimmed);
      let code = (u.searchParams.get('code') ?? '').trim().toUpperCase();
      if (!code) {
        const segs = u.pathname.split('/').filter(Boolean);
        const last = segs[segs.length - 1] ?? '';
        if (/^(TRIBE|PASS|VIP|[A-Z]{2,8})-[A-Z0-9]{4,16}$/i.test(last)) {
          code = last.toUpperCase();
        }
      }
      const tRaw = u.searchParams.get('t');
      const slot = tRaw && /^\d+$/.test(tRaw) ? Number.parseInt(tRaw, 10) : null;
      const mode = u.searchParams.get('m');
      const sig = u.searchParams.get('sig');
      return { code, slot, mode, sig };
    }
  } catch {
    // Fall through to plain code extraction
  }

  const match = trimmed.toUpperCase().match(/[A-Z0-9]{2,10}-[A-Z0-9]{4,16}/);
  return { code: match ? match[0] : trimmed.toUpperCase(), slot: null, mode: null, sig: null };
}

export async function signRotatingDoorToken(secret: string, code: string, slot: number): Promise<string> {
  const full = await hmacSha256Hex(secret, `${code.toUpperCase()}|${slot}`);
  return full.slice(0, 16);
}

export async function signStaticDoorToken(secret: string, code: string, kind: 'wallet' | 'pass'): Promise<string> {
  const full = await hmacSha256Hex(secret, `${code.toUpperCase()}|${kind}`);
  return full.slice(0, 16);
}

export async function getRotatingPreview(env: AppEnv, tenantId: TenantId, cardCode: string) {
  const tenant = await env.DB.prepare(
    `SELECT door_qr_secret, slug, business_name, custom_hostname FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(tenantId)
    .first<TenantSecretRow>();
  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found.');
  }
  const cleanCode = cardCode.trim().toUpperCase();
  const nowMs = Date.now();
  const slot = Math.floor(nowMs / ROTATION_WINDOW_MS);
  const sig = await signRotatingDoorToken(tenant.door_qr_secret, cleanCode, slot);
  const expiresInSeconds = Math.ceil(((slot + 1) * ROTATION_WINDOW_MS - nowMs) / 1000);
  const doorOrigin = getDoorOrigin(tenant);
  return {
    cardCode: cleanCode,
    slot,
    sig,
    expiresInSeconds,
    verifyUrl: `${doorOrigin}/door?code=${encodeURIComponent(cleanCode)}&t=${slot}&sig=${sig}`,
  };
}

export async function issueDoorPass(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    guestName: string;
    guestPhone?: string;
    eventName: string;
    partySize: number;
    boothCode?: string;
    expiresInHours: number;
  },
  meta: RequestMeta
) {
  const tenant = await env.DB.prepare(
    `SELECT door_qr_secret, slug, business_name, custom_hostname FROM tenants WHERE id = ? LIMIT 1`
  )
    .bind(principal.tenantId)
    .first<TenantSecretRow>();
  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found.');
  }

  const id = `pas_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const passCode = `PASS-${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  const expiresAt = new Date(Date.now() + input.expiresInHours * 3600 * 1000).toISOString();
  const normalizedPhone = input.guestPhone ? normalizePhoneE164(input.guestPhone) : '';
  const sig = await signStaticDoorToken(tenant.door_qr_secret, passCode, 'pass');
  const qrPayloadUrl = `${getDoorOrigin(tenant)}/door?code=${encodeURIComponent(passCode)}&m=p&sig=${sig}`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO door_passes (id, tenant_id, pass_code, guest_name, guest_phone, event_name, party_size, booth_code, status, issued_by_staff_id, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?)`
    ).bind(
      id,
      principal.tenantId,
      passCode,
      input.guestName,
      normalizedPhone,
      input.eventName,
      input.partySize,
      input.boothCode ?? '',
      principal.staffId,
      expiresAt
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'door.pass_issued',
      resourceType: 'door_pass',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { passCode, guestName: input.guestName, partySize: input.partySize, eventName: input.eventName },
    }),
  ]);

  return {
    id,
    passCode,
    guestName: input.guestName,
    eventName: input.eventName,
    partySize: input.partySize,
    boothCode: input.boothCode ?? '',
    status: 'issued' as const,
    expiresAt,
    qrPayloadUrl,
  };
}

export async function verifyDoorEntry(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { raw?: string; code?: string; bouncerLabel: string },
  meta: RequestMeta
) {
  const rawValue = (input.raw || input.code || '').trim();
  if (!rawValue) {
    throw new AppError(400, 'EMPTY_QR_CODE', 'Provide a QR URL or membership/pass code to verify.');
  }

  const tenant = await env.DB.prepare(`SELECT door_qr_secret, slug FROM tenants WHERE id = ? LIMIT 1`)
    .bind(principal.tenantId)
    .first<TenantSecretRow>();
  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Venue not found.');
  }

  const parsed = parseDoorScanInput(rawValue);
  if (!parsed.code) {
    throw new AppError(400, 'INVALID_QR_FORMAT', 'Unable to extract a valid membership or pass code.');
  }

  const isPass = parsed.code.startsWith('PASS-') || parsed.mode === 'p';
  const now = new Date();
  const nowIso = now.toISOString();
  const scanId = `scn_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;

  // 1. Cryptographic token validation
  let tokenMode: 'rotating' | 'wallet_signed' | 'pass_signed' | 'legacy' = 'legacy';
  let cryptoStatus: 'OK' | 'EXPIRED_SCREENSHOT' | 'INVALID_SIGNATURE' = 'OK';

  if (parsed.slot !== null && parsed.sig) {
    tokenMode = 'rotating';
    const currentSlot = Math.floor(now.getTime() / ROTATION_WINDOW_MS);
    const expectedSig = await signRotatingDoorToken(tenant.door_qr_secret, parsed.code, parsed.slot);
    const sigMatch = await timingSafeEqualStr(parsed.sig.toLowerCase(), expectedSig.toLowerCase());
    if (!sigMatch) {
      cryptoStatus = 'INVALID_SIGNATURE';
    } else if (Math.abs(currentSlot - parsed.slot) > 1) {
      cryptoStatus = 'EXPIRED_SCREENSHOT';
    }
  } else if (parsed.mode === 'w' && parsed.sig) {
    tokenMode = 'wallet_signed';
    const expectedSig = await signStaticDoorToken(tenant.door_qr_secret, parsed.code, 'wallet');
    if (!(await timingSafeEqualStr(parsed.sig.toLowerCase(), expectedSig.toLowerCase()))) {
      cryptoStatus = 'INVALID_SIGNATURE';
    }
  } else if (parsed.mode === 'p' && parsed.sig) {
    tokenMode = 'pass_signed';
    const expectedSig = await signStaticDoorToken(tenant.door_qr_secret, parsed.code, 'pass');
    if (!(await timingSafeEqualStr(parsed.sig.toLowerCase(), expectedSig.toLowerCase()))) {
      cryptoStatus = 'INVALID_SIGNATURE';
    }
  } else if (parsed.sig) {
    // Signature supplied with unknown mode — reject!
    tokenMode = isPass ? 'pass_signed' : 'rotating';
    cryptoStatus = 'INVALID_SIGNATURE';
  }

  if (cryptoStatus !== 'OK') {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, bouncer_staff_id, bouncer_label, scanned_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      ).bind(
        scanId,
        principal.tenantId,
        parsed.code,
        isPass ? 'pass' : 'card',
        tokenMode,
        cryptoStatus,
        principal.staffId,
        input.bouncerLabel,
        nowIso
      ),
      buildOutboxStatement(env.DB, {
        tenantId: principal.tenantId,
        eventType: 'door.fraud_blocked',
        aggregateId: scanId,
        payload: {
          code: parsed.code,
          reason: cryptoStatus,
          bouncerLabel: input.bouncerLabel,
          staffUsername: principal.username,
        },
      }),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'door.fraud_blocked',
        resourceType: 'door_scan',
        resourceId: scanId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { code: parsed.code, reason: cryptoStatus, tokenMode },
      }),
    ]);

    return {
      admitted: false,
      verificationStatus: cryptoStatus,
      scanType: isPass ? 'pass' : 'card',
      tokenMode,
      code: parsed.code,
      message:
        cryptoStatus === 'EXPIRED_SCREENSHOT'
          ? 'BLOCKED: Screenshot expired (>2 min old). Ask guest to open live VIP card or Google Wallet.'
          : 'BLOCKED: Forged or tampered QR cryptographic signature.',
    };
  }

  // 2. Single-Use Guestlist Pass Verification (Atomic CAS update prevents double admission!)
  if (isPass) {
    const pass = await env.DB.prepare(
      `SELECT * FROM door_passes WHERE tenant_id = ? AND pass_code = ? LIMIT 1`
    )
      .bind(principal.tenantId, parsed.code)
      .first<DoorPassRow>();

    if (!pass) {
      await env.DB.prepare(
        `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, bouncer_staff_id, bouncer_label, scanned_at)
         VALUES (?, ?, ?, 'pass', ?, 'PASS_NOT_FOUND', 0, ?, ?, ?)`
      )
        .bind(scanId, principal.tenantId, parsed.code, tokenMode, principal.staffId, input.bouncerLabel, nowIso)
        .run();

      return {
        admitted: false,
        verificationStatus: 'PASS_NOT_FOUND',
        scanType: 'pass' as const,
        tokenMode,
        code: parsed.code,
        message: 'BLOCKED: Door pass does not exist for this venue.',
      };
    }

    if (pass.status === 'revoked') {
      await env.DB.prepare(
        `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, guest_name, bouncer_staff_id, bouncer_label, scanned_at)
         VALUES (?, ?, ?, 'pass', ?, 'REVOKED', 0, ?, ?, ?, ?)`
      )
        .bind(scanId, principal.tenantId, parsed.code, tokenMode, pass.guest_name, principal.staffId, input.bouncerLabel, nowIso)
        .run();
      return {
        admitted: false,
        verificationStatus: 'REVOKED',
        scanType: 'pass' as const,
        tokenMode,
        code: parsed.code,
        guestName: pass.guest_name,
        message: 'BLOCKED: This door pass was revoked by management.',
      };
    }

    if (new Date(pass.expires_at).getTime() < now.getTime()) {
      await env.DB.prepare(
        `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, guest_name, bouncer_staff_id, bouncer_label, scanned_at)
         VALUES (?, ?, ?, 'pass', ?, 'EXPIRED', 0, ?, ?, ?, ?)`
      )
        .bind(scanId, principal.tenantId, parsed.code, tokenMode, pass.guest_name, principal.staffId, input.bouncerLabel, nowIso)
        .run();
      return {
        admitted: false,
        verificationStatus: 'EXPIRED',
        scanType: 'pass' as const,
        tokenMode,
        code: parsed.code,
        guestName: pass.guest_name,
        message: 'BLOCKED: Door pass has expired.',
      };
    }

    // Atomic single-use Compare-And-Swap check-in!
    const casResult = await env.DB.prepare(
      `UPDATE door_passes
       SET status = 'checked_in', checked_in_by_staff_id = ?, checked_in_at = ?
       WHERE id = ? AND tenant_id = ? AND status = 'issued'`
    )
      .bind(principal.staffId, nowIso, pass.id, principal.tenantId)
      .run();

    const changed = casResult.meta?.changes ?? 0;
    if (changed !== 1) {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, guest_name, bouncer_staff_id, bouncer_label, scanned_at)
           VALUES (?, ?, ?, 'pass', ?, 'ALREADY_USED', 0, ?, ?, ?, ?)`
        ).bind(scanId, principal.tenantId, parsed.code, tokenMode, pass.guest_name, principal.staffId, input.bouncerLabel, nowIso),
        buildOutboxStatement(env.DB, {
          tenantId: principal.tenantId,
          eventType: 'door.pass_replay_blocked',
          aggregateId: pass.id,
          payload: { passCode: pass.pass_code, guestName: pass.guest_name, firstCheckedInAt: pass.checked_in_at },
        }),
      ]);
      return {
        admitted: false,
        verificationStatus: 'ALREADY_USED',
        scanType: 'pass' as const,
        tokenMode,
        code: parsed.code,
        guestName: pass.guest_name,
        checkedInAt: pass.checked_in_at,
        message: `BLOCKED: Pass already used at ${pass.checked_in_at ?? 'earlier tonight'}. Duplicate entry denied.`,
      };
    }

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, guest_name, bouncer_staff_id, bouncer_label, scanned_at)
         VALUES (?, ?, ?, 'pass', ?, 'PASS_ADMITTED', 1, ?, ?, ?, ?)`
      ).bind(scanId, principal.tenantId, parsed.code, tokenMode, pass.guest_name, principal.staffId, input.bouncerLabel, nowIso),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'door.pass_admitted',
        resourceType: 'door_pass',
        resourceId: pass.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { passCode: pass.pass_code, guestName: pass.guest_name, partySize: pass.party_size },
      }),
    ]);

    return {
      admitted: true,
      verificationStatus: 'PASS_ADMITTED',
      scanType: 'pass' as const,
      tokenMode,
      code: pass.pass_code,
      guestName: pass.guest_name,
      eventName: pass.event_name,
      partySize: pass.party_size,
      boothCode: pass.booth_code,
      message: `ADMITTED: ${pass.guest_name} (Party of ${pass.party_size}) — ${pass.event_name}`,
    };
  }

  // 3. VIP Member Card Verification (+10 loyalty points max once per Nairobi day)
  const guest = await env.DB.prepare(
    `SELECT id, full_name, phone_e164, card_code, birth_date, vip_tier, loyalty_points, visits_count, last_checkin_day
     FROM guests
     WHERE tenant_id = ? AND UPPER(card_code) = ?
     LIMIT 1`
  )
    .bind(principal.tenantId, parsed.code)
    .first<GuestRow>();

  if (!guest) {
    await env.DB.prepare(
      `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, bouncer_staff_id, bouncer_label, scanned_at)
       VALUES (?, ?, ?, 'card', ?, 'CARD_NOT_FOUND', 0, ?, ?, ?)`
    )
      .bind(scanId, principal.tenantId, parsed.code, tokenMode, principal.staffId, input.bouncerLabel, nowIso)
      .run();

    return {
      admitted: false,
      verificationStatus: 'CARD_NOT_FOUND',
      scanType: 'card' as const,
      tokenMode,
      code: parsed.code,
      message: 'BLOCKED: VIP card not registered at this venue.',
    };
  }

  const todayNairobi = getNairobiDayString(now);
  const alreadyCheckedInToday = guest.last_checkin_day === todayNairobi;
  const pointsAwarded = alreadyCheckedInToday ? 0 : 10;
  const birthdayFlag = isBirthdayWeek(guest.birth_date, now);
  const nextPoints = guest.loyalty_points + pointsAwarded;
  const nextVisits = alreadyCheckedInToday ? guest.visits_count : guest.visits_count + 1;

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO door_scans (id, tenant_id, scanned_code, scan_type, token_mode, verification_status, admitted, guest_id, guest_name, vip_tier, points_awarded, bouncer_staff_id, bouncer_label, scanned_at)
       VALUES (?, ?, ?, 'card', ?, 'VIP_ADMITTED', 1, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      scanId,
      principal.tenantId,
      guest.card_code,
      tokenMode,
      guest.id,
      guest.full_name,
      guest.vip_tier,
      pointsAwarded,
      principal.staffId,
      input.bouncerLabel,
      nowIso
    ),
  ];

  if (!alreadyCheckedInToday) {
    stmts.push(
      env.DB.prepare(
        `UPDATE guests
         SET loyalty_points = ?, visits_count = ?, last_checkin_day = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(nextPoints, nextVisits, todayNairobi, nowIso, guest.id, principal.tenantId)
    );
  }

  stmts.push(
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'door.vip_admitted',
      resourceType: 'guest',
      resourceId: guest.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { cardCode: guest.card_code, tokenMode, pointsAwarded, birthdayFlag },
    })
  );

  await env.DB.batch(stmts);

  return {
    admitted: true,
    verificationStatus: 'VIP_ADMITTED',
    scanType: 'card' as const,
    tokenMode,
    code: guest.card_code,
    guestId: guest.id,
    guestName: guest.full_name,
    vipTier: guest.vip_tier,
    loyaltyPoints: nextPoints,
    pointsAwarded,
    alreadyCheckedInToday,
    birthdayWeek: birthdayFlag,
    message: birthdayFlag
      ? `BIRTHDAY VIP ADMITTED: ${guest.full_name} (${guest.vip_tier.toUpperCase()})`
      : `VIP ADMITTED: ${guest.full_name} (${guest.vip_tier.toUpperCase()})`,
  };
}

export async function listDoorScans(env: AppEnv, tenantId: TenantId, limit = 60) {
  const safeLimit = Math.min(Math.max(limit, 1), 150);
  const res = await env.DB.prepare(
    `SELECT * FROM door_scans WHERE tenant_id = ? ORDER BY scanned_at DESC LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all();
  return res.results;
}

export async function listDoorPasses(env: AppEnv, tenantId: TenantId, limit = 60) {
  const safeLimit = Math.min(Math.max(limit, 1), 150);
  const res = await env.DB.prepare(
    `SELECT * FROM door_passes WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`
  )
    .bind(tenantId, safeLimit)
    .all();
  return res.results;
}
