import {
  asPrincipalId,
  asTenantId,
  DomainError,
  normalizePhoneE164,
  type LoginRequestInput,
  type PasswordResetConfirmInput,
  type PasswordResetRequestInput,
  type PrincipalId,
  type ProductSlug,
  type StaffRole,
  type StationType,
  type TenantId,
  type VerifyMfaLoginInput,
} from '@7star/contracts';
import type { DbPoolLike, TransactionalDbClient } from '@7star/db';
import { sealVaultSecret, unsealVaultSecret, type VaultKeyConfig } from '@7star/vault';
import {
  generateUnbiasedSixDigitOtp,
  hashPasswordPbkdf2,
  randomHex,
  sha256Hex,
  signJwtHs256,
  timingSafeEqualStr,
  verifyJwtHs256,
  verifyPasswordPbkdf2,
  type JwtStandardClaims,
} from './crypto.ts';
import { assertStrongPassword } from './passwordPolicy.ts';
import type { AuthenticatedSession } from './rbac.ts';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecretBase32,
  hashRecoveryCodes,
  normalizeRecoveryCode,
  verifyTotpWindow,
} from './totp.ts';

export interface RequestAuditMeta {
  readonly requestId: string;
  readonly ipHash: string;
}

export interface OtpDispatchPayload {
  readonly principalId: PrincipalId;
  readonly email: string | null;
  readonly phoneE164: string | null;
  readonly otpCode: string;
  readonly expiresInMinutes: number;
}

export interface AuthRuntimeConfig {
  readonly jwtSigningSecret: string;
  readonly vault: VaultKeyConfig;
  readonly accessTokenTtlSeconds?: number;
  readonly refreshTokenTtlSeconds?: number;
  readonly mfaChallengeTtlSeconds?: number;
  readonly onDispatchPasswordResetOtp?: (payload: OtpDispatchPayload) => Promise<void>;
}

interface AccessJwtClaims extends JwtStandardClaims {
  readonly purpose: 'access';
  readonly sessionId: string;
  readonly fullName: string;
  readonly role: StaffRole;
  readonly isFounderAdmin: boolean;
  readonly productSlug: ProductSlug | null;
  readonly tenantId: string | null;
  readonly stationScope: StationType | null;
  readonly mfaVerified: boolean;
}

interface MfaChallengeJwtClaims extends JwtStandardClaims {
  readonly purpose: 'mfa_challenge';
  readonly fullName: string;
  readonly role: StaffRole;
  readonly isFounderAdmin: boolean;
  readonly productSlug: ProductSlug | null;
  readonly tenantId: string | null;
  readonly stationScope: StationType | null;
}

export type LoginResult =
  | {
      readonly mfaRequired: true;
      readonly mfaChallengeToken: string;
      readonly principal: { readonly id: PrincipalId; readonly fullName: string; readonly role: StaffRole };
    }
  | {
      readonly mfaRequired: false;
      readonly accessToken: string;
      readonly refreshToken: string;
      readonly session: AuthenticatedSession;
    };

export async function recordAuditLog(
  tx: TransactionalDbClient,
  entry: {
    productSlug: ProductSlug | null;
    tenantId: string | null;
    actorPrincipalId: string | null;
    actorRole: string;
    action: string;
    resourceType: string;
    resourceId: string;
    meta: RequestAuditMeta;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO platform.audit_logs (
       product_slug, tenant_id, actor_principal_id, actor_role, action,
       resource_type, resource_id, request_id, ip_hash, metadata_json
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
    [
      entry.productSlug,
      entry.tenantId,
      entry.actorPrincipalId,
      entry.actorRole,
      entry.action,
      entry.resourceType,
      entry.resourceId,
      entry.meta.requestId,
      entry.meta.ipHash,
      JSON.stringify(entry.details ?? {}),
    ]
  );
}

interface ResolvedLoginTarget {
  readonly principalId: PrincipalId;
  readonly email: string | null;
  readonly fullName: string;
  readonly passwordHash: string;
  readonly isFounderAdmin: boolean;
  readonly failedLoginAttempts: number;
  readonly lockedUntil: Date | string | null;
  readonly principalActive: boolean;
  readonly role: StaffRole;
  readonly productSlug: ProductSlug | null;
  readonly tenantId: TenantId | null;
  readonly tenantStatus: string | null;
  readonly stationScope: StationType | null;
  readonly hasTotp: boolean;
}

export class EnterpriseAuthService {
  private readonly pool: DbPoolLike;
  private readonly cfg: AuthRuntimeConfig;

  constructor(pool: DbPoolLike, cfg: AuthRuntimeConfig) {
    this.pool = pool;
    this.cfg = cfg;
  }

  private get accessTtlSec(): number {
    return this.cfg.accessTokenTtlSeconds ?? 900; // 15 minutes
  }

  private get refreshTtlSec(): number {
    return this.cfg.refreshTokenTtlSeconds ?? 7 * 24 * 3_600; // 7 days
  }

  private get mfaChallengeTtlSec(): number {
    return this.cfg.mfaChallengeTtlSeconds ?? 300; // 5 minutes
  }

  private mfaVaultTenantScope(principalId: PrincipalId): TenantId {
    return asTenantId(`principal_${principalId}`);
  }

  private async issueSessionTokens(
    tx: TransactionalDbClient,
    params: {
      principalId: PrincipalId;
      fullName: string;
      role: StaffRole;
      isFounderAdmin: boolean;
      productSlug: ProductSlug | null;
      tenantId: TenantId | null;
      stationScope: StationType | null;
      mfaVerified: boolean;
      deviceLabel: string;
      meta: RequestAuditMeta;
      nowMs: number;
    }
  ): Promise<{ accessToken: string; refreshToken: string; session: AuthenticatedSession }> {
    const sessionId = `ses_${randomHex(16)}`;
    const refreshToken = `rft_${randomHex(32)}`;
    const refreshSha = await sha256Hex(refreshToken);
    const expiresAtIso = new Date(params.nowMs + this.refreshTtlSec * 1_000).toISOString();

    await tx.query(
      `INSERT INTO platform.sessions (
         id, principal_id, tenant_id, product_slug, refresh_token_sha256,
         device_label, ip_hash, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)`,
      [
        sessionId,
        params.principalId,
        params.tenantId,
        params.productSlug,
        refreshSha,
        params.deviceLabel.slice(0, 100),
        params.meta.ipHash,
        expiresAtIso,
      ]
    );

    const nowSec = Math.floor(params.nowMs / 1_000);
    const claims: AccessJwtClaims = {
      sub: params.principalId,
      jti: sessionId,
      sessionId,
      iat: nowSec,
      exp: nowSec + this.accessTtlSec,
      purpose: 'access',
      fullName: params.fullName,
      role: params.role,
      isFounderAdmin: params.isFounderAdmin,
      productSlug: params.productSlug,
      tenantId: params.tenantId,
      stationScope: params.stationScope,
      mfaVerified: params.mfaVerified,
    };

    const accessToken = await signJwtHs256(claims, this.cfg.jwtSigningSecret);
    const session: AuthenticatedSession = {
      sessionId,
      principalId: params.principalId,
      fullName: params.fullName,
      role: params.role,
      isFounderAdmin: params.isFounderAdmin,
      productSlug: params.productSlug,
      tenantId: params.tenantId,
      stationScope: params.stationScope,
      mfaVerified: params.mfaVerified,
    };

    return { accessToken, refreshToken, session };
  }

  public async login(
    input: LoginRequestInput,
    meta: RequestAuditMeta,
    nowMs = Date.now()
  ): Promise<LoginResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Elevate inside transaction solely to resolve principal + membership under RLS
      await client.query(`SELECT set_config('app.is_hq_admin', 'true', true)`);

      let target: ResolvedLoginTarget | undefined;

      if (input.email) {
        const res = await client.query<{
          id: string;
          email: string | null;
          full_name: string;
          password_hash: string;
          is_founder_admin: boolean;
          failed_login_attempts: number;
          locked_until: Date | string | null;
          active: boolean;
          has_totp: boolean;
        }>(
          `SELECT p.id, p.email, p.full_name, p.password_hash, p.is_founder_admin,
                  p.failed_login_attempts, p.locked_until, p.active,
                  EXISTS (SELECT 1 FROM platform.mfa_totp m WHERE m.principal_id = p.id) AS has_totp
           FROM platform.principals p
           WHERE lower(p.email) = lower($1)
           LIMIT 1`,
          [input.email]
        );
        const row = res.rows[0];
        if (row) {
          target = {
            principalId: asPrincipalId(row.id),
            email: row.email,
            fullName: row.full_name,
            passwordHash: row.password_hash,
            isFounderAdmin: row.is_founder_admin,
            failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
            lockedUntil: row.locked_until,
            principalActive: Boolean(row.active),
            role: row.is_founder_admin ? 'founder_super_admin' : 'company_ops',
            productSlug: null,
            tenantId: null,
            tenantStatus: 'active',
            stationScope: null,
            hasTotp: Boolean(row.has_totp),
          };
        }
      } else if (input.tenantSlug && input.username) {
        const res = await client.query<{
          principal_id: string;
          email: string | null;
          full_name: string;
          password_hash: string;
          is_founder_admin: boolean;
          failed_login_attempts: number;
          locked_until: Date | string | null;
          principal_active: boolean;
          membership_active: boolean;
          role: StaffRole;
          station_scope: StationType | null;
          tenant_id: string;
          tenant_status: string;
          product_slug: ProductSlug;
          has_totp: boolean;
        }>(
          `SELECT p.id AS principal_id, p.email, p.full_name, p.password_hash, p.is_founder_admin,
                  p.failed_login_attempts, p.locked_until, p.active AS principal_active,
                  sm.active AS membership_active, sm.role, sm.station_scope,
                  pt.id AS tenant_id, pt.status AS tenant_status, pt.product_slug,
                  EXISTS (SELECT 1 FROM platform.mfa_totp m WHERE m.principal_id = p.id) AS has_totp
           FROM hq.product_tenants pt
           JOIN hospitality.staff_memberships sm ON sm.tenant_id = pt.id
           JOIN platform.principals p ON p.id = sm.principal_id
           WHERE lower(pt.slug) = lower($1)
             AND lower(sm.username) = lower($2)
           LIMIT 1`,
          [input.tenantSlug, input.username]
        );
        const row = res.rows[0];
        if (row) {
          target = {
            principalId: asPrincipalId(row.principal_id),
            email: row.email,
            fullName: row.full_name,
            passwordHash: row.password_hash,
            isFounderAdmin: row.is_founder_admin,
            failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
            lockedUntil: row.locked_until,
            principalActive: Boolean(row.principal_active && row.membership_active),
            role: row.role,
            productSlug: row.product_slug,
            tenantId: asTenantId(row.tenant_id),
            tenantStatus: row.tenant_status,
            stationScope: row.station_scope,
            hasTotp: Boolean(row.has_totp),
          };
        }
      }

      if (!target) {
        // Mitigate user enumeration timing
        await sha256Hex(`dummy_login_${input.password}`);
        await client.query('COMMIT');
        throw new DomainError(401, 'INVALID_CREDENTIALS', 'Invalid username/email or password.');
      }

      if (target.lockedUntil && new Date(target.lockedUntil).getTime() > nowMs) {
        await client.query('COMMIT');
        throw new DomainError(
          429,
          'ACCOUNT_LOCKED',
          'Account is temporarily locked after 5 failed sign-in attempts. Try again in 15 minutes or reset your password.'
        );
      }

      if (!target.principalActive) {
        await client.query('COMMIT');
        throw new DomainError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
      }

      if (target.tenantId && target.tenantStatus !== 'active') {
        await client.query('COMMIT');
        throw new DomainError(
          403,
          'TENANT_SUSPENDED',
          'This workspace is currently suspended. Contact 7Star Labs HQ support.'
        );
      }

      const passwordOk = await verifyPasswordPbkdf2(input.password, target.passwordHash);
      if (!passwordOk) {
        const nextFailures = target.failedLoginAttempts + 1;
        const lockUntilIso =
          nextFailures >= 5 ? new Date(nowMs + 15 * 60 * 1_000).toISOString() : null;

        await client.query(
          `UPDATE platform.principals
           SET failed_login_attempts = $1,
               locked_until = COALESCE($2::timestamptz, locked_until),
               updated_at = NOW()
           WHERE id = $3`,
          [nextFailures, lockUntilIso, target.principalId]
        );
        await recordAuditLog(client, {
          productSlug: target.productSlug,
          tenantId: target.tenantId,
          actorPrincipalId: target.principalId,
          actorRole: target.role,
          action: nextFailures >= 5 ? 'auth.account_locked_5_strikes' : 'auth.login_failed',
          resourceType: 'principal',
          resourceId: target.principalId,
          meta,
          details: { failedAttempts: nextFailures },
        });
        await client.query('COMMIT');
        throw new DomainError(401, 'INVALID_CREDENTIALS', 'Invalid username/email or password.');
      }

      // Reset lockout counter on valid password
      await client.query(
        `UPDATE platform.principals
         SET failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
         WHERE id = $1`,
        [target.principalId]
      );

      if (target.hasTotp) {
        const nowSec = Math.floor(nowMs / 1_000);
        const challengeClaims: MfaChallengeJwtClaims = {
          sub: target.principalId,
          jti: `mfa_${randomHex(12)}`,
          iat: nowSec,
          exp: nowSec + this.mfaChallengeTtlSec,
          purpose: 'mfa_challenge',
          fullName: target.fullName,
          role: target.role,
          isFounderAdmin: target.isFounderAdmin,
          productSlug: target.productSlug,
          tenantId: target.tenantId,
          stationScope: target.stationScope,
        };
        const mfaChallengeToken = await signJwtHs256(challengeClaims, this.cfg.jwtSigningSecret);
        await client.query('COMMIT');
        return {
          mfaRequired: true,
          mfaChallengeToken,
          principal: { id: target.principalId, fullName: target.fullName, role: target.role },
        };
      }

      const issued = await this.issueSessionTokens(client, {
        principalId: target.principalId,
        fullName: target.fullName,
        role: target.role,
        isFounderAdmin: target.isFounderAdmin,
        productSlug: target.productSlug,
        tenantId: target.tenantId,
        stationScope: target.stationScope,
        mfaVerified: false,
        deviceLabel: input.deviceLabel,
        meta,
        nowMs,
      });

      await recordAuditLog(client, {
        productSlug: target.productSlug,
        tenantId: target.tenantId,
        actorPrincipalId: target.principalId,
        actorRole: target.role,
        action: 'auth.login_succeeded',
        resourceType: 'session',
        resourceId: issued.session.sessionId,
        meta,
      });

      await client.query('COMMIT');
      return { mfaRequired: false, ...issued };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async verifyMfaLogin(
    input: VerifyMfaLoginInput,
    meta: RequestAuditMeta,
    nowMs = Date.now()
  ): Promise<{ accessToken: string; refreshToken: string; session: AuthenticatedSession }> {
    const claims = await verifyJwtHs256<MfaChallengeJwtClaims>(
      input.mfaChallengeToken,
      this.cfg.jwtSigningSecret,
      nowMs
    );
    if (claims.purpose !== 'mfa_challenge') {
      throw new DomainError(401, 'INVALID_MFA_CHALLENGE', 'Token is not a valid 2FA challenge token.');
    }

    const principalId = asPrincipalId(claims.sub);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_hq_admin', 'true', true)`);

      const mfaRes = await client.query<{
        secret_sealed: string;
        recovery_codes_hashes_json: string[];
        last_used_step: string | number;
      }>(
        `SELECT secret_sealed, recovery_codes_hashes_json, last_used_step
         FROM platform.mfa_totp
         WHERE principal_id = $1
         FOR UPDATE`,
        [principalId]
      );
      const mfaRow = mfaRes.rows[0];
      if (!mfaRow) {
        throw new DomainError(401, 'MFA_NOT_ENROLLED', '2FA is not enrolled on this account.');
      }

      const secretBase32 = await unsealVaultSecret(this.cfg.vault, {
        product: 'hospitality_os',
        tenantId: this.mfaVaultTenantScope(principalId),
        secretKind: 'totp_mfa_secret',
        sealedEnvelope: mfaRow.secret_sealed,
      });

      const trimmedCode = input.code.trim();
      let verifiedByRecovery = false;

      if (/^\d{6}$/.test(trimmedCode)) {
        const check = await verifyTotpWindow({
          secretBase32,
          code: trimmedCode,
          lastUsedStep: Number(mfaRow.last_used_step ?? 0),
          nowMs,
        });
        if (!check.valid) {
          throw new DomainError(401, 'INVALID_TOTP_CODE', 'Invalid 6-digit authenticator code.');
        }
        await client.query(
          `UPDATE platform.mfa_totp SET last_used_step = $1 WHERE principal_id = $2`,
          [check.matchedStep, principalId]
        );
      } else {
        const normalizedRecovery = normalizeRecoveryCode(trimmedCode);
        if (!normalizedRecovery) {
          throw new DomainError(401, 'INVALID_TOTP_CODE', 'Enter a valid 6-digit code or 8-character recovery code.');
        }
        const candidateHash = await sha256Hex(normalizedRecovery);
        const existingHashes = Array.isArray(mfaRow.recovery_codes_hashes_json)
          ? mfaRow.recovery_codes_hashes_json
          : [];
        let matchedIndex = -1;
        for (let i = 0; i < existingHashes.length; i++) {
          if (await timingSafeEqualStr(candidateHash, existingHashes[i]!)) {
            matchedIndex = i;
            break;
          }
        }
        if (matchedIndex === -1) {
          throw new DomainError(401, 'INVALID_RECOVERY_CODE', 'Invalid or already-used recovery code.');
        }
        const remaining = existingHashes.filter((_, idx) => idx !== matchedIndex);
        await client.query(
          `UPDATE platform.mfa_totp SET recovery_codes_hashes_json = $1::jsonb WHERE principal_id = $2`,
          [JSON.stringify(remaining), principalId]
        );
        verifiedByRecovery = true;
      }

      const issued = await this.issueSessionTokens(client, {
        principalId,
        fullName: claims.fullName,
        role: claims.role,
        isFounderAdmin: claims.isFounderAdmin,
        productSlug: claims.productSlug,
        tenantId: claims.tenantId ? asTenantId(claims.tenantId) : null,
        stationScope: claims.stationScope,
        mfaVerified: true,
        deviceLabel: input.deviceLabel,
        meta,
        nowMs,
      });

      await recordAuditLog(client, {
        productSlug: claims.productSlug,
        tenantId: claims.tenantId,
        actorPrincipalId: principalId,
        actorRole: claims.role,
        action: verifiedByRecovery ? 'auth.mfa_recovery_code_used' : 'auth.mfa_totp_verified',
        resourceType: 'session',
        resourceId: issued.session.sessionId,
        meta,
      });

      await client.query('COMMIT');
      return issued;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async authenticateAccessToken(
    bearerToken: string,
    nowMs = Date.now()
  ): Promise<AuthenticatedSession> {
    const claims = await verifyJwtHs256<AccessJwtClaims>(
      bearerToken,
      this.cfg.jwtSigningSecret,
      nowMs
    );
    if (claims.purpose !== 'access') {
      throw new DomainError(401, 'INVALID_ACCESS_TOKEN_PURPOSE', 'MFA challenge tokens cannot access protected APIs.');
    }

    // Check server-side session revocation & active tenant status
    const client = await this.pool.connect();
    try {
      const res = await client.query<{
        revoked_at: Date | string | null;
        expires_at: Date | string;
        principal_active: boolean;
        tenant_status: string | null;
      }>(
        `SELECT s.revoked_at, s.expires_at, p.active AS principal_active, pt.status AS tenant_status
         FROM platform.sessions s
         JOIN platform.principals p ON p.id = s.principal_id
         LEFT JOIN hq.product_tenants pt ON pt.id = s.tenant_id
         WHERE s.id = $1
         LIMIT 1`,
        [claims.sessionId]
      );
      const row = res.rows[0];
      if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= nowMs || !row.principal_active) {
        throw new DomainError(401, 'SESSION_REVOKED', 'Session has expired or been revoked.');
      }
      if (claims.tenantId && row.tenant_status && row.tenant_status !== 'active') {
        throw new DomainError(403, 'TENANT_SUSPENDED', 'Tenant workspace is suspended.');
      }
    } finally {
      client.release();
    }

    return {
      sessionId: claims.sessionId,
      principalId: asPrincipalId(claims.sub),
      fullName: claims.fullName,
      role: claims.role,
      isFounderAdmin: claims.isFounderAdmin,
      productSlug: claims.productSlug,
      tenantId: claims.tenantId ? asTenantId(claims.tenantId) : null,
      stationScope: claims.stationScope,
      mfaVerified: claims.mfaVerified,
    };
  }

  public async refreshSession(
    refreshToken: string,
    meta: RequestAuditMeta,
    nowMs = Date.now()
  ): Promise<{ accessToken: string; refreshToken: string; session: AuthenticatedSession }> {
    const tokenSha = await sha256Hex(refreshToken.trim());
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_hq_admin', 'true', true)`);

      const revoked = await client.query<{
        id: string;
        principal_id: string;
        tenant_id: string | null;
        product_slug: ProductSlug | null;
        device_label: string;
        expires_at: Date | string;
      }>(
        `UPDATE platform.sessions
         SET revoked_at = NOW()
         WHERE refresh_token_sha256 = $1
           AND revoked_at IS NULL
         RETURNING id, principal_id, tenant_id, product_slug, device_label, expires_at`,
        [tokenSha]
      );
      const oldSession = revoked.rows[0];
      if (!oldSession || new Date(oldSession.expires_at).getTime() <= nowMs) {
        throw new DomainError(401, 'REFRESH_TOKEN_INVALID', 'Refresh token is invalid, expired, or already rotated.');
      }

      const pRes = await client.query<{
        full_name: string;
        is_founder_admin: boolean;
        active: boolean;
        role: StaffRole | null;
        station_scope: StationType | null;
        tenant_status: string | null;
        has_totp: boolean;
      }>(
        `SELECT p.full_name, p.is_founder_admin, p.active,
                sm.role, sm.station_scope, pt.status AS tenant_status,
                EXISTS (SELECT 1 FROM platform.mfa_totp m WHERE m.principal_id = p.id) AS has_totp
         FROM platform.principals p
         LEFT JOIN hq.product_tenants pt ON pt.id = $2
         LEFT JOIN hospitality.staff_memberships sm ON sm.tenant_id = pt.id AND sm.principal_id = p.id
         WHERE p.id = $1
         LIMIT 1`,
        [oldSession.principal_id, oldSession.tenant_id]
      );
      const pRow = pRes.rows[0];
      if (!pRow || !pRow.active) {
        throw new DomainError(403, 'ACCOUNT_DISABLED', 'Account is deactivated.');
      }
      if (oldSession.tenant_id && pRow.tenant_status !== 'active') {
        throw new DomainError(403, 'TENANT_SUSPENDED', 'Tenant workspace is suspended.');
      }

      const role: StaffRole = pRow.is_founder_admin
        ? 'founder_super_admin'
        : pRow.role ?? 'company_ops';

      const issued = await this.issueSessionTokens(client, {
        principalId: asPrincipalId(oldSession.principal_id),
        fullName: pRow.full_name,
        role,
        isFounderAdmin: pRow.is_founder_admin,
        productSlug: oldSession.product_slug,
        tenantId: oldSession.tenant_id ? asTenantId(oldSession.tenant_id) : null,
        stationScope: pRow.station_scope,
        mfaVerified: Boolean(pRow.has_totp),
        deviceLabel: oldSession.device_label,
        meta,
        nowMs,
      });

      await client.query('COMMIT');
      return issued;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async logoutSession(session: AuthenticatedSession, meta: RequestAuditMeta): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE platform.sessions SET revoked_at = NOW() WHERE id = $1`, [
        session.sessionId,
      ]);
      await recordAuditLog(client, {
        productSlug: session.productSlug,
        tenantId: session.tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'auth.logout',
        resourceType: 'session',
        resourceId: session.sessionId,
        meta,
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async enrollAndActivateTotp(params: {
    session: AuthenticatedSession;
    secretBase32?: string;
    verificationCode?: string;
    meta: RequestAuditMeta;
    nowMs?: number;
  }): Promise<{
    secretBase32: string;
    otpauthUri: string;
    recoveryCodes: string[];
    activated: boolean;
  }> {
    const secretBase32 = params.secretBase32 ?? generateTotpSecretBase32(20);
    const otpauthUri = buildOtpAuthUri({
      accountLabel: `${params.session.fullName} (${params.session.role})`,
      secretBase32,
    });
    const recoveryCodes = generateRecoveryCodes(8);

    if (!params.verificationCode) {
      return { secretBase32, otpauthUri, recoveryCodes, activated: false };
    }

    const check = await verifyTotpWindow({
      secretBase32,
      code: params.verificationCode,
      lastUsedStep: 0,
      ...(params.nowMs !== undefined ? { nowMs: params.nowMs } : {}),
    });
    if (!check.valid) {
      throw new DomainError(400, 'INVALID_TOTP_CODE', 'Verification code did not match the authenticator secret.');
    }

    const sealedSecret = await sealVaultSecret(this.cfg.vault, {
      product: 'hospitality_os',
      tenantId: this.mfaVaultTenantScope(params.session.principalId),
      secretKind: 'totp_mfa_secret',
      plaintext: secretBase32,
    });
    const recoveryHashes = await hashRecoveryCodes(recoveryCodes);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO platform.mfa_totp (principal_id, secret_sealed, recovery_codes_hashes_json, last_used_step)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (principal_id) DO UPDATE SET
           secret_sealed = EXCLUDED.secret_sealed,
           recovery_codes_hashes_json = EXCLUDED.recovery_codes_hashes_json,
           last_used_step = EXCLUDED.last_used_step,
           enabled_at = NOW()`,
        [params.session.principalId, sealedSecret, JSON.stringify(recoveryHashes), check.matchedStep]
      );
      await recordAuditLog(client, {
        productSlug: params.session.productSlug,
        tenantId: params.session.tenantId,
        actorPrincipalId: params.session.principalId,
        actorRole: params.session.role,
        action: 'auth.totp_2fa_activated',
        resourceType: 'principal',
        resourceId: params.session.principalId,
        meta: params.meta,
      });
      await client.query('COMMIT');
      return { secretBase32, otpauthUri, recoveryCodes, activated: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async changePassword(
    session: AuthenticatedSession,
    currentPassword: string,
    newPassword: string,
    meta: RequestAuditMeta
  ): Promise<{ revokedOtherSessions: number }> {
    assertStrongPassword(newPassword, { role: session.role });

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ password_hash: string; email: string | null }>(
        `SELECT password_hash, email FROM platform.principals WHERE id = $1 FOR UPDATE`,
        [session.principalId]
      );
      const row = res.rows[0];
      if (!row || !(await verifyPasswordPbkdf2(currentPassword, row.password_hash))) {
        throw new DomainError(401, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
      }
      if (await verifyPasswordPbkdf2(newPassword, row.password_hash)) {
        throw new DomainError(422, 'PASSWORD_REUSE_FORBIDDEN', 'New password must differ from your current password.');
      }
      assertStrongPassword(newPassword, {
        role: session.role,
        ...(row.email ? { email: row.email } : {}),
      });

      const nextHash = await hashPasswordPbkdf2(newPassword);
      await client.query(
        `UPDATE platform.principals SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
        [nextHash, session.principalId]
      );

      const rev = await client.query(
        `UPDATE platform.sessions
         SET revoked_at = NOW()
         WHERE principal_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [session.principalId, session.sessionId]
      );

      await recordAuditLog(client, {
        productSlug: session.productSlug,
        tenantId: session.tenantId,
        actorPrincipalId: session.principalId,
        actorRole: session.role,
        action: 'auth.password_changed',
        resourceType: 'principal',
        resourceId: session.principalId,
        meta,
        details: { revokedOtherSessions: rev.rowCount ?? 0 },
      });

      await client.query('COMMIT');
      return { revokedOtherSessions: rev.rowCount ?? 0 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async requestPasswordReset(
    input: PasswordResetRequestInput,
    meta: RequestAuditMeta,
    nowMs = Date.now()
  ): Promise<{ accepted: true; message: string }> {
    const genericResponse = {
      accepted: true as const,
      message: 'If a matching active account exists, a 6-digit reset code has been dispatched (valid for 15 minutes).',
    };

    const rawId = input.identifier.trim();
    const isEmail = rawId.includes('@');
    let normalizedPhone = '';
    if (!isEmail) {
      try {
        normalizedPhone = normalizePhoneE164(rawId);
      } catch {
        return genericResponse;
      }
    }

    const client = await this.pool.connect();
    let dispatchPayload: OtpDispatchPayload | null = null;
    try {
      await client.query('BEGIN');
      const pRes = await client.query<{
        id: string;
        email: string | null;
        phone_e164: string | null;
        active: boolean;
      }>(
        isEmail
          ? `SELECT id, email, phone_e164, active FROM platform.principals WHERE lower(email) = lower($1) LIMIT 1`
          : `SELECT id, email, phone_e164, active FROM platform.principals WHERE phone_e164 = $1 LIMIT 1`,
        [isEmail ? rawId : normalizedPhone]
      );

      const pRow = pRes.rows[0];
      if (pRow && pRow.active) {
        const otpCode = generateUnbiasedSixDigitOtp();
        const otpSha = await sha256Hex(otpCode);
        const otpId = `otp_${randomHex(16)}`;
        const expiresAtIso = new Date(nowMs + 15 * 60 * 1_000).toISOString();

        // Invalidate older unconsumed OTPs for this principal
        await client.query(
          `UPDATE platform.password_reset_otps
           SET consumed_at = NOW()
           WHERE principal_id = $1 AND consumed_at IS NULL`,
          [pRow.id]
        );

        await client.query(
          `INSERT INTO platform.password_reset_otps (
             id, principal_id, otp_sha256, attempt_count, max_attempts, expires_at, requested_ip_hash
           ) VALUES ($1, $2, $3, 0, 5, $4::timestamptz, $5)`,
          [otpId, pRow.id, otpSha, expiresAtIso, meta.ipHash]
        );

        dispatchPayload = {
          principalId: asPrincipalId(pRow.id),
          email: pRow.email,
          phoneE164: pRow.phone_e164,
          otpCode,
          expiresInMinutes: 15,
        };
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if (dispatchPayload && this.cfg.onDispatchPasswordResetOtp) {
      await this.cfg.onDispatchPasswordResetOtp(dispatchPayload);
    }

    return genericResponse;
  }

  public async confirmPasswordReset(
    input: PasswordResetConfirmInput,
    meta: RequestAuditMeta,
    nowMs = Date.now()
  ): Promise<{ reset: true; revokedSessions: number }> {
    const rawId = input.identifier.trim();
    const isEmail = rawId.includes('@');
    const lookupVal = isEmail ? rawId : normalizePhoneE164(rawId);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const pRes = await client.query<{
        id: string;
        email: string | null;
        is_founder_admin: boolean;
        active: boolean;
      }>(
        isEmail
          ? `SELECT id, email, is_founder_admin, active FROM platform.principals WHERE lower(email) = lower($1) FOR UPDATE`
          : `SELECT id, email, is_founder_admin, active FROM platform.principals WHERE phone_e164 = $1 FOR UPDATE`,
        [lookupVal]
      );
      const principal = pRes.rows[0];
      if (!principal || !principal.active) {
        throw new DomainError(401, 'INVALID_RESET_CODE', 'Invalid or expired 6-digit password reset code.');
      }

      const otpRes = await client.query<{
        id: string;
        otp_sha256: string;
        attempt_count: number;
        max_attempts: number;
        expires_at: Date | string;
      }>(
        `SELECT id, otp_sha256, attempt_count, max_attempts, expires_at
         FROM platform.password_reset_otps
         WHERE principal_id = $1 AND consumed_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE`,
        [principal.id]
      );
      const otpRow = otpRes.rows[0];
      if (
        !otpRow ||
        new Date(otpRow.expires_at).getTime() <= nowMs ||
        otpRow.attempt_count >= otpRow.max_attempts
      ) {
        throw new DomainError(401, 'INVALID_RESET_CODE', 'Invalid or expired 6-digit password reset code.');
      }

      const submittedSha = await sha256Hex(input.otpCode.trim());
      const matches = await timingSafeEqualStr(submittedSha, otpRow.otp_sha256);
      if (!matches) {
        const nextAttempts = otpRow.attempt_count + 1;
        await client.query(
          `UPDATE platform.password_reset_otps
           SET attempt_count = $1,
               consumed_at = CASE WHEN $1 >= max_attempts THEN NOW() ELSE NULL END
           WHERE id = $2`,
          [nextAttempts, otpRow.id]
        );
        await client.query('COMMIT');
        throw new DomainError(401, 'INVALID_RESET_CODE', 'Invalid or expired 6-digit password reset code.');
      }

      const effectiveRole: StaffRole = principal.is_founder_admin ? 'founder_super_admin' : 'venue_owner';
      assertStrongPassword(input.newPassword, {
        role: effectiveRole,
        ...(principal.email ? { email: principal.email } : {}),
      });

      const nextHash = await hashPasswordPbkdf2(input.newPassword);
      await client.query(
        `UPDATE platform.password_reset_otps SET consumed_at = NOW() WHERE id = $1`,
        [otpRow.id]
      );
      await client.query(
        `UPDATE platform.principals
         SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
         WHERE id = $2`,
        [nextHash, principal.id]
      );
      const rev = await client.query(
        `UPDATE platform.sessions SET revoked_at = NOW() WHERE principal_id = $1 AND revoked_at IS NULL`,
        [principal.id]
      );

      await recordAuditLog(client, {
        productSlug: null,
        tenantId: null,
        actorPrincipalId: principal.id,
        actorRole: effectiveRole,
        action: 'auth.password_reset_completed',
        resourceType: 'principal',
        resourceId: principal.id,
        meta,
        details: { revokedSessions: rev.rowCount ?? 0 },
      });

      await client.query('COMMIT');
      return { reset: true, revokedSessions: rev.rowCount ?? 0 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}
