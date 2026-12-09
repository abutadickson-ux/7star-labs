import { base64UrlToBytes, bytesToBase64Url } from '@7star/auth';
import { DomainError } from '@7star/contracts';

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface VapidKeyPairJwk {
  readonly publicKeyBase64Url: string;
  readonly privateJwk: JsonWebKey;
  readonly publicJwk: JsonWebKey;
}

/**
 * Generates an official RFC 8292 VAPID ECDSA P-256 keypair via WebCrypto
 * (zero third-party `web-push` npm dependencies!).
 */
export async function generateVapidKeyPair(): Promise<VapidKeyPairJwk> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = await crypto.subtle.exportKey('raw', pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);

  return {
    publicKeyBase64Url: bytesToBase64Url(new Uint8Array(rawPub)),
    privateJwk,
    publicJwk,
  };
}

/**
 * Signs an RFC 8292 Web Push VAPID `Authorization: vapid t=<es256_jwt>, k=<publicKey>`
 * header scoped to the push endpoint's origin (`aud`) with bounded expiration (`<= 12h`).
 */
export async function buildVapidAuthorizationHeader(params: {
  readonly pushEndpointUrl: string;
  readonly subscriberContact: `mailto:${string}` | `https://${string}`;
  readonly vapidKeys: VapidKeyPairJwk;
  readonly ttlSeconds?: number | undefined;
  readonly nowMs?: number | undefined;
}): Promise<{
  readonly authorization: string;
  readonly jwt: string;
  readonly audienceOrigin: string;
}> {
  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(params.pushEndpointUrl);
  } catch {
    throw new DomainError(400, 'INVALID_PUSH_ENDPOINT', 'Malformed Web Push subscription endpoint URL.');
  }
  if (parsedEndpoint.protocol !== 'https:') {
    throw new DomainError(422, 'INSECURE_PUSH_ENDPOINT', 'Web Push endpoint must use HTTPS.');
  }

  const ttl = Math.min(12 * 3_600, Math.max(60, params.ttlSeconds ?? 3_600));
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1_000);
  const audienceOrigin = parsedEndpoint.origin;

  const ecPrivateKey = await crypto.subtle.importKey(
    'jwk',
    params.vapidKeys.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const headerB64 = bytesToBase64Url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claimsB64 = bytesToBase64Url(
    enc.encode(
      JSON.stringify({
        aud: audienceOrigin,
        exp: nowSec + ttl,
        sub: params.subscriberContact,
      })
    )
  );

  const signingInput = `${headerB64}.${claimsB64}`;
  const inputRaw = enc.encode(signingInput);
  const inputBuf = new ArrayBuffer(inputRaw.byteLength);
  new Uint8Array(inputBuf).set(inputRaw);

  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    ecPrivateKey,
    inputBuf
  );
  const jwt = `${signingInput}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;

  return {
    authorization: `vapid t=${jwt}, k=${params.vapidKeys.publicKeyBase64Url}`,
    jwt,
    audienceOrigin,
  };
}

export async function verifyVapidJwtSignature(params: {
  readonly jwt: string;
  readonly publicJwk: JsonWebKey;
  readonly expectedAudienceOrigin: string;
  readonly nowMs?: number | undefined;
}): Promise<boolean> {
  const parts = params.jwt.trim().split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;

  const pubKey = await crypto.subtle.importKey(
    'jwk',
    params.publicJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );

  const inputRaw = enc.encode(`${parts[0]}.${parts[1]}`);
  const inputBuf = new ArrayBuffer(inputRaw.byteLength);
  new Uint8Array(inputBuf).set(inputRaw);
  const sigBytes = base64UrlToBytes(parts[2]);

  const validSig = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    pubKey,
    sigBytes.buffer,
    inputBuf
  );
  if (!validSig) return false;

  const claims = JSON.parse(dec.decode(base64UrlToBytes(parts[1]))) as {
    aud?: string;
    exp?: number;
  };
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1_000);
  return claims.aud === params.expectedAudienceOrigin && typeof claims.exp === 'number' && claims.exp > nowSec;
}
