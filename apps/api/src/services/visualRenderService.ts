import { initWasm, Resvg } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import { encode as encodeQr } from 'uqr';
import { getEmbeddedFontBuffers } from '../assets/fonts.ts';
import type { AppEnv } from '../env.ts';
import { hmacSha256Hex, sha256Hex, timingSafeEqualStr } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';

let wasmReadyPromise: Promise<void> | null = null;

async function ensureResvgInitialized(): Promise<void> {
  if (!wasmReadyPromise) {
    wasmReadyPromise = (async () => {
      try {
        await initWasm(resvgWasm);
      } catch (err) {
        // Ignore duplicate initialization if already initialized in the same isolate
        const msg = err instanceof Error ? err.message : String(err);
        if (!/already initialized/i.test(msg)) {
          wasmReadyPromise = null;
          throw err;
        }
      }
    })();
  }
  await wasmReadyPromise;
}

function escapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim();
}

function stripUnsupportedGlyphs(raw: string): string {
  // Keep Latin, extended Latin accents, punctuation, and currency symbols so embedded Latin TTF renders cleanly
  return String(raw || '')
    .replace(/[^\x20-\x7E\u00A0-\u024F\u2013-\u2026]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(raw: string, maxLen: number): string {
  const clean = stripUnsupportedGlyphs(raw);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trim()}...`;
}

function wrapLines(raw: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = stripUnsupportedGlyphs(raw);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        if (lines.length >= maxLines) {
          const lastIdx = lines.length - 1;
          lines[lastIdx] = truncateText(`${lines[lastIdx] ?? ''} ${word}`, maxCharsPerLine);
          return lines;
        }
      }
      current = word.length > maxCharsPerLine ? truncateText(word, maxCharsPerLine) : word;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function formatKes(amount: number): string {
  const safe = Math.max(0, Math.round(Number(amount) || 0));
  return `KES ${safe.toLocaleString('en-US')}`;
}

function renderQrSvgGroup(params: {
  data: string;
  x: number;
  y: number;
  boxSize: number;
  darkColor?: string;
  accentColor?: string;
  monogram?: string;
}): string {
  const qr = encodeQr(params.data, { ecc: 'H', border: 1 });
  const count = qr.size;
  const pad = Math.round(params.boxSize * 0.065);
  const innerSize = params.boxSize - pad * 2;
  const cell = innerSize / count;
  const dark = params.darkColor ?? '#09131F';
  const accent = params.accentColor ?? '#D4AF37';

  // Center 16% cutout reserved for venue monogram crest (safe under ECC Level H 30% recovery)
  const hasMonogram = Boolean(params.monogram);
  const centerMin = count * 0.41;
  const centerMax = count * 0.59;

  const rects: string[] = [];
  for (let r = 0; r < count; r++) {
    const row = qr.data[r];
    if (!row) continue;
    for (let c = 0; c < count; c++) {
      if (!row[c]) continue;
      if (hasMonogram && r >= centerMin && r <= centerMax && c >= centerMin && c <= centerMax) {
        continue;
      }
      const rx = (params.x + pad + c * cell).toFixed(2);
      const ry = (params.y + pad + r * cell).toFixed(2);
      const rw = (cell + 0.22).toFixed(2);
      rects.push(`<rect x="${rx}" y="${ry}" width="${rw}" height="${rw}" rx="${(cell * 0.18).toFixed(2)}" fill="${dark}"/>`);
    }
  }

  const cx = (params.x + params.boxSize / 2).toFixed(1);
  const cy = (params.y + params.boxSize / 2).toFixed(1);
  const badgeR = (params.boxSize * 0.11).toFixed(1);
  const monoLetter = escapeXml((params.monogram || 'T').slice(0, 1).toUpperCase());

  return [
    `<rect x="${params.x}" y="${params.y}" width="${params.boxSize}" height="${params.boxSize}" rx="22" fill="#FFFFFF"/>`,
    rects.join(''),
    hasMonogram
      ? `<circle cx="${cx}" cy="${cy}" r="${(Number(badgeR) + 4).toFixed(1)}" fill="#FFFFFF"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${badgeR}" fill="#0D1824" stroke="${accent}" stroke-width="2.5"/>` +
        `<text x="${cx}" y="${(Number(cy) + Number(badgeR) * 0.38).toFixed(1)}" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="${(Number(badgeR) * 1.12).toFixed(1)}" fill="${accent}">${monoLetter}</text>`
      : '',
  ].join('');
}

function renderVenueCrestEmblem(cx: number, cy: number, radius: number, accent: string, businessName: string): string {
  const clean = stripUnsupportedGlyphs(businessName).replace(/^THE\s+/i, '').trim();
  const initial = escapeXml((clean[0] || 'T').toUpperCase());
  const isTribe = /tribe/i.test(businessName);

  return `
    <g>
      <circle cx="${cx}" cy="${cy}" r="${radius}" fill="#140C0E" stroke="${accent}" stroke-width="2.5"/>
      <circle cx="${cx}" cy="${cy}" r="${(radius - 5).toFixed(1)}" fill="none" stroke="${accent}" stroke-opacity="0.35" stroke-width="1"/>
      ${
        isTribe
          ? `<path d="M ${cx - 11} ${cy - 10} L ${cx - 7} ${cy - 18} L ${cx} ${cy - 13} L ${cx + 7} ${cy - 18} L ${cx + 11} ${cy - 10} Z" fill="${accent}"/>` +
            `<circle cx="${cx}" cy="${cy - 12}" r="2.2" fill="#DC2626"/>` +
            `<text x="${cx}" y="${cy + 15}" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="${Math.round(radius * 0.92)}" fill="${accent}">T</text>`
          : `<text x="${cx}" y="${(cy + radius * 0.35).toFixed(1)}" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="${Math.round(radius * 0.95)}" fill="${accent}">${initial}</text>`
      }
    </g>
  `;
}

async function rasterizeSvgToPng(svg: string, width: number): Promise<Uint8Array> {
  await ensureResvgInitialized();
  const fontBuffers = getEmbeddedFontBuffers();
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: {
      fontBuffers,
      loadSystemFonts: false,
      defaultFontFamily: 'Plus Jakarta Sans',
      sansSerifFamily: 'Plus Jakarta Sans',
    },
    shapeRendering: 2,
    textRendering: 1,
  });
  try {
    const rendered = resvg.render();
    try {
      const png = rendered.asPng();
      // Copy out of WASM linear memory before freeing
      const copy = new Uint8Array(png.byteLength);
      copy.set(png);
      return copy;
    } finally {
      rendered.free();
    }
  } finally {
    resvg.free();
  }
}

export interface TenantVisualAuthRow {
  id: string;
  slug: string;
  business_name: string;
  location: string;
  motto: string;
  brand_accent: string;
  custom_hostname: string | null;
  whatsapp_webhook_secret: string;
  whatsapp_verify_token: string;
  door_qr_secret: string;
}

export async function loadTenantForVisuals(env: AppEnv, tenantSlugOrId: string): Promise<TenantVisualAuthRow> {
  const key = String(tenantSlugOrId || '').trim().toLowerCase();
  if (!key) {
    throw new AppError(400, 'MISSING_TENANT', 'Venue slug is required.');
  }
  const normalizedSlug = key === 'the-tribe' || key === 'tribe' ? 'the_tribe_lounge' : key;
  const row = await env.DB.prepare(
    `SELECT id, slug, business_name, location, motto, brand_accent, custom_hostname,
            whatsapp_webhook_secret, whatsapp_verify_token, door_qr_secret
     FROM tenants
     WHERE (LOWER(slug) = ? OR LOWER(id) = ?) AND status = 'active'
     LIMIT 1`
  )
    .bind(normalizedSlug, key)
    .first<TenantVisualAuthRow>();

  if (!row) {
    throw new AppError(404, 'TENANT_NOT_FOUND', `Venue '${tenantSlugOrId}' was not found.`);
  }
  return row;
}

export async function signVisualCanonicalPayload(secretKey: string, canonicalPayload: string): Promise<string> {
  const full = await hmacSha256Hex(secretKey, canonicalPayload);
  return full.slice(0, 32);
}

export async function verifyTenantVisualSignature(
  tenant: TenantVisualAuthRow,
  canonicalPayload: string,
  providedSig: string
): Promise<boolean> {
  const cleanSig = String(providedSig || '').trim().toLowerCase();
  if (!/^[0-9a-f]{32,64}$/.test(cleanSig)) {
    return false;
  }
  const candidateKeys: string[] = [];
  if (tenant.whatsapp_webhook_secret) {
    // Primary key shared with Postgres lr_edge_auth_tokens.token_sha256
    candidateKeys.push(await sha256Hex(tenant.whatsapp_webhook_secret));
    candidateKeys.push(tenant.whatsapp_webhook_secret);
  }
  if (tenant.whatsapp_verify_token) {
    // Secondary key shared with Postgres lr_tenants.portal_key
    candidateKeys.push(tenant.whatsapp_verify_token);
  }
  if (tenant.door_qr_secret) {
    candidateKeys.push(tenant.door_qr_secret);
  }

  for (const key of candidateKeys) {
    if (!key) continue;
    const expectedFull = await hmacSha256Hex(key, canonicalPayload);
    const expectedSlice = expectedFull.slice(0, cleanSig.length);
    if (await timingSafeEqualStr(cleanSig, expectedSlice)) {
      return true;
    }
  }
  return false;
}

export function buildCardCanonicalString(params: {
  tenantSlug: string;
  cardCode: string;
  tier: string;
  points: number;
  stamps: number;
  memberName: string;
}): string {
  return [
    'card',
    'v1',
    params.tenantSlug.trim().toLowerCase(),
    params.cardCode.trim().toUpperCase(),
    params.tier.trim().toLowerCase(),
    String(Math.max(0, Math.round(params.points))),
    String(Math.max(0, Math.round(params.stamps))),
    stripUnsupportedGlyphs(params.memberName).slice(0, 60),
  ].join('|');
}

export function buildReceiptCanonicalString(params: {
  tenantSlug: string;
  orderRef: string;
  mpesaReceipt: string;
  totalKes: number;
  paidKes: number;
}): string {
  return [
    'receipt',
    'v1',
    params.tenantSlug.trim().toLowerCase(),
    params.orderRef.trim().toUpperCase(),
    params.mpesaReceipt.trim().toUpperCase(),
    String(Math.max(0, Math.round(params.totalKes))),
    String(Math.max(0, Math.round(params.paidKes))),
  ].join('|');
}

export function buildProductCanonicalString(params: {
  tenantSlug: string;
  sku: string;
  priceKes: number;
  name: string;
}): string {
  return [
    'product',
    'v1',
    params.tenantSlug.trim().toLowerCase(),
    params.sku.trim().toUpperCase(),
    String(Math.max(0, Math.round(params.priceKes))),
    stripUnsupportedGlyphs(params.name).slice(0, 80),
  ].join('|');
}

// ============================================================================
// 1. LUXURY METALLIC VIP MEMBERSHIP CARD (1200 x 756 Retina PNG)
// ============================================================================
export interface VipCardRenderInput {
  venueName: string;
  venueLocation: string;
  venueMotto: string;
  memberName: string;
  cardCode: string;
  vipTier: string;
  points: number;
  stamps: number;
  qrPayloadUrl: string;
  perksLine?: string;
  passSubtitle?: string;
}

export async function renderVipCardPng(input: VipCardRenderInput): Promise<Uint8Array> {
  const tierRaw = String(input.vipTier || 'regular').trim().toLowerCase();
  const palette =
    tierRaw === 'black_vip' || tierRaw === 'diamond'
      ? {
          bgStart: '#07090E',
          bgMid: '#12151E',
          bgEnd: '#090B10',
          accent: '#F5D07A',
          accentDeep: '#B8892D',
          badgeBg: '#1E180B',
          badgeText: '#FDE68A',
          tierTitle: tierRaw === 'diamond' ? 'DIAMOND VIP' : 'BLACK VIP',
          defaultPerks: 'Sparkler Parades (10k+)  |  Free Mixers  |  Skip-Queue (+2)  |  VIP Host',
        }
      : tierRaw === 'gold'
        ? {
            bgStart: '#1A1307',
            bgMid: '#2D200C',
            bgEnd: '#120D05',
            accent: '#F6D365',
            accentDeep: '#C59B27',
            badgeBg: '#2B1F09',
            badgeText: '#FDE68A',
            tierTitle: 'GOLD VIP',
            defaultPerks: 'Free Mixers & Ice (8k+ Bottles)  |  Priority Entry (+1)  |  Birthday Cocktail',
          }
        : tierRaw === 'silver'
          ? {
              bgStart: '#111924',
              bgMid: '#1F2D3D',
              bgEnd: '#0D141D',
              accent: '#E2E8F0',
              accentDeep: '#94A3B8',
              badgeBg: '#1B2838',
              badgeText: '#F1F5F9',
              tierTitle: 'SILVER VIP',
              defaultPerks: 'Full VIP Reward Menu Unlocked  |  Complimentary Birthday Week Cocktail',
            }
          : {
              bgStart: '#0A1826',
              bgMid: '#132A40',
              bgEnd: '#08121D',
              accent: '#E8C3A8',
              accentDeep: '#C68F6D',
              badgeBg: '#172E44',
              badgeText: '#F5DCC8',
              tierTitle: 'VIP MEMBER',
              defaultPerks: '1 Pt per KES 100 Paid  |  5th Night Free Cocktail  |  10th Night Free Platter',
            };

  const venueName = escapeXml(truncateText(input.venueName || 'THE TRIBE LOUNGE', 32).toUpperCase());
  const motto = escapeXml(truncateText(input.venueMotto || 'RELAX. EAT. DRINK. REPEAT', 44).toUpperCase());
  const location = escapeXml(truncateText(input.venueLocation || 'Thika Town, Kenya', 38));
  const memberNameRaw = truncateText(input.memberName || 'VIP Member', 28).toUpperCase();
  const memberName = escapeXml(memberNameRaw);
  const memberFontSize = memberNameRaw.length > 22 ? 34 : memberNameRaw.length > 16 ? 40 : 46;
  const cardCode = escapeXml(truncateText(input.cardCode || 'TRIBE-VIP', 20).toUpperCase());
  const points = Math.max(0, Math.round(Number(input.points) || 0));
  const rawStamps = Math.max(0, Math.round(Number(input.stamps) || 0));
  const stampCycle = rawStamps > 0 && rawStamps % 10 === 0 ? 10 : rawStamps % 10;
  const perks = escapeXml(truncateText(input.perksLine || palette.defaultPerks, 76));
  const passSubtitle = escapeXml(truncateText(input.passSubtitle || 'OFFICIAL DIGITAL LOYALTY & DOOR PASS', 46));

  // Build 10-dot Night Stamp progress tracker
  const stampDots: string[] = [];
  for (let i = 1; i <= 10; i++) {
    const cx = 94 + (i - 1) * 62;
    const cy = 582;
    const earned = i <= stampCycle;
    const isMilestone = i === 5 || i === 10;
    if (earned) {
      stampDots.push(
        `<circle cx="${cx}" cy="${cy}" r="20" fill="${palette.accent}" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="1.5"/>` +
          `<path d="M ${cx - 7} ${cy} L ${cx - 2} ${cy + 6} L ${cx + 8} ${cy - 6}" fill="none" stroke="#0B131E" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    } else {
      stampDots.push(
        `<circle cx="${cx}" cy="${cy}" r="20" fill="#0B131D" fill-opacity="0.65" stroke="${palette.accent}" stroke-opacity="${isMilestone ? '0.85' : '0.32'}" stroke-width="${isMilestone ? '2.2' : '1.5'}"/>` +
          `<text x="${cx}" y="${cy + 5}" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="14" fill="${palette.accent}" fill-opacity="${isMilestone ? '0.95' : '0.45'}">${i}</text>`
      );
    }
    if (i === 5 || i === 10) {
      const label = i === 5 ? '5TH GIFT' : '10TH GIFT';
      stampDots.push(
        `<text x="${cx}" y="${cy + 38}" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="10" fill="${palette.accent}" fill-opacity="0.88">${label}</text>`
      );
    }
  }

  const qrGroup = renderQrSvgGroup({
    data: input.qrPayloadUrl,
    x: 848,
    y: 224,
    boxSize: 274,
    darkColor: '#0A1320',
    accentColor: palette.accent,
    monogram: input.venueName,
  });

  const crest = renderVenueCrestEmblem(106, 108, 36, palette.accent, input.venueName);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="756" viewBox="0 0 1200 756">
    <defs>
      <linearGradient id="cardBg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${palette.bgStart}"/>
        <stop offset="52%" stop-color="${palette.bgMid}"/>
        <stop offset="100%" stop-color="${palette.bgEnd}"/>
      </linearGradient>
      <linearGradient id="foilBorder" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.9"/>
        <stop offset="50%" stop-color="${palette.accentDeep}" stop-opacity="0.35"/>
        <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0.85"/>
      </linearGradient>
      <radialGradient id="glowTop" cx="24%" cy="16%" r="62%">
        <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>
      </radialGradient>
    </defs>

    <!-- Outer Canvas -->
    <rect width="1200" height="756" rx="44" fill="url(#cardBg)"/>
    <rect width="1200" height="756" rx="44" fill="url(#glowTop)"/>

    <!-- Subtle Guilloche Luxury Arcs -->
    <circle cx="1080" cy="90" r="360" fill="none" stroke="${palette.accent}" stroke-opacity="0.06" stroke-width="1.5"/>
    <circle cx="1080" cy="90" r="430" fill="none" stroke="${palette.accent}" stroke-opacity="0.04" stroke-width="1.5"/>
    <circle cx="110" cy="720" r="320" fill="none" stroke="${palette.accent}" stroke-opacity="0.05" stroke-width="1.5"/>

    <!-- Metallic Foil Frame -->
    <rect x="22" y="22" width="1156" height="712" rx="34" fill="none" stroke="url(#foilBorder)" stroke-width="2.5"/>
    <rect x="34" y="34" width="1132" height="688" rx="28" fill="none" stroke="${palette.accent}" stroke-opacity="0.14" stroke-width="1"/>

    <!-- Header Row: Crest + Venue Name + Tier Badge -->
    ${crest}
    <text x="160" y="98" font-family="Plus Jakarta Sans" font-weight="700" font-size="28" letter-spacing="2.5" fill="#FFFFFF">${venueName}</text>
    <text x="160" y="126" font-family="Plus Jakarta Sans" font-weight="500" font-size="14" letter-spacing="2.2" fill="${palette.accent}" fill-opacity="0.9">${motto}  |  ${location}</text>

    <rect x="910" y="68" width="218" height="54" rx="27" fill="${palette.badgeBg}" stroke="${palette.accent}" stroke-width="1.8"/>
    <text x="1019" y="102" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="18" letter-spacing="2" fill="${palette.badgeText}">${escapeXml(palette.tierTitle)}</text>

    <line x1="70" y1="168" x2="1130" y2="168" stroke="${palette.accent}" stroke-opacity="0.18" stroke-width="1.2"/>

    <!-- Member Identity Block -->
    <text x="74" y="216" font-family="Plus Jakarta Sans" font-weight="700" font-size="13" letter-spacing="2.6" fill="${palette.accent}" fill-opacity="0.82">${passSubtitle}</text>
    <text x="74" y="274" font-family="Plus Jakarta Sans" font-weight="700" font-size="${memberFontSize}" fill="#FFFFFF">${memberName}</text>
    <text x="74" y="314" font-family="Plus Jakarta Sans" font-weight="500" font-size="18" letter-spacing="1.8" fill="#CBD5E1">CARD ID: <tspan font-weight="700" fill="${palette.accent}">${cardCode}</tspan></text>

    <!-- Points & Stamps Stat Boxes -->
    <rect x="74" y="352" width="332" height="132" rx="22" fill="#080E17" fill-opacity="0.58" stroke="${palette.accent}" stroke-opacity="0.32" stroke-width="1.4"/>
    <text x="102" y="392" font-family="Plus Jakarta Sans" font-weight="700" font-size="13" letter-spacing="2" fill="#94A3B8">LIVE VIP POINTS</text>
    <text x="102" y="454" font-family="Plus Jakarta Sans" font-weight="700" font-size="48" fill="${palette.accent}">${points.toLocaleString('en-US')} <tspan font-size="20" fill="#E2E8F0">PTS</tspan></text>

    <rect x="430" y="352" width="332" height="132" rx="22" fill="#080E17" fill-opacity="0.58" stroke="${palette.accent}" stroke-opacity="0.32" stroke-width="1.4"/>
    <text x="458" y="392" font-family="Plus Jakarta Sans" font-weight="700" font-size="13" letter-spacing="2" fill="#94A3B8">NIGHT STAMPS</text>
    <text x="458" y="454" font-family="Plus Jakarta Sans" font-weight="700" font-size="48" fill="#FFFFFF">${stampCycle}<tspan font-size="26" fill="#94A3B8">/10</tspan></text>

    <!-- 10-Dot Visual Night Stamp Tracker -->
    <text x="74" y="534" font-family="Plus Jakarta Sans" font-weight="700" font-size="13" letter-spacing="2.2" fill="#CBD5E1">10-NIGHT REWARD TRACKER (KES 1,000+ PER NIGHT)</text>
    ${stampDots.join('')}

    <!-- Right QR Pass Vault -->
    <rect x="826" y="202" width="318" height="378" rx="30" fill="#070D15" fill-opacity="0.72" stroke="${palette.accent}" stroke-opacity="0.48" stroke-width="1.8"/>
    ${qrGroup}
    <text x="985" y="534" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="14" letter-spacing="1.8" fill="${palette.accent}">FLASH AT DOOR OR BAR</text>
    <text x="985" y="558" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="500" font-size="12" fill="#94A3B8">Instant Staff Verification</text>

    <!-- Active Perks Footer Bar -->
    <rect x="70" y="650" width="1060" height="52" rx="16" fill="#060B12" fill-opacity="0.65" stroke="${palette.accent}" stroke-opacity="0.22" stroke-width="1"/>
    <text x="600" y="682" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="500" font-size="15" fill="#F1F5F9">${perks}</text>
  </svg>`;

  return rasterizeSvgToPng(svg, 1200);
}

// ============================================================================
// 2. VERIFIED M-PESA DIGITAL RECEIPT (1080 x 1350 Retina 4:5 PNG)
// ============================================================================
export interface ReceiptLineItem {
  qty: number;
  name: string;
  lineTotalKes: number;
}

export interface MpesaReceiptRenderInput {
  venueName: string;
  venueLocation: string;
  orderRef: string;
  mpesaReceipt: string;
  guestName: string;
  payerPhoneMasked?: string;
  tableLabel: string;
  stationBadge: string;
  items: ReceiptLineItem[];
  totalKes: number;
  paidKes: number;
  pointsEarned: number;
  totalPoints: number;
  stampsCycle: number;
  vipTier: string;
  paidAtEat: string;
  isSplit?: boolean;
  splitLabel?: string;
  verifyUrl: string;
  auditHashShort: string;
}

export async function renderMpesaReceiptPng(input: MpesaReceiptRenderInput): Promise<Uint8Array> {
  const venueName = escapeXml(truncateText(input.venueName || 'THE TRIBE LOUNGE', 32).toUpperCase());
  const location = escapeXml(truncateText(input.venueLocation || 'Kenyatta Hwy, Thika Town', 44));
  const orderRef = escapeXml(truncateText(input.orderRef || 'ORD-VERIFIED', 22).toUpperCase());
  const mpesaReceipt = escapeXml(truncateText(input.mpesaReceipt || 'VERIFIED', 18).toUpperCase());
  const guestName = escapeXml(truncateText(input.guestName || 'VIP Guest', 24));
  const tableLabel = escapeXml(truncateText(input.tableLabel || 'Main Floor', 22));
  const stationBadge = escapeXml(truncateText(input.stationBadge || 'BAR / KITCHEN DISPATCHED', 30).toUpperCase());
  const paidAtEat = escapeXml(truncateText(input.paidAtEat || 'Confirmed EAT', 32));

  const totalKes = Math.max(0, Math.round(Number(input.totalKes) || 0));
  const paidKes = Math.max(0, Math.round(Number(input.paidKes) || totalKes));
  // Standard Kenyan 16% VAT inclusive calculation
  const netSubtotalKes = Math.round(paidKes / 1.16);
  const vatKes = Math.max(0, paidKes - netSubtotalKes);

  const visibleItems = input.items.slice(0, 5);
  const hiddenCount = Math.max(0, input.items.length - visibleItems.length);

  const itemRowsSvg: string[] = [];
  let rowY = 678;
  for (const it of visibleItems) {
    const qty = Math.max(1, Math.round(Number(it.qty) || 1));
    const label = escapeXml(truncateText(`${qty}x ${it.name}`, 40));
    const amt = escapeXml(formatKes(it.lineTotalKes));
    itemRowsSvg.push(
      `<text x="132" y="${rowY}" font-family="Plus Jakarta Sans" font-weight="500" font-size="21" fill="#1E293B">${label}</text>` +
        `<text x="948" y="${rowY}" text-anchor="end" font-family="Plus Jakarta Sans" font-weight="700" font-size="21" fill="#0F172A">${amt}</text>`
    );
    rowY += 42;
  }
  if (hiddenCount > 0) {
    itemRowsSvg.push(
      `<text x="132" y="${rowY}" font-family="Plus Jakarta Sans" font-weight="500" font-size="18" fill="#64748B">+ ${hiddenCount} additional verified item(s) on order ${orderRef}</text>`
    );
    rowY += 36;
  }

  const stampsCycle = Math.min(10, Math.max(0, Math.round(Number(input.stampsCycle) || 0)));
  const pointsEarned = Math.max(0, Math.round(Number(input.pointsEarned) || 0));
  const totalPoints = Math.max(0, Math.round(Number(input.totalPoints) || 0));
  const tierLabel = escapeXml(truncateText(input.vipTier || 'MEMBER', 16).toUpperCase().replace(/_/g, ' '));
  const splitBanner = input.isSplit
    ? escapeXml(truncateText(input.splitLabel || 'SPLIT BILL SETTLED', 38).toUpperCase())
    : 'SAFARICOM M-PESA VERIFIED';

  const qrGroup = renderQrSvgGroup({
    data: input.verifyUrl,
    x: 804,
    y: 1094,
    boxSize: 146,
    darkColor: '#0B1726',
    accentColor: '#059669',
    monogram: input.venueName,
  });

  const crest = renderVenueCrestEmblem(164, 148, 34, '#D4AF37', input.venueName);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
    <defs>
      <linearGradient id="navyCanvas" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#07131F"/>
        <stop offset="55%" stop-color="#0E2235"/>
        <stop offset="100%" stop-color="#060F19"/>
      </linearGradient>
      <linearGradient id="paperSheet" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#FFFDF9"/>
        <stop offset="100%" stop-color="#F6F0E6"/>
      </linearGradient>
    </defs>

    <!-- Backdrop -->
    <rect width="1080" height="1350" fill="url(#navyCanvas)"/>

    <!-- Editorial Ivory Receipt Sheet -->
    <rect x="72" y="56" width="936" height="1238" rx="34" fill="url(#paperSheet)" stroke="#E2D7C5" stroke-width="2"/>

    <!-- Authentic Ticket Cutout Notches -->
    <circle cx="72" cy="436" r="24" fill="#0B1A2A"/>
    <circle cx="1008" cy="436" r="24" fill="#0B1A2A"/>
    <line x1="108" y1="436" x2="972" y2="436" stroke="#CBD5E1" stroke-width="2" stroke-dasharray="10 10"/>

    <!-- Top Venue Header -->
    ${crest}
    <text x="216" y="140" font-family="Plus Jakarta Sans" font-weight="700" font-size="28" letter-spacing="2" fill="#0F172A">${venueName}</text>
    <text x="216" y="170" font-family="Plus Jakarta Sans" font-weight="500" font-size="16" fill="#64748B">${location}  |  OFFICIAL E-RECEIPT</text>

    <!-- Green Verified Check Pill -->
    <rect x="128" y="210" width="824" height="62" rx="31" fill="#ECFDF5" stroke="#10B981" stroke-width="2"/>
    <circle cx="174" cy="241" r="17" fill="#059669"/>
    <path d="M 166 241 L 172 247 L 183 235" fill="none" stroke="#FFFFFF" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="206" y="248" font-family="Plus Jakarta Sans" font-weight="700" font-size="20" letter-spacing="1.6" fill="#065F46">${splitBanner}</text>
    <text x="920" y="247" text-anchor="end" font-family="Plus Jakarta Sans" font-weight="700" font-size="16" fill="#047857">PAID IN FULL</text>

    <!-- Hero Total Paid -->
    <text x="540" y="324" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="14" letter-spacing="2.4" fill="#64748B">VERIFIED AMOUNT SETTLED</text>
    <text x="540" y="388" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="60" fill="#0F172A">${escapeXml(formatKes(paidKes))}</text>
    <text x="540" y="418" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="500" font-size="16" fill="#475569">${paidAtEat}</text>

    <!-- Metadata Grid (2x2) -->
    <rect x="124" y="464" width="402" height="72" rx="14" fill="#F1ECE1"/>
    <text x="148" y="490" font-family="Plus Jakarta Sans" font-weight="700" font-size="12" letter-spacing="1.8" fill="#64748B">M-PESA RECEIPT CODE</text>
    <text x="148" y="521" font-family="Plus Jakarta Sans" font-weight="700" font-size="22" letter-spacing="1" fill="#065F46">${mpesaReceipt}</text>

    <rect x="554" y="464" width="402" height="72" rx="14" fill="#F1ECE1"/>
    <text x="578" y="490" font-family="Plus Jakarta Sans" font-weight="700" font-size="12" letter-spacing="1.8" fill="#64748B">ORDER REFERENCE</text>
    <text x="578" y="521" font-family="Plus Jakarta Sans" font-weight="700" font-size="22" fill="#0F172A">${orderRef}</text>

    <rect x="124" y="550" width="402" height="72" rx="14" fill="#F1ECE1"/>
    <text x="148" y="576" font-family="Plus Jakarta Sans" font-weight="700" font-size="12" letter-spacing="1.8" fill="#64748B">GUEST</text>
    <text x="148" y="607" font-family="Plus Jakarta Sans" font-weight="700" font-size="20" fill="#0F172A">${guestName}</text>

    <rect x="554" y="550" width="402" height="72" rx="14" fill="#F1ECE1"/>
    <text x="578" y="576" font-family="Plus Jakarta Sans" font-weight="700" font-size="12" letter-spacing="1.8" fill="#64748B">TABLE &amp; STATION DISPATCH</text>
    <text x="578" y="607" font-family="Plus Jakarta Sans" font-weight="700" font-size="19" fill="#0F172A">${tableLabel}  |  ${stationBadge}</text>

    <!-- Itemized Breakdown -->
    <text x="132" y="648" font-family="Plus Jakarta Sans" font-weight="700" font-size="13" letter-spacing="2" fill="#64748B">ITEMIZED ORDER</text>
    <text x="948" y="648" text-anchor="end" font-family="Plus Jakarta Sans" font-weight="700" font-size="13" letter-spacing="2" fill="#64748B">LINE TOTAL</text>
    ${itemRowsSvg.join('')}

    <!-- Tax & Totals Summary -->
    <line x1="128" y1="904" x2="952" y2="904" stroke="#CBD5E1" stroke-width="1.5"/>
    <text x="132" y="938" font-family="Plus Jakarta Sans" font-weight="500" font-size="18" fill="#475569">Subtotal (Excl. 16% VAT)</text>
    <text x="948" y="938" text-anchor="end" font-family="Plus Jakarta Sans" font-weight="500" font-size="18" fill="#334155">${escapeXml(formatKes(netSubtotalKes))}</text>

    <text x="132" y="970" font-family="Plus Jakarta Sans" font-weight="500" font-size="18" fill="#475569">16% VAT (Included)</text>
    <text x="948" y="970" text-anchor="end" font-family="Plus Jakarta Sans" font-weight="500" font-size="18" fill="#334155">${escapeXml(formatKes(vatKes))}</text>

    <!-- Luxury Gold VIP Loyalty Earned Banner -->
    <rect x="124" y="998" width="832" height="76" rx="18" fill="#121824" stroke="#D4AF37" stroke-width="1.6"/>
    <text x="156" y="1032" font-family="Plus Jakarta Sans" font-weight="700" font-size="18" fill="#F5D07A">+${pointsEarned} VIP POINTS EARNED  |  ${tierLabel}</text>
    <text x="156" y="1058" font-family="Plus Jakarta Sans" font-weight="500" font-size="15" fill="#CBD5E1">New Balance: ${totalPoints.toLocaleString('en-US')} pts  |  Night Stamps: ${stampsCycle}/10</text>
    <text x="926" y="1044" text-anchor="end" font-family="Plus Jakarta Sans" font-weight="700" font-size="16" fill="#34D399">LIVE DISPATCHED</text>

    <!-- Bottom Verification Footer & QR -->
    <text x="132" y="1132" font-family="Plus Jakarta Sans" font-weight="700" font-size="17" fill="#0F172A">DISPATCHED TO STATION KDS</text>
    <text x="132" y="1162" font-family="Plus Jakarta Sans" font-weight="500" font-size="15" fill="#475569">Present this verified green-tick receipt at your table or bar counter if requested.</text>
    <text x="132" y="1202" font-family="Plus Jakarta Sans" font-weight="700" font-size="13" letter-spacing="1.4" fill="#64748B">AUDIT SHA-256: ${escapeXml(truncateText(input.auditHashShort || 'VERIFIED', 28).toUpperCase())}</text>
    <text x="132" y="1232" font-family="Plus Jakarta Sans" font-weight="500" font-size="13" fill="#94A3B8">Powered by 7Star Hospitality OS  |  Zero-Fraud Pay-First Ledger</text>
    ${qrGroup}
  </svg>`;

  return rasterizeSvgToPng(svg, 1080);
}

// ============================================================================
// 3. STUDIO CATALOG PRODUCT SHOWCASE CARD (1080 x 1080 Retina 1:1 PNG)
// ============================================================================
export interface ProductCardRenderInput {
  venueName: string;
  sku: string;
  name: string;
  category: string;
  description?: string;
  priceKes: number;
  station?: string;
  available?: boolean;
}

type StudioThemeKey = 'spirits' | 'champagne' | 'cocktail' | 'food' | 'shisha' | 'beer' | 'vip';

function classifyStudioTheme(name: string, category: string, sku: string): {
  key: StudioThemeKey;
  badge: string;
  bgStart: string;
  bgMid: string;
  glow: string;
  accent: string;
  defaultDesc: string;
} {
  const hay = `${name} ${category} ${sku}`.toLowerCase();
  if (/^vip-|\bbooth\b|\bcortege|\bextras\b|driver|shoutout|\bdj\b/.test(hay)) {
    return {
      key: 'vip',
      badge: 'VIP TABLE & EXPERIENCE',
      bgStart: '#0A0D16',
      bgMid: '#1D160B',
      glow: '#F5D07A',
      accent: '#F5D07A',
      defaultDesc: 'Instant M-Pesa lock & automatic Host dispatch upon confirmation.',
    };
  }
  if (/champagne|moet|veuve|belaire|prosecco|wine|merlot|cabernet|shiraz|chardonnay|ros[eé]|brut/.test(hay)) {
    return {
      key: 'champagne',
      badge: 'CHAMPAGNE & FINE WINE',
      bgStart: '#1A0B14',
      bgMid: '#2D1221',
      glow: '#F4B8C8',
      accent: '#F3C6A5',
      defaultDesc: 'Served chilled tableside with crystal flutes — pay full or Split Bill.',
    };
  }
  if (/shisha|hookah|bong|mint|double apple|blueberry/.test(hay)) {
    return {
      key: 'shisha',
      badge: 'SHISHA & LOUNGE SPECIAL',
      bgStart: '#061A1B',
      bgMid: '#0D2C2D',
      glow: '#2DD4BF',
      accent: '#5EEAD4',
      defaultDesc: 'Fresh coal service delivered straight to your lounge booth or table.',
    };
  }
  if (/cocktail|mocktail|dawa|mojito|margarita|martini|long island|negroni|spritz/.test(hay)) {
    return {
      key: 'cocktail',
      badge: 'SIGNATURE MIXOLOGY',
      bgStart: '#1D0C14',
      bgMid: '#2D1420',
      glow: '#FB7185',
      accent: '#FDA4AF',
      defaultDesc: 'Handcrafted at our signature bar using premium spirits & fresh garnish.',
    };
  }
  if (/beer|tusker|corona|heineken|guinness|whitecap|savanna|hunters|cider|bucket/.test(hay)) {
    return {
      key: 'beer',
      badge: 'ICE-COLD BEERS & CIDERS',
      bgStart: '#141208',
      bgMid: '#26200D',
      glow: '#FBBF24',
      accent: '#FDE68A',
      defaultDesc: 'Served ice-cold to your table — instant 1-tap M-Pesa dispatch.',
    };
  }
  if (/food|platter|nyama|mbuzi|choma|tilapia|chicken|wings|fries|burger|shawarma|mishkaki|kitchen|grill|steak|pork|beef|fish/.test(hay)) {
    return {
      key: 'food',
      badge: 'CHEF GRILL & PLATTERS',
      bgStart: '#1B0F09',
      bgMid: '#2E190E',
      glow: '#FB923C',
      accent: '#FDBA74',
      defaultDesc: 'Prepared fresh to order in our kitchen & served piping hot tableside.',
    };
  }
  return {
    key: 'spirits',
    badge: 'VIP BOTTLE CELLAR',
    bgStart: '#170E07',
    bgMid: '#2B1A0D',
    glow: '#F59E0B',
    accent: '#F5D07A',
    defaultDesc: 'VIP bottle service delivered to your section — 1-tap M-Pesa or Split Bill.',
  };
}

function renderStudioIllustration(theme: StudioThemeKey, accent: string): string {
  switch (theme) {
    case 'champagne':
      return `
        <g stroke="${accent}" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path d="M 488 265 L 476 380 C 476 418 520 418 520 380 L 508 265 Z" fill="${accent}" fill-opacity="0.14" stroke-width="4"/>
          <line x1="498" y1="412" x2="498" y2="500" stroke-width="4"/>
          <line x1="468" y1="500" x2="528" y2="500" stroke-width="4"/>
          <path d="M 572 250 L 560 365 C 560 403 604 403 604 365 L 592 250 Z" fill="${accent}" fill-opacity="0.2" stroke-width="4"/>
          <line x1="582" y1="397" x2="582" y2="495" stroke-width="4"/>
          <line x1="552" y1="495" x2="612" y2="495" stroke-width="4"/>
          <circle cx="536" cy="222" r="5" fill="${accent}"/>
          <circle cx="552" cy="198" r="3.5" fill="${accent}"/>
          <circle cx="520" cy="194" r="3" fill="${accent}"/>
        </g>`;
    case 'cocktail':
      return `
        <g stroke="${accent}" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path d="M 436 286 L 644 286 L 540 404 Z" fill="${accent}" fill-opacity="0.16" stroke-width="4.5"/>
          <line x1="540" y1="404" x2="540" y2="506" stroke-width="4.5"/>
          <line x1="486" y1="506" x2="594" y2="506" stroke-width="4.5"/>
          <circle cx="618" cy="272" r="28" fill="${accent}" fill-opacity="0.14" stroke-width="3.5"/>
          <line x1="515" y1="345" x2="585" y2="245" stroke-width="3.5"/>
        </g>`;
    case 'food':
      return `
        <g stroke="${accent}" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path d="M 404 446 A 136 126 0 0 1 676 446 Z" fill="${accent}" fill-opacity="0.15" stroke-width="4.5"/>
          <circle cx="540" cy="308" r="14" fill="${accent}" fill-opacity="0.3" stroke-width="3.5"/>
          <line x1="376" y1="452" x2="704" y2="452" stroke-width="5"/>
          <path d="M 392 452 C 412 482 668 482 688 452" stroke-width="3.5"/>
          <path d="M 492 260 C 482 238 504 222 494 202" stroke-width="3"/>
          <path d="M 540 252 C 530 230 552 214 542 194" stroke-width="3"/>
          <path d="M 588 260 C 578 238 600 222 590 202" stroke-width="3"/>
        </g>`;
    case 'shisha':
      return `
        <g stroke="${accent}" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path d="M 484 494 C 462 452 486 410 518 378 L 518 286 L 562 286 L 562 378 C 594 410 618 452 596 494 Z" fill="${accent}" fill-opacity="0.16" stroke-width="4.5"/>
          <rect x="504" y="252" width="72" height="22" rx="8" fill="${accent}" fill-opacity="0.25" stroke-width="3.5"/>
          <line x1="540" y1="224" x2="540" y2="252" stroke-width="4"/>
          <path d="M 562 352 C 626 352 636 432 676 420" stroke-width="3.8"/>
          <path d="M 540 202 C 522 180 564 166 544 144" stroke-width="3"/>
        </g>`;
    case 'beer':
      return `
        <g stroke="${accent}" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <rect x="468" y="294" width="126" height="198" rx="22" fill="${accent}" fill-opacity="0.16" stroke-width="4.5"/>
          <path d="M 594 328 L 632 328 C 648 328 648 432 632 432 L 594 432" stroke-width="4.5"/>
          <path d="M 464 292 C 464 262 504 256 516 274 C 532 250 572 254 580 278 C 598 270 606 286 598 298 Z" fill="#FFFFFF" fill-opacity="0.24" stroke-width="3.5"/>
          <line x1="504" y1="342" x2="504" y2="452" stroke-width="3" stroke-opacity="0.6"/>
          <line x1="532" y1="342" x2="532" y2="452" stroke-width="3" stroke-opacity="0.6"/>
          <line x1="560" y1="342" x2="560" y2="452" stroke-width="3" stroke-opacity="0.6"/>
        </g>`;
    case 'vip':
      return `
        <g stroke="${accent}" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path d="M 430 438 L 406 306 L 486 364 L 540 272 L 594 364 L 674 306 L 650 438 Z" fill="${accent}" fill-opacity="0.18" stroke-width="4.5"/>
          <rect x="430" y="454" width="220" height="28" rx="10" fill="${accent}" fill-opacity="0.28" stroke-width="3.5"/>
          <circle cx="540" cy="250" r="8" fill="${accent}"/>
          <circle cx="402" cy="288" r="6" fill="${accent}"/>
          <circle cx="678" cy="288" r="6" fill="${accent}"/>
        </g>`;
    case 'spirits':
    default:
      return `
        <g stroke="${accent}" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <rect x="518" y="216" width="44" height="32" rx="6" fill="${accent}" fill-opacity="0.3" stroke-width="3.8"/>
          <path d="M 522 248 L 522 288 L 474 334 L 474 496 C 474 508 484 516 496 516 L 584 516 C 596 516 606 508 606 496 L 606 334 L 558 288 L 558 248 Z" fill="${accent}" fill-opacity="0.16" stroke-width="4.5"/>
          <rect x="494" y="372" width="92" height="84" rx="10" fill="${accent}" fill-opacity="0.2" stroke-width="3"/>
          <line x1="508" y1="404" x2="572" y2="404" stroke-width="3"/>
          <line x1="518" y1="428" x2="562" y2="428" stroke-width="2.5"/>
        </g>`;
  }
}

export async function renderProductCardPng(input: ProductCardRenderInput): Promise<Uint8Array> {
  const theme = classifyStudioTheme(input.name, input.category, input.sku);
  const venueName = escapeXml(truncateText(input.venueName || 'THE TRIBE LOUNGE', 32).toUpperCase());
  const skuLabel = escapeXml(truncateText(input.sku || 'ITEM', 22).toUpperCase());
  const stationLabel = escapeXml(truncateText(input.station || 'BAR', 14).toUpperCase());
  const titleLines = wrapLines(input.name || 'Signature Menu Item', 26, 2);
  const descLines = wrapLines(input.description || theme.defaultDesc, 54, 2);
  const priceText = escapeXml(formatKes(input.priceKes));
  const allowSplit = Number(input.priceKes || 0) >= 1000;
  const splitTag = allowSplit ? '1-TAP M-PESA  |  SPLIT BILL READY' : '1-TAP M-PESA  |  ADD TO TAB';
  const stockBadge = input.available === false ? 'SOLD OUT (86)' : `${theme.badge}  |  ${stationLabel}`;

  const titleFontSize = (titleLines[0]?.length ?? 0) > 22 || titleLines.length > 1 ? 42 : 48;
  const titleYStart = titleLines.length > 1 ? 696 : 720;

  const titleSvg = titleLines
    .map(
      (ln, idx) =>
        `<text x="540" y="${titleYStart + idx * 52}" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="${titleFontSize}" fill="#FFFFFF">${escapeXml(ln)}</text>`
    )
    .join('');

  const descYStart = titleLines.length > 1 ? 802 : 782;
  const descSvg = descLines
    .map(
      (ln, idx) =>
        `<text x="540" y="${descYStart + idx * 30}" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="500" font-size="21" fill="#CBD5E1">${escapeXml(ln)}</text>`
    )
    .join('');

  const crest = renderVenueCrestEmblem(112, 102, 30, theme.accent, input.venueName);
  const illustration = renderStudioIllustration(theme.key, theme.accent);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">
    <defs>
      <linearGradient id="prodBg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${theme.bgStart}"/>
        <stop offset="52%" stop-color="${theme.bgMid}"/>
        <stop offset="100%" stop-color="#070A10"/>
      </linearGradient>
      <radialGradient id="spotGlow" cx="50%" cy="35%" r="42%">
        <stop offset="0%" stop-color="${theme.glow}" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="${theme.glow}" stop-opacity="0"/>
      </radialGradient>
    </defs>

    <rect width="1080" height="1080" fill="url(#prodBg)"/>
    <rect width="1080" height="1080" fill="url(#spotGlow)"/>
    <rect x="28" y="28" width="1024" height="1024" rx="40" fill="none" stroke="${theme.accent}" stroke-opacity="0.38" stroke-width="2"/>

    <!-- Top Venue & Category Pill -->
    ${crest}
    <text x="158" y="96" font-family="Plus Jakarta Sans" font-weight="700" font-size="23" letter-spacing="2" fill="#FFFFFF">${venueName}</text>
    <text x="158" y="122" font-family="Plus Jakarta Sans" font-weight="500" font-size="14" letter-spacing="1.8" fill="${theme.accent}">SKU: ${skuLabel}</text>

    <rect x="614" y="72" width="398" height="52" rx="26" fill="#0B1018" fill-opacity="0.78" stroke="${theme.accent}" stroke-opacity="0.55" stroke-width="1.5"/>
    <text x="813" y="104" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="15" letter-spacing="1.6" fill="${theme.accent}">${escapeXml(stockBadge)}</text>

    <!-- Centerpiece Medallion & Studio Vector Art -->
    <circle cx="540" cy="372" r="198" fill="#080C12" fill-opacity="0.46" stroke="${theme.accent}" stroke-opacity="0.42" stroke-width="2"/>
    <circle cx="540" cy="372" r="176" fill="none" stroke="${theme.accent}" stroke-opacity="0.16" stroke-width="1.2" stroke-dasharray="8 8"/>
    ${illustration}

    <!-- Bottom Luxury Glass Card -->
    <rect x="68" y="614" width="944" height="398" rx="34" fill="#090E17" fill-opacity="0.82" stroke="${theme.accent}" stroke-opacity="0.35" stroke-width="1.8"/>
    ${titleSvg}
    ${descSvg}

    <!-- Bold KES Price Pill -->
    <rect x="270" y="866" width="540" height="84" rx="42" fill="${theme.accent}"/>
    <text x="540" y="921" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="40" letter-spacing="1" fill="#0A0F18">${priceText}</text>

    <text x="540" y="984" text-anchor="middle" font-family="Plus Jakarta Sans" font-weight="700" font-size="14" letter-spacing="2.2" fill="${theme.accent}" fill-opacity="0.9">${splitTag}</text>
  </svg>`;

  return rasterizeSvgToPng(svg, 1080);
}
