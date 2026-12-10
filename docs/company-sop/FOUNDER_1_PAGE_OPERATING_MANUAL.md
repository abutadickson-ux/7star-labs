# 7Star Labs — 1-Page Founder Operating Manual

**Parent Entity:** **7Star Labs** (`7starlabs.com` | Founder Console: `hq.7starlabs.com` | Edge API: `api.7starlabs.com`)  
**Authoritative Repository:** `7star-labs` (Private GitHub `origin/main` — **Zero secrets, zero `.env`, zero customer data on laptop**)

---

## 1. Daily 3-Minute Founder Command Routine (`hq.7starlabs.com`)

1. **Authenticate with TOTP 2FA:** Sign in to `hq.7starlabs.com` using your Founder email, master password, and 6-digit RFC 6238 Authenticator code.
2. **Check 4 Executive Numbers (`/v1/hq/overview` & `/v1/hq/ops/health`):**
   - **Active Subscriptions & MRR:** Confirm zero overdue retainers (`pendingInvoicesCount === 0`).
   - **Multi-Rail Ledger Collected:** Verify settled M-Pesa Daraja, Visa/Mastercard (Stripe), and PayPal retainers.
   - **Cluster Telemetry Heartbeat:** Confirm `status === 'healthy'`, disk `< 80%`, and `edgeBufferedWebhooks === 0`.
   - **Off-Host Encrypted DR Badge:** Confirm last night's `aes-256-gcm-hkdf-sha256` snapshot shows `offhost_ok = true` and `restore_verified = true`.

---

## 2. How to Onboard Any New Client in 10 Minutes (Repeatable to 100+ Clients)

Every client business — including your own venues — is onboarded strictly as an isolated tenant on `<client>.7starlabs.com` (never hardcoded in platform code):

1. **Minute 0–2 — Provision Atomically (`POST /v1/hq/clients/provision`):**
   In `hq.7starlabs.com`, select Product (`hospitality_os`, `kadi_loyalty`, `marketing_os`, or `media_studio`), Plan Tier (`starter`, `growth`, `enterprise`), client slug, and owner phone/password. Click **Provision Isolated Tenant Atomically**.
2. **Minute 2–4 — Collect Setup Pilot Retainer (`/v1/hq/invoices/:id/checkout`):**
   Send the auto-generated Setup Pilot invoice checkout via **M-Pesa STK Push**, **Stripe Visa/Mastercard link**, or **PayPal Orders v2**. Subscription flips automatically to `active` upon verified Pay-First callback.
3. **Minute 4–7 — Seal Credentials in AES-256-GCM Vault (`PUT /v1/hq/tenants/:id/vault`):**
   Paste the client's dedicated Meta WhatsApp token (`meta_whatsapp_token`) and payment gateway keys (`daraja_*`, `stripe_secret_key`, or `paypal_*`). Keys are HKDF-derived and AAD-bound to `product:tenantId:secretKind` with zero plaintext read-back.
4. **Minute 7–9 — Seed Menu/Zones & Run Go-Live Readiness Probe (`GET /v1/hq/tenants/:id/readiness`):**
   Confirm `readyForTraffic: true` and `scorePct: 100` across all 7 automated readiness gates.
5. **Minute 9–10 — Deliver Client Handover Pack:**
   Export printable table/booth QR links (`https://<client>.7starlabs.com/order?table=VIP-1`) + Staff PWA URL (`https://<client>.7starlabs.com`) and require the venue owner to enroll TOTP 2FA on first login.

---

## 3. Permanent Engineering Law (Never Jump Steps Again)

Never edit live server files, raw 4,000-line HTML monoliths, or raw SQL inside n8n nodes. Every change follows one exact 6-step pipeline:

1. **Contract (`packages/contracts`)** $\rightarrow$ Zod schema & branded TypeScript types first.
2. **Migration (`packages/db/migrations`)** $\rightarrow$ Numbered forward SQL with `FORCE ROW LEVEL SECURITY` + `GRANT` to `sevenstar_tenant_app` (`NOBYPASSRLS`).
3. **Service (`packages/*` & `apps/core-api`)** $\rightarrow$ Pure TypeScript enforcing Pay-First (`paid >= expected`), short DB transactions (zero HTTP calls inside DB locks), and server-pinned AI tool closures.
4. **PostgreSQL 16 Test (`tests/`)** $\rightarrow$ Prove happy path, underpayment rejection, duplicate-webhook idempotency, and cross-tenant RLS isolation in Vitest.
5. **Zero-XSS UI (`packages/ui` & `apps/*`)** $\rightarrow$ Render exclusively through `safeHtml` + `sanitizeSafeUrl`, passing WCAG AA & CSP build-time audits.
6. **Verify & Push (`npm run verify && git push origin main`)** $\rightarrow$ All checks (`security:scan`, `typecheck`, `test`, `build:edge`, `build:core`, `build:web`) must exit `0` before deployment.

---

## 4. Cutover & 15-Second Emergency Rollback Commands

- **Pre-Cutover Dry-Run Parity Check (Zero Side Effects):**
  ```bash
  CUTOVER_BUNDLE_JSON=/secure/export.json ./infra/scripts/7star-zero-downtime-cutover.sh --dry-run
  ```
- **Authorized Zero-Downtime Live Cutover:**
  ```bash
  CUTOVER_BUNDLE_JSON=/secure/export.json ./infra/scripts/7star-zero-downtime-cutover.sh --execute-live
  ```
- **15-Second Emergency Edge Rollback:**
  ```bash
  ./infra/scripts/7star-instant-rollback.sh --confirm-rollback
  ```
