#!/usr/bin/env bash
# ============================================================================
# 7Star Labs — 6-Gate Zero-Downtime Production Cutover Orchestrator
# Usage (Dry-Run Validation Only):
#   CUTOVER_BUNDLE_JSON=/secure/export.json ./infra/scripts/7star-zero-downtime-cutover.sh --dry-run
# Usage (Authorized Live Cutover):
#   CUTOVER_BUNDLE_JSON=/secure/export.json ./infra/scripts/7star-zero-downtime-cutover.sh --execute-live
# ============================================================================
set -euo pipefail
umask 077

MODE="${1:---dry-run}"
: "${CORE_API_BASE_URL:=http://127.0.0.1:8787}"
: "${FOUNDER_ACCESS_JWT:?FOUNDER_ACCESS_JWT must be exported in environment (never on CLI)}"
: "${CUTOVER_BUNDLE_JSON:?CUTOVER_BUNDLE_JSON path to exported legacy bundle required}"

if [[ ! -f "${CUTOVER_BUNDLE_JSON}" ]]; then
  echo "FATAL: Cutover bundle file not found at ${CUTOVER_BUNDLE_JSON}" >&2
  exit 1
fi

echo "[Gate 1/6] Running full local & static verification gate (npm run verify)..."
npm run verify

echo "[Gate 2/6] Verifying target Core API health (${CORE_API_BASE_URL}/v1/health)..."
curl -fsS --max-time 10 "${CORE_API_BASE_URL}/v1/health" | grep -q '"2.4.0-day7-ga"'

echo "[Gate 3/6] Executing PostgreSQL transactional DRY-RUN import & shilling-exact parity check..."
DRY_PAYLOAD="$(node -e '
  const fs = require("node:fs");
  const raw = JSON.parse(fs.readFileSync(process.env.CUTOVER_BUNDLE_JSON, "utf8"));
  raw.dryRun = true;
  process.stdout.write(JSON.stringify(raw));
')"

DRY_RES="$(curl -fsS --max-time 30 --config - <<EOF
url = "${CORE_API_BASE_URL}/v1/hq/cutover/import"
request = "POST"
header = "Content-Type: application/json"
header = "Authorization: Bearer ${FOUNDER_ACCESS_JWT}"
data = $(printf '%s' "${DRY_PAYLOAD}" | sed 's/"/\\"/g' | awk '{print "\"" $0 "\""}')
EOF
)"
echo "${DRY_RES}" | grep -q '"parityVerified":true'
echo "  -> Dry-run shilling parity PASSED (0 rows mutated)."

if [[ "${MODE}" != "--execute-live" ]]; then
  echo "DRY-RUN COMPLETE. Re-run with --execute-live during scheduled maintenance window to commit & switch routes."
  exit 0
fi

echo "[Gate 4/6] Committing atomic live data import (dryRun=false)..."
LIVE_PAYLOAD="$(node -e '
  const fs = require("node:fs");
  const raw = JSON.parse(fs.readFileSync(process.env.CUTOVER_BUNDLE_JSON, "utf8"));
  raw.dryRun = false;
  process.stdout.write(JSON.stringify(raw));
')"

LIVE_RES="$(curl -fsS --max-time 30 --config - <<EOF
url = "${CORE_API_BASE_URL}/v1/hq/cutover/import"
request = "POST"
header = "Content-Type: application/json"
header = "Authorization: Bearer ${FOUNDER_ACCESS_JWT}"
data = $(printf '%s' "${LIVE_PAYLOAD}" | sed 's/"/\\"/g' | awk '{print "\"" $0 "\""}')
EOF
)"
echo "${LIVE_RES}" | grep -q '"parityVerified":true'

echo "[Gate 5/6] Deploying Cloudflare Edge Gateway & Static Pages Frontends..."
npx wrangler deploy --config infra/cloudflare/wrangler.edge-gateway.jsonc
npx wrangler pages deploy dist/hq-site --project-name=7star-hq-site
npx wrangler pages deploy dist/hq-console --project-name=7star-hq-console
npx wrangler pages deploy dist/hospitality-pwa --project-name=7star-portal

echo "[Gate 6/6] Post-cutover live edge smoke check..."
curl -fsS --max-time 10 "https://api.7starlabs.com/v1/edge/health" | grep -q '"ok":true'
echo "CUTOVER_SUCCESS: 7Star Labs unified monorepo is LIVE with shilling-exact parity."
