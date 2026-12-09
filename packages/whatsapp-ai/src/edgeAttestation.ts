import { bytesToHex, hexToBytes, sha256Hex } from '@7star/auth';
import { DomainError } from '@7star/contracts';

const enc = new TextEncoder();

export const EDGE_TIMESTAMP_HEADER = 'x-7star-edge-timestamp';
export const EDGE_SIGNATURE_HEADER = 'x-7star-edge-signature';

/**
 * Signs an internal Edge-to-Core HTTP forward request with WebCrypto HMAC-SHA256
 * over `${timestampSec}.${METHOD}.${pathname}.${sha256(rawBody)}` so `core-api`
 * rejects any spoofed request attempting to bypass the Cloudflare Edge Worker.
 */
export async function signEdgeToCoreAttestation(params: {
  readonly sharedSecret: string;
  readonly method: string;
  readonly pathname: string;
  readonly rawBody: string;
  readonly timestampSec?: number | undefined;
}): Promise<{
  readonly timestampHeader: string;
  readonly signatureHeader: string;
}> {
  const cleanSecret = params.sharedSecret.trim();
  if (cleanSecret.length < 32) {
    throw new DomainError(
      503,
      'EDGE_SHARED_SECRET_TOO_SHORT',
      'EDGE_CORE_SHARED_SECRET must be at least 32 characters.'
    );
  }

  const ts = params.timestampSec ?? Math.floor(Date.now() / 1_000);
  const bodyHash = await sha256Hex(params.rawBody);
  const canonical = `${ts}.${params.method.toUpperCase()}.${params.pathname}.${bodyHash}`;

  const secretRaw = enc.encode(cleanSecret);
  const secretBuf = new ArrayBuffer(secretRaw.byteLength);
  new Uint8Array(secretBuf).set(secretRaw);

  const key = await crypto.subtle.importKey(
    'raw',
    secretBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const msgRaw = enc.encode(canonical);
  const msgBuf = new ArrayBuffer(msgRaw.byteLength);
  new Uint8Array(msgBuf).set(msgRaw);

  const mac = await crypto.subtle.sign('HMAC', key, msgBuf);
  return {
    timestampHeader: String(ts),
    signatureHeader: `v1=${bytesToHex(new Uint8Array(mac))}`,
  };
}

export async function verifyEdgeToCoreAttestation(params: {
  readonly sharedSecret: string;
  readonly method: string;
  readonly pathname: string;
  readonly rawBody: string;
  readonly timestampHeader: string;
  readonly signatureHeader: string;
  readonly toleranceSeconds?: number | undefined;
  readonly nowMs?: number | undefined;
}): Promise<void> {
  const cleanSecret = params.sharedSecret.trim();
  if (cleanSecret.length < 32) {
    throw new DomainError(
      503,
      'EDGE_SHARED_SECRET_TOO_SHORT',
      'EDGE_CORE_SHARED_SECRET must be at least 32 characters.'
    );
  }

  const ts = Number.parseInt(params.timestampHeader.trim(), 10);
  const sigMatch = /^v1=([0-9a-f]{64})$/i.exec(params.signatureHeader.trim());
  if (!Number.isFinite(ts) || !sigMatch?.[1]) {
    throw new DomainError(401, 'INVALID_EDGE_ATTESTATION', 'Missing or malformed Edge HMAC attestation headers.');
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1_000);
  const tolerance = params.toleranceSeconds ?? 60;
  if (Math.abs(nowSec - ts) > tolerance) {
    throw new DomainError(401, 'EDGE_ATTESTATION_EXPIRED', 'Edge attestation timestamp is outside replay window.');
  }

  const bodyHash = await sha256Hex(params.rawBody);
  const canonical = `${ts}.${params.method.toUpperCase()}.${params.pathname}.${bodyHash}`;

  const secretRaw = enc.encode(cleanSecret);
  const secretBuf = new ArrayBuffer(secretRaw.byteLength);
  new Uint8Array(secretBuf).set(secretRaw);
  const key = await crypto.subtle.importKey(
    'raw',
    secretBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const msgRaw = enc.encode(canonical);
  const msgBuf = new ArrayBuffer(msgRaw.byteLength);
  new Uint8Array(msgBuf).set(msgRaw);

  const sigBytes = hexToBytes(sigMatch[1]);
  const valid = await crypto.subtle.verify('HMAC', key, sigBytes.buffer, msgBuf);
  if (!valid) {
    throw new DomainError(401, 'INVALID_EDGE_ATTESTATION', 'Edge HMAC signature verification failed.');
  }
}
