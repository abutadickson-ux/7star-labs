# 7Star Labs — Enterprise Multi-Product Monorepo

Unified production engineering monorepo for **7Star Labs** (`7starlabs.com` / `hq.7starlabs.com` / `api.7starlabs.com`) and its multi-tenant SaaS product portfolio.

> **Active Workspace Tip:** Open [7star-labs.code-workspace](7star-labs.code-workspace) (or set `C:\Users\RACHEL\.gemini\antigravity\scratch\7star-labs` as your active workspace folder) so all TypeScript, Vitest, and Git guardrails run from one root.

---

## 1. Monorepo Architecture

### Applications (`apps/*`)
- **`apps/hq-site`** — `7starlabs.com` corporate flagship, 4-product catalog, Pay-First ROI calculator & pilot lead intake (zero client brand bleed).
- **`apps/hq-console`** — `hq.7starlabs.com` Founder Command Center (TOTP 2FA, MRR & multi-rail ledger, 1-click atomic client provisioning, M-Pesa/Visa-Stripe/PayPal B2B retainer billing, AES-256-GCM vault, DR & cluster health).
- **`apps/hospitality-pwa`** — `app.7starlabs.com` & `<venue>.7starlabs.com` Product #1 Staff & Guest PWA (4-rail Pay-First POS, Auto-86 inventory, strict FIFO KDS, 24h-guarded WhatsApp Human Takeover Inbox, VIP Broadcasts, Subdomain QR Studio, FIFO Offline Queue, RFC 8292 VAPID alerts).
- **`apps/edge-gateway`** — Cloudflare Worker Front-Door (`256 KiB` OOM stream guard, constant-time Meta `X-Hub-Signature-256`, per-IP flood guard, Mutual Edge-to-Core HMAC attestation, durable webhook failover buffer).
- **`apps/core-api`** — Hardened Node 22 / Hono API, multi-rail payment settlement engine, WhatsApp Gemini 4 Concierge service, AES-256-GCM off-host DR & scratch-restore verifier, and idempotent split-brain cutover engine.
- **`apps/kadi-loyalty`**, **`apps/marketing-os`**, **`apps/media-studio`** — Multi-product vertical slots wired into shared HQ subscriptions & tenant provisioning.

### Shared Core Packages (`packages/*`)
- **`@7star/contracts`** — Authoritative Zod schemas, branded IDs, reserved HQ hostname guards, and approved Gemini 3.5+/4 model registry.
- **`@7star/db`** — Unified PostgreSQL 16 migrations (`0001`–`0007`) with InitPlan-cached `FORCE ROW LEVEL SECURITY` and `sevenstar_tenant_app` (`NOSUPERUSER NOBYPASSRLS`) transaction-local enforcement.
- **`@7star/vault`** — WebCrypto `HKDF-SHA256` + `AES-256-GCM` per-tenant credential vault bound to `7star:vault:v1:<product>:<tenantId>:<secretKind>`.
- **`@7star/auth`** — PBKDF2-SHA256 (210k iter), HS256 JWT + rotating refresh tokens, 5-strike brute-force lockout, RFC 6238 TOTP 2FA with replay block & recovery codes, and zero-enumeration OTP password recovery.
- **`@7star/payments`** — Multi-rail Pay-First adapters for Safaricom M-Pesa Daraja STK, Stripe Visa/Mastercard (Checkout Sessions & PaymentIntents + HMAC webhooks), PayPal Orders v2 (server ceiling FX + capture verification), physical Visa Card PDQ, and RS256 Google Wallet VIP passes.
- **`@7star/whatsapp-ai`** — 3-layer EN/SW/Sheng Prompt-Injection & Fake-M-Pesa-SMS Shield, Meta Graph API v26.0 client (`bsuid` support), and official Google Gemini 4 Hydrogen (`v1/interactions`) + Gemini Decision 1 (`v1beta/decisions`) capability-pinned tool loop.
- **`@7star/ui`** — Branded zero-XSS `safeHtml` renderer, URL whitelist sanitizer, WCAG 2.1 AA/AAA tokens & build-time `a11y-debugging`/CSP auditor, closure-memory JWT client, FIFO `OfflineMutationQueue`, and WebCrypto ES256 VAPID push signer.

### Infrastructure & Governance (`infra/*` & `docs/*`)
- **`infra/docker`** — Non-root `read_only` Core API container, internal-only `scram-sha-256` PostgreSQL 16 & transaction-mode PgBouncer.
- **`infra/cloudflare`** — `wrangler.edge-gateway.jsonc` with Workers Logs + Traces enabled and zero secrets in config.
- **`infra/scripts`** — Zero-cmdline-leak heartbeat & DR backup daemons, 6-gate zero-downtime cutover script, and 15-second emergency rollback script.
- **[1-Page Founder Operating Manual](docs/company-sop/FOUNDER_1_PAGE_OPERATING_MANUAL.md)**
- **[Founder & Engineering Operating System (SOP)](docs/company-sop/COMPANY_OPERATING_SYSTEM.md)**
- **[Portfolio & 9-Folder Consolidation Registry](docs/company-sop/PORTFOLIO_AND_FOLDER_REGISTRY.md)**
- **[Workstation & GitHub Security Standard](docs/company-sop/WORKSTATION_AND_GITHUB_SECURITY.md)**
- **[ADR-0001: Company & Monorepo Architecture](docs/adr/0001-company-and-monorepo-architecture.md)**

---

## 2. Verification & Commands

```powershell
# Full Enterprise Verification Gate (Secret Scan + Typecheck + PostgreSQL 16 Suite + 5 Production Bundles)
npm.cmd run verify

# Non-Destructive 9-Folder Portfolio Consolidation Audit (Read-Only Dry-Run)
npm.cmd run portfolio:audit
```
