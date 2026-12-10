/**
 * Kadi Sprint 1 — Pure Web Crypto 120-Second Rotating TOTP & HKDF Wallet Key Engine
 *
 * Runs identically in Cloudflare Workers, Node 22+ Vitest, and offline mobile browsers
 * using standard `crypto.subtle` (zero `node:crypto` or `Buffer` polyfill dependencies).
 *
 * Compact QR Payload (< 42 alphanumeric chars for QR Version 3 in dim venues):
 *   `KADI1:<8_CHAR_MEMBER_CODE>:<8_DIGIT_TOTP>`  (23 chars total)
 */

export const TOTP_TIME_STEP_SECONDS = 120;

const enc = new TextEncoder();

export function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (const b of arr) out += b.toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/[^0-9a-fA-F]/g, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function timingSafeEqualAscii(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function currentTotpStep(nowUnixSec = Math.floor(Date.now() / 1000)): number {
  return Math.floor(nowUnixSec / TOTP_TIME_STEP_SECONDS);
}

/**
 * Derives a unique 256-bit (32-byte / 64-hex-char) per-wallet TOTP seed on the server
 * via HKDF-SHA256(masterSecret, salt = `kadi-wallet:${programId}:${customerId}`, info = `kadi-qr-v${secretVersion}`).
 *
 * The raw master secret NEVER leaves the server. Incrementing `qr_secret_version` on the customer row
 * immediately invalidates any previously cached client seed.
 */
export async function deriveWalletTotpSeedHex(params: {
  readonly masterSecret: string;
  readonly programId: number;
  readonly customerId: number;
  readonly customerCode: string;
  readonly secretVersion: number;
}): Promise<string> {
  const ikm = await crypto.subtle.importKey(
    'raw',
    enc.encode(params.masterSecret),
    'HKDF',
    false,
    ['deriveBits']
  );
  const salt = enc.encode(`kadi-wallet:${params.programId}:${params.customerId}:${params.customerCode}`);
  const info = enc.encode(`kadi-qr-v${params.secretVersion}`);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    ikm,
    256
  );
  return bytesToHex(bits);
}

/**
 * Modified RFC 6238 TOTP (HMAC-SHA256, 8 digits, X = 120s step).
 * Encodes `step` as an 8-byte big-endian unsigned integer, signs with HMAC-SHA256,
 * and applies dynamic truncation (`offset = hmac[31] & 0x0f`).
 */
export async function generateTotp8FromSeedHex(walletSeedHex: string, step: number): Promise<string> {
  const keyBytes = hexToBytes(walletSeedHex);
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const stepBuf = new ArrayBuffer(8);
  const view = new DataView(stepBuf);
  const hi = Math.floor(step / 0x1_0000_0000);
  const lo = step >>> 0;
  view.setUint32(0, hi, false);
  view.setUint32(4, lo, false);

  const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', key, stepBuf));
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const b0 = (hmac[offset] ?? 0) & 0x7f;
  const b1 = (hmac[offset + 1] ?? 0) & 0xff;
  const b2 = (hmac[offset + 2] ?? 0) & 0xff;
  const b3 = (hmac[offset + 3] ?? 0) & 0xff;
  const binary = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
  return String(binary % 100_000_000).padStart(8, '0');
}

export function buildCompactKadiTotpQr(memberCode8: string, totp8: string): string {
  return `KADI1:${memberCode8.toUpperCase()}:${totp8}`;
}

export function parseSubmittedTotpPayload(rawInput: string): {
  readonly kind: 'kadi1_qr' | 'code_and_totp' | 'totp_only' | 'legacy_rwd1' | 'claim6' | 'invalid';
  readonly memberCode: string;
  readonly totp8: string;
} {
  const trimmed = rawInput.trim();
  if (/^KADI1:/i.test(trimmed)) {
    const parts = trimmed.split(':');
    const code = (parts[1] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const digits = (parts[2] ?? '').replace(/\D/g, '');
    if (code.length === 8 && digits.length === 8) {
      return { kind: 'kadi1_qr', memberCode: code, totp8: digits };
    }
    return { kind: 'invalid', memberCode: '', totp8: '' };
  }
  if (/^KADI-RWD1:/i.test(trimmed)) {
    return { kind: 'legacy_rwd1', memberCode: '', totp8: '' };
  }

  // Zero-camera staff entry: "<8-char member code> <8-digit totp>" or "AB23CD45:1234-5678"
  const compactAlphaNum = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (compactAlphaNum.length === 16 && /^\d{8}$/.test(compactAlphaNum.slice(8))) {
    return {
      kind: 'code_and_totp',
      memberCode: compactAlphaNum.slice(0, 8),
      totp8: compactAlphaNum.slice(8),
    };
  }

  // Pure 8-digit TOTP (e.g. "4829-1037" or "48291037")
  const onlyDigits = trimmed.replace(/[\s-]/g, '');
  if (/^\d{8}$/.test(onlyDigits)) {
    return { kind: 'totp_only', memberCode: '', totp8: onlyDigits };
  }

  if (compactAlphaNum.length === 6) {
    return { kind: 'claim6', memberCode: '', totp8: '' };
  }

  return { kind: 'invalid', memberCode: '', totp8: '' };
}

export interface VerifyRedemptionTotpResult {
  readonly valid: boolean;
  readonly matchedStep?: number;
  readonly reason?: 'MALFORMED_CODE' | 'REPLAY_BLOCKED' | 'EXPIRED_SCREENSHOT_OR_INVALID';
}

/**
 * Timing-safe 120-second TOTP verifier with ±1 step (±120s) smartphone clock-drift tolerance
 * and strict monotonic replay locking (`matchedStep > lastRedeemedStep`).
 */
export async function verifyRedemptionTotp(params: {
  readonly masterSecret: string;
  readonly programId: number;
  readonly customerId: number;
  readonly customerCode: string;
  readonly secretVersion: number;
  readonly submittedTotp: string;
  readonly lastRedeemedStep: number;
  readonly nowUnixSec?: number | undefined;
}): Promise<VerifyRedemptionTotpResult> {
  const cleanDigits = params.submittedTotp.replace(/[\s-]/g, '');
  if (!/^\d{8}$/.test(cleanDigits)) {
    return { valid: false, reason: 'MALFORMED_CODE' };
  }

  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const curStep = currentTotpStep(now);
  const seedHex = await deriveWalletTotpSeedHex({
    masterSecret: params.masterSecret,
    programId: params.programId,
    customerId: params.customerId,
    customerCode: params.customerCode,
    secretVersion: params.secretVersion,
  });

  for (const offset of [0, -1, 1]) {
    const testStep = curStep + offset;
    const expected = await generateTotp8FromSeedHex(seedHex, testStep);
    if (timingSafeEqualAscii(cleanDigits, expected)) {
      if (testStep <= params.lastRedeemedStep) {
        return { valid: false, reason: 'REPLAY_BLOCKED' };
      }
      return { valid: true, matchedStep: testStep };
    }
  }

  return { valid: false, reason: 'EXPIRED_SCREENSHOT_OR_INVALID' };
}
