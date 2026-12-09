# 7Star Labs — Enterprise Multi-Product Monorepo

Unified engineering monorepo for **7Star Labs** (`7starlabs.com` / `hq.7starlabs.com`) and its multi-tenant SaaS product lines.

## Architecture Overview

- **`apps/hq-site`** — `7starlabs.com` public company flagship & self-serve pilot intake.
- **`apps/hq-console`** — `hq.7starlabs.com` Founder HQ Control Plane (CRM, subscriptions, retainer billing, cross-product tenant provisioning, vault, DR telemetry).
- **`apps/hospitality-pwa`** — `app.7starlabs.com` & `<venue>.7starlabs.com` Product #1 Staff & Guest PWA (POS, FIFO KDS, Reservations, WhatsApp Live Inbox, VIP Broadcasts, Subdomain QR Studio).
- **`apps/edge-gateway`** — Cloudflare Worker Front-Door (`api.7starlabs.com`: WAF, rate limiting, Meta HMAC & Prompt-Injection Shield, durable webhook ingress buffer).
- **`apps/core-api`** — Typed TypeScript API, background workers, and WhatsApp AI Concierge engine backed by PostgreSQL.
- **`packages/contracts`** — Strict Zod + TypeScript contracts shared across HQ, Edge, Core API, and Frontends.
- **`packages/db`** — Single authoritative PostgreSQL schema (`hq`, `platform`, `hospitality`) with `FORCE ROW LEVEL SECURITY` and PgBouncer-safe transaction wrappers.
- **`packages/vault`** — HKDF-SHA256 + AES-256-GCM per-tenant credential vault bound to `product:tenantId:secretKind` AAD.

## Governance & Docs

- [ADR-0001: Company & Monorepo Architecture](docs/adr/0001-company-and-monorepo-architecture.md)
- [Portfolio & 9-Folder Consolidation Registry](docs/company-sop/PORTFOLIO_AND_FOLDER_REGISTRY.md)
- [Founder & Engineering Operating System (SOP)](docs/company-sop/COMPANY_OPERATING_SYSTEM.md)

## Verification

```powershell
npm.cmd run verify
```
