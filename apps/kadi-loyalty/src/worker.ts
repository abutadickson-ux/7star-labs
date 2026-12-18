import {
  KADI_CARD_HTML,
  KADI_DASHBOARD_HTML,
  KADI_INDEX_HTML,
  KADI_JOIN_HTML,
  KADI_POSTER_HTML,
  KADI_REVIEW_HTML,
  KADI_STAFF_HTML,
  KADI_STYLE_CSS,
  KADI_SW_JS,
} from './frontendHtmlAndCss.ts';
import {
  KADI_CARDPAGE_JS,
  KADI_DASHBOARD_JS,
  KADI_INDEX_JS,
  KADI_JOIN_JS,
  KADI_LIB_JS,
  KADI_POSTER_JS,
  KADI_REVIEW_JS,
  KADI_STAFF_JS,
} from './frontendScripts.ts';
import {
  KADI_START_HTML,
  KADI_START_JS,
  KADI_VECTOR_POSTER_ENGINE_JS,
} from './vectorPosterAndWizard.ts';
import { KADI_SUPPORT_JS } from './supportWidget.ts';
import { runDailyFifoExpiryAndWarningSweep } from './fifoExpiryPipeline.ts';
import {
  handleKadiApiRequest,
  isKadiHttpError,
  runAutomatedRetentionSweep,
  serializePublicProgram,
  type KadiWorkerEnv,
  type ProgramRow,
} from './workerApi.ts';

declare const __KADI_QRCODE_JS__: string | undefined;
declare const __KADI_PRIVACY_HTML__: string | undefined;
declare const __KADI_TERMS_HTML__: string | undefined;
declare const __KADI_ICON_SVG__: string | undefined;
declare const __KADI_MANIFEST_JSON__: string | undefined;
declare const __KADI_OG_IMAGE_B64__: string | undefined;

export interface KadiVendorAssets {
  readonly qrcodeJs: string;
  readonly privacyHtml: string;
  readonly termsHtml: string;
  readonly iconSvg: string;
  readonly manifestJson: string;
  readonly ogImageB64?: string | undefined;
}

const KADI_CSP =
  "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "connect-src 'self' https://cloudflareinsights.com; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function applySecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set('x-content-type-options', 'nosniff');
  out.headers.set('x-frame-options', 'DENY');
  out.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  out.headers.set('permissions-policy', 'camera=(self), geolocation=(self), microphone=()');
  out.headers.set('strict-transport-security', 'max-age=63072000; includeSubDomains; preload');
  const ct = out.headers.get('content-type') ?? '';
  if (ct.includes('text/html')) {
    out.headers.set('content-security-policy', KADI_CSP);
    out.headers.set('cross-origin-opener-policy', 'same-origin');
  }
  return out;
}

async function renderDynamicCardManifestOrIcon(env: KadiWorkerEnv, url: URL): Promise<Response | null> {
  const staffMatch = url.pathname.match(/^\/staff\/([a-z0-9-]+)\/(manifest\.webmanifest|icon\.svg)$/);
  const cardMatch = staffMatch ?? url.pathname.match(/^\/c\/([A-Za-z0-9_-]{10,40})\/(manifest\.webmanifest|icon\.svg)$/);
  if (!cardMatch) return null;

  const row = staffMatch
    ? await env.DB.prepare('SELECT name, c1, c2 FROM programs WHERE slug=?')
        .bind(cardMatch[1])
        .first<{ name: string; c1: string; c2: string }>()
    : await env.DB.prepare('SELECT p.name, p.c1, p.c2 FROM customers c JOIN programs p ON p.id=c.program_id WHERE c.token=?')
        .bind(cardMatch[1])
        .first<{ name: string; c1: string; c2: string }>();

  if (!row) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  const base = staffMatch ? `/staff/${cardMatch[1]}` : `/c/${cardMatch[1]}`;
  if (cardMatch[2] === 'icon.svg') {
    const letter = ((row.name.match(/[A-Za-z0-9]/) ?? ['K'])[0] ?? 'K').toUpperCase();
    const safeC1 = /^#[0-9a-fA-F]{6}$/.test(row.c1) ? row.c1 : '#1f2e28';
    const safeC2 = /^#[0-9a-fA-F]{6}$/.test(row.c2) ? row.c2 : '#f4a823';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="${safeC1}"/><circle cx="400" cy="112" r="150" fill="${safeC2}"/><text x="256" y="340" font-family="Arial,sans-serif" font-size="260" font-weight="900" text-anchor="middle" fill="#fff">${letter}</text></svg>`;
    return new Response(svg, {
      headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' },
    });
  }

  const suffix = staffMatch ? ' Staff' : ' Rewards';
  const manifest = {
    name: `${row.name}${suffix}`,
    short_name: `${row.name}${staffMatch ? ' Staff' : ''}`.slice(0, 14),
    start_url: base,
    scope: base,
    display: 'standalone',
    background_color: row.c1,
    theme_color: row.c1,
    icons: [{ src: `${base}/icon.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function createKadiWorkerHandler(vendorOverride?: Partial<KadiVendorAssets>) {
  const vendor: KadiVendorAssets = {
    qrcodeJs:
      vendorOverride?.qrcodeJs ??
      (typeof __KADI_QRCODE_JS__ !== 'undefined' ? __KADI_QRCODE_JS__ : 'window.qrcode=function(){return{addData(){},make(){},createSvgTag(){return"<svg></svg>"}}};'),
    privacyHtml:
      vendorOverride?.privacyHtml ??
      (typeof __KADI_PRIVACY_HTML__ !== 'undefined'
        ? __KADI_PRIVACY_HTML__
        : '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Privacy · Kadi</title></head><body><h1>Privacy Notice</h1></body></html>'),
    termsHtml:
      vendorOverride?.termsHtml ??
      (typeof __KADI_TERMS_HTML__ !== 'undefined'
        ? __KADI_TERMS_HTML__
        : '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Terms · Kadi</title></head><body><h1>Terms of Use</h1></body></html>'),
    iconSvg:
      vendorOverride?.iconSvg ??
      (typeof __KADI_ICON_SVG__ !== 'undefined'
        ? __KADI_ICON_SVG__
        : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#0f766e"/></svg>'),
    manifestJson:
      vendorOverride?.manifestJson ??
      (typeof __KADI_MANIFEST_JSON__ !== 'undefined'
        ? __KADI_MANIFEST_JSON__
        : '{"name":"Kadi Loyalty","short_name":"Kadi","start_url":"/","display":"standalone"}'),
    ogImageB64:
      vendorOverride?.ogImageB64 ??
      (typeof __KADI_OG_IMAGE_B64__ !== 'undefined' ? __KADI_OG_IMAGE_B64__ : undefined),
  };

  function decodeBase64Bytes(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const isManagerHost = (hostname: string) => {
    const h = hostname.toLowerCase();
    return h.startsWith('manager.') || h.startsWith('kadi-manager.');
  };
  const isStaffHost = (hostname: string) => {
    const h = hostname.toLowerCase();
    return h.startsWith('staff.') || h.startsWith('kadi-staff.');
  };

  const managerManifestJson = JSON.stringify({
    name: 'Kadi Manager Studio',
    short_name: 'Kadi Manager',
    description: 'Manage loyalty cards, counter QR posters, staff PINs, and M-Pesa Auto-Stamp',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#F6F1E9',
    theme_color: '#214660',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
  });

  const staffManifestJson = JSON.stringify({
    name: 'Kadi Staff Rewards Scanner',
    short_name: 'Kadi Staff',
    description: 'PIN-locked single-scan customer reward verification PWA for venue staff',
    start_url: '/staff',
    scope: '/',
    display: 'standalone',
    background_color: '#07131E',
    theme_color: '#0D1E2D',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
  });

  const staticMap: Readonly<Record<string, { readonly body: string; readonly type: string; readonly cache: string }>> = {
    '/': { body: KADI_INDEX_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/start': { body: KADI_START_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/dashboard': { body: KADI_DASHBOARD_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/manager-manifest.webmanifest': { body: managerManifestJson, type: 'application/manifest+json; charset=utf-8', cache: 'no-cache' },
    '/join': { body: KADI_JOIN_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/card': { body: KADI_CARD_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/review': { body: KADI_REVIEW_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/staff': { body: KADI_STAFF_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/staff-manifest.webmanifest': { body: staffManifestJson, type: 'application/manifest+json; charset=utf-8', cache: 'no-cache' },
    '/poster': { body: KADI_POSTER_HTML, type: 'text/html; charset=utf-8', cache: 'no-cache' },
    '/privacy': { body: vendor.privacyHtml, type: 'text/html; charset=utf-8', cache: 'public, max-age=3600' },
    '/terms': { body: vendor.termsHtml, type: 'text/html; charset=utf-8', cache: 'public, max-age=3600' },
    '/style.css': { body: KADI_STYLE_CSS, type: 'text/css; charset=utf-8', cache: 'no-cache' },
    '/lib.js': { body: KADI_LIB_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/qrcode.js': { body: vendor.qrcodeJs, type: 'application/javascript; charset=utf-8', cache: 'public, max-age=86400' },
    '/index.js': { body: KADI_INDEX_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/start.js': { body: KADI_START_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/dashboard.js': { body: KADI_DASHBOARD_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/join.js': { body: KADI_JOIN_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/cardpage.js': { body: KADI_CARDPAGE_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/review.js': { body: KADI_REVIEW_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/staff.js': { body: KADI_STAFF_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/poster.js': { body: KADI_POSTER_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/poster-engine.js': {
      body: KADI_VECTOR_POSTER_ENGINE_JS,
      type: 'application/javascript; charset=utf-8',
      cache: 'no-cache',
    },
    '/support.js': { body: KADI_SUPPORT_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
    '/sw.js': { body: KADI_SW_JS, type: 'application/javascript; charset=utf-8', cache: 'no-cache, no-store, must-revalidate' },
    '/icon.svg': { body: vendor.iconSvg, type: 'image/svg+xml', cache: 'public, max-age=86400' },
    '/manifest.webmanifest': { body: vendor.manifestJson, type: 'application/manifest+json; charset=utf-8', cache: 'public, max-age=3600' },
    '/.well-known/security.txt': {
      body: [
        'Contact: mailto:security@7starlabs.com',
        'Contact: mailto:support@7starlabs.com',
        'Canonical: https://kadi.7starlabs.com/.well-known/security.txt',
        'Policy: https://kadi.7starlabs.com/privacy',
        'Preferred-Languages: en, sw',
        'Expires: 2028-12-31T23:59:59.000Z',
        '',
      ].join('\n'),
      type: 'text/plain; charset=utf-8',
      cache: 'public, max-age=86400',
    },
  };

  function resolveShellRoute(pathname: string, hostname: string): string {
    const clean = pathname !== '/' ? pathname.replace(/\/+$/, '') : '/';
    if (isManagerHost(hostname) && clean === '/') return '/dashboard';
    if (isStaffHost(hostname)) {
      if (clean === '/') return '/staff';
      if (!staticMap[clean] && /^\/[a-z0-9-]+$/.test(clean)) return '/staff';
    }
    if (/^\/j\/[a-z0-9-]+$/.test(clean)) return '/join';
    if (/^\/c\/[A-Za-z0-9_-]+$/.test(clean)) return '/card';
    if (/^\/review\/[a-z0-9-]+$/.test(clean)) return '/review';
    if (/^\/staff\/[a-z0-9-]+$/.test(clean)) return '/staff';
    if (/^\/poster\/[a-z0-9-]+$/.test(clean)) return '/poster';
    if (clean === '/privacy.html') return '/privacy';
    if (clean === '/terms.html') return '/terms';
    return clean;
  }

  return {
    async fetch(req: Request, env: KadiWorkerEnv): Promise<Response> {
      const url = new URL(req.url);
      try {
        if (url.pathname.startsWith('/api/')) {
          return applySecurityHeaders(await handleKadiApiRequest(req, env, url));
        }
        const dyn = await renderDynamicCardManifestOrIcon(env, url);
        if (dyn) return applySecurityHeaders(dyn);

        if (url.pathname === '/og-image.png' && (req.method === 'GET' || req.method === 'HEAD')) {
          const fallbackPng =
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
          const pngBytes = decodeBase64Bytes(vendor.ogImageB64 || fallbackPng);
          return applySecurityHeaders(
            new Response(req.method === 'HEAD' ? null : pngBytes.slice(), {
              status: 200,
              headers: {
                'content-type': 'image/png',
                'cache-control': 'public, max-age=86400',
              },
            })
          );
        }

        const routeKey = resolveShellRoute(url.pathname, url.hostname);
        if (isStaffHost(url.hostname) && routeKey === '/staff-manifest.webmanifest' && (req.method === 'GET' || req.method === 'HEAD')) {
          const staffHostManifest = JSON.stringify({
            name: 'Kadi Staff Terminal',
            short_name: 'Kadi Staff',
            description: 'PIN-locked single-scan reward verification & manual stamping PWA for venue staff',
            start_url: '/',
            scope: '/',
            display: 'standalone',
            background_color: '#07131E',
            theme_color: '#0D1E2D',
            icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
          });
          return applySecurityHeaders(
            new Response(req.method === 'HEAD' ? null : staffHostManifest, {
              status: 200,
              headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-cache' },
            })
          );
        }
        const asset = staticMap[routeKey];
        if (asset && (req.method === 'GET' || req.method === 'HEAD')) {
          const isVersionedStatic =
            url.searchParams.has('v') &&
            (asset.type.startsWith('application/javascript') || asset.type.startsWith('text/css'));
          const cacheHeader = isVersionedStatic ? 'public, max-age=31536000, immutable' : asset.cache;
          let responseBody: string | null = req.method === 'HEAD' ? null : asset.body;
          if (routeKey === '/join' && req.method === 'GET') {
            const joinMatch = url.pathname.replace(/\/+$/, '').match(/^\/j\/([a-z0-9-]+)$/);
            if (joinMatch) {
              try {
                const rawProg = await env.DB.prepare('SELECT * FROM programs WHERE slug=?')
                  .bind(joinMatch[1])
                  .first<ProgramRow>();
                if (rawProg) {
                  const safeJson = JSON.stringify({ program: serializePublicProgram(rawProg) })
                    .replace(/</g, '\\u003c')
                    .replace(/>/g, '\\u003e')
                    .replace(/&/g, '\\u0026')
                    .replace(/\u2028/g, '\\u2028')
                    .replace(/\u2029/g, '\\u2029');
                  responseBody = asset.body.replace(
                    '</body>',
                    `<script type="application/json" id="kadi-preload">${safeJson}</script></body>`
                  );
                }
              } catch {
                // Fall back to standard client fetch if edge preload query fails
              }
            }
          }
          return applySecurityHeaders(
            new Response(responseBody, {
              status: 200,
              headers: {
                'content-type': asset.type,
                'cache-control': cacheHeader,
              },
            })
          );
        }

        return applySecurityHeaders(
          new Response(JSON.stringify({ error: 'Not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json; charset=utf-8' },
          })
        );
      } catch (err) {
        if (isKadiHttpError(err)) {
          return applySecurityHeaders(
            new Response(JSON.stringify({ error: err.message }), {
              status: err.status,
              headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            })
          );
        }
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'kadi_unhandled_exception',
            path: url.pathname,
            message: err instanceof Error ? err.message : String(err),
          })
        );
        return applySecurityHeaders(
          new Response(JSON.stringify({ error: 'Something went wrong' }), {
            status: 500,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          })
        );
      }
    },

    async scheduled(
      _event: unknown,
      env: KadiWorkerEnv,
      ctx: { waitUntil(promise: Promise<unknown>): void }
    ): Promise<void> {
      const t = Math.floor(Date.now() / 1000);
      ctx.waitUntil(
        (async () => {
          await env.DB.prepare('DELETE FROM sessions WHERE expires_at<?').bind(t).run();
          await env.DB.prepare('DELETE FROM attempts WHERE window_start<?').bind(t - 86_400).run();
          await env.DB.prepare('DELETE FROM bridge_operations WHERE expires_at<?').bind(t - 3_600).run();
          await env.DB.prepare('DELETE FROM merchant_otps WHERE expires_at<?').bind(t - 3_600).run();
          await runAutomatedRetentionSweep(env);
          await runDailyFifoExpiryAndWarningSweep(env);
        })()
      );
    },
  };
}

const workerDefault = createKadiWorkerHandler();
export default workerDefault;
