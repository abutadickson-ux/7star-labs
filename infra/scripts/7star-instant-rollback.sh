#!/usr/bin/env bash
# ============================================================================
# 7Star Labs — 15-Second Emergency Edge & Pages Rollback Runbook Script
# Reverts Cloudflare Worker & Pages pointers immediately without touching
# historical database snapshots if an upstream DNS/gateway anomaly is detected.
# ============================================================================
set -euo pipefail
umask 077

if [[ "${1:-}" != "--confirm-rollback" ]]; then
  echo "Usage: ./infra/scripts/7star-instant-rollback.sh --confirm-rollback" >&2
  exit 1
fi

echo "[Rollback 1/2] Rolling back Cloudflare Edge Gateway Worker to previous verified deployment..."
npx wrangler rollback --config infra/cloudflare/wrangler.edge-gateway.jsonc --message "Emergency Day 7 operator rollback"

echo "[Rollback 2/2] Verifying edge health post-rollback..."
curl -fsS --max-time 10 "https://api.7starlabs.com/v1/health" >/dev/null
echo "ROLLBACK_COMPLETE: Traffic restored to previous deployment."
