import { bytesToHex, hexToBytes, randomHex, sha256Hex, timingSafeEqualStr } from './crypto.ts';

// ============================================================================
// Pure Web-Crypto RFC 6238 TOTP + RFC 4648 Base32 + AES-256-GCM Secret Vault
// Compatible with Google Authenticator, Authy, 1Password, Microsoft Authenticator.
// Zero Node-only dependencies — runs natively on Cloudflare Workers.
// ============================================================================

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | (bytes[i] ?? 0);
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? '';
  }
  return out;
}

export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i] ?? '');
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function generateTotpSecret(byteLength = 20): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base32Encode(bytes);
}

export function buildOtpAuthUri(params: { issuer: string; accountLabel: string; secretBase32: string }): string {
  const issuerEnc = encodeURIComponent(params.issuer);
  const labelEnc = encodeURIComponent(`${params.issuer}:${params.accountLabel}`);
  return `otpauth://totp/${labelEnc}?secret=${encodeURIComponent(params.secretBase32)}&issuer=${issuerEnc}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

export function getTotpTimeStep(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
}

async function computeHotp(secretBytes: Uint8Array, counter: number): Promise<string> {
  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  const hi = Math.floor(counter / 0x100000000);
  const lo = counter >>> 0;
  view.setUint32(0, hi, false);
  view.setUint32(4, lo, false);

  const key = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, counterBuf));
  const offset = (sig[sig.length - 1] ?? 0) & 0x0f;
  const binCode =
    (((sig[offset] ?? 0) & 0x7f) << 24) |
    (((sig[offset + 1] ?? 0) & 0xff) << 16) |
    (((sig[offset + 2] ?? 0) & 0xff) << 8) |
    ((sig[offset + 3] ?? 0) & 0xff);
  const otp = binCode % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, '0');
}

export async function generateTotpCode(
  secretBase32: string,
  nowMs = Date.now(),
  stepOffset = 0
): Promise<string> {
  const secretBytes = base32Decode(secretBase32);
  const step = getTotpTimeStep(nowMs) + stepOffset;
  return computeHotp(secretBytes, step);
}

export async function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  nowMs = Date.now(),
  windowSteps = 1
): Promise<{ valid: boolean; matchedStep: number | null }> {
  const clean = rawCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) {
    return { valid: false, matchedStep: null };
  }

  const secretBytes = base32Decode(secretBase32);
  if (secretBytes.byteLength < 10) {
    return { valid: false, matchedStep: null };
  }

  const currentStep = getTotpTimeStep(nowMs);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const expected = await computeHotp(secretBytes, step);
    if (await timingSafeEqualStr(clean, expected)) {
      return { valid: true, matchedStep: step };
    }
  }
  return { valid: false, matchedStep: null };
}

// ---------------------------------------------------------------------------
// AES-256-GCM Encryption at Rest for TOTP Secrets in D1
// ---------------------------------------------------------------------------
async function deriveAesKey(masterSecret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`7star:totp:vault:v1:${masterSecret}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptTotpSecret(secretBase32: string, masterSecret: string): Promise<string> {
  const key = await deriveAesKey(masterSecret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(secretBase32));
  return `v1:${bytesToHex(iv)}:${bytesToHex(new Uint8Array(encrypted))}`;
}

export async function decryptTotpSecret(storedCiphertext: string, masterSecret: string): Promise<string> {
  const parts = storedCiphertext.split(':');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) {
    throw new Error('Malformed encrypted TOTP secret.');
  }
  const key = await deriveAesKey(masterSecret);
  const iv = hexToBytes(parts[1]);
  const ciphertext = hexToBytes(parts[2]);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return dec.decode(plainBuf);
}

// ---------------------------------------------------------------------------
// Single-Use Backup Recovery Codes (8 codes formatted XXXX-XXXX, salted SHA-256)
// ---------------------------------------------------------------------------
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Excludes ambiguous 0/O/1/I

export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export async function generateRecoveryCodes(count = 8): Promise<{
  plaintextCodes: string[];
  hashedCodes: string[];
}> {
  const plaintextCodes: string[] = [];
  const hashedCodes: string[] = [];

  for (let i = 0; i < count; i++) {
    const rnd = new Uint8Array(8);
    crypto.getRandomValues(rnd);
    let raw = '';
    for (let j = 0; j < 8; j++) {
      raw += RECOVERY_ALPHABET[(rnd[j] ?? 0) % RECOVERY_ALPHABET.length] ?? 'A';
    }
    const display = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    const salt = randomHex(8);
    const digest = await sha256Hex(`${salt}:${raw}`);
    plaintextCodes.push(display);
    hashedCodes.push(`rc1$${salt}$${digest}`);
  }

  return { plaintextCodes, hashedCodes };
}

export async function consumeRecoveryCode(
  inputCode: string,
  hashedCodes: string[]
): Promise<{ matched: boolean; remainingHashes: string[] }> {
  const normalized = normalizeRecoveryCode(inputCode);
  if (normalized.length < 8) {
    return { matched: false, remainingHashes: hashedCodes };
  }

  let matchedIndex = -1;
  for (let i = 0; i < hashedCodes.length; i++) {
    const entry = hashedCodes[i] ?? '';
    const parts = entry.split('$');
    if (parts.length !== 3 || parts[0] !== 'rc1' || !parts[1] || !parts[2]) continue;
    const candidate = await sha256Hex(`${parts[1]}:${normalized}`);
    if (await timingSafeEqualStr(candidate, parts[2])) {
      matchedIndex = i;
    }
  }

  if (matchedIndex === -1) {
    return { matched: false, remainingHashes: hashedCodes };
  }

  const remainingHashes = hashedCodes.filter((_, idx) => idx !== matchedIndex);
  return { matched: true, remainingHashes };
}
