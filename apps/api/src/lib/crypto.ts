const enc = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? enc.encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecodeToBytes(input: string): Uint8Array<ArrayBuffer> {
  const clean = input.trim();
  const padded = clean.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const buf = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function base64UrlDecodeToString(input: string): string {
  return new TextDecoder().decode(base64UrlDecodeToBytes(input));
}

export function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256HexBytes(value: Uint8Array | ArrayBuffer): Promise<string> {
  const src = value instanceof Uint8Array ? value : new Uint8Array(value);
  const buf = new ArrayBuffer(src.byteLength);
  new Uint8Array(buf).set(src);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(secret: string, message: string | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const src = typeof message === 'string' ? enc.encode(message) : message;
  const buf = new ArrayBuffer(src.byteLength);
  new Uint8Array(buf).set(src);
  const sig = await crypto.subtle.sign('HMAC', key, buf);
  return bytesToHex(new Uint8Array(sig));
}

export async function hmacSha512Hex(secret: string, message: string | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign']
  );
  const src = typeof message === 'string' ? enc.encode(message) : message;
  const buf = new ArrayBuffer(src.byteLength);
  new Uint8Array(buf).set(src);
  const sig = await crypto.subtle.sign('HMAC', key, buf);
  return bytesToHex(new Uint8Array(sig));
}

export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  if (ba.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ba.byteLength; i++) {
    diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

// ---------------------------------------------------------------------------
// PBKDF2-SHA256 Password Hashing (100,000 iterations, CSPRNG 16-byte salt)
// Format: pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>
// ---------------------------------------------------------------------------
const PBKDF2_ITERATIONS = 100_000;

export async function hashPassword(plain: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(plain), 'PBKDF2', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(plain: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  const saltHex = parts[2] ?? '';
  const expectedHex = parts[3] ?? '';
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 600_000 || !saltHex || !expectedHex) {
    return false;
  }
  const salt = hexToBytes(saltHex);
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(plain), 'PBKDF2', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  const actualHex = bytesToHex(new Uint8Array(derived));
  return timingSafeEqualStr(actualHex, expectedHex);
}

// ---------------------------------------------------------------------------
// Compact HS256 JWT (Sign & Verify with exp, iat, jti, kid)
// ---------------------------------------------------------------------------
export interface JwtClaims {
  sub: string;
  tid: string;
  tslug: string;
  usr: string;
  name: string;
  role: string;
  stn: string | null;
  sid: string;
  mfa?: boolean;
  iat: number;
  exp: number;
  jti: string;
}

export interface MfaChallengeClaims {
  sub: string;
  tid: string;
  tslug: string;
  usr: string;
  role: string;
  deviceLabel: string;
  purpose: 'mfa_challenge';
  iat: number;
  exp: number;
  jti: string;
}

export async function signJwt(claims: Omit<JwtClaims, 'iat' | 'exp' | 'jti'>, secret: string, ttlSeconds: number): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtClaims = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds,
    jti: crypto.randomUUID(),
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: 'v1' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigHex = await hmacSha256Hex(secret, signingInput);
  const sigB64 = base64UrlEncode(hexToBytes(sigHex));
  return `${signingInput}.${sigB64}`;
}

export async function verifyJwt(token: string, secret: string): Promise<JwtClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  try {
    const header = JSON.parse(base64UrlDecodeToString(headerB64)) as { alg?: string; typ?: string };
    if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedHex = await hmacSha256Hex(secret, signingInput);
    const expectedSigB64 = base64UrlEncode(hexToBytes(expectedHex));
    if (!(await timingSafeEqualStr(sigB64, expectedSigB64))) return null;

    const payload = JSON.parse(base64UrlDecodeToString(payloadB64)) as JwtClaims & { purpose?: string };
    if (payload.purpose === 'mfa_challenge') return null;
    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= now || !payload.sub || !payload.tid || !payload.role || !payload.sid) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export async function signMfaChallengeToken(
  claims: Omit<MfaChallengeClaims, 'purpose' | 'iat' | 'exp' | 'jti'>,
  secret: string,
  ttlSeconds = 300
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: MfaChallengeClaims = {
    ...claims,
    purpose: 'mfa_challenge',
    iat: now,
    exp: now + ttlSeconds,
    jti: crypto.randomUUID(),
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'MFA_CHALLENGE', kid: 'v1' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigHex = await hmacSha256Hex(secret, signingInput);
  const sigB64 = base64UrlEncode(hexToBytes(sigHex));
  return `${signingInput}.${sigB64}`;
}

export async function verifyMfaChallengeToken(token: string, secret: string): Promise<MfaChallengeClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  try {
    const header = JSON.parse(base64UrlDecodeToString(headerB64)) as { alg?: string; typ?: string };
    if (header.alg !== 'HS256' || header.typ !== 'MFA_CHALLENGE') return null;

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedHex = await hmacSha256Hex(secret, signingInput);
    const expectedSigB64 = base64UrlEncode(hexToBytes(expectedHex));
    if (!(await timingSafeEqualStr(sigB64, expectedSigB64))) return null;

    const payload = JSON.parse(base64UrlDecodeToString(payloadB64)) as MfaChallengeClaims;
    const now = Math.floor(Date.now() / 1000);
    if (
      payload.purpose !== 'mfa_challenge' ||
      !payload.exp ||
      payload.exp <= now ||
      !payload.sub ||
      !payload.tid ||
      !payload.jti
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
