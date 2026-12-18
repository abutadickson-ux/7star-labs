#!/usr/bin/env node
/**
 * Compiles `apps/kadi-loyalty/src/worker.ts` + vendor static assets (`qrcode.js`, legal pages, icon)
 * into a single self-contained Cloudflare Worker ES module at `dist/kadi-worker/worker.js`.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const VENDOR = join(ROOT, 'apps/kadi-loyalty/vendor');
const OUT_DIR = join(ROOT, 'dist/kadi-worker');

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  const rawQr = readFileSync(join(VENDOR, 'qrcode.js'), 'utf8');
  const minQr = (await transform(rawQr, { loader: 'js', minify: true })).code;
  const qrcodeJs = minQr;
  const privacyHtml = readFileSync(join(VENDOR, 'privacy.html'), 'utf8');
  const termsHtml = readFileSync(join(VENDOR, 'terms.html'), 'utf8');
  const iconSvg = readFileSync(join(VENDOR, 'icon.svg'), 'utf8');
  const manifestJson = readFileSync(join(VENDOR, 'manifest.webmanifest'), 'utf8');
  const ogImageB64 = readFileSync(join(VENDOR, 'og-image.png')).toString('base64');

  await build({
    entryPoints: [join(ROOT, 'apps/kadi-loyalty/src/worker.ts')],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    platform: 'browser',
    outfile: join(OUT_DIR, 'worker.js'),
    define: {
      __KADI_QRCODE_JS__: JSON.stringify(qrcodeJs),
      __KADI_PRIVACY_HTML__: JSON.stringify(privacyHtml),
      __KADI_TERMS_HTML__: JSON.stringify(termsHtml),
      __KADI_ICON_SVG__: JSON.stringify(iconSvg),
      __KADI_MANIFEST_JSON__: JSON.stringify(manifestJson),
      __KADI_OG_IMAGE_B64__: JSON.stringify(ogImageB64),
    },
  });

  console.log('KADI_WORKER_BUILD_OK: Compiled dist/kadi-worker/worker.js');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
