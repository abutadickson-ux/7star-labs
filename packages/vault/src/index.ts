import { DomainError, type ProductSlug, type TenantId } from '@7star/contracts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const VAULT_ENVELOPE_PREFIX = 'v1';

export type VaultSecretKind =
  | 'meta_whatsapp_token'
  | 'meta_app_secret'
  | 'daraja_consumer_key'
  | 'daraja_consumer_secret'
  | 'daraja_passkey'
  | 'stripe_secret_key'
  | 'stripe_webhook_secret'
  | 'paypal_client_id'
  | 'paypal_client_secret'
  | 'paypal_webhook_id'
  | 'google_wallet_service_account_json'
  | 'gemini_api_key'
  | 'totp_mfa_secret';

export interface VaultKeyConfig {
  readonly masterKey: string;
  readonly environment: 'development' | 'test' | 'staging' | 'production';
}

export function buildVaultAad(
  product: ProductSlug,
  tenantId: TenantId,
  secretKind: VaultSecretKind
): string {
  return `7star:vault:v1:${product}:${tenantId}:${secretKind}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveAes256GcmKey(
  cfg: VaultKeyConfig,
  aadContext: string,
  usages: ('encrypt' | 'decrypt')[]
): Promise<CryptoKey> {
  const cleanMaster = cfg.masterKey.trim();
  if ((cfg.environment === 'production' || cfg.environment === 'staging') && cleanMaster.length < 32) {
    throw new DomainError(
      503,
      'VAULT_MASTER_KEY_UNCONFIGURED',
      'MASTER_VAULT_KEY must be at least 32 characters in staging and production.'
    );
  }
  if (cleanMaster.length < 16) {
    throw new DomainError(503, 'VAULT_MASTER_KEY_TOO_SHORT', 'Vault master key must be at least 16 characters.');
  }

  const rawBytes = enc.encode(cleanMaster);
  const ikmBuf = new ArrayBuffer(rawBytes.byteLength);
  new Uint8Array(ikmBuf).set(rawBytes);

  const hkdfKey = await crypto.subtle.importKey('raw', ikmBuf, 'HKDF', false, ['deriveKey']);
  const saltBytes = enc.encode('7star-labs-vault-hkdf-salt-v1');
  const saltBuf = new ArrayBuffer(saltBytes.byteLength);
  new Uint8Array(saltBuf).set(saltBytes);

  const infoBytes = enc.encode(`aes-256-gcm:${aadContext}`);
  const infoBuf = new ArrayBuffer(infoBytes.byteLength);
  new Uint8Array(infoBuf).set(infoBytes);

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltBuf,
      info: infoBuf,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  );
}

/**
 * Seals a per-tenant secret using HKDF-SHA256 + AES-256-GCM bound to
 * `7star:vault:v1:<product>:<tenantId>:<secretKind>` so ciphertext cannot be
 * transplanted across tenants, products, or secret slots.
 */
export async function sealVaultSecret(
  cfg: VaultKeyConfig,
  params: {
    product: ProductSlug;
    tenantId: TenantId;
    secretKind: VaultSecretKind;
    plaintext: string;
  }
): Promise<string> {
  const clean = params.plaintext.trim();
  if (!clean) {
    throw new DomainError(400, 'EMPTY_VAULT_SECRET', 'Cannot seal an empty secret into the vault.');
  }

  const aad = buildVaultAad(params.product, params.tenantId, params.secretKind);
  const key = await deriveAes256GcmKey(cfg, aad, ['encrypt']);

  const ivBuf = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuf);
  crypto.getRandomValues(iv);

  const aadRaw = enc.encode(aad);
  const aadBuf = new ArrayBuffer(aadRaw.byteLength);
  new Uint8Array(aadBuf).set(aadRaw);

  const ptRaw = enc.encode(clean);
  const ptBuf = new ArrayBuffer(ptRaw.byteLength);
  new Uint8Array(ptBuf).set(ptRaw);

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBuf, additionalData: aadBuf, tagLength: 128 },
    key,
    ptBuf
  );

  return `${VAULT_ENVELOPE_PREFIX}.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipherBuf))}`;
}

export async function unsealVaultSecret(
  cfg: VaultKeyConfig,
  params: {
    product: ProductSlug;
    tenantId: TenantId;
    secretKind: VaultSecretKind;
    sealedEnvelope: string;
  }
): Promise<string> {
  const parts = params.sealedEnvelope.trim().split('.');
  if (parts.length !== 3 || parts[0] !== VAULT_ENVELOPE_PREFIX || !parts[1] || !parts[2]) {
    throw new DomainError(500, 'VAULT_MALFORMED_ENVELOPE', 'Malformed vault ciphertext envelope.');
  }

  const aad = buildVaultAad(params.product, params.tenantId, params.secretKind);
  const key = await deriveAes256GcmKey(cfg, aad, ['decrypt']);

  try {
    const iv = base64UrlToBytes(parts[1]);
    const cipher = base64UrlToBytes(parts[2]);
    if (iv.byteLength !== 12 || cipher.byteLength <= 16) {
      throw new Error('Invalid IV or GCM tag length');
    }

    const aadRaw = enc.encode(aad);
    const aadBuf = new ArrayBuffer(aadRaw.byteLength);
    new Uint8Array(aadBuf).set(aadRaw);

    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv.buffer, additionalData: aadBuf, tagLength: 128 },
      key,
      cipher.buffer
    );
    return dec.decode(plainBuf);
  } catch {
    throw new DomainError(
      500,
      'VAULT_DECRYPT_FAILED',
      'Failed to unseal tenant credential (key mismatch, cross-tenant AAD violation, or tampered ciphertext).'
    );
  }
}
