/**
 * Kadi Sprint 5A — Native iOS Apple Wallet `.pkpass` Binary Packager (PNG + SHA-1 Manifest + ASN.1 DER CMS/PKCS#7 + ZIP),
 * Apple PassKit Web Service v1 Lock-Screen Push Protocol, and Zero-Trust n8n Meta WhatsApp & Google Wallet RS256 Bridge.
 * 100% Web Crypto + pure TypeScript — zero native dependencies, runs natively inside Cloudflare Workers V8 isolates.
 */

import type { FetchLike } from './fifoExpiryPipeline.ts';
import { withOutboundTimeout } from './webPushDelivery.ts';
import type { KadiD1DatabaseLike } from './workerApi.ts';

const enc = new TextEncoder();
const ALPHABET_LOWER = 'abcdefghjkmnpqrstuvwxyz23456789';

export interface AppleAndBridgeEnvLike {
  readonly DB: KadiD1DatabaseLike;
  readonly PAYMENT_WEBHOOK_SECRET?: string | undefined;
  readonly KADI_MASTER_KMS_KEY?: string | undefined;
  readonly N8N_MESSAGING_WALLET_WEBHOOK_URL?: string | undefined;
  readonly GOOGLE_WALLET_ISSUER_ID?: string | undefined;
  readonly GOOGLE_WALLET_ISSUER_EMAIL?: string | undefined;
  readonly APPLE_PASS_TYPE_ID?: string | undefined;
  readonly APPLE_TEAM_ID?: string | undefined;
  readonly APPLE_PASS_CERT_PEM?: string | undefined;
  readonly APPLE_PASS_KEY_PEM?: string | undefined;
  readonly APPLE_WWDR_CERT_PEM?: string | undefined;
  readonly APPLE_APNS_BRIDGE_URL?: string | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}

function randomLowerId(len: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of buf) s += ALPHABET_LOWER[b % ALPHABET_LOWER.length]!;
  return s;
}

function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (const b of arr) out += b.toString(16).padStart(2, '0');
  return out;
}

function safeEqualAscii(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSha256HexLocal(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return bytesToHex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

async function sha1Hex(data: Uint8Array): Promise<string> {
  return bytesToHex(await crypto.subtle.digest('SHA-1', data.slice()));
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data.slice()));
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. IEEE 802.3 CRC-32 & Adler-32 (Used by both Binary PNG & Binary `.pkpass` ZIP)
// ---------------------------------------------------------------------------
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

export function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function computeAdler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.byteLength; i++) {
    a = (a + data[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function pngChunk(typeAscii: string, payload: Uint8Array): Uint8Array {
  const typeBytes = enc.encode(typeAscii);
  const out = new Uint8Array(12 + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, payload.byteLength, false);
  out.set(typeBytes, 4);
  out.set(payload, 8);
  const crc = computeCrc32(out.subarray(4, 8 + payload.byteLength));
  dv.setUint32(8 + payload.byteLength, crc, false);
  return out;
}

/**
 * Generates a valid, spec-compliant 8-bit RGB binary PNG image tinted in the merchant's brand colors
 * (`bgHex` + `accentHex` geometric badge) for Apple Wallet `icon.png`, `icon@2x.png`, `logo.png`.
 */
export function generateBrandedPassPng(
  width: number,
  height: number,
  bgHex: string,
  accentHex: string
): Uint8Array {
  const [br, bg, bb] = parseHexRgb(bgHex, [33, 70, 96]);
  const [ar, ag, ab] = parseHexRgb(accentHex, [200, 62, 118]);

  const rowStride = 1 + width * 3;
  const rawScanlines = new Uint8Array(height * rowStride);
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const radSq = Math.pow(Math.floor(Math.min(width, height) * 0.32), 2);

  for (let y = 0; y < height; y++) {
    const rowOff = y * rowStride;
    rawScanlines[rowOff] = 0; // Filter type 0 (None)
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const isAccent = dx * dx + dy * dy <= radSq;
      const px = rowOff + 1 + x * 3;
      rawScanlines[px] = isAccent ? ar : br;
      rawScanlines[px + 1] = isAccent ? ag : bg;
      rawScanlines[px + 2] = isAccent ? ab : bb;
    }
  }

  // Wrap raw scanlines in RFC 1950 zlib stream with uncompressed DEFLATE stored blocks (max 65535 bytes/block)
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  let pos = 0;
  while (pos < rawScanlines.byteLength) {
    const len = Math.min(65_535, rawScanlines.byteLength - pos);
    const isFinal = pos + len >= rawScanlines.byteLength ? 1 : 0;
    const hdr = new Uint8Array(5);
    hdr[0] = isFinal;
    hdr[1] = len & 0xff;
    hdr[2] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    hdr[3] = nlen & 0xff;
    hdr[4] = (nlen >>> 8) & 0xff;
    blocks.push(hdr, rawScanlines.subarray(pos, pos + len));
    pos += len;
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, computeAdler32(rawScanlines), false);
  blocks.push(adler);
  const zlibData = concatBytes(...blocks);

  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // Color type 2 (Truecolor RGB)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return concatBytes(
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlibData),
    pngChunk('IEND', new Uint8Array(0))
  );
}

// ---------------------------------------------------------------------------
// 2. Binary Store-Mode ZIP Packager (`application/vnd.apple.pkpass`)
// ---------------------------------------------------------------------------
export interface ZipFileEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

export function buildStoreZipArchive(entries: readonly ZipFileEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const crc = computeCrc32(entry.data);
    const size = entry.data.byteLength;

    const localHdr = new Uint8Array(30 + nameBytes.byteLength);
    const ldv = new DataView(localHdr.buffer);
    ldv.setUint32(0, 0x04034b50, true); // Local file header signature
    ldv.setUint16(4, 20, true); // Version needed 2.0
    ldv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    ldv.setUint16(8, 0, true); // Method 0 (Store)
    ldv.setUint16(10, 0, true); // Mod time
    ldv.setUint16(12, 0x598b, true); // Mod date (2026)
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, size, true);
    ldv.setUint32(22, size, true);
    ldv.setUint16(26, nameBytes.byteLength, true);
    ldv.setUint16(28, 0, true);
    localHdr.set(nameBytes, 30);

    const centralHdr = new Uint8Array(46 + nameBytes.byteLength);
    const cdv = new DataView(centralHdr.buffer);
    cdv.setUint32(0, 0x02014b50, true); // Central directory signature
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x598b, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.byteLength, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, localOffset, true);
    centralHdr.set(nameBytes, 46);

    localParts.push(localHdr, entry.data);
    centralParts.push(centralHdr);
    localOffset += localHdr.byteLength + size;
  }

  const centralBlob = concatBytes(...centralParts);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true); // End of central directory signature
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, centralBlob.byteLength, true);
  edv.setUint32(16, localOffset, true);
  edv.setUint16(20, 0, true);

  return concatBytes(...localParts, centralBlob, eocd);
}

// ---------------------------------------------------------------------------
// 3. ASN.1 DER CMS / PKCS#7 Detached `signature` Generator for Apple PassKit
// ---------------------------------------------------------------------------
function pemToDerBytes(pem: string): Uint8Array {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function derLen(len: number): Uint8Array {
  if (len < 128) return new Uint8Array([len]);
  const bytes: number[] = [];
  let v = len;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([tag]), derLen(content.byteLength), content);
}

function derSeq(...items: Uint8Array[]): Uint8Array {
  return derTlv(0x30, concatBytes(...items));
}

function derSet(...items: Uint8Array[]): Uint8Array {
  return derTlv(0x31, concatBytes(...items));
}

function derOid(oidNums: readonly number[]): Uint8Array {
  const out: number[] = [oidNums[0]! * 40 + oidNums[1]!];
  for (let i = 2; i < oidNums.length; i++) {
    let val = oidNums[i]!;
    if (val === 0) {
      out.push(0);
      continue;
    }
    const stack: number[] = [];
    while (val > 0) {
      stack.unshift(val & 0x7f);
      val = Math.floor(val / 128);
    }
    for (let j = 0; j < stack.length - 1; j++) out.push(stack[j]! | 0x80);
    out.push(stack[stack.length - 1]!);
  }
  return derTlv(0x06, new Uint8Array(out));
}

interface Asn1Slice {
  readonly tag: number;
  readonly headerLen: number;
  readonly contentLen: number;
  readonly totalLen: number;
  readonly rawTlv: Uint8Array;
  readonly content: Uint8Array;
}

function readAsn1Tlv(buf: Uint8Array, offset: number): Asn1Slice {
  const tag = buf[offset]!;
  const firstLen = buf[offset + 1]!;
  let contentLen = 0;
  let headerLen = 2;
  if ((firstLen & 0x80) === 0) {
    contentLen = firstLen;
  } else {
    const numBytes = firstLen & 0x7f;
    headerLen = 2 + numBytes;
    for (let i = 0; i < numBytes; i++) {
      contentLen = (contentLen << 8) | buf[offset + 2 + i]!;
    }
  }
  const totalLen = headerLen + contentLen;
  return {
    tag,
    headerLen,
    contentLen,
    totalLen,
    rawTlv: buf.subarray(offset, offset + totalLen),
    content: buf.subarray(offset + headerLen, offset + totalLen),
  };
}

function extractX509IssuerAndSerial(certDer: Uint8Array): {
  readonly issuerRawTlv: Uint8Array;
  readonly serialRawTlv: Uint8Array;
} {
  const certSeq = readAsn1Tlv(certDer, 0);
  const tbsSeq = readAsn1Tlv(certSeq.content, 0);
  let pos = 0;
  const firstField = readAsn1Tlv(tbsSeq.content, pos);
  // Optional explicit [0] version tag (0xa0)
  if (firstField.tag === 0xa0) {
    pos += firstField.totalLen;
  }
  const serial = readAsn1Tlv(tbsSeq.content, pos);
  pos += serial.totalLen;
  const sigAlg = readAsn1Tlv(tbsSeq.content, pos);
  pos += sigAlg.totalLen;
  const issuer = readAsn1Tlv(tbsSeq.content, pos);
  return {
    issuerRawTlv: issuer.rawTlv,
    serialRawTlv: serial.rawTlv,
  };
}

function formatUtcTimeDer(date: Date): Uint8Array {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mi = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return derTlv(0x17, enc.encode(`${yy}${mm}${dd}${hh}${mi}${ss}Z`));
}

/**
 * Signs Apple PassKit `manifest.json` into a detached ASN.1 DER CMS / PKCS#7 `SignedData` binary signature.
 */
export async function signApplePassManifestPkcs7(params: {
  readonly manifestBytes: Uint8Array;
  readonly passCertPem: string;
  readonly passKeyPem: string;
  readonly wwdrCertPem?: string | undefined;
  readonly signingDate?: Date | undefined;
}): Promise<Uint8Array> {
  const passCertDer = pemToDerBytes(params.passCertPem);
  const passKeyDer = pemToDerBytes(params.passKeyPem);
  const wwdrDer = params.wwdrCertPem?.trim() ? pemToDerBytes(params.wwdrCertPem) : null;
  const { issuerRawTlv, serialRawTlv } = extractX509IssuerAndSerial(passCertDer);

  const OID_DATA = [1, 2, 840, 113549, 1, 7, 1];
  const OID_SIGNED_DATA = [1, 2, 840, 113549, 1, 7, 2];
  const OID_SHA256 = [2, 16, 840, 1, 101, 3, 4, 2, 1];
  const OID_RSA_ENCRYPTION = [1, 2, 840, 113549, 1, 1, 1];
  const OID_CONTENT_TYPE = [1, 2, 840, 113549, 1, 9, 3];
  const OID_SIGNING_TIME = [1, 2, 840, 113549, 1, 9, 5];
  const OID_MESSAGE_DIGEST = [1, 2, 840, 113549, 1, 9, 4];

  const manifestSha256 = await sha256Bytes(params.manifestBytes);
  const attrContentType = derSeq(derOid(OID_CONTENT_TYPE), derSet(derOid(OID_DATA)));
  const attrSigningTime = derSeq(derOid(OID_SIGNING_TIME), derSet(formatUtcTimeDer(params.signingDate ?? new Date())));
  const attrMessageDigest = derSeq(derOid(OID_MESSAGE_DIGEST), derSet(derTlv(0x04, manifestSha256)));

  // DER SET OF attributes must be sorted lexicographically by encoded bytes for strict DER compliance
  const sortedAttrs = [attrContentType, attrSigningTime, attrMessageDigest].sort((a, b) => {
    const n = Math.min(a.byteLength, b.byteLength);
    for (let i = 0; i < n; i++) {
      if (a[i] !== b[i]) return a[i]! - b[i]!;
    }
    return a.byteLength - b.byteLength;
  });

  const signedAttrsContent = concatBytes(...sortedAttrs);
  // RFC 5652 §5.4: For signature calculation, encode signedAttrs with EXPLICIT SET OF tag (0x31);
  // inside SignerInfo, encode with IMPLICIT [0] constructed tag (0xa0).
  const signedAttrsForVerify = derTlv(0x31, signedAttrsContent);
  const signedAttrsInSignerInfo = derTlv(0xa0, signedAttrsContent);

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    passKeyDer.slice(),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const rsaSig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, signedAttrsForVerify.slice())
  );

  const sha256AlgId = derSeq(derOid(OID_SHA256), new Uint8Array([0x05, 0x00]));
  const rsaAlgId = derSeq(derOid(OID_RSA_ENCRYPTION), new Uint8Array([0x05, 0x00]));
  const version1 = new Uint8Array([0x02, 0x01, 0x01]);

  const signerInfo = derSeq(
    version1,
    derSeq(issuerRawTlv, serialRawTlv),
    sha256AlgId,
    signedAttrsInSignerInfo,
    rsaAlgId,
    derTlv(0x04, rsaSig)
  );

  const certsBlock = wwdrDer ? concatBytes(passCertDer, wwdrDer) : passCertDer;
  const signedData = derSeq(
    version1,
    derSet(sha256AlgId),
    derSeq(derOid(OID_DATA)), // Detached signature: eContent omitted
    derTlv(0xa0, certsBlock),
    derSet(signerInfo)
  );

  return derSeq(derOid(OID_SIGNED_DATA), derTlv(0xa0, signedData));
}

export async function deriveApplePassAuthToken(
  env: AppleAndBridgeEnvLike,
  customerId: number,
  customerToken: string
): Promise<string> {
  const secret = (env.KADI_MASTER_KMS_KEY || env.PAYMENT_WEBHOOK_SECRET || 'kadi-apple-passkit-seed').trim();
  const full = await hmacSha256HexLocal(secret, `apple_passkit_auth:v1:${customerId}:${customerToken}`);
  return full.slice(0, 32);
}

export function isApplePkpassCertConfigured(env: AppleAndBridgeEnvLike): boolean {
  return Boolean(
    env.APPLE_PASS_TYPE_ID?.trim() &&
      env.APPLE_TEAM_ID?.trim() &&
      env.APPLE_PASS_CERT_PEM?.trim() &&
      env.APPLE_PASS_KEY_PEM?.trim()
  );
}

export async function buildNativeApplePkpassBundle(params: {
  readonly env: AppleAndBridgeEnvLike;
  readonly origin: string;
  readonly program: {
    readonly id: number;
    readonly slug: string;
    readonly name: string;
    readonly tagline: string;
    readonly c1: string;
    readonly c2: string;
    readonly fg: string;
    readonly kind: string;
    readonly currency: string;
    readonly stamp_goal: number;
    readonly reward: string;
    readonly latitude?: number | null | undefined;
    readonly longitude?: number | null | undefined;
    readonly geofence_message?: string | undefined;
  };
  readonly customer: {
    readonly id: number;
    readonly token: string;
    readonly code: string;
    readonly name: string;
    readonly stamps: number;
    readonly points: number;
    readonly prepaid_balance?: number | undefined;
    readonly pass_remaining?: number | undefined;
    readonly rewards_available: number;
  };
  readonly tierLabel: string;
  readonly qrMessage: string;
}): Promise<{
  readonly signed: boolean;
  readonly serialNumber: string;
  readonly passTypeIdentifier: string;
  readonly passJson: Record<string, unknown>;
  readonly pkpassBytes: Uint8Array | null;
}> {
  const p = params.program;
  const c = params.customer;
  const passTypeIdentifier = params.env.APPLE_PASS_TYPE_ID?.trim() || 'pass.com.7starlabs.kadi';
  const teamIdentifier = params.env.APPLE_TEAM_ID?.trim() || '7STARLABS';
  const serialNumber = `KADI-${p.slug}-${c.code}`;
  const authToken = await deriveApplePassAuthToken(params.env, c.id, c.token);
  const cleanOrigin = params.origin.replace(/\/+$/, '');

  const balanceValue =
    p.kind === 'stamp'
      ? `${c.stamps}/${p.stamp_goal}`
      : p.kind === 'prepaid'
        ? `KSh ${(c.prepaid_balance ?? 0).toLocaleString('en-KE')}`
        : p.kind === 'multivisit'
          ? `${c.pass_remaining ?? 0} visits`
          : `${c.points.toLocaleString('en-KE')} pts`;

  const locations =
    p.latitude !== null && p.latitude !== undefined && p.longitude !== null && p.longitude !== undefined
      ? [
          {
            latitude: Number(p.latitude),
            longitude: Number(p.longitude),
            relevantText: p.geofence_message || `Welcome back to ${p.name}! Your Kadi card is ready.`,
          },
        ]
      : undefined;

  const barcodeObj = {
    format: 'PKBarcodeFormatQR',
    message: params.qrMessage,
    messageEncoding: 'iso-8859-1',
    altText: c.rewards_available > 0 ? `${c.rewards_available} REWARD READY · ${c.code}` : `MEMBER ID · ${c.code}`,
  };

  const passJson: Record<string, unknown> = {
    formatVersion: 1,
    passTypeIdentifier,
    teamIdentifier,
    serialNumber,
    organizationName: p.name,
    description: `${p.name} Loyalty Card`,
    logoText: p.name,
    backgroundColor: p.c1,
    foregroundColor: p.fg,
    labelColor: p.c2,
    webServiceURL: `${cleanOrigin}/api/apple-wallet`,
    authenticationToken: authToken,
    barcode: barcodeObj,
    barcodes: [barcodeObj],
    ...(locations ? { locations } : {}),
    storeCard: {
      headerFields: [{ key: 'tier', label: 'STATUS', value: params.tierLabel }],
      primaryFields: [{ key: 'balance', label: p.kind.toUpperCase(), value: balanceValue }],
      secondaryFields: [
        { key: 'member', label: 'MEMBER', value: c.name },
        { key: 'reward', label: 'REWARD', value: p.reward },
      ],
      auxiliaryFields: [
        {
          key: 'ready',
          label: 'UNLOCKED PERKS',
          value: c.rewards_available > 0 ? `${c.rewards_available} Ready` : 'Auto-Stamp Active',
        },
      ],
      backFields: [
        { key: 'cardUrl', label: 'Live Digital Wallet Link', value: `${cleanOrigin}/c/${c.token}` },
        { key: 'poweredBy', label: 'Security', value: 'Secured by Kadi Pay-Lock · 7Star Labs Kenya (KSh)' },
      ],
    },
  };

  if (!isApplePkpassCertConfigured(params.env)) {
    return {
      signed: false,
      serialNumber,
      passTypeIdentifier,
      passJson,
      pkpassBytes: null,
    };
  }

  const passBytes = enc.encode(JSON.stringify(passJson));
  const iconPng = generateBrandedPassPng(29, 29, p.c1, p.c2);
  const icon2xPng = generateBrandedPassPng(58, 58, p.c1, p.c2);
  const logoPng = generateBrandedPassPng(160, 50, p.c1, p.c2);
  const logo2xPng = generateBrandedPassPng(320, 100, p.c1, p.c2);

  const fileEntries: ZipFileEntry[] = [
    { name: 'pass.json', data: passBytes },
    { name: 'icon.png', data: iconPng },
    { name: 'icon@2x.png', data: icon2xPng },
    { name: 'logo.png', data: logoPng },
    { name: 'logo@2x.png', data: logo2xPng },
  ];

  const manifestObj: Record<string, string> = {};
  for (const f of fileEntries) {
    manifestObj[f.name] = await sha1Hex(f.data);
  }
  const manifestBytes = enc.encode(JSON.stringify(manifestObj));

  const sigBytes = await signApplePassManifestPkcs7({
    manifestBytes,
    passCertPem: params.env.APPLE_PASS_CERT_PEM!,
    passKeyPem: params.env.APPLE_PASS_KEY_PEM!,
    wwdrCertPem: params.env.APPLE_WWDR_CERT_PEM,
  });

  const pkpassBytes = buildStoreZipArchive([
    ...fileEntries,
    { name: 'manifest.json', data: manifestBytes },
    { name: 'signature', data: sigBytes },
  ]);

  return {
    signed: true,
    serialNumber,
    passTypeIdentifier,
    passJson,
    pkpassBytes,
  };
}

export async function notifyAppleWalletPassUpdated(
  env: AppleAndBridgeEnvLike,
  customerId: number,
  nowUnixSec = Math.floor(Date.now() / 1000)
): Promise<number> {
  await env.DB.prepare('UPDATE customers SET pass_updated_at=? WHERE id=?')
    .bind(nowUnixSec, customerId)
    .run()
    .catch(() => {});

  const { results } = await env.DB.prepare(
    'SELECT push_token, pass_type_id FROM apple_wallet_registrations WHERE customer_id=?'
  )
    .bind(customerId)
    .all<{ push_token: string; pass_type_id: string }>()
    .catch(() => ({ results: [] as Array<{ push_token: string; pass_type_id: string }> }));

  if (!results.length || !env.APPLE_APNS_BRIDGE_URL?.trim()) return 0;

  const fetchFn: FetchLike = env.fetchImpl ?? ((input, init) => fetch(input, init));
  let pushed = 0;
  for (const reg of results) {
    try {
      const r = await fetchFn(
        env.APPLE_APNS_BRIDGE_URL.trim(),
        withOutboundTimeout(
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pushToken: reg.push_token, topic: reg.pass_type_id, payload: {} }),
          },
          10_000
        )
      );
      if (r.ok) pushed++;
    } catch {
      // Best-effort silent APNs wake-up; iOS also polls updated serials automatically
    }
  }
  return pushed;
}

// ---------------------------------------------------------------------------
// 4. Zero-Trust n8n Vault Bridge Operations (`send_whatsapp` & `sign_google_wallet`)
// ---------------------------------------------------------------------------
export async function computeBridgeOpSig(secret: string, opId: string): Promise<string> {
  return (await hmacSha256HexLocal(secret, `kadi_bridge_op:v1:${opId}`)).toLowerCase();
}

export async function verifyAndConsumeBridgeOperation(params: {
  readonly env: AppleAndBridgeEnvLike;
  readonly opId: string;
  readonly submittedSig: string;
  readonly nowUnixSec?: number | undefined;
}): Promise<Record<string, unknown>> {
  const secret = (params.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!secret) return { ok: false, verified: false, reason: 'webhook_secret_unconfigured' };

  const cleanOp = params.opId.trim();
  const cleanSig = params.submittedSig.trim().toLowerCase();
  if (!/^bop_[a-z0-9]{8,32}$/.test(cleanOp) || !/^[a-f0-9]{64}$/.test(cleanSig)) {
    return { ok: false, verified: false, reason: 'malformed_bridge_op' };
  }

  const expected = await computeBridgeOpSig(secret, cleanOp);
  if (!safeEqualAscii(cleanSig, expected)) {
    return { ok: false, verified: false, reason: 'invalid_bridge_signature' };
  }

  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const row = await params.env.DB.prepare(
    'SELECT id, action, payload_json, status, expires_at FROM bridge_operations WHERE id=?'
  )
    .bind(cleanOp)
    .first<{ id: string; action: string; payload_json: string; status: string; expires_at: number }>();

  if (!row) return { ok: false, verified: false, reason: 'operation_not_found' };
  if (row.status !== 'pending') return { ok: false, verified: false, reason: 'operation_already_consumed' };
  if (row.expires_at < now) return { ok: false, verified: false, reason: 'operation_expired' };

  const burn = await params.env.DB.prepare(
    "UPDATE bridge_operations SET status='consumed' WHERE id=? AND status='pending'"
  )
    .bind(cleanOp)
    .run();
  if (burn.meta.changes < 1) {
    return { ok: false, verified: false, reason: 'concurrent_replay_blocked' };
  }

  let parsedPayload: Record<string, unknown> = {};
  try {
    parsedPayload = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    return { ok: false, verified: false, reason: 'corrupt_operation_payload' };
  }

  return {
    ok: true,
    verified: true,
    opId: row.id,
    action: row.action,
    ...parsedPayload,
  };
}

export async function dispatchWhatsAppViaN8nBridge(params: {
  readonly env: AppleAndBridgeEnvLike;
  readonly whatsappPayload: Record<string, unknown>;
  readonly fetchFn?: FetchLike | undefined;
  readonly nowUnixSec?: number | undefined;
}): Promise<{ readonly ok: boolean; readonly messageId: string }> {
  const bridgeUrl = params.env.N8N_MESSAGING_WALLET_WEBHOOK_URL?.trim();
  const secret = params.env.PAYMENT_WEBHOOK_SECRET?.trim();
  if (!bridgeUrl || !secret) return { ok: false, messageId: '' };

  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const opId = `bop_${randomLowerId(14)}`;
  await params.env.DB.prepare(
    `INSERT INTO bridge_operations(id,action,payload_json,status,expires_at,created_at)
     VALUES(?,'send_whatsapp',?,'pending',?,?)`
  )
    .bind(opId, JSON.stringify({ whatsappPayload: params.whatsappPayload }), now + 120, now)
    .run();

  const opSig = await computeBridgeOpSig(secret, opId);
  const fetchFn: FetchLike = params.fetchFn ?? params.env.fetchImpl ?? ((input, init) => fetch(input, init));
  try {
    const res = await fetchFn(
      bridgeUrl,
      withOutboundTimeout(
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ opId, opSig }),
        },
        10_000
      )
    );
    if (!res.ok) return { ok: false, messageId: '' };
    const data = (await res.json()) as { ok?: boolean; messageId?: string };
    if (data.ok) {
      return { ok: true, messageId: data.messageId || `wamid_n8n_${now}` };
    }
  } catch {
    // Caller handles SMS or instant-trial fallback cleanly
  }
  return { ok: false, messageId: '' };
}

export async function signGoogleWalletSaveUrlViaN8nBridge(params: {
  readonly env: AppleAndBridgeEnvLike;
  readonly origin: string;
  readonly program: {
    readonly slug: string;
    readonly name: string;
    readonly kind: string;
    readonly stamp_goal: number;
    readonly reward: string;
    readonly latitude?: number | null | undefined;
    readonly longitude?: number | null | undefined;
  };
  readonly customer: {
    readonly code: string;
    readonly name: string;
    readonly stamps: number;
    readonly points: number;
  };
  readonly tierLabel: string;
  readonly qrValue: string;
  readonly fetchFn?: FetchLike | undefined;
  readonly nowUnixSec?: number | undefined;
}): Promise<string | null> {
  const bridgeUrl = params.env.N8N_MESSAGING_WALLET_WEBHOOK_URL?.trim();
  const secret = params.env.PAYMENT_WEBHOOK_SECRET?.trim();
  if (!bridgeUrl || !secret) return null;

  const now = params.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const issuerId = params.env.GOOGLE_WALLET_ISSUER_ID?.trim() || '3388000000023254333';
  const issuerEmail =
    params.env.GOOGLE_WALLET_ISSUER_EMAIL?.trim() || 'abuta-732@abutan.iam.gserviceaccount.com';
  // Reuse verified production class suffix jb_hotel_vip_v1 unless custom class is provisioned, customizing object display per venue
  const classId = `${issuerId}.jb_hotel_vip_v1`;
  const cleanSlug = params.program.slug.replace(/[^a-zA-Z0-9_]/g, '_');
  const objectId = `${issuerId}.kadi_${cleanSlug}_${params.customer.code}`;
  const pointsInt = params.program.kind === 'stamp' ? params.customer.stamps : params.customer.points;

  const locations =
    params.program.latitude !== null &&
    params.program.latitude !== undefined &&
    params.program.longitude !== null &&
    params.program.longitude !== undefined
      ? [{ latitude: Number(params.program.latitude), longitude: Number(params.program.longitude) }]
      : undefined;

  const jwtClaims = {
    iss: issuerEmail,
    aud: 'google',
    typ: 'savetowallet',
    iat: now,
    origins: [params.origin.replace(/\/+$/, '')],
    payload: {
      loyaltyObjects: [
        {
          id: objectId,
          classId,
          state: 'ACTIVE',
          accountId: params.customer.code,
          accountName: params.customer.name,
          loyaltyPoints: {
            label: params.program.kind === 'stamp' ? 'STAMPS' : 'POINTS',
            balance: { int: pointsInt },
          },
          secondaryLoyaltyPoints: {
            label: 'TIER',
            balance: { string: params.tierLabel },
          },
          barcode: {
            type: 'QR_CODE',
            value: params.qrValue,
            alternateText: params.customer.code,
          },
          ...(locations ? { merchantLocations: locations, locations } : {}),
          textModulesData: [
            {
              id: 'venue',
              header: 'LOYALTY CLUB',
              body: `${params.program.name} · Perk: ${params.program.reward}`,
            },
          ],
        },
      ],
    },
  };

  const opId = `bop_${randomLowerId(14)}`;
  await params.env.DB.prepare(
    `INSERT INTO bridge_operations(id,action,payload_json,status,expires_at,created_at)
     VALUES(?,'sign_google_wallet',?,'pending',?,?)`
  )
    .bind(opId, JSON.stringify({ jwtClaimsJson: JSON.stringify(jwtClaims) }), now + 120, now)
    .run();

  const opSig = await computeBridgeOpSig(secret, opId);
  const fetchFn: FetchLike = params.fetchFn ?? params.env.fetchImpl ?? ((input, init) => fetch(input, init));
  try {
    const res = await fetchFn(
      bridgeUrl,
      withOutboundTimeout(
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ opId, opSig }),
        },
        10_000
      )
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; saveUrl?: string };
    if (data.ok && data.saveUrl?.startsWith('https://pay.google.com/gp/v/save/')) {
      return data.saveUrl;
    }
  } catch {
    return null;
  }
  return null;
}
