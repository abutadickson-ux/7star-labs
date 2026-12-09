# 7Star Enterprise Hospitality OS — Operations & Incident Runbook

## 1. Live Production Endpoints
- **Enterprise API:** `https://api.7starlabs.com` (`GET /v1/health`, `GET /v1/ready`)
- **Enterprise Command Console PWA (Offline-First):** `https://app.7starlabs.com/os/`
- **Bouncer Camera Scanner PWA:** `https://app.7starlabs.com/door/?venue=the_tribe_lounge`
- **Edge VIP & Dynamic QR Proxy:** `https://vip.7starlabs.com/health`

## 2. Database Backup & Point-in-Time Recovery (PITR)
`7star-os-prod` runs on Cloudflare D1 with continuous **30-day Time-Travel** backups enabled automatically.
- **Check bookmark:** `npx wrangler d1 time-travel info 7star-os-prod`
- **Restore to timestamp (emergency only):** `npx wrangler d1 time-travel restore 7star-os-prod --timestamp="<ISO-8601>"`

## 3. Secret Rotation (Zero Downtime)
All secrets live exclusively in Cloudflare encrypted Worker secrets (never in Git or `wrangler.jsonc`):
- `JWT_SIGNING_SECRET`: Rotate via `npx wrangler secret put JWT_SIGNING_SECRET` (invalidates existing access tokens; clients seamlessly re-authenticate).
- `INTERNAL_WEBHOOK_SECRET`: Used to sign outbound `outbox_events` webhooks (`X-7Star-Signature`) and authenticate internal payment webhook callers.
- Per-tenant `door_qr_secret`: Stored in `tenants.door_qr_secret` (64-char CSPRNG hex) and rotatable per venue via `POST /v1/tenants/rotate-door-secret` without affecting other venues.

## 4. Onboarding a New Venue (Zero Code Changes)
Authenticate as `super_admin` and call:
```http
POST https://api.7starlabs.com/v1/admin/tenants
Authorization: Bearer <super_admin_jwt>
Content-Type: application/json
```
One atomic transaction provisions the tenant row, unique CSPRNG `door_qr_secret`, starter seating zones, starter menu items, owner + bouncer + kitchen + bar + DJ accounts, and audit entry in under 50ms.

## 5. Incident Triage
1. **High 5xx or Latency:** Inspect Cloudflare Workers Logs & Traces (`observability.enabled=true`, filter by `requestId` returned in `X-Request-Id` response header).
2. **Stuck Notifications:** Query `GET /v1/ops/outbox` as `venue_owner`/`super_admin` to inspect `pending` or `dead_letter` events and replay safely.
3. **Suspected Staff Compromise:** Call `POST /v1/auth/revoke-all` (or deactivate staff member via `PATCH /v1/staff/:id`) to immediately revoke all active refresh sessions and write KV revocation markers.
4. **Account Locked After Brute-Force:** `venue_owner` or `super_admin` can unlock a locked staff member via `PATCH /v1/staff/:id` (`unlock: true`).
