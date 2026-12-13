-- Phase 23 (E): AI Marketing Pack (Owner-Approved Ad Copy, 9:16 Video Scripts,
-- Visual Briefs, Tracked Closed-Loop Attribution Links & Weekly Performance Summary)

CREATE TABLE IF NOT EXISTS ai_marketing_packs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  campaign_ref TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('meta_ig_fb', 'tiktok_ads', 'google_search_maps', 'whatsapp_broadcast')),
  objective TEXT NOT NULL CHECK (objective IN ('store_sales', 'bookings_leads', 'slow_day_offer', 'new_product_launch')),
  menu_item_id TEXT REFERENCES menu_items(id) ON DELETE SET NULL,
  offer_summary TEXT NOT NULL,
  target_audience TEXT NOT NULL DEFAULT '',
  tracked_url TEXT NOT NULL,
  instant_tracked_url TEXT NOT NULL DEFAULT '',
  headlines_json TEXT NOT NULL DEFAULT '[]',
  primary_copies_json TEXT NOT NULL DEFAULT '[]',
  video_script_9x16 TEXT NOT NULL DEFAULT '',
  visual_brief TEXT NOT NULL DEFAULT '',
  budget_minor INTEGER NOT NULL DEFAULT 0 CHECK (budget_minor >= 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'paused', 'archived')),
  direct_ad_buying_status TEXT NOT NULL DEFAULT 'manual_launch_with_tracked_link',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  approved_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  approved_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, campaign_ref)
);

CREATE INDEX IF NOT EXISTS idx_ai_marketing_packs_tenant
  ON ai_marketing_packs (tenant_id, status, created_at DESC);
