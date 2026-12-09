import type { Context, MiddlewareHandler } from 'hono';
import {
  asStaffId,
  asTenantId,
  hasPermission,
  STAFF_ROLES,
  type AuthPrincipal,
  type Permission,
  type StaffRole,
  type StationType,
} from '../../../../packages/contracts/src/index.ts';
import { verifyJwt } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import type { AppContextEnv } from './security.ts';

function isStaffRole(v: string): v is StaffRole {
  return (STAFF_ROLES as readonly string[]).includes(v);
}

function isStationType(v: string | null): v is StationType {
  return v === 'kitchen' || v === 'bar' || v === 'dj';
}

export const requireAuth: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  const authHeader = c.req.header('authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or malformed Bearer authorization header.');
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Empty Bearer token.');
  }

  const secret = c.env.JWT_SIGNING_SECRET;
  if (!secret) {
    throw new AppError(500, 'AUTH_MISCONFIGURED', 'Authentication signing key is not configured.');
  }

  const claims = await verifyJwt(token, secret);
  if (!claims || !isStaffRole(claims.role)) {
    throw new AppError(401, 'INVALID_TOKEN', 'Access token is invalid or expired.');
  }

  // Check instant KV revocation for individual session OR global staff revoke-all
  if (c.env.RATE_LIMIT_KV) {
    const [sidRevoked, staffRevokedAt] = await Promise.all([
      c.env.RATE_LIMIT_KV.get(`revoked:sid:${claims.sid}`),
      c.env.RATE_LIMIT_KV.get(`revoked:staff:${claims.sub}`),
    ]);
    if (sidRevoked) {
      throw new AppError(401, 'SESSION_REVOKED', 'This session has been revoked. Please sign in again.');
    }
    if (staffRevokedAt) {
      const revokedEpoch = Number.parseInt(staffRevokedAt, 10);
      if (Number.isFinite(revokedEpoch) && claims.iat <= revokedEpoch) {
        throw new AppError(401, 'SESSION_REVOKED', 'All sessions for this account were revoked. Please sign in again.');
      }
    }
  }

  const principal: AuthPrincipal = {
    staffId: asStaffId(claims.sub),
    tenantId: asTenantId(claims.tid),
    tenantSlug: claims.tslug,
    username: claims.usr,
    fullName: claims.name,
    role: claims.role,
    stationScope: isStationType(claims.stn) ? claims.stn : null,
    sessionId: claims.sid,
    mfaVerified: Boolean(claims.mfa),
  };

  c.set('principal', principal);
  await next();
};

export function requirePermission(permission: Permission): MiddlewareHandler<AppContextEnv> {
  return async (c, next) => {
    const principal = c.get('principal');
    if (!principal) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }
    if (!hasPermission(principal.role, permission)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        `Role '${principal.role}' lacks required permission '${permission}'.`
      );
    }
    await next();
  };
}

export function getPrincipal(c: Context<AppContextEnv>): AuthPrincipal {
  const principal = c.get('principal');
  if (!principal) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  return principal;
}
