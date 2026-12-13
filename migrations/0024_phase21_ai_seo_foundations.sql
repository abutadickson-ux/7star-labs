-- Phase 21 (C): AI SEO Foundations
-- Server-rendered indexable business & product pages, sitemap.xml, robots.txt,
-- LocalBusiness & Product JSON-LD, Google Merchant Center TSV feed,
-- and owner-approved AI SEO metadata drafts (never auto-overwrites live catalog).

ALTER TABLE menu_items ADD COLUMN seo_slug TEXT NOT NULL DEFAULT '';
ALTER TABLE menu_items ADD COLUMN seo_title TEXT NOT NULL DEFAULT '';
ALTER TABLE menu_items ADD COLUMN seo_meta_description TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS tenant_seo_profiles (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  seo_title TEXT NOT NULL DEFAULT '',
  meta_description TEXT NOT NULL DEFAULT '',
  business_category TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  street_address TEXT NOT NULL DEFAULT '',
  phone_public TEXT NOT NULL DEFAULT '',
  opening_hours_text TEXT NOT NULL DEFAULT '',
  og_image_url TEXT NOT NULL DEFAULT '',
  indexing_enabled INTEGER NOT NULL DEFAULT 1 CHECK (indexing_enabled IN (0, 1)),
  updated_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ai_seo_drafts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('business_profile', 'menu_item')),
  menu_item_id TEXT REFERENCES menu_items(id) ON DELETE CASCADE,
  draft_slug TEXT NOT NULL DEFAULT '',
  draft_title TEXT NOT NULL,
  draft_meta_description TEXT NOT NULL,
  generator_mode TEXT NOT NULL DEFAULT 'template' CHECK (generator_mode IN ('workers_ai', 'template')),
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'approved', 'rejected')),
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  decided_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_seo_drafts_tenant_status
  ON ai_seo_drafts (tenant_id, status, created_at DESC);
