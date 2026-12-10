#!/usr/bin/env bash
# ============================================================================
# 7Star Labs — Hardened 5-Minute Cluster Telemetry Heartbeat Daemon
# Security: `umask 077`, `set -euo pipefail`, and `curl --config -` so
# `OPS_TELEMETRY_TOKEN` is NEVER visible in `ps aux` / `/proc/*/cmdline`!
# ============================================================================
set -euo pipefail
umask 077

: "${OPS_TELEMETRY_TOKEN:?OPS_TELEMETRY_TOKEN must be exported from /etc/7star/ops.env}"
CORE_HEALTH_URL="${CORE_HEALTH_URL:-http://127.0.0.1:8787/v1/health}"
CORE_HEARTBEAT_URL="${CORE_HEARTBEAT_URL:-http://127.0.0.1:8787/v1/ops/heartbeat}"
NODE_ID="${NODE_ID:-gce-7star-primary-01}"

PG_OK=false
if docker exec sevenstar-labs-prod-postgres-1 pg_isready -q 2>/dev/null; then
  PG_OK=true
fi

PGB_OK=false
if docker inspect -f '{{.State.Running}}' sevenstar-labs-prod-pgbouncer-1 2>/dev/null | grep -q true; then
  PGB_OK=true
fi

API_OK=false
if curl -fsS --max-time 5 "${CORE_HEALTH_URL}" >/dev/null 2>&1; then
  API_OK=true
fi

DISK_PCT="$(df -P / | awk 'NR==2 {gsub(/%/,"",$5); print $5}')"
MEM_PCT="$(free | awk '/Mem:/ {printf("%d", ($3/$2)*100)}')"

PAYLOAD="$(printf '{"nodeId":"%s","environment":"production","postgresOk":%s,"pgbouncerOk":%s,"coreApiOk":%s,"diskUsedPct":%d,"memUsedPct":%d}' \
  "${NODE_ID}" "${PG_OK}" "${PGB_OK}" "${API_OK}" "${DISK_PCT:-0}" "${MEM_PCT:-0}")"

curl -fsS --max-time 10 --config - >/dev/null <<EOF
url = "${CORE_HEARTBEAT_URL}"
request = "POST"
header = "Content-Type: application/json"
header = "X-7Star-Ops-Token: ${OPS_TELEMETRY_TOKEN}"
data = $(printf '%s' "${PAYLOAD}" | sed 's/"/\\"/g' | awk '{print "\"" $0 "\""}')
EOF
