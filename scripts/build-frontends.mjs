#!/usr/bin/env node
/**
 * 7Star Labs — Modular Frontend Static Bundle Builder
 * Compiles & minifies all 6 web surfaces (`hq-site`, `hq-console`, `hospitality-pwa`,
 * `kadi-loyalty`, `marketing-os`, `media-studio`) into deployable Cloudflare Pages
 * directories under `dist/`, enforcing build-time WCAG accessibility & zero-inline-JS
 * CSP audits on every generated HTML shell.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = join(ROOT, 'dist');

async function main() {
  const ssrBundlePath = join(DIST, '_ssr-frontends-entry.mjs');
  mkdirSync(DIST, { recursive: true });

  await build({
    stdin: {
      contents: `
        export { auditRenderedHtmlAccessibility, buildHardenedServiceWorkerJs, buildHardenedCloudflareHeadersFile } from './packages/ui/src/index.ts';
        export { renderHqFlagshipDocument } from './apps/hq-site/src/index.ts';
        export { renderHqConsoleDocument } from './apps/hq-console/src/index.ts';
        export { renderHospitalityStaffPwaDocument, buildHospitalityWebManifestJson } from './apps/hospitality-pwa/src/index.ts';
        export { renderKadiLoyaltyPortalDocument } from './apps/kadi-loyalty/src/index.ts';
        export { renderMarketingOsPortalDocument } from './apps/marketing-os/src/index.ts';
        export { renderMediaStudioPortalDocument } from './apps/media-studio/src/index.ts';
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: ssrBundlePath,
  });

  const ssr = await import(pathToFileURL(ssrBundlePath).href);

  const targets = [
    {
      name: 'hq-site',
      browserEntry: join(ROOT, 'apps/hq-site/src/browser.ts'),
      html: ssr.renderHqFlagshipDocument({ apiOrigin: 'https://api.7starlabs.com' }),
      isPwa: false,
    },
    {
      name: 'hq-console',
      browserEntry: join(ROOT, 'apps/hq-console/src/browser.ts'),
      html: ssr.renderHqConsoleDocument({
        apiOrigin: 'https://api.7starlabs.com',
        activeModule: 'founder_overview_mrr',
        overviewState: { status: 'loading' },
      }),
      isPwa: false,
    },
    {
      name: 'hospitality-pwa',
      browserEntry: join(ROOT, 'apps/hospitality-pwa/src/browser.ts'),
      html: ssr.renderHospitalityStaffPwaDocument({
        apiOrigin: 'https://api.7starlabs.com',
        tenantId: '',
        shell: {
          tenantSlug: 'venue',
          businessName: '7Star Hospitality OS',
          hostname: 'app.7starlabs.com',
          role: 'venue_owner',
          lockedStation: null,
        },
        catalogState: { status: 'empty', message: 'Sign in to load live venue menu.' },
        kdsState: { status: 'empty', message: 'Sign in to load live FIFO KDS queue.' },
        inboxState: { status: 'empty', message: 'Sign in to load live WhatsApp Concierge threads.' },
      }),
      isPwa: true,
    },
    {
      name: 'kadi-loyalty',
      browserEntry: join(ROOT, 'apps/kadi-loyalty/src/browser.ts'),
      html: ssr.renderKadiLoyaltyPortalDocument({ apiOrigin: 'https://api.7starlabs.com' }),
      isPwa: false,
    },
    {
      name: 'marketing-os',
      browserEntry: join(ROOT, 'apps/marketing-os/src/browser.ts'),
      html: ssr.renderMarketingOsPortalDocument({ apiOrigin: 'https://api.7starlabs.com' }),
      isPwa: false,
    },
    {
      name: 'media-studio',
      browserEntry: join(ROOT, 'apps/media-studio/src/browser.ts'),
      html: ssr.renderMediaStudioPortalDocument({ apiOrigin: 'https://api.7starlabs.com' }),
      isPwa: false,
      extraConnectOrigins: ['https://n8n.7starlabs.com'],
    },
  ];

  for (const t of targets) {
    const outDir = join(DIST, t.name);
    mkdirSync(outDir, { recursive: true });

    // Enforce build-time a11y + zero-inline-handler CSP gate
    const audit = ssr.auditRenderedHtmlAccessibility(t.html);
    if (!audit.passed) {
      throw new Error(`A11Y_OR_CSP_BUILD_FAILURE in ${t.name}: ${audit.violations.join(', ')}`);
    }

    await build({
      entryPoints: [t.browserEntry],
      bundle: true,
      minify: true,
      sourcemap: false,
      format: 'esm',
      target: 'es2022',
      platform: 'browser',
      outfile: join(outDir, 'app.js'),
    });

    writeFileSync(join(outDir, 'index.html'), t.html, 'utf8');
    writeFileSync(
      join(outDir, '_headers'),
      ssr.buildHardenedCloudflareHeadersFile('https://api.7starlabs.com', t.extraConnectOrigins ?? []),
      'utf8'
    );

    if (t.isPwa) {
      writeFileSync(
        join(outDir, 'manifest.webmanifest'),
        ssr.buildHospitalityWebManifestJson(),
        'utf8'
      );
      writeFileSync(
        join(outDir, 'sw.js'),
        ssr.buildHardenedServiceWorkerJs('7star-pwa-v2-day5'),
        'utf8'
      );
    }
  }

  rmSync(ssrBundlePath, { force: true });

  // Also embed the Central Founder Command Hub directly at https://7starlabs.com/command/
  // so the Founder operates everything from ONE primary domain (7starlabs.com & 7starlabs.com/command/).
  const commandDir = join(DIST, 'hq-site', 'command');
  mkdirSync(commandDir, { recursive: true });
  const commandHtml = ssr.renderHqConsoleDocument({
    apiOrigin: 'https://api.7starlabs.com',
    scriptSrc: '/command/app.js',
    activeModule: 'founder_overview_mrr',
    overviewState: { status: 'loading' },
  });
  const commandAudit = ssr.auditRenderedHtmlAccessibility(commandHtml);
  if (!commandAudit.passed) {
    throw new Error(`A11Y_OR_CSP_BUILD_FAILURE in hq-site/command: ${commandAudit.violations.join(', ')}`);
  }
  await build({
    entryPoints: [join(ROOT, 'apps/hq-console/src/browser.ts')],
    bundle: true,
    minify: true,
    sourcemap: false,
    format: 'esm',
    target: 'es2022',
    platform: 'browser',
    outfile: join(commandDir, 'app.js'),
  });
  writeFileSync(join(commandDir, 'index.html'), commandHtml, 'utf8');

  console.log('FRONTEND_BUILD_OK: Built & audited hq-site (+ /command), hq-console, hospitality-pwa, kadi-loyalty, marketing-os, and media-studio.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
