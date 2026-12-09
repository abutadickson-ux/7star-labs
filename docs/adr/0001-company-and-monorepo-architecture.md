# ADR-0001: 7Star Labs Multi-Product Company & Unified Monorepo Architecture

- **Status:** Accepted & Active (Day 1 Foundation)
- **Date:** 2026-12-09
- **Owner:** Founder & Principal Software Engineer, 7Star Labs

## 1. Context

Prior to this architecture lock, company assets and product prototypes evolved organically across **9 separate folders** (`7star-hospitality-os`, `7star-ai-website`, `kadi`, `solo-marketing-os`, `hookforge-studio`, `ai-film-studio`, `loyalty-cards`, `sonny-7star-website`, `sonny-sales-kit`), with:
1. Split-brain dual persistence (Cloudflare D1 SQLite + GCE PostgreSQL) glued together via HTTP outbox webhooks.
2. Core business SQL embedded inside visual n8n workflow JSON parameters.
3. A 4,100-line raw HTML single-file Staff/Super-Admin frontend.
4. Parent company operations (**7Star Labs HQ**) tangled directly inside Product #1 (**Hospitality OS**).

## 2. Locked Architectural Decisions

### Decision 1 — Multi-Product Parent Company Hierarchy
**7Star Labs (`7starlabs.com` / `hq.7starlabs.com`)** is the parent AI & software company. Individual industry systems are modular SaaS products sharing one platform core:
- **Company HQ (`hq`):** Client CRM, proposals/onboarding, multi-product subscriptions, automated M-Pesa/Card monthly retainer billing, quota governance, and fleet/DR observability.
- **Product #1 (`hospitality_os`):** Multi-tenant venue POS, FIFO KDS, VIP loyalty passes, reservations, and WhatsApp AI Concierge (`app.7starlabs.com` & `<venue>.7starlabs.com`).
- **Product #2 (`kadi_loyalty`):** Digital QR & Google/Apple Wallet loyalty cards for retail, cafes, salons, and hospitality.
- **Product #3 (`marketing_os`):** Autonomous AI marketing sprint engine & client approval portal.
- **Product #4 (`media_studio`):** Viral hook & AI video production suite (`hookforge` + `ai-film-studio`).

### Decision 2 — Strict Brand & Tenant Ownership Separation
- `7starlabs.com`, `www.7starlabs.com`, `hq.7starlabs.com`, `app.7starlabs.com`, and `api.7starlabs.com` are reserved **exclusively** for 7Star Labs platform & generic multi-tenant entrypoints.
- Zero client names, logos, menus, or phone numbers (including *The Tribe Lounge* / `tribe.7starlabs.com`) may ever appear in platform code, marketing copy, or defaults. Every client venue lives strictly inside database tenant rows on its own dedicated subdomain (`<client>.7starlabs.com`) or custom domain.

### Decision 3 — Single PostgreSQL Source of Truth + TypeScript AI Engine
- **PostgreSQL** is the **single authoritative transactional store** (`hq`, `platform`, and product schemas such as `hospitality`), protected by `FORCE ROW LEVEL SECURITY` (`app.current_tenant_id()`).
- **Cloudflare Workers (`apps/edge-gateway`)** act strictly as the global Edge Front-Door: TLS/WAF, subdomain resolution, rate limiting, Meta `X-Hub-Signature-256` verification, Prompt-Injection Shield, and durable webhook ingress buffering.
- **Core domain logic & the WhatsApp AI Concierge run in version-controlled TypeScript** (`@7star/whatsapp-ai` + `apps/core-api`), eliminating dual-DB sync drift and giant SQL blocks inside n8n. n8n remains strictly optional for external third-party workflow connectors.

### Decision 4 — Parallel Build + Zero-Downtime Cutover
- Live production (`7star-hospitality-os`) remains 100% untouched and operational during Days 1–6.
- On Day 7, an idempotent migration script imports live records, verifies ledger parity to the exact shilling, cuts over routes with zero downtime, and archives superseded prototype folders.
