import { bytesToBase64Url } from '@7star/auth';
import { DomainError } from '@7star/contracts';

const enc = new TextEncoder();

export interface GoogleWalletServiceAccount {
  readonly client_email: string;
  readonly private_key: string;
  readonly issuer_id: string;
}

export interface VipWalletPassPayload {
  readonly tenantSlug: string;
  readonly businessName: string;
  readonly guestId: string;
  readonly guestName: string;
  readonly vipTier: 'silver' | 'gold' | 'platinum' | 'diamond';
  readonly loyaltyPoints: number;
}

function pemPkcs8ToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(b64);
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return buf;
}

/**
 * Signs an official RS256 Google Wallet Loyalty Object Save JWT using WebCrypto
 * `RSASSA-PKCS1-v1_5` SHA-256 (`https://pay.google.com/gp/v/save/<jwt>`).
 */
export async function signGoogleWalletVipPass(
  pass: VipWalletPassPayload,
  serviceAccount: GoogleWalletServiceAccount | null,
  nowMs = Date.now()
): Promise<{
  readonly mode: 'rs256_live' | 'preview_unsigned';
  readonly objectId: string;
  readonly saveUrl: string;
  readonly jwt: string | null;
}> {
  const safeSlug = pass.tenantSlug.replace(/[^a-z0-9_]/gi, '_');
  const issuerId = serviceAccount?.issuer_id ?? '3388000000000000000';
  const classId = `${issuerId}.7star_${safeSlug}_vip`;
  const objectId = `${issuerId}.guest_${pass.guestId.replace(/[^a-z0-9_]/gi, '_')}`;

  if (!serviceAccount) {
    return {
      mode: 'preview_unsigned',
      objectId,
      saveUrl: `https://pay.google.com/gp/v/save/preview_${objectId}`,
      jwt: null,
    };
  }

  let rsaKey: CryptoKey;
  try {
    const pkcs8Buf = pemPkcs8ToArrayBuffer(serviceAccount.private_key);
    rsaKey = await crypto.subtle.importKey(
      'pkcs8',
      pkcs8Buf,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
  } catch {
    throw new DomainError(500, 'WALLET_RSA_KEY_INVALID', 'Invalid Google Wallet PKCS#8 RSA private key.');
  }

  const iatSec = Math.floor(nowMs / 1_000);
  const headerB64 = bytesToBase64Url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claimsB64 = bytesToBase64Url(
    enc.encode(
      JSON.stringify({
        iss: serviceAccount.client_email,
        aud: 'google',
        typ: 'savetowallet',
        iat: iatSec,
        origins: [],
        payload: {
          loyaltyObjects: [
            {
              id: objectId,
              classId,
              state: 'ACTIVE',
              accountId: pass.guestId,
              accountName: pass.guestName,
              loyaltyPoints: {
                label: `${pass.vipTier.toUpperCase()} VIP`,
                balance: { int: pass.loyaltyPoints },
              },
              barcode: {
                type: 'QR_CODE',
                value: `${pass.tenantSlug}:${pass.guestId}`,
              },
            },
          ],
        },
      })
    )
  );

  const signingInput = `${headerB64}.${claimsB64}`;
  const inputRaw = enc.encode(signingInput);
  const inputBuf = new ArrayBuffer(inputRaw.byteLength);
  new Uint8Array(inputBuf).set(inputRaw);

  const sigBuf = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', rsaKey, inputBuf);
  const jwt = `${signingInput}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;

  return {
    mode: 'rs256_live',
    objectId,
    saveUrl: `https://pay.google.com/gp/v/save/${jwt}`,
    jwt,
  };
}
