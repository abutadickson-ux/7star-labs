-- ============================================================================
-- 0001_hq_and_platform_core.sql
-- 7Star Labs — Parent Company HQ Schema & Shared Multi-Product Platform Core
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS hq;
CREATE SCHEMA IF NOT EXISTS platform;
CREATE SCHEMA IF NOT EXISTS hospitality;

-- Least-privilege baseline (security-privileges): revoke default PUBLIC access
REVOKE ALL ON SCHEMA hq FROM PUBLIC;
REVOKE ALL ON SCHEMA platform FROM PUBLIC;
REVOKE ALL ON SCHEMA hospitality FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 1. RLS Session Helpers (PgBouncer Transaction-Pooling Safe via set_config(..., true))
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform.current_tenant_id()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(NULLIF(btrim(current_setting('app.tenant_id', true)), ''), '');
$$;

CREATE OR REPLACE FUNCTION platform.is_hq_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(current_setting('app.is_hq_admin', true), 'false') = 'true';
$$;

-- ----------------------------------------------------------------------------
-- 2. 7Star Labs Parent Company HQ Tables (Products, Clients, Leads, Billing, DR)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hq.products (
  slug TEXT PRIMARY KEY CHECK (slug IN ('hospitality_os', 'kadi_loyalty', 'marketing_os', 'media_studio')),
  display_name TEXT NOT NULL,
  category TEXT NOT NULL,
  default_setup_fee_kes INTEGER NOT NULL CHECK (default_setup_fee_kes >= 0),
  starter_monthly_kes INTEGER NOT NULL CHECK (starter_monthly_kes >= 0),
  growth_monthly_kes INTEGER NOT NULL CHECK (growth_monthly_kes >= 0),
  enterprise_monthly_kes INTEGER NOT NULL CHECK (enterprise_monthly_kes >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO hq.products (
  slug, display_name, category, default_setup_fee_kes,
  starter_monthly_kes, growth_monthly_kes, enterprise_monthly_kes
) VALUES
  ('hospitality_os', '7Star Hospitality & WhatsApp Concierge OS', 'vertical_saas', 35000, 15000, 30000, 65000),
  ('kadi_loyalty', 'Kadi Digital Wallet & Loyalty OS', 'loyalty_fintech', 15000, 7500, 15000, 35000),
  ('marketing_os', '7Star Autonomous AI Marketing OS', 'ai_growth', 25000, 20000, 45000, 95000),
  ('media_studio', '7Star Hookforge & AI Film Studio', 'creative_ai', 20000, 12000, 25000, 60000)
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS hq.clients (
  id TEXT PRIMARY KEY,
  legal_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  primary_contact_name TEXT NOT NULL,
  primary_contact_phone TEXT NOT NULL,
  primary_contact_email TEXT,
  country_code TEXT NOT NULL DEFAULT 'KE',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('onboarding', 'active', 'past_due', 'suspended', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hq.leads (
  id TEXT PRIMARY KEY,
  company_name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  contact_email TEXT,
  interested_product TEXT NOT NULL REFERENCES hq.products(slug),
  target_tier TEXT NOT NULL DEFAULT 'growth' CHECK (target_tier IN ('starter', 'growth', 'enterprise')),
  estimated_monthly_kes INTEGER NOT NULL DEFAULT 0 CHECK (estimated_monthly_kes >= 0),
  stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new', 'qualified', 'pilot_checkout', 'converted', 'lost')),
  converted_client_id TEXT REFERENCES hq.clients(id),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hq.subscriptions (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES hq.clients(id) ON DELETE RESTRICT,
  product_slug TEXT NOT NULL REFERENCES hq.products(slug) ON DELETE RESTRICT,
  tenant_id TEXT NOT NULL,
  plan_tier TEXT NOT NULL CHECK (plan_tier IN ('starter', 'growth', 'enterprise')),
  monthly_retainer_kes INTEGER NOT NULL CHECK (monthly_retainer_kes >= 0),
  billing_status TEXT NOT NULL DEFAULT 'active' CHECK (billing_status IN ('trialing', 'active', 'past_due', 'paused', 'cancelled')),
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_slug, tenant_id)
);

CREATE TABLE IF NOT EXISTS hq.invoices (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES hq.clients(id) ON DELETE RESTRICT,
  subscription_id TEXT REFERENCES hq.subscriptions(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL UNIQUE,
  invoice_kind TEXT NOT NULL CHECK (invoice_kind IN ('setup_pilot', 'monthly_retainer', 'addon')),
  total_amount_kes INTEGER NOT NULL CHECK (total_amount_kes > 0),
  paid_amount_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_kes >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'void')),
  provider_receipt TEXT,
  due_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Hard Pay-First Financial Gate: an invoice can never be marked 'paid' unless paid >= total
  CONSTRAINT chk_hq_invoice_pay_first CHECK (status <> 'paid' OR paid_amount_kes >= total_amount_kes)
);

CREATE TABLE IF NOT EXISTS hq.dr_backup_runs (
  run_id BIGSERIAL PRIMARY KEY,
  stamp TEXT NOT NULL UNIQUE,
  primary_db_bytes BIGINT NOT NULL DEFAULT 0 CHECK (primary_db_bytes >= 0),
  primary_db_sha256 TEXT NOT NULL DEFAULT '',
  cipher TEXT NOT NULL DEFAULT 'aes-256-cbc-pbkdf2-600k',
  offhost_provider TEXT NOT NULL DEFAULT 'cloudflare_dr_kv',
  offhost_ok BOOLEAN NOT NULL DEFAULT FALSE,
  restore_verified BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. Shared Platform Core (Principals, Sessions, 2FA, AES-GCM Vault, Audit)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.principals (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  phone_e164 TEXT,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_founder_admin BOOLEAN NOT NULL DEFAULT FALSE,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform.sessions (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES platform.principals(id) ON DELETE CASCADE,
  tenant_id TEXT,
  product_slug TEXT REFERENCES hq.products(slug),
  refresh_token_sha256 TEXT NOT NULL UNIQUE,
  device_label TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_platform_sessions_principal ON platform.sessions (principal_id, revoked_at);

CREATE TABLE IF NOT EXISTS platform.mfa_totp (
  principal_id TEXT PRIMARY KEY REFERENCES platform.principals(id) ON DELETE CASCADE,
  secret_sealed TEXT NOT NULL,
  recovery_codes_hashes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_used_step BIGINT NOT NULL DEFAULT 0,
  enabled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform.credential_vault (
  id TEXT PRIMARY KEY,
  product_slug TEXT NOT NULL REFERENCES hq.products(slug) ON DELETE RESTRICT,
  tenant_id TEXT NOT NULL,
  secret_kind TEXT NOT NULL CHECK (secret_kind IN (
    'meta_whatsapp_token', 'meta_app_secret',
    'daraja_consumer_key', 'daraja_consumer_secret', 'daraja_passkey',
    'stripe_webhook_secret'
  )),
  sealed_envelope TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  rotated_by_principal_id TEXT REFERENCES platform.principals(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_slug, tenant_id, secret_kind)
);

CREATE TABLE IF NOT EXISTS platform.audit_logs (
  id BIGSERIAL PRIMARY KEY,
  product_slug TEXT,
  tenant_id TEXT,
  actor_principal_id TEXT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_platform_audit_tenant_created ON platform.audit_logs (tenant_id, created_at DESC);
