#!/usr/bin/env node
/**
 * 7Star Labs — Non-Destructive 9-Folder Portfolio Consolidation & Archiver
 * Complies strictly with Google `accidental-data-loss-prevention`:
 *  - Default mode (`--dry-run`) NEVER moves, modifies, or deletes any folder.
 *  - Live production (`7star-hospitality-os`) and active product sources (`kadi`,
 *    `solo-marketing-os`, `hookforge-studio`, `ai-film-studio`) are PROTECTED.
 *  - Superseded static prototypes are moved (never deleted!) to `../_7star_archive/<stamp>/`
 *    ONLY when invoked with BOTH `--execute-superseded-archive` AND `--confirm=7STAR_FOUNDER_APPROVED`.
 */
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MONOREPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCRATCH_PARENT = dirname(MONOREPO_ROOT);

const PORTFOLIO_RULES = [
  {
    folder: '7star-hospitality-os',
    category: 'live_production_protected',
    targetInMonorepo: 'apps/hospitality-pwa + apps/edge-gateway + apps/core-api + packages/*',
    canAutoArchiveBeforeDnsCutover: false,
  },
  {
    folder: '7star-ai-website',
    category: 'consolidated_into_monorepo',
    targetInMonorepo: 'apps/hq-site',
    canAutoArchiveBeforeDnsCutover: false,
  },
  {
    folder: 'kadi',
    category: 'active_product_vertical_source',
    targetInMonorepo: 'apps/kadi-loyalty',
    canAutoArchiveBeforeDnsCutover: false,
  },
  {
    folder: 'solo-marketing-os',
    category: 'active_product_vertical_source',
    targetInMonorepo: 'apps/marketing-os',
    canAutoArchiveBeforeDnsCutover: false,
  },
  {
    folder: 'hookforge-studio',
    category: 'active_product_vertical_source',
    targetInMonorepo: 'apps/media-studio',
    canAutoArchiveBeforeDnsCutover: false,
  },
  {
    folder: 'ai-film-studio',
    category: 'active_product_vertical_source',
    targetInMonorepo: 'apps/media-studio',
    canAutoArchiveBeforeDnsCutover: false,
  },
  {
    folder: 'loyalty-cards',
    category: 'superseded_static_prototype',
    targetInMonorepo: 'packages/payments/src/walletPassSigner.ts + apps/kadi-loyalty',
    canAutoArchiveBeforeDnsCutover: true,
  },
  {
    folder: 'sonny-7star-website',
    category: 'superseded_static_prototype',
    targetInMonorepo: 'apps/hq-site (zero legacy brand bleed)',
    canAutoArchiveBeforeDnsCutover: true,
  },
  {
    folder: 'sonny-sales-kit',
    category: 'superseded_static_prototype',
    targetInMonorepo: 'docs/company-sop/FOUNDER_1_PAGE_OPERATING_MANUAL.md',
    canAutoArchiveBeforeDnsCutover: true,
  },
];

const args = new Set(process.argv.slice(2));
const executeArchive =
  args.has('--execute-superseded-archive') && args.has('--confirm=7STAR_FOUNDER_APPROVED');

const report = PORTFOLIO_RULES.map((rule) => {
  const fullPath = join(SCRATCH_PARENT, rule.folder);
  const presentOnDisk = existsSync(fullPath);
  return {
    ...rule,
    presentOnDisk,
    plannedAction: !presentOnDisk
      ? 'already_absent'
      : rule.canAutoArchiveBeforeDnsCutover
        ? 'eligible_non_destructive_move_to_archive'
        : 'protected_keep_in_place',
  };
});

if (executeArchive) {
  const stamp = new Date().toISOString().slice(0, 10);
  const archiveDir = join(SCRATCH_PARENT, '_7star_archive', stamp);
  mkdirSync(archiveDir, { recursive: true });

  for (const item of report) {
    if (item.presentOnDisk && item.canAutoArchiveBeforeDnsCutover) {
      const src = join(SCRATCH_PARENT, item.folder);
      const dst = join(archiveDir, item.folder);
      renameSync(src, dst);
      item.plannedAction = `moved_to_${dst}`;
    }
  }
}

console.log(
  JSON.stringify(
    {
      monorepoRoot: MONOREPO_ROOT,
      mode: executeArchive ? 'EXECUTED_SUPERSEDED_ARCHIVE' : 'DRY_RUN_READ_ONLY',
      summary: {
        totalTrackedFolders: report.length,
        presentOnDisk: report.filter((r) => r.presentOnDisk).length,
        protectedCount: report.filter((r) => !r.canAutoArchiveBeforeDnsCutover).length,
        archivablePrototypesCount: report.filter((r) => r.canAutoArchiveBeforeDnsCutover).length,
      },
      folders: report,
    },
    null,
    2
  )
);
