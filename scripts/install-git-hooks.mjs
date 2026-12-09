#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const gitDir = join(ROOT, '.git');

if (!existsSync(gitDir)) {
  process.exit(0);
}

const hooksDir = join(gitDir, 'hooks');
mkdirSync(hooksDir, { recursive: true });

const hookPath = join(hooksDir, 'pre-commit');
const hookScript = `#!/bin/sh
# 7Star Labs — Mandatory Pre-Commit Secret & Data File Scanner
node scripts/security-precommit-scan.mjs
`;

writeFileSync(hookPath, hookScript, 'utf8');
try {
  chmodSync(hookPath, 0o755);
} catch {
  // Windows ACL handles executability via sh shebang
}
console.log('GIT_HOOK_INSTALLED: .git/hooks/pre-commit -> security-precommit-scan.mjs');
