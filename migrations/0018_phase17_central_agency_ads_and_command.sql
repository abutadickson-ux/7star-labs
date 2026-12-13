-- ============================================================================
-- 7Star Labs Master Company OS — Migration 0018
--   Phase 17: Unified Founder Command Center & Client Ads / Growth Desk
--   1. agency_ad_campaigns — Tracks paid Meta (IG/FB), TikTok, Google &
--      Click-to-WhatsApp ad campaigns, KES budgets, monthly agency retainers,
--      auto-generated 9:16 video ad scripts, leads & attributed KES revenue.
-- ============================================================================
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agency_ad_campaigns (
  id TEXT PRIMARY KEY,
  campaign_ref TEXT NOT NULL UNIQUE,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
  client_name TEXT NOT NULL,
  ad_platform TEXT NOT NULL DEFAULT 'meta_ig_fb' CHECK (
    ad_platform IN ('meta_ig_fb', 'tiktok_ads', 'google_search_maps', 'whatsapp_click_to_chat')
  ),
  objective TEXT NOT NULL DEFAULT 'whatsapp_sales' CHECK (
    objective IN ('whatsapp_sales', 'bookings_leads', 'store_visits', 'brand_reach')
  ),
  offer_headline TEXT NOT NULL,
  ad_budget_kes INTEGER NOT NULL DEFAULT 0 CHECK (ad_budget_kes >= 0),
  management_retainer_kes INTEGER NOT NULL DEFAULT 0 CHECK (management_retainer_kes >= 0),
  destination_url TEXT NOT NULL DEFAULT '',
  hook_script TEXT NOT NULL DEFAULT '',
  leads_generated INTEGER NOT NULL DEFAULT 0 CHECK (leads_generated >= 0),
  revenue_attributed_kes INTEGER NOT NULL DEFAULT 0 CHECK (revenue_attributed_kes >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (
    status IN ('draft', 'active', 'paused', 'completed')
  ),
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_agency_ad_campaigns_status
  ON agency_ad_campaigns (status, created_at DESC);
