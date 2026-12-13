-- ============================================================================
-- 7Star Enterprise Hospitality OS — Migration 0015 (Phase 14: Closing All 3 Edges)
--   #1 Multi-Rail Card & Digital Wallet Pay@Table Gateway Vault (Paystack KES + Pesapal v3)
--      with AES-256-GCM Sealed Merchant Secrets
--   #2 Competitor POS Migration & Onboarding Audit Trail Index
-- ============================================================================
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tenant_card_gateways (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  active_provider TEXT NOT NULL DEFAULT 'paystack' CHECK (active_provider IN ('paystack', 'pesapal')),
  environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('sandbox', 'production')),
  card_enabled INTEGER NOT NULL DEFAULT 1 CHECK (card_enabled IN (0, 1)),
  paystack_public_key TEXT NOT NULL DEFAULT '',
  paystack_secret_sealed TEXT NOT NULL DEFAULT '',
  pesapal_consumer_key TEXT NOT NULL DEFAULT '',
  pesapal_secret_sealed TEXT NOT NULL DEFAULT '',
  pesapal_ipn_id TEXT NOT NULL DEFAULT '',
  webhook_token TEXT NOT NULL DEFAULT '',
  updated_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
