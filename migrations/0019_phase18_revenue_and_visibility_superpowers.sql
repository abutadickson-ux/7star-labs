-- ============================================================================
-- 7Star Master Business OS — Migration 0019
--   Phase 18: 4 Revenue & Visibility Superpowers (Why Businesses Choose Us Over Odoo)
--   1. Closed-Loop "Ad Shilling -> M-Pesa Shilling" Attribution on orders
--   2. Automatic Google Maps 5-Star Visibility & Private Recovery Funnel
--      (customer_feedback_reviews)
--   3. 1-Tap "Slow-Day Instant Cash Booster" (flash_boost_campaigns)
--   4. Daily 8:00 AM EAT & On-Demand Owner WhatsApp Money Brief
--      (owner_money_pulse_logs)
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE orders ADD COLUMN ad_campaign_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN attribution_channel TEXT NOT NULL DEFAULT 'direct';
ALTER TABLE orders ADD COLUMN ad_credited INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_orders_tenant_attribution
  ON orders (tenant_id, attribution_channel, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_ad_campaign_ref
  ON orders (tenant_id, ad_campaign_ref) WHERE ad_campaign_ref != '';

-- 0. Per-Tenant Owner WhatsApp Brief & Google Maps Visibility Config
CREATE TABLE IF NOT EXISTS tenant_visibility_configs (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  owner_whatsapp_phone TEXT NOT NULL DEFAULT '',
  google_maps_review_url TEXT NOT NULL DEFAULT '',
  daily_brief_enabled INTEGER NOT NULL DEFAULT 1 CHECK (daily_brief_enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 1. Google Maps 5-Star Visibility & Private 1-3 Star Recovery Funnel
CREATE TABLE IF NOT EXISTS customer_feedback_reviews (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  order_ref TEXT NOT NULL DEFAULT '',
  guest_name TEXT NOT NULL DEFAULT 'Valued Customer',
  guest_phone TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  routed_to TEXT NOT NULL CHECK (
    routed_to IN ('google_maps_5star', 'private_owner_recovery')
  ),
  recovery_voucher_code TEXT NOT NULL DEFAULT '',
  owner_resolved INTEGER NOT NULL DEFAULT 0 CHECK (owner_resolved IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_customer_reviews_tenant
  ON customer_feedback_reviews (tenant_id, created_at DESC);

-- 2. Slow-Day Instant Cash Booster (1-Tap VIP Flash Offers to Past Buyers)
CREATE TABLE IF NOT EXISTS flash_boost_campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  boost_ref TEXT NOT NULL,
  offer_headline TEXT NOT NULL,
  valid_hours INTEGER NOT NULL DEFAULT 3 CHECK (valid_hours BETWEEN 1 AND 48),
  target_segment TEXT NOT NULL DEFAULT 'top_regulars' CHECK (
    target_segment IN ('top_regulars', 'all_opted_in', 'vip_gold_diamond')
  ),
  recipients_targeted INTEGER NOT NULL DEFAULT 0 CHECK (recipients_targeted >= 0),
  orders_attributed INTEGER NOT NULL DEFAULT 0 CHECK (orders_attributed >= 0),
  revenue_attributed_kes INTEGER NOT NULL DEFAULT 0 CHECK (revenue_attributed_kes >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired')),
  expires_at TEXT NOT NULL,
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, boost_ref)
);

CREATE INDEX IF NOT EXISTS idx_flash_boost_tenant
  ON flash_boost_campaigns (tenant_id, created_at DESC);

-- 3. Daily 8:00 AM EAT & Shift-Close Owner WhatsApp Money Brief Log
CREATE TABLE IF NOT EXISTS owner_money_pulse_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pulse_date_key TEXT NOT NULL,
  owner_phone TEXT NOT NULL DEFAULT '',
  delivery_mode TEXT NOT NULL CHECK (
    delivery_mode IN ('whatsapp_live', 'outbox_queued')
  ),
  verified_cash_24h_kes INTEGER NOT NULL DEFAULT 0,
  extra_revenue_30d_kes INTEGER NOT NULL DEFAULT 0,
  summary_text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, pulse_date_key)
);

CREATE INDEX IF NOT EXISTS idx_owner_pulse_tenant
  ON owner_money_pulse_logs (tenant_id, created_at DESC);
