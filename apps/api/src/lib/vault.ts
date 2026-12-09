import type { AppEnv } from '../env.ts';
import { base64UrlDecodeToBytes, base64UrlEncode } from './crypto.ts';
import { AppError } from './errors.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const VAULT_VERSION = 'v1';

async function deriveVaultAesKey(env: AppEnv, usages: ('encrypt' | 'decrypt')[]): Promise<CryptoKey> {
  const configured = (env.TENANT_VAULT_KEY ?? '').trim();
  const isProd = (env.ENVIRONMENT ?? '').trim().toLowerCase() === 'production';

  if (!configured && isProd) {
    throw new AppError(
      503,
      'VAULT_KEY_UNCONFIGURED',
      'Tenant credential encryption key is not configured for production.'
    );
  }

  const keySeed = configured
    ? `7star-vault-v1:${configured}`
    : `7star-vault-dev-v1:${(env.JWT_SIGNING_SECRET ?? '').trim()}`;

  if (!keySeed || keySeed.endsWith(':')) {
    throw new AppError(503, 'VAULT_KEY_UNCONFIGURED', 'Tenant credential encryption key is unavailable.');
  }

  const digest = await crypto.subtle.digest('SHA-256', enc.encode(keySeed));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM', length: 256 }, false, usages);
}

/**
 * Encrypts a per-tenant secret with AES-256-GCM bound to AAD (e.g. `wa_token:<tenantId>`)
 * so ciphertext cannot be transplanted across tenants or tampered with silently.
 */
export async function sealTenantSecret(env: AppEnv, plaintext: string, aad: string): Promise<string> {
  const clean = plaintext.trim();
  if (!clean) return '';

  const key = await deriveVaultAesKey(env, ['encrypt']);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);

  const cipherBuf = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: enc.encode(aad),
      tagLength: 128,
    },
    key,
    enc.encode(clean)
  );

  return `${VAULT_VERSION}:${base64UrlEncode(iv)}:${base64UrlEncode(new Uint8Array(cipherBuf))}`;
}

/**
 * Decrypts and authenticates an AES-256-GCM sealed tenant secret.
 */
export async function unsealTenantSecret(env: AppEnv, sealed: string, aad: string): Promise<string> {
  const parts = sealed.trim().split(':');
  if (parts.length !== 3 || parts[0] !== VAULT_VERSION || !parts[1] || !parts[2]) {
    throw new AppError(500, 'VAULT_DECRYPT_FAILED', 'Stored tenant credential envelope is malformed.');
  }

  const iv = base64UrlDecodeToBytes(parts[1]);
  const ciphertext = base64UrlDecodeToBytes(parts[2]);
  if (iv.byteLength !== 12 || ciphertext.byteLength < 17) {
    throw new AppError(500, 'VAULT_DECRYPT_FAILED', 'Stored tenant credential parameters are invalid.');
  }

  const key = await deriveVaultAesKey(env, ['decrypt']);
  try {
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: enc.encode(aad),
        tagLength: 128,
      },
      key,
      ciphertext
    );
    return dec.decode(plainBuf).trim();
  } catch {
    throw new AppError(500, 'VAULT_DECRYPT_FAILED', 'Failed to decrypt tenant credential from vault.');
  }
}
