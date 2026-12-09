import type { AuthPrincipal } from '../../../../packages/contracts/src/index.ts';
import type { AppEnv } from '../env.ts';
import { AppError } from '../lib/errors.ts';
import { logEvent } from '../lib/logger.ts';
import { sealTenantSecret, unsealTenantSecret } from '../lib/vault.ts';
import { buildAuditStatement } from './audit.ts';
import type { RequestMeta } from './authService.ts';

export interface ResolvedTenantWhatsAppToken {
  token: string;
  source: 'tenant_vault' | 'platform_shared' | 'none' | 'decrypt_error';
}

function waTokenAad(tenantId: string): string {
  return `wa_token:${tenantId}`;
}

/**
 * Resolves the Meta Cloud API Bearer token for a tenant:
 * 1. If the tenant has a dedicated AES-256-GCM sealed token in `tenants.whatsapp_token_enc`, decrypts it.
 *    If decryption fails, fails CLOSED (never silently falls back to another account's token).
 * 2. Otherwise falls back to the platform shared `env.META_WHATSAPP_TOKEN`.
 */
export async function resolveTenantWhatsAppToken(
  env: AppEnv,
  tenantId: string,
  encryptedToken?: string | null
): Promise<ResolvedTenantWhatsAppToken> {
  const sealed = (encryptedToken ?? '').trim();
  if (sealed) {
    try {
      const token = await unsealTenantSecret(env, sealed, waTokenAad(tenantId));
      if (token) {
        return { token, source: 'tenant_vault' };
      }
      return { token: '', source: 'decrypt_error' };
    } catch (err) {
      logEvent('error', 'tenant_wa_vault_decrypt_failed', {
        tenantId,
        errorCode: err instanceof AppError ? err.code : 'VAULT_DECRYPT_FAILED',
      });
      return { token: '', source: 'decrypt_error' };
    }
  }

  const platformToken = (env.META_WHATSAPP_TOKEN ?? '').trim();
  if (platformToken) {
    return { token: platformToken, source: 'platform_shared' };
  }
  return { token: '', source: 'none' };
}

/**
 * Encrypts and persists (or clears) a tenant's dedicated Meta WhatsApp permanent token.
 * Plaintext tokens are NEVER returned in responses, written to audit logs, or printed to logs.
 */
export async function setOrClearTenantWhatsAppToken(
  env: AppEnv,
  principal: AuthPrincipal,
  targetTenantId: string,
  rawToken: string,
  meta: RequestMeta
) {
  const tenant = await env.DB.prepare(`SELECT id, slug FROM tenants WHERE id = ? LIMIT 1`)
    .bind(targetTenantId)
    .first<{ id: string; slug: string }>();

  if (!tenant) {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'Target tenant not found.');
  }

  const cleanToken = rawToken.trim();
  const nowIso = new Date().toISOString();
  const isClearing = cleanToken === '';
  const sealed = isClearing ? '' : await sealTenantSecret(env, cleanToken, waTokenAad(tenant.id));
  const updatedAt = isClearing ? null : nowIso;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE tenants
       SET whatsapp_token_enc = ?, whatsapp_token_updated_at = ?, updated_at = ?
       WHERE id = ?`
    ).bind(sealed, updatedAt, nowIso, tenant.id),
    buildAuditStatement(env.DB, {
      tenantId: principal.tenantId,
      actorStaffId: principal.staffId,
      actorRole: principal.role,
      action: isClearing ? 'platform.tenant_wa_token_cleared' : 'platform.tenant_wa_token_set',
      resourceType: 'tenant',
      resourceId: tenant.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      metadata: {
        slug: tenant.slug,
        dedicatedTokenConfigured: !isClearing,
      },
    }),
  ]);

  logEvent('info', isClearing ? 'tenant_wa_token_cleared' : 'tenant_wa_token_sealed', {
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    actorStaffId: principal.staffId,
  });

  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    dedicatedTokenConfigured: !isClearing,
    source: !isClearing ? ('tenant_vault' as const) : ('platform_shared' as const),
    updatedAt,
  };
}
