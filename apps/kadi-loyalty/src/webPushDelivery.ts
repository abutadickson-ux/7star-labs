import { buildVapidAuthorizationHeader } from '@7star/ui';

const enc = new TextEncoder();

export interface PushSubscriptionRecord {
  readonly id: number;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

export interface WebPushNotificationPayload {
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly tag?: string | undefined;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface PushDbLike {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
    };
  };
}

function decodeBase64Any(input: string): Uint8Array | null {
  const clean = input.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  if (!clean) return null;
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  try {
    const bin = atob(clean + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

function concatBytes(...chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function withOutboundTimeout(init: RequestInit, timeoutMs = 10_000): RequestInit {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && !init.signal) {
    return { ...init, signal: AbortSignal.timeout(timeoutMs) };
  }
  return init;
}

/**
 * Pure WebCrypto RFC 8291 (`aes128gcm`) Web Push Payload Encryptor:
 * - Zero npm bloat; executes natively inside Cloudflare Workers V8 isolates.
 * - Returns `null` only if a legacy/synthetic subscription lacks a 65-byte P-256 `p256dh` or 16-byte `auth` key.
 */
export async function encryptWebPushAes128Gcm(params: {
  readonly p256dhBase64Url: string;
  readonly authBase64Url: string;
  readonly payload: WebPushNotificationPayload;
}): Promise<Uint8Array | null> {
  const uaPublic = decodeBase64Any(params.p256dhBase64Url);
  const authSecret = decodeBase64Any(params.authBase64Url);
  if (!uaPublic || uaPublic.byteLength !== 65 || uaPublic[0] !== 0x04) {
    return null;
  }
  if (!authSecret || authSecret.byteLength !== 16) {
    return null;
  }

  let subscriberEcdhPubKey: CryptoKey;
  try {
    subscriberEcdhPubKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(uaPublic),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
  } catch {
    return null;
  }

  const serverEcdhPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', serverEcdhPair.publicKey));
  const sharedSecretBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: subscriberEcdhPubKey },
    serverEcdhPair.privateKey,
    256
  );

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, IKM=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const webPushInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ecdhHkdfKey = await crypto.subtle.importKey('raw', sharedSecretBits, 'HKDF', false, ['deriveBits']);
  const ikmBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(authSecret),
      info: toArrayBuffer(webPushInfo),
    },
    ecdhHkdfKey,
    256
  );

  // RFC 8188 Section 2.2 / 2.3: Derive 16-byte CEK and 12-byte Nonce from 16-byte random header salt
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikmHkdfKey = await crypto.subtle.importKey('raw', ikmBits, 'HKDF', false, ['deriveBits']);
  const cekInfo = enc.encode('Content-Encoding: aes128gcm\0');
  const nonceInfo = enc.encode('Content-Encoding: nonce\0');

  const cekBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(cekInfo),
    },
    ikmHkdfKey,
    128
  );
  const nonceBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(nonceInfo),
    },
    ikmHkdfKey,
    96
  );

  const aesGcmKey = await crypto.subtle.importKey('raw', cekBits, { name: 'AES-GCM' }, false, ['encrypt']);
  const rawPlaintext = enc.encode(JSON.stringify(params.payload));
  // Clamp payload safely inside a single 4096-byte RFC 8188 record
  const safePlaintext = rawPlaintext.byteLength > 3800 ? rawPlaintext.slice(0, 3800) : rawPlaintext;
  const paddedRecord = concatBytes(safePlaintext, new Uint8Array([0x02]));

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonceBits, tagLength: 128 },
      aesGcmKey,
      toArrayBuffer(paddedRecord)
    )
  );

  // RFC 8188 86-byte binary header: salt(16) || rs(4, 4096 BE) || idlen(1, 65) || keyid(65, as_public)
  const rsAndIdLen = new Uint8Array([0x00, 0x00, 0x10, 0x00, asPublic.byteLength]);
  return concatBytes(salt, rsAndIdLen, asPublic, ciphertext);
}

/**
 * Dispatches real RFC 8030 / 8291 / 8292 Web Push notifications across active subscriber endpoints:
 * - Signs per-origin ES256 VAPID `Authorization` headers.
 * - Encrypts `{ title, body, url, tag }` with `aes128gcm` (falling back to zero-body VAPID tickle only if synthetic keys are non-P256).
 * - Automatically deactivates (`active = 0`) stale endpoints returning `404` or `410 Gone`.
 */
export async function deliverVapidWebPushBroadcast(params: {
  readonly db: PushDbLike;
  readonly subscriptions: ReadonlyArray<PushSubscriptionRecord>;
  readonly vapidPublicKey: string;
  readonly vapidPrivateJwkJson: string;
  readonly vapidSubject?: string | undefined;
  readonly payload: WebPushNotificationPayload;
  readonly fetchFn?: FetchLike | undefined;
}): Promise<{
  readonly deliveredCount: number;
  readonly deactivatedCount: number;
  readonly failedCount: number;
}> {
  if (!params.subscriptions.length) {
    return { deliveredCount: 0, deactivatedCount: 0, failedCount: 0 };
  }

  const privateJwk = JSON.parse(params.vapidPrivateJwkJson) as JsonWebKey;
  const rawSub = (params.vapidSubject ?? 'mailto:support@7starlabs.com').trim();
  const contact: `mailto:${string}` | `https://${string}` =
    rawSub.startsWith('mailto:') || rawSub.startsWith('https://')
      ? (rawSub as `mailto:${string}` | `https://${string}`)
      : 'mailto:support@7starlabs.com';

  const fetchFn: FetchLike = params.fetchFn ?? ((input, init) => fetch(input, init));

  let deliveredCount = 0;
  let deactivatedCount = 0;
  let failedCount = 0;

  for (const sub of params.subscriptions) {
    try {
      const vapid = await buildVapidAuthorizationHeader({
        pushEndpointUrl: sub.endpoint,
        subscriberContact: contact,
        vapidKeys: {
          publicKeyBase64Url: params.vapidPublicKey,
          publicJwk: privateJwk,
          privateJwk,
        },
      });

      const encrypted = await encryptWebPushAes128Gcm({
        p256dhBase64Url: sub.p256dh,
        authBase64Url: sub.auth,
        payload: params.payload,
      });

      const reqInit: RequestInit = encrypted
        ? withOutboundTimeout(
            {
              method: 'POST',
              headers: {
                Authorization: vapid.authorization,
                TTL: '86400',
                Urgency: 'normal',
                'Content-Type': 'application/octet-stream',
                'Content-Encoding': 'aes128gcm',
              },
              body: toArrayBuffer(encrypted),
            },
            10_000
          )
        : withOutboundTimeout(
            {
              method: 'POST',
              headers: {
                Authorization: vapid.authorization,
                TTL: '86400',
                Urgency: 'normal',
                'Content-Length': '0',
              },
            },
            10_000
          );

      const res = await fetchFn(sub.endpoint, reqInit);
      if (res.status >= 200 && res.status < 300) {
        deliveredCount++;
      } else if (res.status === 404 || res.status === 410) {
        deactivatedCount++;
        await params.db
          .prepare('UPDATE push_subscriptions SET active=0 WHERE id=?')
          .bind(sub.id)
          .run()
          .catch(() => {});
      } else {
        failedCount++;
      }
    } catch {
      failedCount++;
    }
  }

  return { deliveredCount, deactivatedCount, failedCount };
}
