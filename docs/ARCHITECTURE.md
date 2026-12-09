# 7Star Enterprise Hospitality OS — System Architecture (ADR-001)

## 1. Executive Summary
7Star Enterprise Hospitality OS (`api.7starlabs.com`) replaces single-node workflow execution (`sonnyai.duckdns.org` / n8n) in the synchronous critical path with a globally distributed, strictly typed, multi-tenant edge API built on **Cloudflare Workers (TypeScript + Hono + Zod)**, **Cloudflare D1 (`7star-os-prod`, ACID SQLite with 30-day Time-Travel PITR)**, **Cloudflare KV (`7STAR_RATE_LIMIT_KV`)**, and **Cloudflare L7 WAF Rate Limiting**.

Zero-downtime migration follows the **Strangler Fig Pattern**: existing Tribe Lounge live routes (`vip.7starlabs.com`, `app.7starlabs.com`) stay uninterrupted while synchronous financial, door-security, station KDS, and multi-tenant admin operations move onto `api.7starlabs.com`, keeping n8n purely as an async downstream automation worker via the **Transactional Outbox**.

---

## 2. Core Actors, Roles & Hard Invariants

### 2.1 RBAC Permission Matrix
Every authenticated request resolves an individual `staff_users` record scoped to a single `tenant_id` (except `super_admin`):

| Role | Allowed Scope | Strictly Prohibited |
| :--- | :--- | :--- |
| `super_admin` | Provision/list/suspend tenants across platform; full ops | Cannot bypass immutable payment ledger triggers |
| `venue_owner` | Full read/write within own `tenant_id` (menu, orders, refunds, door, wallet pushes, staff, audit log) | Zero access to other tenants; cannot provision new tenants |
| `manager` | Menu pricing/availability, cash/PDQ logging, refund flagging, station dispatch, door verify, wallet pushes, guest AI pause | Cannot manage owner accounts or cross-tenant data |
| `cashier` | Create orders, log verified Cash/PDQ/Manual Till payments, view orders & ledger | Cannot edit menu prices, broadcast wallet pushes, or manage staff |
| `kitchen` / `bar` / `dj` | Read & dispatch FIFO station tickets for own venue (filtered by station) | Cannot log payments, flag refunds, edit prices, or read door audit |
| `bouncer` | Verify Door QRs (`/v1/door/verify`), inspect active guestlist passes, log gate check-ins | Cannot read financial ledger, edit menu, or send wallet broadcasts |

### 2.2 Non-Negotiable Financial & Security Invariants
1. **Server-Side Pricing Authority:** Order totals are always calculated on the server from `menu_items.price_kes` (integer KES). Client-submitted totals or line prices are ignored.
2. **Pay-First Gate:** No order transitions to `paid` and no `station_tickets` are dispatched unless verified `paid_amount_kes >= expected_amount_kes`.
3. **Immutable Append-Only Financial Ledger:** `payment_ledger` enforces SQLite `BEFORE UPDATE` and `BEFORE DELETE` triggers that `RAISE(ABORT, ...)` on any tampering attempt. Adjustments/refund reviews are recorded exclusively as new append-only entries (`refund_flag` / `bar_credit_adjustment`) — zero auto-refunds.
4. **Idempotent Payment Settlement:** `UNIQUE(tenant_id, provider_receipt)` and `UNIQUE(tenant_id, idempotency_key)` guarantee that duplicate M-Pesa callbacks or offline PWA retries never double-credit or create duplicate kitchen/bar tickets.
5. **Strict Multi-Tenant Isolation:** Every domain table carries `tenant_id TEXT NOT NULL REFERENCES tenants(id)`. Every repository method requires a branded `TenantId` derived from the verified JWT (never from an unverified request body). Cross-tenant resource lookups return `404` / `403`.
6. **Zero Plaintext Credentials:** Staff passwords/PINs are hashed with **PBKDF2-SHA256** (`100,000` iterations + random 16-byte salt) and compared with `crypto.subtle.timingSafeEqual`. Failed logins increment `failed_attempts` with exponential account lockout (`5` failures → `15m` lock).
7. **Cryptographic Door Security:** Door QRs use per-tenant `door_qr_secret` HMAC-SHA256 signatures (120s rotating live card tokens with `±1` slot skew tolerance, signed permanent wallet barcodes, and atomic single-use guestlist passes via `UPDATE door_passes SET status='checked_in' WHERE id=? AND status='issued'`).
8. **Transactional Outbox:** All side effects destined for external systems (WhatsApp notifications, n8n async workflows, Google Wallet drips) are committed atomically to `outbox_events` in the same D1 batch as the domain write, with retry counts and `dead_letter` isolation.

---

## 3. Infrastructure Topology

```mermaid
flowchart LR
  Client["PWAs / Bouncer / KDS / Owner Portal\n(app.7starlabs.com/os/)"] --> WAF["Cloudflare L7 WAF\n& Rate-Limit Shield"]
  WAF --> API["7star-os-api Worker\n(api.7starlabs.com)\nTypeScript + Hono + Zod"]
  API --> KV["Cloudflare KV\n7STAR_RATE_LIMIT_KV\n(Rate Limits + Revocations)"]
  API --> D1["Cloudflare D1\n7star-os-prod\n(ACID SQL + 30d Time-Travel PITR)"]
  D1 --> Outbox["Transactional Outbox\n(outbox_events + DLQ)"]
  Outbox --> Async["Async Workers / n8n\n(WhatsApp, Z-Reports, Wallet Drips)"]
```

---

## 4. Failure Modes & Mitigations

| Failure Mode | Impact Without Mitigation | Enterprise Mitigation |
| :--- | :--- | :--- |
| Duplicate M-Pesa callback / flaky club Wi-Fi retry | Double tickets in Kitchen/Bar; inflated revenue | `UNIQUE(tenant_id, provider_receipt)` + `idempotency_key` returns deterministic `200 { idempotentReplay: true }` |
| Brute-force PIN/password guessing | Unauthorized counter or gate access | Dual-layer defense: Cloudflare L7 WAF (`20 req/10s`) + KV sliding-window limiter + D1 per-staff `5-strike` lockout |
| Screenshot sharing at club entrance | Unpaid entry & points farming | 120-second rotating HMAC-SHA256 tokens (`EXPIRED_SCREENSHOT`) + atomic single-use pass `UPDATE ... WHERE status='issued'` |
| Club Wi-Fi drops during peak service | Lost station ticks & missed cash orders | Offline-first IndexedDB action queue in `/os/` PWA with client-generated UUID `idempotencyKey` and automatic replay on reconnect |
| Downstream n8n / WhatsApp / Google outage | Frozen checkout or lost alerts | Synchronous path has **zero dependency** on n8n; events persist in `outbox_events` for async retry & DLQ inspection |
| Cross-tenant data leak on multi-venue scale | Venue A views Venue B revenue/guests | Branded `TenantId` enforced in every repository query + automated adversarial cross-tenant test suite |
