import { DomainError } from '@7star/contracts';

const enc = new TextEncoder();
const dec = new TextDecoder();

const PBKDF2_ITERATIONS = 210_000;
const PBKDF2_ALGO_TAG = 'pbkdf2_sha256';

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new DomainError(400, 'INVALID_HEX', 'Malformed hexadecimal string.');
  }
  const buf = new ArrayBuffer(clean.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function randomHex(byteLength = 32): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

/**
 * Generates an unbiased 6-digit numeric OTP using rejection sampling over CSPRNG.
 */
export function generateUnbiasedSixDigitOtp(): string {
  const limit = 4_294_000_000; // Largest multiple of 1,000,000 below 2^32
  const sample = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(sample);
    const val = sample[0]!;
    if (val < limit) {
      return String(val % 1_000_000).padStart(6, '0');
    }
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const raw = enc.encode(value);
  const buf = new ArrayBuffer(raw.byteLength);
  new Uint8Array(buf).set(raw);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Constant-time string comparison via WebCrypto HMAC-SHA256 + `crypto.subtle.verify`
 * so secret comparisons never leak length or byte position timing.
 */
export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const keyBuf = new ArrayBuffer(32);
  crypto.getRandomValues(new Uint8Array(keyBuf));
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    keyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );

  const aRaw = enc.encode(a);
  const aBuf = new ArrayBuffer(aRaw.byteLength);
  new Uint8Array(aBuf).set(aRaw);

  const bRaw = enc.encode(b);
  const bBuf = new ArrayBuffer(bRaw.byteLength);
  new Uint8Array(bBuf).set(bRaw);

  const sigA = await crypto.subtle.sign('HMAC', hmacKey, aBuf);
  return crypto.subtle.verify('HMAC', hmacKey, sigA, bBuf);
}

export async function hashPasswordPbkdf2(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const saltBuf = new ArrayBuffer(16);
  new Uint8Array(saltBuf).set(salt);

  const pwRaw = enc.encode(password);
  const pwBuf = new ArrayBuffer(pwRaw.byteLength);
  new Uint8Array(pwBuf).set(pwRaw);

  const baseKey = await crypto.subtle.importKey('raw', pwBuf, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBuf,
      iterations: PBKDF2_ITERATIONS,
    },
    baseKey,
    256
  );

  return `${PBKDF2_ALGO_TAG}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

export async function verifyPasswordPbkdf2(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== PBKDF2_ALGO_TAG) {
    return false;
  }
  const iterations = Number.parseInt(parts[1]!, 10);
  if (!Number.isFinite(iterations) || iterations < 50_000 || iterations > 1_000_000) {
    return false;
  }
  let salt: Uint8Array<ArrayBuffer>;
  try {
    salt = hexToBytes(parts[2]!);
  } catch {
    return false;
  }

  const pwRaw = enc.encode(password);
  const pwBuf = new ArrayBuffer(pwRaw.byteLength);
  new Uint8Array(pwBuf).set(pwRaw);

  const baseKey = await crypto.subtle.importKey('raw', pwBuf, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt.buffer,
      iterations,
    },
    baseKey,
    256
  );

  const computedHex = bytesToHex(new Uint8Array(bits));
  return timingSafeEqualStr(computedHex, parts[3]!.toLowerCase());
}

export interface JwtStandardClaims {
  readonly sub: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
  readonly purpose: 'access' | 'mfa_challenge';
  readonly [key: string]: unknown;
}

async function importJwtHmacKey(secret: string, usages: ('sign' | 'verify')[]): Promise<CryptoKey> {
  const clean = secret.trim();
  if (clean.length < 32) {
    throw new DomainError(503, 'JWT_SECRET_TOO_SHORT', 'JWT signing secret must be at least 32 characters.');
  }
  const raw = enc.encode(clean);
  const buf = new ArrayBuffer(raw.byteLength);
  new Uint8Array(buf).set(raw);
  return crypto.subtle.importKey('raw', buf, { name: 'HMAC', hash: 'SHA-256' }, false, usages);
}

export async function signJwtHs256(claims: JwtStandardClaims, signingSecret: string): Promise<string> {
  const key = await importJwtHmacKey(signingSecret, ['sign']);
  const headerB64 = bytesToBase64Url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadB64 = bytesToBase64Url(enc.encode(JSON.stringify(claims)));
  const signingInput = `${headerB64}.${payloadB64}`;

  const inputRaw = enc.encode(signingInput);
  const inputBuf = new ArrayBuffer(inputRaw.byteLength);
  new Uint8Array(inputBuf).set(inputRaw);

  const sig = await crypto.subtle.sign('HMAC', key, inputBuf);
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

export async function verifyJwtHs256<TClaims extends JwtStandardClaims>(
  token: string,
  signingSecret: string,
  nowMs = Date.now()
): Promise<TClaims> {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new DomainError(401, 'INVALID_JWT_FORMAT', 'Malformed authentication token.');
  }

  let headerObj: { alg?: unknown; typ?: unknown };
  try {
    headerObj = JSON.parse(dec.decode(base64UrlToBytes(parts[0]))) as { alg?: unknown; typ?: unknown };
  } catch {
    throw new DomainError(401, 'INVALID_JWT_HEADER', 'Malformed JWT header.');
  }
  if (headerObj.alg !== 'HS256' || headerObj.typ !== 'JWT') {
    throw new DomainError(401, 'UNSUPPORTED_JWT_ALG', 'Only HS256 JWT tokens are accepted.');
  }

  const key = await importJwtHmacKey(signingSecret, ['verify']);
  const signingInput = `${parts[0]}.${parts[1]}`;
  const inputRaw = enc.encode(signingInput);
  const inputBuf = new ArrayBuffer(inputRaw.byteLength);
  new Uint8Array(inputBuf).set(inputRaw);

  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    sigBytes = base64UrlToBytes(parts[2]);
  } catch {
    throw new DomainError(401, 'INVALID_JWT_SIGNATURE', 'Invalid token signature encoding.');
  }

  const validSig = await crypto.subtle.verify('HMAC', key, sigBytes.buffer, inputBuf);
  if (!validSig) {
    throw new DomainError(401, 'INVALID_JWT_SIGNATURE', 'Token signature verification failed.');
  }

  let claims: TClaims;
  try {
    claims = JSON.parse(dec.decode(base64UrlToBytes(parts[1]))) as TClaims;
  } catch {
    throw new DomainError(401, 'INVALID_JWT_PAYLOAD', 'Malformed JWT payload.');
  }

  const nowSec = Math.floor(nowMs / 1_000);
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
    throw new DomainError(401, 'JWT_EXPIRED', 'Authentication token has expired.');
  }
  if (typeof claims.sub !== 'string' || !claims.sub) {
    throw new DomainError(401, 'INVALID_JWT_SUBJECT', 'Token is missing subject claim.');
  }

  return claims;
}
