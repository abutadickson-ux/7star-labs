# 7Star Labs — Founder & Engineering Operating System (SOP)

## 1. Company Hierarchy

- **Parent Entity:** **7Star Labs** (`7starlabs.com` | Console: `hq.7starlabs.com` | API: `api.7starlabs.com`)
- **Founder Role:** `founder_super_admin` (owns HQ CRM, pricing plans, retainer billing, cross-product provisioning, credential vault, and DR operations).
- **Client Isolation Rule:** Every paying business (including founder-owned venues such as *The Tribe Lounge*) is onboarded strictly as an isolated `hq.clients` + product `tenant` record on its own subdomain (`<slug>.7starlabs.com` or custom domain). Client branding never touches `7starlabs.com` or `hq.7starlabs.com`.

## 2. Mandatory 6-Step Engineering Build Order (No Jumping Steps)

Every feature, bug fix, or new product vertical follows this exact sequence:

1. **Contract First (`packages/contracts`):** Define or update Zod request/response/event schemas and TypeScript types.
2. **Schema & RLS Migration (`packages/db/migrations`):** Add numbered forward-only SQL migration with `NOT NULL`, foreign keys, idempotency keys, and `FORCE ROW LEVEL SECURITY` on every tenant table.
3. **Domain Service & Security Gates (`packages/*` & `apps/core-api`):** Implement pure TypeScript business logic enforcing Pay-First verification (`paid_kes >= expected_kes`), RBAC, and AES-256-GCM vault sealing.
4. **Automated Tests (`tests/`):** Prove happy path, duplicate-webhook idempotency, underpayment rejection, and cross-tenant isolation in Vitest before touching UI.
5. **Modular TypeScript UI (`apps/hq-console` or `apps/hospitality-pwa`):** Wire typed components handling `loading`, `empty`, `error`, `offline`, and `success` states.
6. **CI Verification & Promotion (`npm run verify`):** `tsc --noEmit` + `vitest run` + bundle builds must pass 100% before deploying to staging or production.

## 3. Standardized 10-Minute Client Onboarding SOP

1. **Create Client & Subscription in `hq.7starlabs.com`:** Select product (`hospitality_os`, `kadi_loyalty`, `marketing_os`), plan tier (`starter`, `growth`, `enterprise`), and monthly retainer schedule.
2. **1-Click Atomic Tenant Provisioning:** Assign `<client>.7starlabs.com`, owner account, and venue metadata in a single Postgres transaction.
3. **Seal Credentials in Vault:** Paste client's Meta WhatsApp Phone Number ID / System User Token and Safaricom Daraja Shortcode / Keys into the AES-256-GCM Vault drawer.
4. **Verify Live Readiness Probe:** Click **Run Live Readiness Probe** (verifies DNS, Meta webhook, Daraja OAuth, and Pay-First test order).
5. **Deliver Client Handover Pack:** Export printable A4 Subdomain QR Pack + Staff Console login link (`https://<client>.7starlabs.com/os`) + mandatory TOTP 2FA enrollment prompt.

## 4. Mandatory Google & Platform Skills Matrix (Enforced Per Phase)

Before writing code in any phase, the matching installed Google and platform skills/MCP sources **must** be loaded and followed:

| Build Area / Day | Required Installed Skills & Official MCP Grounding | Enforced Technical Standard |
|---|---|---|
| **Architecture & Pre-Ship Gate (Days 1–7)** | `system-architecture-design`, `production-readiness-audit`, `fullstack-debugging-root-cause` | Contracts first, Pay-First server gates, zero unverified deploys. |
| **Gemini AI Engine across all 4 Products (Day 4)** | **Google `gemini-api-dev`**, `gemini-live-api-dev`, `gemini-omni-flash-api` + **`gemini-api_gemini-api-docs` MCP (`gemini_search_docs`, `gemini_get_doc`)** | Use `@google/genai >= 3.5.0` **Interactions API (`interactions.create`)** & **Decisions API (`gemini-decision-1`)**; strictly forbid deprecated `@google/generative-ai` and `gemini-1.5/2.0/2.5-*` models. |
| **Google Cloud, GCE, GCS & Data Safety (Days 6–7)** | **Google `retrieving-developer-knowledge`**, **Google `accidental-data-loss-prevention`**, **Google `google-cloud-storage-bucket-architect`**, **Google `gcs-security-assessment`** | Ground `gcloud`/IAM/GCS syntax in official Google Developer Knowledge; halt & require explicit user approval before any destructive SQL/bucket/infra deletion. |
| **PostgreSQL & RLS (Days 1–3)** | `supabase-postgres-best-practices` (`security-rls-basics`, `security-rls-performance`, `security-privileges`) | `REVOKE ALL ... FROM PUBLIC`, `FORCE ROW LEVEL SECURITY`, wrap RLS functions in `(SELECT ...)` for InitPlan caching, index all `tenant_id`/FK columns. |
| **Cloudflare Edge Gateway (Day 4)** | `workers-best-practices` | Current `compatibility_date`, `observability.enabled` + `observability.traces.enabled`, generated `wrangler types`, WebCrypto timing-safe comparisons, `ctx.waitUntil()`. |
| **Frontend PWAs & Web Quality (Day 5)** | **Google Chrome DevTools `a11y-debugging`**, `debug-optimize-lcp`, `memory-leak-debugging`, `web-perf` | WCAG AA contrast, semantic ARIA/keyboard navigation, Core Web Vitals LCP verification, zero stale financial/auth cache. |
| **Google Workspace Ops (Optional HQ Connectors)** | **Google `gdocs`, `gsheets`, `gmail`, `gcalendar`, `gdrive`** | Official Workspace plugins for client proposals, onboarding calendars, and financial exports. |

## 5. Weekly 7-Day Build Schedule Tracker

- [x] **Day 1:** Monorepo foundation, 9-folder portfolio registry, `@7star/contracts`, `@7star/vault`, and `@7star/db` unified PostgreSQL + RLS schema.
- [x] **Day 2:** `@7star/auth` (JWT, TOTP 2FA, RBAC, password recovery) & Company HQ Control Plane API (`hq.clients`, `hq.leads`, `hq.subscriptions`, Pay-First retainer invoicing, atomic multi-product provisioning).
- [x] **Day 3:** `@7star/payments` (Multi-rail Pay-First M-Pesa Daraja STK, Stripe Visa/Mastercard Checkout Sessions & PaymentIntents, PayPal Orders v2, physical Visa Card PDQ + immutable ledger across HQ retainers & venue orders) + Hospitality POS, Auto-86 inventory, strict FIFO KDS, VIP Reservations & RS256 Google Wallet Passes.
- [x] **Day 4:** `apps/edge-gateway` + `@7star/whatsapp-ai` (Zero-Trust Meta v26 HMAC, 256 KiB OOM shield, Edge-to-Core HMAC attestation, durable failover buffer, 3-layer EN/SW/Sheng Prompt-Injection & Fake-M-Pesa-SMS Shield, Gemini 4 Hydrogen `v1/interactions` + Gemini Decision 1 `v1beta/decisions` capability-pinned Concierge, 24h-guarded Human Takeover Inbox & opt-in VIP Broadcasts).
- [x] **Day 5:** Modular TypeScript Frontends (`@7star/ui` zero-XSS branded `safeHtml` + WCAG AA auditor + closure-memory JWT client + FIFO `OfflineMutationQueue` + WebCrypto ES256 RFC 8292 VAPID push, `apps/hq-site`, `apps/hq-console`, `apps/hospitality-pwa` Staff & Guest QR multi-rail checkouts, and `scripts/build-frontends.mjs` CSP/a11y bundle compiler).
- [x] **Day 6:** Infrastructure-as-Code (`infra/docker` non-root `read_only` containers + internal-only `scram-sha-256` Postgres/PgBouncer + `infra/cloudflare` Wrangler Logs/Traces), `OpsAndDrService` automated AES-256-GCM off-host DR snapshots + two-gate `accidental-data-loss-prevention` scratch PostgreSQL 16 restore drill, SSRF-whitelisted VAPID push, cluster telemetry heartbeats, and 100-tenant concurrency & OWASP production readiness audit.
- [x] **Day 7:** Idempotent split-brain-to-unified PostgreSQL 16 cutover & shilling-exact reconciliation engine (`CutoverMigrationService` + transactional `dryRun` rollback), 7-gate Go-Live Readiness Probe, 6-gate zero-downtime cutover & 15-second rollback scripts, non-destructive `accidental-data-loss-prevention` portfolio archiver, and permanent 1-Page Founder Operating Manual.
