#!/usr/bin/env bash
# ============================================================================
# 7Star Labs — Daily Off-Host Encrypted DR Backup & Scratch Restore Trigger
# Security: `umask 077`, `set -euo pipefail`, zero secrets in CLI args (`curl --config -`),
# and non-destructive isolated scratch verification before recording `restore_verified = true`.
# ============================================================================
set -euo pipefail
umask 077

: "${OPS_TELEMETRY_TOKEN:?OPS_TELEMETRY_TOKEN must be set in /etc/7star/ops.env}"
: "${DR_ENCRYPTION_PASSPHRASE:?DR_ENCRYPTION_PASSPHRASE must be set in /etc/7star/ops.env}"
: "${CF_ACCOUNT_ID:?CF_ACCOUNT_ID required for off-host Cloudflare DR KV upload}"
: "${CF_DR_KV_NAMESPACE_ID:?CF_DR_KV_NAMESPACE_ID required}"
: "${CF_API_TOKEN:?CF_API_TOKEN required}"

STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
WORK_DIR="$(mktemp -d /tmp/7star-dr-XXXXXX)"
trap 'rm -rf "${WORK_DIR}"' EXIT

RAW_DUMP="${WORK_DIR}/primary.dump"
ENC_DUMP="${WORK_DIR}/primary.dump.enc"

# 1. Atomic point-in-time custom-format pg_dump inside private temp dir (0700)
docker exec sevenstar-labs-prod-postgres-1 \
  pg_dump -Fc --no-owner --no-acl -U "${POSTGRES_USER:-sevenstar_owner}" "${POSTGRES_DB:-sevenstar_core}" \
  > "${RAW_DUMP}"

RAW_BYTES="$(wc -c < "${RAW_DUMP}" | tr -d ' ')"
RAW_SHA256="$(sha256sum "${RAW_DUMP}" | awk '{print $1}')"

# 2. Encrypt with PBKDF2-SHA256 (600,000 iterations) + AES-256 before leaving host
openssl enc -aes-256-cbc -salt -pbkdf2 -iter 600000 \
  -pass env:DR_ENCRYPTION_PASSPHRASE \
  -in "${RAW_DUMP}" -out "${ENC_DUMP}"
shred -u "${RAW_DUMP}" 2>/dev/null || rm -f "${RAW_DUMP}"

# 3. Upload ciphertext off-host to Cloudflare DR KV (`curl --config -` hides token from `ps aux`)
curl -fsS --max-time 60 --upload-file "${ENC_DUMP}" --config - >/dev/null <<EOF
url = "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/storage/kv/namespaces/${CF_DR_KV_NAMESPACE_ID}/values/dr_${STAMP}"
request = "PUT"
header = "Authorization: Bearer ${CF_API_TOKEN}"
header = "Content-Type: application/octet-stream"
EOF

# 4. Decrypt into ephemeral scratch verification container (NEVER primary DB!) to prove restore integrity
SCRATCH_DB="scratch_verify_${STAMP//[^0-9]/}"
docker exec sevenstar-labs-prod-postgres-1 psql -U "${POSTGRES_USER:-sevenstar_owner}" -d postgres \
  -c "CREATE DATABASE ${SCRATCH_DB};" >/dev/null

RESTORE_OK=false
if openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:DR_ENCRYPTION_PASSPHRASE -in "${ENC_DUMP}" \
  | docker exec -i sevenstar-labs-prod-postgres-1 pg_restore --no-owner --no-acl -U "${POSTGRES_USER:-sevenstar_owner}" -d "${SCRATCH_DB}" >/dev/null 2>&1; then
  RESTORE_OK=true
fi

docker exec sevenstar-labs-prod-postgres-1 psql -U "${POSTGRES_USER:-sevenstar_owner}" -d postgres \
  -c "DROP DATABASE IF EXISTS ${SCRATCH_DB};" >/dev/null

# 5. Report verified DR run to Core API HQ ledger
REPORT_JSON="$(printf '{"stamp":"%s","primaryDbBytes":%s,"primaryDbSha256":"%s","cipher":"aes-256-cbc-pbkdf2-600k","offhostProvider":"cloudflare_dr_kv","offhostOk":true,"restoreVerified":%s}' \
  "${STAMP}" "${RAW_BYTES}" "${RAW_SHA256}" "${RESTORE_OK}")"

curl -fsS --max-time 10 --config - >/dev/null <<EOF
url = "${CORE_DR_REPORT_URL:-http://127.0.0.1:8787/v1/ops/dr/record}"
request = "POST"
header = "Content-Type: application/json"
header = "X-7Star-Ops-Token: ${OPS_TELEMETRY_TOKEN}"
data = $(printf '%s' "${REPORT_JSON}" | sed 's/"/\\"/g' | awk '{print "\"" $0 "\""}')
EOF
