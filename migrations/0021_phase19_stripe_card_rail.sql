-- ============================================================================
-- 7Star Master Business OS — Migration 0021
--   Phase 19 (A2): Stripe as a third card gateway (Europe, North America, Middle East).
--   SQLite cannot widen a CHECK constraint in place, so tenant_card_gateways is rebuilt.
--   Nothing references this table, and all existing rows (Paystack / Pesapal) are copied unchanged.
--   Merchants use their OWN Stripe account; secrets are sealed per tenant and never returned.
-- ============================================================================
PRAGMA foreign_keys = ON;

CREATE TABLE tenant_card_gateways_v2 (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  active_provider TEXT NOT NULL DEFAULT 'paystack' CHECK (active_provider IN ('paystack', 'pesapal', 'stripe')),
  environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('sandbox', 'production')),
  card_enabled INTEGER NOT NULL DEFAULT 1 CHECK (card_enabled IN (0, 1)),
  paystack_public_key TEXT NOT NULL DEFAULT '',
  paystack_secret_sealed TEXT NOT NULL DEFAULT '',
  pesapal_consumer_key TEXT NOT NULL DEFAULT '',
  pesapal_secret_sealed TEXT NOT NULL DEFAULT '',
  pesapal_ipn_id TEXT NOT NULL DEFAULT '',
  webhook_token TEXT NOT NULL DEFAULT '',
  updated_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  stripe_publishable_key TEXT NOT NULL DEFAULT '',
  stripe_secret_sealed TEXT NOT NULL DEFAULT '',
  stripe_webhook_secret_sealed TEXT NOT NULL DEFAULT ''
);

INSERT INTO tenant_card_gateways_v2 (
  tenant_id, active_provider, environment, card_enabled,
  paystack_public_key, paystack_secret_sealed,
  pesapal_consumer_key, pesapal_secret_sealed, pesapal_ipn_id,
  webhook_token, updated_by_staff_id, updated_at
)
SELECT
  tenant_id, active_provider, environment, card_enabled,
  paystack_public_key, paystack_secret_sealed,
  pesapal_consumer_key, pesapal_secret_sealed, pesapal_ipn_id,
  webhook_token, updated_by_staff_id, updated_at
FROM tenant_card_gateways;

DROP TABLE tenant_card_gateways;
ALTER TABLE tenant_card_gateways_v2 RENAME TO tenant_card_gateways;
