// ============================================================================
// Pure Web Crypto RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) Web Push Engine
// Zero Node-only dependencies — runs identically on Cloudflare Workers & Node 20+
// Compatible with Chrome/Android FCM, Apple iOS 16.4+ Safari Web Push, Firefox & Edge
// ============================================================================
import { base64UrlDecodeToBytes, base64UrlEncode } from './crypto.ts';
import { AppError } from './errors.ts';

const enc = new TextEncoder();

// Strict SSRF-safe allowlist of legitimate browser Web Push service domains
const ALLOWED_PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  '.googleapis.com',
  'web.push.apple.com',
  '.push.apple.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.webpush.opera.com',
  '.push.samsungosp.com',
];

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface WebPushSendResult {
  ok: boolean;
  status: number;
  gone: boolean;
  errorMessage: string;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const buf = new ArrayBuffer(total);
  const out = new Uint8Array(buf);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

export function validatePushEndpoint(endpoint: string): URL {
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    throw new AppError(400, 'INVALID_PUSH_ENDPOINT', 'Push subscription endpoint must be a valid HTTPS URL.');
  }

  if (url.protocol !== 'https:') {
    throw new AppError(400, 'INVALID_PUSH_ENDPOINT', 'Push subscription endpoint must use HTTPS.');
  }
  if (url.username || url.password) {
    throw new AppError(400, 'INVALID_PUSH_ENDPOINT', 'Push subscription endpoint must not embed credentials.');
  }
  if (url.port && url.port !== '443') {
    throw new AppError(400, 'INVALID_PUSH_ENDPOINT', 'Push subscription endpoint must use standard HTTPS port 443.');
  }

  const host = url.hostname.toLowerCase();
  const isAllowed = ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) =>
    suffix.startsWith('.') ? host.endsWith(suffix) : host === suffix
  );
  if (!isAllowed) {
    throw new AppError(
      400,
      'UNTRUSTED_PUSH_ENDPOINT',
      `Push endpoint host '${host}' is not a recognized browser Web Push service.`
    );
  }
  return url;
}

export function validatePushKeys(p256dh: string, auth: string): {
  uaPublicBytes: Uint8Array<ArrayBuffer>;
  authBytes: Uint8Array<ArrayBuffer>;
} {
  let uaPublicBytes: Uint8Array<ArrayBuffer>;
  let authBytes: Uint8Array<ArrayBuffer>;
  try {
    uaPublicBytes = base64UrlDecodeToBytes(p256dh);
    authBytes = base64UrlDecodeToBytes(auth);
  } catch {
    throw new AppError(400, 'INVALID_PUSH_KEYS', 'Push subscription keys must be valid base64url strings.');
  }

  if (uaPublicBytes.byteLength !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new AppError(
      400,
      'INVALID_PUSH_KEYS',
      'Push p256dh key must be a 65-byte uncompressed P-256 public key.'
    );
  }
  if (authBytes.byteLength !== 16) {
    throw new AppError(400, 'INVALID_PUSH_KEYS', 'Push auth secret must be exactly 16 bytes.');
  }
  return { uaPublicBytes, authBytes };
}

/**
 * Generates a standards-compliant VAPID P-256 keypair in raw base64url format:
 * - publicKey: 65-byte uncompressed EC point (0x04 || x || y), 87 base64url chars
 * - privateKey: 32-byte raw scalar d, 43 base64url chars
 */
export async function generateVapidKeyPair(): Promise<{ publicKey: string; privateKey: string }> {
  const keyPair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;

  const rawPub = (await crypto.subtle.exportKey('raw', keyPair.publicKey)) as ArrayBuffer;
  const jwkPriv = (await crypto.subtle.exportKey('jwk', keyPair.privateKey)) as JsonWebKey;

  if (!jwkPriv.d) {
    throw new Error('Failed to export VAPID private scalar d.');
  }
  return {
    publicKey: base64UrlEncode(new Uint8Array(rawPub)),
    privateKey: jwkPriv.d,
  };
}

/**
 * RFC 8292: Builds `Authorization: vapid t=<ES256 JWT>, k=<base64url publicKey>`
 */
export async function buildVapidAuthorizationHeader(params: {
  endpointUrl: URL;
  vapid: VapidConfig;
  expirationSeconds?: number;
}): Promise<string> {
  const pubClean = params.vapid.publicKey.trim();
  const privClean = params.vapid.privateKey.trim();
  const subjectClean = (params.vapid.subject || 'mailto:ops@7starlabs.com').trim();

  const pubBytes = base64UrlDecodeToBytes(pubClean);
  const privBytes = base64UrlDecodeToBytes(privClean);

  if (pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 base64url key.');
  }
  if (privBytes.byteLength !== 32) {
    throw new Error('VAPID_PRIVATE_KEY must be a 32-byte raw P-256 scalar base64url key.');
  }

  const xB64 = base64UrlEncode(pubBytes.slice(1, 33));
  const yB64 = base64UrlEncode(pubBytes.slice(33, 65));

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: xB64,
      y: yB64,
      d: privClean,
      ext: false,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = nowSec + Math.min(Math.max(params.expirationSeconds ?? 12 * 3600, 60), 24 * 3600);

  const headerB64 = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payloadB64 = base64UrlEncode(
    JSON.stringify({
      aud: params.endpointUrl.origin,
      exp,
      sub: subjectClean,
    })
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  // Web Crypto ECDSA returns IEEE P1363 raw 64-byte (r || s), exact format required by JWS ES256
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    enc.encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
  return `vapid t=${jwt}, k=${pubClean}`;
}

/**
 * RFC 8291 + RFC 8188 (`aes128gcm`) Payload Encryption
 * Produces the exact binary body expected by FCM, Apple Push Service, Mozilla Autopush & WNS.
 */
export async function encryptWebPushPayload(params: {
  payloadJson: string;
  p256dh: string;
  auth: string;
}): Promise<Uint8Array<ArrayBuffer>> {
  const { uaPublicBytes, authBytes } = validatePushKeys(params.p256dh, params.auth);

  // 1. Ephemeral Application Server (AS) ECDH P-256 keypair
  const asKeyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;

  const [asPublicRaw, uaPublicKey] = await Promise.all([
    crypto.subtle.exportKey('raw', asKeyPair.publicKey) as Promise<ArrayBuffer>,
    crypto.subtle.importKey('raw', uaPublicBytes, { name: 'ECDH', namedCurve: 'P-256' }, false, []),
  ]);
  const asPublicBytes = new Uint8Array(asPublicRaw);

  // 2. Shared ECDH secret (32 bytes)
  const ecdhSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey } as unknown as Parameters<SubtleCrypto['deriveBits']>[0],
    asKeyPair.privateKey,
    256
  );

  // 3. RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, L=32)
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ecdhHkdfKey = await crypto.subtle.importKey('raw', ecdhSecret, 'HKDF', false, ['deriveBits']);
  const ikmBits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: authBytes, info: keyInfo },
    ecdhHkdfKey,
    256
  );

  // 4. RFC 8291 Section 3.4 & RFC 8188: Derive 16-byte CEK and 12-byte Nonce using random 16-byte salt
  const salt = new Uint8Array(new ArrayBuffer(16));
  crypto.getRandomValues(salt);

  const ikmHkdfKey = await crypto.subtle.importKey('raw', ikmBits, 'HKDF', false, ['deriveBits']);
  const [cekBits, nonceBits] = await Promise.all([
    crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('Content-Encoding: aes128gcm\0') },
      ikmHkdfKey,
      128
    ),
    crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('Content-Encoding: nonce\0') },
      ikmHkdfKey,
      96
    ),
  ]);

  const aesKey = await crypto.subtle.importKey('raw', cekBits, { name: 'AES-GCM' }, false, ['encrypt']);

  // 5. Plaintext + 0x02 final-record delimiter (RFC 8188 Section 2)
  let plaintext = enc.encode(params.payloadJson);
  if (plaintext.byteLength > 3800) {
    plaintext = plaintext.slice(0, 3800);
  }
  const padded = concatBytes(plaintext, new Uint8Array([0x02]));

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: new Uint8Array(nonceBits), tagLength: 128 },
    aesKey,
    padded
  );

  // 6. RFC 8188 Header: salt(16) || rs(4 BE = 4096) || idlen(1 = 65) || keyid(65 = asPublicBytes)
  const header = new Uint8Array(new ArrayBuffer(16 + 4 + 1 + asPublicBytes.byteLength));
  header.set(salt, 0);
  const view = new DataView(header.buffer);
  view.setUint32(16, 4096, false);
  header[20] = asPublicBytes.byteLength;
  header.set(asPublicBytes, 21);

  return concatBytes(header, new Uint8Array(cipherBuf));
}

export async function sendWebPushNotification(params: {
  subscription: PushSubscriptionKeys;
  payload: Record<string, unknown>;
  vapid: VapidConfig;
  ttlSeconds?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  topic?: string;
  fetchImpl?: typeof fetch;
}): Promise<WebPushSendResult> {
  const endpointUrl = validatePushEndpoint(params.subscription.endpoint);
  const fetchFn = params.fetchImpl ?? fetch;

  const [authHeader, encryptedBody] = await Promise.all([
    buildVapidAuthorizationHeader({ endpointUrl, vapid: params.vapid }),
    encryptWebPushPayload({
      payloadJson: JSON.stringify(params.payload),
      p256dh: params.subscription.p256dh,
      auth: params.subscription.auth,
    }),
  ]);

  const headers: Record<string, string> = {
    Authorization: authHeader,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(Math.max(30, Math.min(params.ttlSeconds ?? 900, 86400))),
    Urgency: params.urgency ?? 'high',
  };

  if (params.topic) {
    const safeTopic = params.topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
    if (safeTopic) headers.Topic = safeTopic;
  }

  try {
    const res = await fetchFn(endpointUrl.toString(), {
      method: 'POST',
      headers,
      body: encryptedBody,
      signal: AbortSignal.timeout(6000),
    });

    if (res.ok) {
      // Drain body cleanly to keep undici/workerd sockets healthy
      await res.body?.cancel().catch(() => {});
      return { ok: true, status: res.status, gone: false, errorMessage: '' };
    }

    const errText = (await res.text().catch(() => '')).slice(0, 240);
    const gone = res.status === 404 || res.status === 410;
    return {
      ok: false,
      status: res.status,
      gone,
      errorMessage: errText || `Push service returned HTTP ${res.status}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Push network timeout';
    return { ok: false, status: 0, gone: false, errorMessage: msg.slice(0, 240) };
  }
}
