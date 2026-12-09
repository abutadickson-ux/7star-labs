-- ============================================================================
-- 0003_day2_auth_reset_and_hq_ledger.sql
-- Day 2: Password Reset OTP Lockout, Multi-Product Tenant Registry & HQ Ledger
-- Complies with supabase-postgres-best-practices (least privilege + FK indexes)
-- ============================================================================

-- 1. Self-Service Password Reset OTPs (SHA-256 hashed, 15m TTL, 5-strike attempt cap)
CREATE TABLE IF NOT EXISTS platform.password_reset_otps (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES platform.principals(id) ON DELETE CASCADE,
  otp_sha256 TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 10),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  requested_ip_hash TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_platform_reset_otps_principal_active
  ON platform.password_reset_otps (principal_id, created_at DESC)
  WHERE consumed_at IS NULL;

-- 2. Unified Cross-Product Tenant Directory (hospitality_os, kadi_loyalty, marketing_os, media_studio)
CREATE TABLE IF NOT EXISTS hq.product_tenants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES hq.clients(id) ON DELETE RESTRICT,
  product_slug TEXT NOT NULL REFERENCES hq.products(slug) ON DELETE RESTRICT,
  slug TEXT NOT NULL,
  business_name TEXT NOT NULL,
  location TEXT NOT NULL,
  custom_hostname TEXT NOT NULL UNIQUE,
  plan_tier TEXT NOT NULL DEFAULT 'growth' CHECK (plan_tier IN ('starter', 'growth', 'enterprise')),
  max_ai_turns_per_min INTEGER NOT NULL DEFAULT 60 CHECK (max_ai_turns_per_min BETWEEN 5 AND 5000),
  max_ai_turns_per_day INTEGER NOT NULL DEFAULT 10000 CHECK (max_ai_turns_per_day BETWEEN 100 AND 500000),
  daily_broadcast_limit INTEGER NOT NULL DEFAULT 5 CHECK (daily_broadcast_limit BETWEEN 0 AND 100),
  is_throttled BOOLEAN NOT NULL DEFAULT FALSE,
  throttle_reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_slug, slug)
);
CREATE INDEX IF NOT EXISTS idx_hq_product_tenants_client ON hq.product_tenants (client_id);
CREATE INDEX IF NOT EXISTS idx_hq_product_tenants_product_status ON hq.product_tenants (product_slug, status);

-- 3. HQ Company Financial Ledger (Setup Fees & Monthly SaaS Retainers — Immutable Credits)
CREATE TABLE IF NOT EXISTS hq.payment_ledger (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES hq.clients(id) ON DELETE RESTRICT,
  invoice_id TEXT NOT NULL REFERENCES hq.invoices(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('mpesa_stk', 'mpesa_c2b', 'card', 'bank_transfer')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  provider_receipt TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (payment_method, provider_receipt)
);
CREATE INDEX IF NOT EXISTS idx_hq_payment_ledger_client ON hq.payment_ledger (client_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_hq_payment_ledger_invoice ON hq.payment_ledger (invoice_id);

-- 4. Prevent duplicate provider receipts across HQ invoices & index FKs on Day 1 HQ tables
CREATE UNIQUE INDEX IF NOT EXISTS uq_hq_invoices_provider_receipt
  ON hq.invoices (provider_receipt)
  WHERE provider_receipt IS NOT NULL AND btrim(provider_receipt) <> '';

CREATE INDEX IF NOT EXISTS idx_hq_invoices_client_status ON hq.invoices (client_id, status);
CREATE INDEX IF NOT EXISTS idx_hq_invoices_subscription ON hq.invoices (subscription_id);
CREATE INDEX IF NOT EXISTS idx_hq_subscriptions_client ON hq.subscriptions (client_id);
CREATE INDEX IF NOT EXISTS idx_hq_leads_stage_created ON hq.leads (stage, created_at DESC);
