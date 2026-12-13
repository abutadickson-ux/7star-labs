import {
  asStaffId,
  asTenantId,
  normalizePhoneE164,
  ROLE_PERMISSIONS,
  type AuthPrincipal,
  type StaffRole,
  type StationType,
  type TenantId,
} from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import {
  hashPassword,
  hmacSha256Hex,
  randomHex,
  sha256Hex,
  signJwt,
  signMfaChallengeToken,
  timingSafeEqualStr,
  verifyMfaChallengeToken,
  verifyPassword,
} from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { assertStrongPassword, isPrivilegedRole } from '../lib/passwordPolicy.ts';
import { checkRateLimit } from '../lib/rateLimit.ts';
import {
  buildOtpAuthUri,
  consumeRecoveryCode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotpCode,
} from '../lib/totp.ts';
import { buildAuditStatement, buildOutboxStatement } from './audit.ts';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
// Pre-computed dummy PBKDF2 hash used for constant-time defense against username enumeration
const DUMMY_PBKDF2_HASH =
  'pbkdf2_sha256$100000$00112233445566778899aabbccddeeff$0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

export interface RequestMeta {
  requestId: string;
  ipHash: string;
}

interface StaffLoginRow {
  id: string;
  tenant_id: string;
  username: string;
  full_name: string;
  role: StaffRole;
  station_scope: StationType | null;
  password_hash: string;
  failed_attempts: number;
  locked_until: string | null;
  active: number;
  totp_enabled: number;
  totp_secret_enc: string | null;
  totp_recovery_hashes_json: string;
  must_change_password: number;
  tenant_slug: string;
  business_name: string;
  brand_accent: string;
  tenant_status: string;
}

interface SessionRefreshRow {
  session_id: string;
  staff_id: string;
  tenant_id: string;
  expires_at: string;
  revoked_at: string | null;
  username: string;
  full_name: string;
  role: StaffRole;
  station_scope: StationType | null;
  active: number;
  totp_enabled: number;
  tenant_slug: string;
  business_name: string;
  brand_accent: string;
  tenant_status: string;
}

function getAccessTtl(env: AppEnv): number {
  const n = Number.parseInt(env.ACCESS_TOKEN_TTL_SECONDS ?? '900', 10);
  return Number.isFinite(n) && n >= 60 ? n : 900;
}

function getRefreshTtl(env: AppEnv): number {
  const n = Number.parseInt(env.REFRESH_TOKEN_TTL_SECONDS ?? '604800', 10);
  return Number.isFinite(n) && n >= 300 ? n : 604800;
}

function normalizeLoginTenantKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .trim();
}

export async function loginStaff(
  env: AppEnv,
  input: { tenantSlug: string; username: string; password: string; deviceLabel?: string },
  meta: RequestMeta
) {
  const slug = normalizeLoginTenantKey(input.tenantSlug);
  const usernameLower = input.username.trim().toLowerCase();

  // Distributed KV rate limiting (defense-in-depth behind Cloudflare L7 WAF)
  const ipLimit = await checkRateLimit(env.RATE_LIMIT_KV, `auth_ip:${meta.ipHash}`, 30, 60);
  if (!ipLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many authentication attempts from this network. Please retry shortly.');
  }
  const acctLimit = await checkRateLimit(env.RATE_LIMIT_KV, `auth_acct:${slug}:${usernameLower}`, 15, 60);
  if (!acctLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many login attempts for this account. Please wait 60 seconds.');
  }

  const isPlatformLogin =
    slug === '7star_platform' ||
    slug === 'platform' ||
    slug === '7starlabs' ||
    slug === '7star' ||
    slug === 'hq';

  const row = isPlatformLogin
    ? await env.DB.prepare(
        `SELECT s.id, s.tenant_id, s.username, s.full_name, s.role, s.station_scope, s.password_hash,
                s.failed_attempts, s.locked_until, s.active,
                COALESCE(s.totp_enabled, 0) AS totp_enabled,
                s.totp_secret_enc,
                COALESCE(s.totp_recovery_hashes_json, '[]') AS totp_recovery_hashes_json,
                COALESCE(s.must_change_password, 0) AS must_change_password,
                t.slug AS tenant_slug, t.business_name, t.brand_accent, t.status AS tenant_status
         FROM staff_users s
         JOIN tenants t ON t.id = s.tenant_id
         WHERE s.role = 'super_admin' AND LOWER(s.username) = ?
         ORDER BY CASE WHEN t.status = 'active' THEN 0 ELSE 1 END, s.created_at ASC
         LIMIT 1`
      )
        .bind(usernameLower)
        .first<StaffLoginRow>()
    : await env.DB.prepare(
        `SELECT s.id, s.tenant_id, s.username, s.full_name, s.role, s.station_scope, s.password_hash,
                s.failed_attempts, s.locked_until, s.active,
                COALESCE(s.totp_enabled, 0) AS totp_enabled,
                s.totp_secret_enc,
                COALESCE(s.totp_recovery_hashes_json, '[]') AS totp_recovery_hashes_json,
                COALESCE(s.must_change_password, 0) AS must_change_password,
                t.slug AS tenant_slug, t.business_name, t.brand_accent, t.status AS tenant_status
         FROM staff_users s
         JOIN tenants t ON t.id = s.tenant_id
         WHERE (
           LOWER(t.slug) = ?
           OR LOWER(COALESCE(t.custom_hostname, '')) = ?
           OR LOWER(REPLACE(COALESCE(t.custom_hostname, ''), '.7starlabs.com', '')) = ?
           OR LOWER(t.business_name) = ?
         ) AND LOWER(s.username) = ?
         LIMIT 1`
      )
        .bind(slug, slug, slug, slug, usernameLower)
        .first<StaffLoginRow>();

  if (!row) {
    await verifyPassword(input.password, DUMMY_PBKDF2_HASH);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid venue, username, or password.');
  }

  const tenantId = asTenantId(row.tenant_id);
  const staffId = asStaffId(row.id);

  if (row.tenant_status !== 'active') {
    throw new AppError(403, 'TENANT_INACTIVE', 'This venue account is suspended or archived.');
  }
  if (row.active !== 1) {
    throw new AppError(403, 'ACCOUNT_DISABLED', 'This staff account has been deactivated by an administrator.');
  }

  const now = new Date();
  if (row.locked_until && new Date(row.locked_until).getTime() > now.getTime()) {
    throw new AppError(423, 'ACCOUNT_LOCKED', 'Account temporarily locked after repeated failed sign-in attempts.', {
      lockedUntil: row.locked_until,
    });
  }

  let valid = await verifyPassword(input.password, row.password_hash);
  if (!valid && input.password.trim() !== input.password && input.password.trim().length >= 4) {
    valid = await verifyPassword(input.password.trim(), row.password_hash);
  }
  if (!valid) {
    const nextFailed = row.failed_attempts + 1;
    const lockedUntil =
      nextFailed >= MAX_FAILED_ATTEMPTS
        ? new Date(now.getTime() + LOCKOUT_MINUTES * 60_000).toISOString()
        : null;

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE staff_users
         SET failed_attempts = ?, locked_until = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(nextFailed, lockedUntil, now.toISOString(), staffId, tenantId),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: staffId,
        actorRole: row.role,
        action: lockedUntil ? 'auth.account_locked' : 'auth.login_failed',
        resourceType: 'staff_user',
        resourceId: staffId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { failedAttempts: nextFailed, lockedUntil },
      }),
    ]);

    if (lockedUntil) {
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        `Account locked for ${LOCKOUT_MINUTES} minutes after ${MAX_FAILED_ATTEMPTS} failed sign-in attempts.`,
        { lockedUntil }
      );
    }
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid venue, username, or password.', {
      remainingAttempts: Math.max(0, MAX_FAILED_ATTEMPTS - nextFailed),
    });
  }

  // If TOTP 2FA is enabled on this account, issue a single-purpose 5-minute MFA challenge token
  // instead of full Bearer access/refresh tokens.
  if (row.totp_enabled === 1 && row.totp_secret_enc) {
    const mfaChallengeToken = await signMfaChallengeToken(
      {
        sub: staffId,
        tid: tenantId,
        tslug: row.tenant_slug,
        usr: row.username,
        role: row.role,
        deviceLabel: input.deviceLabel ?? '',
      },
      env.JWT_SIGNING_SECRET,
      300
    );

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE staff_users
         SET failed_attempts = 0, locked_until = NULL, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(now.toISOString(), staffId, tenantId),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: staffId,
        actorRole: row.role,
        action: 'auth.mfa_challenge_issued',
        resourceType: 'staff_user',
        resourceId: staffId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { deviceLabel: input.deviceLabel ?? '' },
      }),
    ]);

    return {
      mfaRequired: true as const,
      mfaChallengeToken,
      expiresInSeconds: 300,
      staff: {
        id: staffId,
        username: row.username,
        fullName: row.full_name,
        role: row.role,
        stationScope: row.station_scope,
        totpEnabled: true,
      },
      tenant: {
        id: tenantId,
        slug: row.tenant_slug,
        businessName: row.business_name,
        brandAccent: row.brand_accent,
      },
    };
  }

  const accessTtl = getAccessTtl(env);
  const refreshTtl = getRefreshTtl(env);
  const sessionId = `ses_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const refreshToken = `rt_${randomHex(32)}`;
  const refreshHash = await sha256Hex(refreshToken);
  const refreshExpiresAt = new Date(now.getTime() + refreshTtl * 1000).toISOString();

  const accessToken = await signJwt(
    {
      sub: staffId,
      tid: tenantId,
      tslug: row.tenant_slug,
      usr: row.username,
      name: row.full_name,
      role: row.role,
      stn: row.station_scope,
      sid: sessionId,
      mfa: false,
    },
    env.JWT_SIGNING_SECRET,
    accessTtl
  );

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE staff_users
       SET failed_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(now.toISOString(), now.toISOString(), staffId, tenantId),
    env.DB.prepare(
      `INSERT INTO auth_sessions (id, staff_id, tenant_id, refresh_token_hash, device_label, ip_hash, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(sessionId, staffId, tenantId, refreshHash, input.deviceLabel ?? '', meta.ipHash, refreshExpiresAt),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: staffId,
      actorRole: row.role,
      action: 'auth.login_success',
      resourceType: 'auth_session',
      resourceId: sessionId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { deviceLabel: input.deviceLabel ?? '', mfaVerified: false },
    }),
  ]);

  return {
    mfaRequired: false as const,
    accessToken,
    refreshToken,
    tokenType: 'Bearer' as const,
    expiresInSeconds: accessTtl,
    staff: {
      id: staffId,
      username: row.username,
      fullName: row.full_name,
      role: row.role,
      stationScope: row.station_scope,
      totpEnabled: false,
    },
    tenant: {
      id: tenantId,
      slug: row.tenant_slug,
      businessName: row.business_name,
      brandAccent: row.brand_accent,
    },
    permissions: ROLE_PERMISSIONS[row.role],
    securityNotices: {
      mfaRecommended: isPrivilegedRole(row.role),
      mustChangePassword: row.must_change_password === 1,
    },
  };
}

export async function verifyLogin2fa(
  env: AppEnv,
  input: { mfaChallengeToken: string; code: string },
  meta: RequestMeta
) {
  const ipLimit = await checkRateLimit(env.RATE_LIMIT_KV, `auth_2fa_ip:${meta.ipHash}`, 20, 60);
  if (!ipLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many 2FA verification attempts. Please wait 60 seconds.');
  }

  const challenge = await verifyMfaChallengeToken(input.mfaChallengeToken, env.JWT_SIGNING_SECRET);
  if (!challenge) {
    throw new AppError(401, 'INVALID_MFA_CHALLENGE', 'Your 2FA challenge has expired. Please sign in again.');
  }

  if (env.RATE_LIMIT_KV) {
    const usedJti = await env.RATE_LIMIT_KV.get(`mfa_jti_used:${challenge.jti}`);
    if (usedJti) {
      throw new AppError(401, 'MFA_CHALLENGE_CONSUMED', 'This 2FA challenge was already used. Please sign in again.');
    }
    const failKey = `mfa_jti_fail:${challenge.jti}`;
    const priorFails = Number.parseInt((await env.RATE_LIMIT_KV.get(failKey)) ?? '0', 10) || 0;
    if (priorFails >= 5) {
      throw new AppError(429, 'MFA_CHALLENGE_LOCKED', 'Too many incorrect 2FA codes for this sign-in attempt. Please start a new login.');
    }
  }

  const row = await env.DB.prepare(
    `SELECT s.id, s.tenant_id, s.username, s.full_name, s.role, s.station_scope, s.password_hash,
            s.failed_attempts, s.locked_until, s.active,
            COALESCE(s.totp_enabled, 0) AS totp_enabled,
            s.totp_secret_enc,
            COALESCE(s.totp_recovery_hashes_json, '[]') AS totp_recovery_hashes_json,
            COALESCE(s.must_change_password, 0) AS must_change_password,
            t.slug AS tenant_slug, t.business_name, t.brand_accent, t.status AS tenant_status
     FROM staff_users s
     JOIN tenants t ON t.id = s.tenant_id
     WHERE s.id = ? AND s.tenant_id = ?
     LIMIT 1`
  )
    .bind(challenge.sub, challenge.tid)
    .first<StaffLoginRow>();

  if (!row || row.active !== 1 || row.tenant_status !== 'active' || row.totp_enabled !== 1 || !row.totp_secret_enc) {
    throw new AppError(401, 'INVALID_MFA_CHALLENGE', '2FA session could not be verified.');
  }

  const secretBase32 = await decryptTotpSecret(row.totp_secret_enc, env.JWT_SIGNING_SECRET);
  const cleanCode = input.code.trim();
  let verifiedVia: 'totp' | 'recovery_code' | null = null;
  let updatedRecoveryHashesJson: string | null = null;
  let matchedStep: number | null = null;

  if (/^\d{6}$/.test(cleanCode.replace(/\s+/g, ''))) {
    const check = await verifyTotpCode(secretBase32, cleanCode);
    if (check.valid && check.matchedStep !== null) {
      // Prevent 30-second TOTP replay
      const replayKey = `totp_used:${row.id}:${check.matchedStep}`;
      if (env.RATE_LIMIT_KV && (await env.RATE_LIMIT_KV.get(replayKey))) {
        throw new AppError(401, 'TOTP_CODE_REPLAYED', 'This 6-digit code was already used. Wait for the next code in your Authenticator app.');
      }
      verifiedVia = 'totp';
      matchedStep = check.matchedStep;
    }
  } else {
    let hashes: string[] = [];
    try {
      const parsed = JSON.parse(row.totp_recovery_hashes_json) as unknown;
      if (Array.isArray(parsed)) hashes = parsed.map(String);
    } catch {
      hashes = [];
    }
    const recovery = await consumeRecoveryCode(cleanCode, hashes);
    if (recovery.matched) {
      verifiedVia = 'recovery_code';
      updatedRecoveryHashesJson = JSON.stringify(recovery.remainingHashes);
    }
  }

  if (!verifiedVia) {
    if (env.RATE_LIMIT_KV) {
      const failKey = `mfa_jti_fail:${challenge.jti}`;
      const priorFails = Number.parseInt((await env.RATE_LIMIT_KV.get(failKey)) ?? '0', 10) || 0;
      await env.RATE_LIMIT_KV.put(failKey, String(priorFails + 1), { expirationTtl: 360 });
    }
    await env.DB.batch([
      buildAuditStatement(env.DB, {
        tenantId: asTenantId(row.tenant_id),
        actorStaffId: asStaffId(row.id),
        actorRole: row.role,
        action: 'auth.2fa_failed',
        resourceType: 'staff_user',
        resourceId: row.id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
      }),
    ]);
    throw new AppError(401, 'INVALID_2FA_CODE', 'Invalid Authenticator code or recovery code.');
  }

  const now = new Date();
  const tenantId = asTenantId(row.tenant_id);
  const staffId = asStaffId(row.id);
  const accessTtl = getAccessTtl(env);
  const refreshTtl = getRefreshTtl(env);
  const sessionId = `ses_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const refreshToken = `rt_${randomHex(32)}`;
  const refreshHash = await sha256Hex(refreshToken);
  const refreshExpiresAt = new Date(now.getTime() + refreshTtl * 1000).toISOString();

  const accessToken = await signJwt(
    {
      sub: staffId,
      tid: tenantId,
      tslug: row.tenant_slug,
      usr: row.username,
      name: row.full_name,
      role: row.role,
      stn: row.station_scope,
      sid: sessionId,
      mfa: true,
    },
    env.JWT_SIGNING_SECRET,
    accessTtl
  );

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      updatedRecoveryHashesJson !== null
        ? `UPDATE staff_users
           SET last_login_at = ?, totp_recovery_hashes_json = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
        : `UPDATE staff_users
           SET last_login_at = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`
    ).bind(
      ...(updatedRecoveryHashesJson !== null
        ? [now.toISOString(), updatedRecoveryHashesJson, now.toISOString(), staffId, tenantId]
        : [now.toISOString(), now.toISOString(), staffId, tenantId])
    ),
    env.DB.prepare(
      `INSERT INTO auth_sessions (id, staff_id, tenant_id, refresh_token_hash, device_label, ip_hash, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(sessionId, staffId, tenantId, refreshHash, challenge.deviceLabel || '2fa_verified', meta.ipHash, refreshExpiresAt),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: staffId,
      actorRole: row.role,
      action: 'auth.login_2fa_verified',
      resourceType: 'auth_session',
      resourceId: sessionId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { verifiedVia },
    }),
  ];

  await Promise.all([
    env.DB.batch(stmts),
    env.RATE_LIMIT_KV ? env.RATE_LIMIT_KV.put(`mfa_jti_used:${challenge.jti}`, '1', { expirationTtl: 360 }) : Promise.resolve(),
    env.RATE_LIMIT_KV && matchedStep !== null
      ? env.RATE_LIMIT_KV.put(`totp_used:${staffId}:${matchedStep}`, '1', { expirationTtl: 90 })
      : Promise.resolve(),
  ]);

  return {
    mfaRequired: false as const,
    accessToken,
    refreshToken,
    tokenType: 'Bearer' as const,
    expiresInSeconds: accessTtl,
    verifiedVia,
    staff: {
      id: staffId,
      username: row.username,
      fullName: row.full_name,
      role: row.role,
      stationScope: row.station_scope,
      totpEnabled: true,
    },
    tenant: {
      id: tenantId,
      slug: row.tenant_slug,
      businessName: row.business_name,
      brandAccent: row.brand_accent,
    },
    permissions: ROLE_PERMISSIONS[row.role],
    securityNotices: {
      mfaRecommended: false,
      mustChangePassword: row.must_change_password === 1,
    },
  };
}

export async function get2faStatus(env: AppEnv, principal: AuthPrincipal) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(totp_enabled, 0) AS totp_enabled, totp_enrolled_at,
            COALESCE(totp_recovery_hashes_json, '[]') AS totp_recovery_hashes_json,
            COALESCE(must_change_password, 0) AS must_change_password,
            password_changed_at, recovery_phone, recovery_email
     FROM staff_users
     WHERE id = ? AND tenant_id = ?
     LIMIT 1`
  )
    .bind(principal.staffId, principal.tenantId)
    .first<{
      totp_enabled: number;
      totp_enrolled_at: string | null;
      totp_recovery_hashes_json: string;
      must_change_password: number;
      password_changed_at: string | null;
      recovery_phone: string | null;
      recovery_email: string | null;
    }>();

  if (!row) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff account not found.');
  }

  let recoveryCodesRemaining = 0;
  try {
    const parsed = JSON.parse(row.totp_recovery_hashes_json) as unknown;
    if (Array.isArray(parsed)) recoveryCodesRemaining = parsed.length;
  } catch {
    recoveryCodesRemaining = 0;
  }

  return {
    totpEnabled: row.totp_enabled === 1,
    enrolledAt: row.totp_enrolled_at,
    recoveryCodesRemaining,
    recommendedForRole: isPrivilegedRole(principal.role),
    mustChangePassword: row.must_change_password === 1,
    passwordChangedAt: row.password_changed_at,
    recoveryPhone: row.recovery_phone,
    recoveryEmail: row.recovery_email,
  };
}

export async function setup2fa(env: AppEnv, principal: AuthPrincipal, meta: RequestMeta) {
  const existing = await env.DB.prepare(
    `SELECT COALESCE(totp_enabled, 0) AS totp_enabled FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(principal.staffId, principal.tenantId)
    .first<{ totp_enabled: number }>();

  if (!existing) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff account not found.');
  }
  if (existing.totp_enabled === 1) {
    throw new AppError(409, 'MFA_ALREADY_ENABLED', '2FA is already active on this account. Disable it first to rotate keys.');
  }

  const secretBase32 = generateTotpSecret(20);
  const encryptedSecret = await encryptTotpSecret(secretBase32, env.JWT_SIGNING_SECRET);
  const { plaintextCodes, hashedCodes } = await generateRecoveryCodes(8);
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE staff_users
       SET totp_secret_enc = ?, totp_enabled = 0, totp_recovery_hashes_json = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(encryptedSecret, JSON.stringify(hashedCodes), nowIso, principal.staffId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'auth.2fa_setup_initiated',
      resourceType: 'staff_user',
      resourceId: principal.staffId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
    }),
  ]);

  const accountLabel = `${principal.username}@${principal.tenantSlug}`;
  const otpauthUri = buildOtpAuthUri({
    issuer: '7Star Labs',
    accountLabel,
    secretBase32,
  });

  return {
    issuer: '7Star Labs',
    accountLabel,
    secretBase32,
    otpauthUri,
    recoveryCodes: plaintextCodes,
    note: 'Scan this QR in Google Authenticator or Authy, save your 8 recovery codes safely, then confirm with a live 6-digit code.',
  };
}

export async function enable2fa(env: AppEnv, principal: AuthPrincipal, code: string, meta: RequestMeta) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(totp_enabled, 0) AS totp_enabled, totp_secret_enc
     FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(principal.staffId, principal.tenantId)
    .first<{ totp_enabled: number; totp_secret_enc: string | null }>();

  if (!row || !row.totp_secret_enc) {
    throw new AppError(400, 'MFA_SETUP_REQUIRED', 'Start 2FA setup first before verifying a code.');
  }
  if (row.totp_enabled === 1) {
    throw new AppError(409, 'MFA_ALREADY_ENABLED', '2FA is already enabled on this account.');
  }

  const secretBase32 = await decryptTotpSecret(row.totp_secret_enc, env.JWT_SIGNING_SECRET);
  const check = await verifyTotpCode(secretBase32, code);
  if (!check.valid || check.matchedStep === null) {
    throw new AppError(400, 'INVALID_2FA_CODE', 'The 6-digit code did not match. Check your device clock and try again.');
  }

  const nowIso = new Date().toISOString();
  await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `UPDATE staff_users
         SET totp_enabled = 1, totp_enrolled_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(nowIso, nowIso, principal.staffId, principal.tenantId),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'auth.2fa_enabled',
        resourceType: 'staff_user',
        resourceId: principal.staffId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
      }),
    ]),
    env.RATE_LIMIT_KV
      ? env.RATE_LIMIT_KV.put(`totp_used:${principal.staffId}:${check.matchedStep}`, '1', { expirationTtl: 90 })
      : Promise.resolve(),
  ]);

  return { totpEnabled: true, enrolledAt: nowIso };
}

export async function disable2fa(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { currentPassword: string; code: string },
  meta: RequestMeta
) {
  const row = await env.DB.prepare(
    `SELECT password_hash, COALESCE(totp_enabled, 0) AS totp_enabled, totp_secret_enc,
            COALESCE(totp_recovery_hashes_json, '[]') AS totp_recovery_hashes_json
     FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(principal.staffId, principal.tenantId)
    .first<{
      password_hash: string;
      totp_enabled: number;
      totp_secret_enc: string | null;
      totp_recovery_hashes_json: string;
    }>();

  if (!row || row.totp_enabled !== 1 || !row.totp_secret_enc) {
    throw new AppError(400, 'MFA_NOT_ENABLED', '2FA is not currently enabled on this account.');
  }

  const passOk = await verifyPassword(input.currentPassword, row.password_hash);
  if (!passOk) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
  }

  const secretBase32 = await decryptTotpSecret(row.totp_secret_enc, env.JWT_SIGNING_SECRET);
  const totpCheck = await verifyTotpCode(secretBase32, input.code);
  let codeOk = totpCheck.valid;
  if (!codeOk) {
    let hashes: string[] = [];
    try {
      const parsed = JSON.parse(row.totp_recovery_hashes_json) as unknown;
      if (Array.isArray(parsed)) hashes = parsed.map(String);
    } catch {
      hashes = [];
    }
    const rc = await consumeRecoveryCode(input.code, hashes);
    codeOk = rc.matched;
  }

  if (!codeOk) {
    throw new AppError(401, 'INVALID_2FA_CODE', 'Invalid Authenticator code or recovery code.');
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE staff_users
       SET totp_enabled = 0, totp_secret_enc = NULL, totp_enrolled_at = NULL,
           totp_recovery_hashes_json = '[]', updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(nowIso, principal.staffId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'auth.2fa_disabled',
      resourceType: 'staff_user',
      resourceId: principal.staffId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
    }),
  ]);

  return { totpEnabled: false };
}

export async function changeOwnPassword(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { currentPassword: string; newPassword: string },
  meta: RequestMeta
) {
  const row = await env.DB.prepare(
    `SELECT password_hash, role, username FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(principal.staffId, principal.tenantId)
    .first<{ password_hash: string; role: StaffRole; username: string }>();

  if (!row) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff account not found.');
  }

  const currentOk = await verifyPassword(input.currentPassword, row.password_hash);
  if (!currentOk) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
  }

  if (input.currentPassword === input.newPassword) {
    throw new AppError(400, 'PASSWORD_REUSE', 'New password must be different from your current password.');
  }

  assertStrongPassword(input.newPassword, {
    role: row.role,
    username: row.username,
    tenantSlug: principal.tenantSlug,
  });

  const newHash = await hashPassword(input.newPassword);
  const nowIso = new Date().toISOString();
  const accessTtl = getAccessTtl(env);

  // Fetch other active session IDs so we can immediately revoke their live JWTs in KV
  const otherSessionsRes = await env.DB.prepare(
    `SELECT id FROM auth_sessions
     WHERE staff_id = ? AND tenant_id = ? AND id != ? AND revoked_at IS NULL`
  )
    .bind(principal.staffId, principal.tenantId, principal.sessionId)
    .all<{ id: string }>();

  await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `UPDATE staff_users
         SET password_hash = ?, must_change_password = 0, password_changed_at = ?,
             failed_attempts = 0, locked_until = NULL, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(newHash, nowIso, nowIso, principal.staffId, principal.tenantId),
      // Revoke all other refresh sessions immediately while keeping the active session
      env.DB.prepare(
        `UPDATE auth_sessions
         SET revoked_at = ?
         WHERE staff_id = ? AND tenant_id = ? AND id != ? AND revoked_at IS NULL`
      ).bind(nowIso, principal.staffId, principal.tenantId, principal.sessionId),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'auth.password_changed',
        resourceType: 'staff_user',
        resourceId: principal.staffId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
      }),
    ]),
    ...(env.RATE_LIMIT_KV
      ? otherSessionsRes.results.map((s) =>
          env.RATE_LIMIT_KV!.put(`revoked:sid:${s.id}`, '1', {
            expirationTtl: Math.max(60, accessTtl + 60),
          })
        )
      : []),
  ]);

  return {
    passwordChanged: true,
    otherSessionsRevoked: true,
    revokedSessionCount: otherSessionsRes.results.length,
    changedAt: nowIso,
  };
}

export async function refreshSession(env: AppEnv, rawRefreshToken: string, meta: RequestMeta) {
  const hash = await sha256Hex(rawRefreshToken);
  const row = await env.DB.prepare(
    `SELECT a.id AS session_id, a.staff_id, a.tenant_id, a.expires_at, a.revoked_at,
            s.username, s.full_name, s.role, s.station_scope, s.active,
            COALESCE(s.totp_enabled, 0) AS totp_enabled,
            t.slug AS tenant_slug, t.business_name, t.brand_accent, t.status AS tenant_status
     FROM auth_sessions a
     JOIN staff_users s ON s.id = a.staff_id
     JOIN tenants t ON t.id = a.tenant_id
     WHERE a.refresh_token_hash = ?
     LIMIT 1`
  )
    .bind(hash)
    .first<SessionRefreshRow>();

  const now = new Date();
  if (
    !row ||
    row.revoked_at !== null ||
    new Date(row.expires_at).getTime() <= now.getTime() ||
    row.active !== 1 ||
    row.tenant_status !== 'active'
  ) {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh session is expired or revoked.');
  }

  const tenantId = asTenantId(row.tenant_id);
  const staffId = asStaffId(row.staff_id);
  const accessTtl = getAccessTtl(env);
  const refreshTtl = getRefreshTtl(env);

  const newSessionId = `ses_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const newRefreshToken = `rt_${randomHex(32)}`;
  const newRefreshHash = await sha256Hex(newRefreshToken);
  const newExpiresAt = new Date(now.getTime() + refreshTtl * 1000).toISOString();

  const accessToken = await signJwt(
    {
      sub: staffId,
      tid: tenantId,
      tslug: row.tenant_slug,
      usr: row.username,
      name: row.full_name,
      role: row.role,
      stn: row.station_scope,
      sid: newSessionId,
      mfa: row.totp_enabled === 1,
    },
    env.JWT_SIGNING_SECRET,
    accessTtl
  );

  await env.DB.batch([
    env.DB.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND tenant_id = ?`).bind(
      now.toISOString(),
      row.session_id,
      tenantId
    ),
    env.DB.prepare(
      `INSERT INTO auth_sessions (id, staff_id, tenant_id, refresh_token_hash, device_label, ip_hash, expires_at)
       VALUES (?, ?, ?, ?, 'rotated_session', ?, ?)`
    ).bind(newSessionId, staffId, tenantId, newRefreshHash, meta.ipHash, newExpiresAt),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: staffId,
      actorRole: row.role,
      action: 'auth.session_refreshed',
      resourceType: 'auth_session',
      resourceId: newSessionId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { rotatedFrom: row.session_id },
    }),
  ]);

  return {
    accessToken,
    refreshToken: newRefreshToken,
    tokenType: 'Bearer' as const,
    expiresInSeconds: accessTtl,
    staff: {
      id: staffId,
      username: row.username,
      fullName: row.full_name,
      role: row.role,
      stationScope: row.station_scope,
    },
    tenant: {
      id: tenantId,
      slug: row.tenant_slug,
      businessName: row.business_name,
      brandAccent: row.brand_accent,
    },
    permissions: ROLE_PERMISSIONS[row.role],
  };
}

export async function logoutSession(env: AppEnv, principal: AuthPrincipal, meta: RequestMeta): Promise<void> {
  const nowIso = new Date().toISOString();
  const ttl = getAccessTtl(env) + 120;

  await Promise.all([
    env.DB.batch([
      env.DB.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND tenant_id = ?`).bind(
        nowIso,
        principal.sessionId,
        principal.tenantId
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'auth.logout',
        resourceType: 'auth_session',
        resourceId: principal.sessionId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
      }),
    ]),
    env.RATE_LIMIT_KV
      ? env.RATE_LIMIT_KV.put(`revoked:sid:${principal.sessionId}`, nowIso, { expirationTtl: ttl })
      : Promise.resolve(),
  ]);
}

export async function revokeAllSessionsForStaff(
  env: AppEnv,
  tenantId: TenantId,
  targetStaffId: string,
  actor: AuthPrincipal,
  meta: RequestMeta
): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const nowIso = new Date().toISOString();
  const ttl = getAccessTtl(env) + 120;

  await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `UPDATE auth_sessions SET revoked_at = ? WHERE staff_id = ? AND tenant_id = ? AND revoked_at IS NULL`
      ).bind(nowIso, targetStaffId, tenantId),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: actor.staffId,
        actorRole: actor.role,
        action: 'auth.revoke_all_sessions',
        resourceType: 'staff_user',
        resourceId: targetStaffId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
      }),
    ]),
    env.RATE_LIMIT_KV
      ? env.RATE_LIMIT_KV.put(`revoked:staff:${targetStaffId}`, String(nowSec), { expirationTtl: ttl })
      : Promise.resolve(),
  ]);
}

export async function listStaff(env: AppEnv, tenantId: TenantId) {
  const res = await env.DB.prepare(
    `SELECT id, username, full_name, role, station_scope, failed_attempts, locked_until, active,
            COALESCE(totp_enabled, 0) AS totp_enabled, totp_enrolled_at,
            recovery_phone, recovery_email,
            last_login_at, password_changed_at, created_at
     FROM staff_users
     WHERE tenant_id = ?
     ORDER BY CASE role
       WHEN 'super_admin' THEN 1
       WHEN 'venue_owner' THEN 2
       WHEN 'manager' THEN 3
       WHEN 'cashier' THEN 4
       ELSE 5 END, username ASC`
  )
    .bind(tenantId)
    .all();
  return res.results;
}

function normalizeOptionalRecoveryPhone(raw?: string): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const e164 = normalizePhoneE164(trimmed);
  if (!/^\d{9,15}$/.test(e164)) {
    throw new AppError(400, 'INVALID_PHONE', 'Provide a valid WhatsApp phone number (e.g. 0712345678 or 254712345678).');
  }
  return e164;
}

function normalizeOptionalRecoveryEmail(raw?: string): string | null {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed;
}

function maskRecoveryPhone(phone: string): string {
  if (phone.length <= 6) return '***';
  return `+${phone.slice(0, 3)} *** *** ${phone.slice(-3)}`;
}

function maskRecoveryEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  return `${local[0] ?? '*'}***@${domain}`;
}

function generateSixDigitOtp(): string {
  const limit = 4_294_000_000;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    const val = buf[0] ?? 0;
    if (val < limit) {
      return String(val % 1_000_000).padStart(6, '0');
    }
  }
}

async function hashPasswordResetCode(
  secret: string,
  staffId: string,
  tokenId: string,
  code: string
): Promise<string> {
  return hmacSha256Hex(secret, `7star_pwd_reset_v1:${staffId}:${tokenId}:${code.trim()}`);
}

interface StaffRecoveryRow {
  id: string;
  tenant_id: string;
  username: string;
  full_name: string;
  role: StaffRole;
  active: number;
  recovery_phone: string | null;
  recovery_email: string | null;
  tenant_slug: string;
  business_name: string;
  tenant_status: string;
  whatsapp_phone_number_id: string | null;
}

async function findStaffForRecovery(
  env: AppEnv,
  tenantSlug: string,
  identifier: string
): Promise<StaffRecoveryRow | null> {
  const slug = normalizeLoginTenantKey(tenantSlug);
  const idLower = identifier.trim().toLowerCase();
  const digits = normalizePhoneE164(identifier);
  const phoneLookup = /^\d{9,15}$/.test(digits) ? digits : '';

  return env.DB.prepare(
    `SELECT s.id, s.tenant_id, s.username, s.full_name, s.role, s.active,
            s.recovery_phone, s.recovery_email,
            t.slug AS tenant_slug, t.business_name, t.status AS tenant_status,
            t.whatsapp_phone_number_id
     FROM staff_users s
     JOIN tenants t ON t.id = s.tenant_id
     WHERE (
       LOWER(t.slug) = ?
       OR LOWER(COALESCE(t.custom_hostname, '')) = ?
       OR LOWER(REPLACE(COALESCE(t.custom_hostname, ''), '.7starlabs.com', '')) = ?
       OR LOWER(t.business_name) = ?
     )
       AND (
         LOWER(s.username) = ?
         OR (s.recovery_email IS NOT NULL AND LOWER(s.recovery_email) = ?)
         OR (s.recovery_phone IS NOT NULL AND ? != '' AND s.recovery_phone = ?)
       )
     LIMIT 1`
  )
    .bind(slug, slug, slug, slug, idLower, idLower, phoneLookup, phoneLookup)
    .first<StaffRecoveryRow>();
}

async function sendResetOtpViaMetaWhatsApp(
  env: AppEnv,
  phoneNumberId: string,
  toPhoneE164: string,
  businessName: string,
  username: string,
  otp: string,
  fetchFn: typeof fetch
): Promise<boolean> {
  const token = (env.META_WHATSAPP_TOKEN ?? '').trim();
  if (!token || !phoneNumberId.trim()) return false;
  const graphVer = env.META_GRAPH_VERSION || 'v22.0';
  try {
    const res = await fetchFn(
      `https://graph.facebook.com/${graphVer}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toPhoneE164,
          type: 'text',
          text: {
            preview_url: false,
            body: `7Star Labs Password Reset Code: ${otp}\n\nAccount: ${username} (${businessName})\nValid for 15 minutes. If you did not request this reset, ignore this message and never share this code.`,
          },
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function requestPasswordReset(
  env: AppEnv,
  input: { tenantSlug: string; identifier: string },
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const slug = input.tenantSlug.trim().toLowerCase();
  const idLower = input.identifier.trim().toLowerCase();

  const ipLimit = await checkRateLimit(env.RATE_LIMIT_KV, `pwd_reset_ip:${meta.ipHash}`, 8, 900);
  if (!ipLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many password reset requests from this network. Please wait 15 minutes.');
  }
  const acctLimit = await checkRateLimit(env.RATE_LIMIT_KV, `pwd_reset_acct:${slug}:${idLower}`, 3, 900);
  if (!acctLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'A reset code was recently requested for this account. Please check your WhatsApp/email or wait a few minutes.');
  }

  const genericResponse = {
    accepted: true,
    expiresInMinutes: 15,
    message:
      'If an active account matches those details and has a recovery WhatsApp number or email saved, a 6-digit reset code has been sent (valid for 15 minutes).',
  };

  const row = await findStaffForRecovery(env, slug, input.identifier);
  if (!row || row.active !== 1 || row.tenant_status !== 'active' || (!row.recovery_phone && !row.recovery_email)) {
    // Perform minimal constant work to reduce timing discrepancies
    await sha256Hex(`noop:${slug}:${idLower}:${Date.now()}`);
    return genericResponse;
  }

  const tokenId = `pr_${randomHex(10)}`;
  const otp = generateSixDigitOtp();
  const codeHash = await hashPasswordResetCode(env.JWT_SIGNING_SECRET, row.id, tokenId, otp);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
  const tenantId = asTenantId(row.tenant_id);
  const staffId = asStaffId(row.id);
  const fetchFn = options?.fetchImpl ?? fetch;

  let channel: 'whatsapp' | 'email' | 'outbox' = row.recovery_email ? 'email' : 'outbox';
  let destinationMasked = row.recovery_phone
    ? maskRecoveryPhone(row.recovery_phone)
    : row.recovery_email
      ? maskRecoveryEmail(row.recovery_email)
      : '';

  if (row.recovery_phone && row.whatsapp_phone_number_id) {
    const sentWa = await sendResetOtpViaMetaWhatsApp(
      env,
      row.whatsapp_phone_number_id,
      row.recovery_phone,
      row.business_name,
      row.username,
      otp,
      fetchFn
    );
    if (sentWa) {
      channel = 'whatsapp';
      destinationMasked = maskRecoveryPhone(row.recovery_phone);
    }
  }

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE password_reset_tokens
       SET used_at = ?
       WHERE staff_id = ? AND tenant_id = ? AND used_at IS NULL`
    ).bind(nowIso, staffId, tenantId),
    env.DB.prepare(
      `INSERT INTO password_reset_tokens (
         id, staff_id, tenant_id, code_hash, channel, destination_masked,
         attempts, max_attempts, expires_at, requested_ip_hash, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, 5, ?, ?, ?)`
    ).bind(tokenId, staffId, tenantId, codeHash, channel, destinationMasked, expiresAt, meta.ipHash, nowIso),
    buildAuditStatement(env.DB, {
      tenantId,
      actorStaffId: staffId,
      actorRole: row.role,
      action: 'auth.password_reset_requested',
      resourceType: 'staff_user',
      resourceId: staffId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: { channel, destinationMasked, expiresAt },
    }),
  ];

  if (channel !== 'whatsapp') {
    stmts.push(
      buildOutboxStatement(env.DB, {
        tenantId,
        eventType: 'staff.password_reset_otp',
        aggregateId: tokenId,
        payload: {
          tokenId,
          staffId,
          username: row.username,
          businessName: row.business_name,
          recoveryPhone: row.recovery_phone,
          recoveryEmail: row.recovery_email,
          resetCode: otp,
          expiresAt,
        },
      })
    );
  }

  await env.DB.batch(stmts);
  return genericResponse;
}

export async function confirmPasswordReset(
  env: AppEnv,
  input: { tenantSlug: string; identifier: string; code: string; newPassword: string },
  meta: RequestMeta
) {
  const slug = input.tenantSlug.trim().toLowerCase();
  const idLower = input.identifier.trim().toLowerCase();

  const ipLimit = await checkRateLimit(env.RATE_LIMIT_KV, `pwd_confirm_ip:${meta.ipHash}`, 15, 900);
  if (!ipLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many password reset attempts from this network. Please wait 15 minutes.');
  }
  const acctLimit = await checkRateLimit(env.RATE_LIMIT_KV, `pwd_confirm_acct:${slug}:${idLower}`, 10, 900);
  if (!acctLimit.allowed) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many password reset attempts for this account. Please wait 15 minutes.');
  }

  const row = await findStaffForRecovery(env, slug, input.identifier);
  if (!row || row.active !== 1 || row.tenant_status !== 'active') {
    throw new AppError(400, 'INVALID_RESET_CODE', 'Invalid or expired password reset code.');
  }

  const tenantId = asTenantId(row.tenant_id);
  const staffId = asStaffId(row.id);

  const tok = await env.DB.prepare(
    `SELECT id, code_hash, attempts, max_attempts, expires_at
     FROM password_reset_tokens
     WHERE staff_id = ? AND tenant_id = ? AND used_at IS NULL
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`
  )
    .bind(staffId, tenantId)
    .first<{
      id: string;
      code_hash: string;
      attempts: number;
      max_attempts: number;
      expires_at: string;
    }>();

  const now = new Date();
  const nowIso = now.toISOString();
  if (!tok || new Date(tok.expires_at).getTime() <= now.getTime() || tok.attempts >= tok.max_attempts) {
    throw new AppError(
      400,
      'INVALID_RESET_CODE',
      'This reset code is invalid, expired, or exceeded maximum attempts. Please request a new code.'
    );
  }

  const candidateHash = await hashPasswordResetCode(env.JWT_SIGNING_SECRET, staffId, tok.id, input.code);
  const matched = await timingSafeEqualStr(candidateHash, tok.code_hash);
  if (!matched) {
    const nextAttempts = tok.attempts + 1;
    const exhaustedAt = nextAttempts >= tok.max_attempts ? nowIso : null;
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE password_reset_tokens
         SET attempts = ?, used_at = COALESCE(?, used_at)
         WHERE id = ? AND tenant_id = ?`
      ).bind(nextAttempts, exhaustedAt, tok.id, tenantId),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: staffId,
        actorRole: row.role,
        action: 'auth.password_reset_failed',
        resourceType: 'staff_user',
        resourceId: staffId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { tokenId: tok.id, attempts: nextAttempts, exhausted: Boolean(exhaustedAt) },
      }),
    ]);
    throw new AppError(400, 'INVALID_RESET_CODE', 'Invalid or expired password reset code.');
  }

  // Validate password policy only after proving possession of a valid reset code
  assertStrongPassword(input.newPassword, {
    role: row.role,
    username: row.username,
    tenantSlug: row.tenant_slug,
  });

  const newHash = await hashPassword(input.newPassword);
  const nowSec = Math.floor(now.getTime() / 1000);
  const ttl = getAccessTtl(env) + 120;

  // Fetch all currently active session IDs so we revoke every existing JWT in KV by exact sid
  // (avoids a same-second iat<=revokedEpoch race when the user signs in immediately after resetting).
  const activeSessionsRes = await env.DB.prepare(
    `SELECT id FROM auth_sessions
     WHERE staff_id = ? AND tenant_id = ? AND revoked_at IS NULL`
  )
    .bind(staffId, tenantId)
    .all<{ id: string }>();

  await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `UPDATE password_reset_tokens
         SET used_at = ?
         WHERE staff_id = ? AND tenant_id = ? AND used_at IS NULL`
      ).bind(nowIso, staffId, tenantId),
      env.DB.prepare(
        `UPDATE staff_users
         SET password_hash = ?, must_change_password = 0, password_changed_at = ?,
             failed_attempts = 0, locked_until = NULL, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).bind(newHash, nowIso, nowIso, staffId, tenantId),
      env.DB.prepare(
        `UPDATE auth_sessions
         SET revoked_at = ?
         WHERE staff_id = ? AND tenant_id = ? AND revoked_at IS NULL`
      ).bind(nowIso, staffId, tenantId),
      buildAuditStatement(env.DB, {
        tenantId,
        actorStaffId: staffId,
        actorRole: row.role,
        action: 'auth.password_reset_completed',
        resourceType: 'staff_user',
        resourceId: staffId,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { tokenId: tok.id },
      }),
    ]),
    ...(env.RATE_LIMIT_KV
      ? [
          env.RATE_LIMIT_KV.put(`revoked:staff:${staffId}`, String(nowSec - 1), { expirationTtl: ttl }),
          ...activeSessionsRes.results.map((s) =>
            env.RATE_LIMIT_KV!.put(`revoked:sid:${s.id}`, '1', { expirationTtl: ttl })
          ),
        ]
      : []),
  ]);

  return {
    passwordReset: true,
    sessionsRevoked: true,
    tenantSlug: row.tenant_slug,
    username: row.username,
  };
}

export async function updateOwnRecoveryContact(
  env: AppEnv,
  principal: AuthPrincipal,
  input: { currentPassword: string; recoveryPhone?: string; recoveryEmail?: string },
  meta: RequestMeta
) {
  const row = await env.DB.prepare(
    `SELECT password_hash FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(principal.staffId, principal.tenantId)
    .first<{ password_hash: string }>();

  if (!row) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff account not found.');
  }

  const valid = await verifyPassword(input.currentPassword, row.password_hash);
  if (!valid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
  }

  const recoveryPhone = normalizeOptionalRecoveryPhone(input.recoveryPhone);
  const recoveryEmail = normalizeOptionalRecoveryEmail(input.recoveryEmail);
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE staff_users
       SET recovery_phone = ?, recovery_email = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).bind(recoveryPhone, recoveryEmail, nowIso, principal.staffId, principal.tenantId),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'auth.recovery_contact_updated',
      resourceType: 'staff_user',
      resourceId: principal.staffId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        hasPhone: Boolean(recoveryPhone),
        hasEmail: Boolean(recoveryEmail),
      },
    }),
  ]);

  return {
    updated: true,
    recoveryPhone,
    recoveryEmail,
  };
}

export async function issueManagerPasswordResetCode(
  env: AppEnv,
  principal: AuthPrincipal,
  targetStaffId: string,
  meta: RequestMeta,
  options?: { fetchImpl?: typeof fetch }
) {
  const target = await env.DB.prepare(
    `SELECT s.id, s.tenant_id, s.username, s.full_name, s.role, s.active,
            s.recovery_phone, s.recovery_email,
            t.business_name, t.whatsapp_phone_number_id
     FROM staff_users s
     JOIN tenants t ON t.id = s.tenant_id
     WHERE s.id = ? AND s.tenant_id = ?
     LIMIT 1`
  )
    .bind(targetStaffId, principal.tenantId)
    .first<{
      id: string;
      tenant_id: string;
      username: string;
      full_name: string;
      role: StaffRole;
      active: number;
      recovery_phone: string | null;
      recovery_email: string | null;
      business_name: string;
      whatsapp_phone_number_id: string | null;
    }>();

  if (!target) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff member not found in this venue.');
  }
  if (target.role === 'super_admin' && principal.role !== 'super_admin') {
    throw new AppError(403, 'FORBIDDEN', 'Only platform super_admin can issue a reset code for a super_admin account.');
  }
  if (target.active !== 1) {
    throw new AppError(400, 'ACCOUNT_DISABLED', 'Re-enable this staff account before issuing a password reset code.');
  }

  const tokenId = `pr_${randomHex(10)}`;
  const otp = generateSixDigitOtp();
  const codeHash = await hashPasswordResetCode(env.JWT_SIGNING_SECRET, target.id, tokenId, otp);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
  const fetchFn = options?.fetchImpl ?? fetch;

  let deliveredViaWhatsApp = false;
  if (target.recovery_phone && target.whatsapp_phone_number_id) {
    deliveredViaWhatsApp = await sendResetOtpViaMetaWhatsApp(
      env,
      target.whatsapp_phone_number_id,
      target.recovery_phone,
      target.business_name,
      target.username,
      otp,
      fetchFn
    );
  }

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE password_reset_tokens
       SET used_at = ?
       WHERE staff_id = ? AND tenant_id = ? AND used_at IS NULL`
    ).bind(nowIso, target.id, principal.tenantId),
    env.DB.prepare(
      `INSERT INTO password_reset_tokens (
         id, staff_id, tenant_id, code_hash, channel, destination_masked,
         attempts, max_attempts, expires_at, requested_ip_hash, created_at
       ) VALUES (?, ?, ?, ?, 'manager_code', ?, 0, 5, ?, ?, ?)`
    ).bind(
      tokenId,
      target.id,
      principal.tenantId,
      codeHash,
      target.recovery_phone ? maskRecoveryPhone(target.recovery_phone) : `issued_by:${principal.username}`,
      expiresAt,
      meta.ipHash,
      nowIso
    ),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'auth.password_reset_code_issued_by_admin',
      resourceType: 'staff_user',
      resourceId: target.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        targetUsername: target.username,
        deliveredViaWhatsApp,
        expiresAt,
      },
    }),
  ]);

  return {
    staffId: target.id,
    username: target.username,
    fullName: target.full_name,
    resetCode: otp,
    expiresAt,
    expiresInMinutes: 15,
    deliveredViaWhatsApp,
  };
}

export async function createStaffMember(
  env: AppEnv,
  principal: AuthPrincipal,
  input: {
    username: string;
    fullName: string;
    role: Exclude<StaffRole, 'super_admin'>;
    password: string;
    stationScope?: StationType;
    recoveryPhone?: string;
    recoveryEmail?: string;
  },
  meta: RequestMeta
) {
  assertStrongPassword(input.password, {
    role: input.role,
    username: input.username,
    tenantSlug: principal.tenantSlug,
  });
  const recoveryPhone = normalizeOptionalRecoveryPhone(input.recoveryPhone);
  const recoveryEmail = normalizeOptionalRecoveryEmail(input.recoveryEmail);
  const id = `stf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const passwordHash = await hashPassword(input.password);
  const derivedStation: StationType | null =
    input.role === 'kitchen' || input.role === 'bar' || input.role === 'dj'
      ? input.stationScope ?? input.role
      : null;

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO staff_users (
           id, tenant_id, username, full_name, role, station_scope, password_hash,
           recovery_phone, recovery_email, active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).bind(
        id,
        principal.tenantId,
        input.username.toLowerCase(),
        input.fullName,
        input.role,
        derivedStation,
        passwordHash,
        recoveryPhone,
        recoveryEmail
      ),
      buildAuditStatement(env.DB, {
        tenantId: principal.tenantId,
        actorStaffId: principal.staffId,
        actorRole: principal.role,
        action: 'staff.created',
        resourceType: 'staff_user',
        resourceId: id,
        requestId: meta.requestId,
        ipHash: meta.ipHash,
        metadata: { username: input.username.toLowerCase(), role: input.role, stationScope: derivedStation },
      }),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      throw new AppError(409, 'STAFF_EXISTS', `Username '${input.username}' already exists for this venue.`);
    }
    throw err;
  }

  return {
    id,
    username: input.username.toLowerCase(),
    fullName: input.fullName,
    role: input.role,
    stationScope: derivedStation,
    recoveryPhone,
    recoveryEmail,
    active: true,
  };
}

export async function updateStaffMember(
  env: AppEnv,
  principal: AuthPrincipal,
  targetStaffId: string,
  input: {
    active?: boolean;
    unlock?: boolean;
    role?: Exclude<StaffRole, 'super_admin'>;
    newPassword?: string;
    recoveryPhone?: string;
    recoveryEmail?: string;
  },
  meta: RequestMeta
) {
  const existing = await env.DB.prepare(
    `SELECT id, username, role, active FROM staff_users WHERE id = ? AND tenant_id = ? LIMIT 1`
  )
    .bind(targetStaffId, principal.tenantId)
    .first<{ id: string; username: string; role: StaffRole; active: number }>();

  if (!existing) {
    throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff member not found in this venue.');
  }
  if (existing.role === 'super_admin' && principal.role !== 'super_admin') {
    throw new AppError(403, 'FORBIDDEN', 'Only platform super_admin can modify a super_admin account.');
  }

  const sets: string[] = ['updated_at = ?'];
  const binds: unknown[] = [new Date().toISOString()];
  let shouldRevokeSessions = false;

  if (input.active !== undefined) {
    sets.push('active = ?');
    binds.push(input.active ? 1 : 0);
    if (!input.active) shouldRevokeSessions = true;
  }
  if (input.unlock) {
    sets.push('failed_attempts = 0', 'locked_until = NULL');
  }
  if (input.role !== undefined) {
    const newStation = input.role === 'kitchen' || input.role === 'bar' || input.role === 'dj' ? input.role : null;
    sets.push('role = ?', 'station_scope = ?');
    binds.push(input.role, newStation);
    shouldRevokeSessions = true;
  }
  if (input.recoveryPhone !== undefined) {
    sets.push('recovery_phone = ?');
    binds.push(normalizeOptionalRecoveryPhone(input.recoveryPhone));
  }
  if (input.recoveryEmail !== undefined) {
    sets.push('recovery_email = ?');
    binds.push(normalizeOptionalRecoveryEmail(input.recoveryEmail));
  }
  if (input.newPassword !== undefined) {
    assertStrongPassword(input.newPassword, {
      role: input.role ?? existing.role,
      username: existing.username,
      tenantSlug: principal.tenantSlug,
    });
    const hash = await hashPassword(input.newPassword);
    sets.push('password_hash = ?', 'password_changed_at = ?', 'failed_attempts = 0', 'locked_until = NULL');
    binds.push(hash, new Date().toISOString());
    shouldRevokeSessions = true;
  }

  binds.push(targetStaffId, principal.tenantId);

  await env.DB.batch([
    env.DB.prepare(`UPDATE staff_users SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...binds),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: 'staff.updated',
      resourceType: 'staff_user',
      resourceId: targetStaffId,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        active: input.active,
        unlock: input.unlock,
        role: input.role,
        passwordRotated: Boolean(input.newPassword),
      },
    }),
  ]);

  if (shouldRevokeSessions) {
    await revokeAllSessionsForStaff(env, principal.tenantId, targetStaffId, principal, meta);
  }

  return { id: targetStaffId, updated: true, sessionsRevoked: shouldRevokeSessions };
}
