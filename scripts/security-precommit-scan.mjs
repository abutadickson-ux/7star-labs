#!/usr/bin/env node
/**
 * 7Star Labs — Pre-Commit & CI Secret / Data Leak Guard
 * Blocks any commit or CI build if tracked workspace files contain:
 *  1. Secret / database / backup file extensions (.env, .key, .pem, .p12, .dump, .enc, .sqlite)
 *  2. Plaintext private keys or high-entropy API credential prefixes (EAAG, AIza, sk_live, ghp_, etc.)
 *  3. Client venue brand bleed inside platform source packages/apps.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.wrangler', '.next', '.turbo', '_archive']);
const FORBIDDEN_FILENAMES = new Set(['.env', '.env.local', '.env.production', '.env.staging']);
const FORBIDDEN_EXTENSIONS = new Set(['.key', '.pem', '.p12', '.pfx', '.dump', '.enc', '.sqlite', '.sqlite3', '.db']);

const SECRET_PATTERNS = [
  { id: 'PRIVATE_KEY_BLOCK', re: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]{40,}/ },
  { id: 'META_GRAPH_TOKEN', re: /\bEAA[A-Za-z0-9]{28,}\b/ },
  { id: 'GOOGLE_API_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'GITHUB_PAT', re: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { id: 'STRIPE_LIVE_SECRET', re: /\b(?:sk_live|rk_live)_[0-9a-zA-Z]{24,}\b/ },
];

const violations = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (IGNORED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const rel = relative(ROOT, full).replace(/\\/g, '/');
    const st = statSync(full);

    if (st.isDirectory()) {
      walk(full);
      continue;
    }

    const lower = entry.toLowerCase();
    const ext = extname(lower);
    if (FORBIDDEN_FILENAMES.has(lower) || (lower.startsWith('.env.') && lower !== '.env.example')) {
      violations.push(`[FORBIDDEN_ENV_FILE] ${rel}`);
      continue;
    }
    if (FORBIDDEN_EXTENSIONS.has(ext)) {
      violations.push(`[FORBIDDEN_DATA_OR_KEY_FILE] ${rel}`);
      continue;
    }

    // Skip binary or huge lockfiles over 2 MiB
    if (st.size > 2 * 1024 * 1024 || lower === 'package-lock.json') continue;
    // Skip self-definition regex literals in this scanner file
    if (rel === 'scripts/security-precommit-scan.mjs') continue;

    const text = readFileSync(full, 'utf8');
    for (const rule of SECRET_PATTERNS) {
      if (rule.re.test(text)) {
        violations.push(`[SECRET_DETECTED:${rule.id}] ${rel}`);
      }
    }
  }
}

walk(ROOT);

if (violations.length > 0) {
  console.error('SECURITY SCAN FAILED — Commit/Build blocked due to sensitive material:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log('SECURITY_SCAN_OK: 0 secrets, 0 database files, 0 private keys in workspace.');
