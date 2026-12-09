-- ============================================================================
-- 0004_day3_multirail_payments_and_venue_ops.sql
-- Day 3: Multi-Rail Payments (Daraja, Stripe/Visa, PayPal, Visa PDQ, Cash)
--        Across HQ & Hospitality OS + Webhook Deduplication & Currency Safety
-- ============================================================================

-- 1. Expand platform.credential_vault allowed secret kinds for Stripe, PayPal & Google Wallet
ALTER TABLE platform.credential_vault
  DROP CONSTRAINT IF EXISTS credential_vault_secret_kind_check;

ALTER TABLE platform.credential_vault
  ADD CONSTRAINT credential_vault_secret_kind_check CHECK (secret_kind IN (
    'meta_whatsapp_token',
    'meta_app_secret',
    'daraja_consumer_key',
    'daraja_consumer_secret',
    'daraja_passkey',
    'stripe_secret_key',
    'stripe_webhook_secret',
    'paypal_client_id',
    'paypal_client_secret',
    'paypal_webhook_id',
    'google_wallet_service_account_json'
  ));

-- 2. Expand HQ Payment Ledger & Invoices for Global Rails (Stripe Visa/Mastercard, PayPal, Daraja, Bank)
ALTER TABLE hq.payment_ledger
  DROP CONSTRAINT IF EXISTS payment_ledger_payment_method_check;

ALTER TABLE hq.payment_ledger
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'manual_pos'
    CHECK (provider IN ('daraja', 'stripe', 'paypal', 'manual_pos', 'bank')),
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'KES'
    CHECK (currency IN ('KES', 'USD', 'EUR', 'GBP')),
  ADD COLUMN IF NOT EXISTS paid_minor_units BIGINT NOT NULL DEFAULT 0
    CHECK (paid_minor_units >= 0),
  ADD COLUMN IF NOT EXISTS card_brand TEXT,
  ADD COLUMN IF NOT EXISTS card_last4 TEXT;

ALTER TABLE hq.payment_ledger
  ADD CONSTRAINT payment_ledger_payment_method_check CHECK (payment_method IN (
    'mpesa_stk',
    'mpesa_c2b',
    'stripe_card',
    'paypal_order',
    'visa_card_pdq',
    'card',
    'bank_transfer'
  ));

CREATE TABLE IF NOT EXISTS hq.payment_attempts (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES hq.clients(id) ON DELETE RESTRICT,
  invoice_id TEXT NOT NULL REFERENCES hq.invoices(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider IN ('daraja', 'stripe', 'paypal')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('mpesa_stk', 'stripe_card', 'paypal_order')),
  currency TEXT NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES', 'USD', 'EUR', 'GBP')),
  expected_amount_kes INTEGER NOT NULL CHECK (expected_amount_kes > 0),
  expected_minor_units BIGINT NOT NULL CHECK (expected_minor_units > 0),
  paid_minor_units BIGINT,
  phone_e164 TEXT,
  provider_checkout_id TEXT NOT NULL UNIQUE,
  checkout_url TEXT,
  client_secret TEXT,
  provider_receipt TEXT,
  provider_event_id TEXT,
  card_brand TEXT,
  card_last4 TEXT,
  status TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'settled', 'failed', 'underpaid_rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_hq_payment_attempts_invoice
  ON hq.payment_attempts (invoice_id, created_at DESC);

-- 3. Expand Hospitality Payment Attempts & Payment Ledger for Multi-Rail & Multi-Currency
ALTER TABLE hospitality.payment_attempts
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'daraja'
    CHECK (provider IN ('daraja', 'stripe', 'paypal', 'manual_pos')),
  ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'mpesa_stk'
    CHECK (payment_method IN ('mpesa_stk', 'mpesa_c2b', 'stripe_card', 'paypal_order', 'visa_card_pdq', 'cash')),
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'KES'
    CHECK (currency IN ('KES', 'USD', 'EUR', 'GBP')),
  ADD COLUMN IF NOT EXISTS expected_minor_units BIGINT NOT NULL DEFAULT 0
    CHECK (expected_minor_units >= 0),
  ADD COLUMN IF NOT EXISTS paid_minor_units BIGINT,
  ADD COLUMN IF NOT EXISTS checkout_url TEXT,
  ADD COLUMN IF NOT EXISTS client_secret TEXT,
  ADD COLUMN IF NOT EXISTS provider_event_id TEXT,
  ADD COLUMN IF NOT EXISTS card_brand TEXT,
  ADD COLUMN IF NOT EXISTS card_last4 TEXT;

-- Make phone_e164 nullable on payment_attempts for card/PayPal web checkouts without phone
ALTER TABLE hospitality.payment_attempts
  ALTER COLUMN phone_e164 DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_hospitality_payment_attempts_event
  ON hospitality.payment_attempts (provider, provider_event_id)
  WHERE provider_event_id IS NOT NULL AND btrim(provider_event_id) <> '';

ALTER TABLE hospitality.payment_ledger
  DROP CONSTRAINT IF EXISTS payment_ledger_payment_method_check;

ALTER TABLE hospitality.payment_ledger
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'manual_pos'
    CHECK (provider IN ('daraja', 'stripe', 'paypal', 'manual_pos')),
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'KES'
    CHECK (currency IN ('KES', 'USD', 'EUR', 'GBP')),
  ADD COLUMN IF NOT EXISTS paid_minor_units BIGINT NOT NULL DEFAULT 0
    CHECK (paid_minor_units >= 0),
  ADD COLUMN IF NOT EXISTS card_brand TEXT,
  ADD COLUMN IF NOT EXISTS card_last4 TEXT;

ALTER TABLE hospitality.payment_ledger
  ADD CONSTRAINT payment_ledger_payment_method_check CHECK (payment_method IN (
    'mpesa_stk',
    'mpesa_c2b',
    'stripe_card',
    'paypal_order',
    'visa_card_pdq',
    'card_pdq',
    'cash'
  ));

-- 4. Provider Webhook Deduplication Table (Blocks duplicate Stripe / PayPal / Daraja event deliveries)
CREATE TABLE IF NOT EXISTS platform.processed_webhook_events (
  provider TEXT NOT NULL CHECK (provider IN ('daraja', 'stripe', 'paypal')),
  event_id TEXT NOT NULL,
  tenant_id TEXT,
  object_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider, event_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_webhook_events_tenant
  ON platform.processed_webhook_events (tenant_id, processed_at DESC);

-- 5. Least-Privilege Non-Superuser Tenant Runtime Role
--    In PostgreSQL, SUPERUSER / BYPASSRLS roles bypass RLS even with FORCE ROW LEVEL SECURITY.
--    Dropping into `sevenstar_tenant_app` inside every tenant transaction guarantees engine-level
--    RLS enforcement AND blocks direct tenant access to the `hq` corporate schema.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sevenstar_tenant_app') THEN
    CREATE ROLE sevenstar_tenant_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

REVOKE ALL ON SCHEMA hq FROM sevenstar_tenant_app;
GRANT USAGE ON SCHEMA platform, hospitality TO sevenstar_tenant_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA platform TO sevenstar_tenant_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA platform, hospitality TO sevenstar_tenant_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA platform, hospitality TO sevenstar_tenant_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA platform
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sevenstar_tenant_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA platform
  GRANT USAGE, SELECT ON SEQUENCES TO sevenstar_tenant_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA hospitality
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sevenstar_tenant_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA hospitality
  GRANT USAGE, SELECT ON SEQUENCES TO sevenstar_tenant_app;
