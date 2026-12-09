import { DomainError } from '@7star/contracts';
import { sha256Hex, timingSafeEqualStr } from './crypto.ts';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

export function base32Decode(rawBase32: string): Uint8Array<ArrayBuffer> {
  const clean = rawBase32.trim().toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  if (!clean) {
    throw new DomainError(400, 'INVALID_BASE32', 'TOTP Base32 secret cannot be empty.');
  }

  let bits = 0;
  let value = 0;
  const temp: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]!);
    if (idx === -1) {
      throw new DomainError(400, 'INVALID_BASE32', 'Invalid Base32 character in TOTP secret.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      temp.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  const buf = new ArrayBuffer(temp.length);
  const out = new Uint8Array(buf);
  out.set(temp);
  return out;
}

export function generateTotpSecretBase32(byteLength = 20): string {
  const raw = new Uint8Array(byteLength);
  crypto.getRandomValues(raw);
  return base32Encode(raw);
}

export function buildOtpAuthUri(params: {
  issuer?: string;
  accountLabel: string;
  secretBase32: string;
}): string {
  const issuer = params.issuer ?? '7Star Labs';
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(params.accountLabel)}`;
  const qs = new URLSearchParams({
    secret: params.secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${qs.toString()}`;
}

export async function computeTotpAtStep(secretBase32: string, step: number): Promise<string> {
  const keyBytes = base32Decode(secretBase32);
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );

  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  const high = Math.floor(step / 0x1_0000_0000);
  const low = step >>> 0;
  view.setUint32(0, high, false);
  view.setUint32(4, low, false);

  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, counterBuf));
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    ((mac[offset + 1]! & 0xff) << 16) |
    ((mac[offset + 2]! & 0xff) << 8) |
    (mac[offset + 3]! & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, '0');
}

export async function verifyTotpWindow(params: {
  secretBase32: string;
  code: string;
  lastUsedStep: number;
  nowMs?: number;
  windowSteps?: number;
}): Promise<{ readonly valid: false } | { readonly valid: true; readonly matchedStep: number }> {
  const normalizedCode = params.code.trim();
  if (!/^\d{6}$/.test(normalizedCode)) {
    return { valid: false };
  }

  const nowMs = params.nowMs ?? Date.now();
  const currentStep = Math.floor(nowMs / 1_000 / TOTP_PERIOD_SECONDS);
  const windowSteps = params.windowSteps ?? 1;

  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep <= 0) continue;
    const expected = await computeTotpAtStep(params.secretBase32, candidateStep);
    if (await timingSafeEqualStr(normalizedCode, expected)) {
      if (candidateStep <= params.lastUsedStep) {
        throw new DomainError(
          401,
          'TOTP_REPLAY_DETECTED',
          'This 6-digit authenticator code was already used. Wait 30 seconds for the next code.'
        );
      }
      return { valid: true, matchedStep: candidateStep };
    }
  }

  return { valid: false };
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  const rand = new Uint8Array(count * 8);
  crypto.getRandomValues(rand);
  for (let c = 0; c < count; c++) {
    let part1 = '';
    let part2 = '';
    for (let i = 0; i < 4; i++) {
      part1 += RECOVERY_ALPHABET[rand[c * 8 + i]! % RECOVERY_ALPHABET.length]!;
      part2 += RECOVERY_ALPHABET[rand[c * 8 + 4 + i]! % RECOVERY_ALPHABET.length]!;
    }
    codes.push(`${part1}-${part2}`);
  }
  return codes;
}

export function normalizeRecoveryCode(raw: string): string {
  const alnum = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (alnum.length !== 8) return '';
  return `${alnum.slice(0, 4)}-${alnum.slice(4)}`;
}

export async function hashRecoveryCodes(codes: readonly string[]): Promise<string[]> {
  return Promise.all(codes.map((c) => sha256Hex(normalizeRecoveryCode(c))));
}
