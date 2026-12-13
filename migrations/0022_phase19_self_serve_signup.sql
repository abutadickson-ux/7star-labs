-- Phase 19 (A3): Global Self-Serve Business Signup & Owner-Approved AI Product Descriptions

CREATE TABLE IF NOT EXISTS self_serve_signups (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  business_name TEXT NOT NULL,
  requested_slug TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT 'KE',
  industry_mode TEXT NOT NULL DEFAULT 'hospitality',
  owner_full_name TEXT NOT NULL,
  owner_username TEXT NOT NULL DEFAULT 'owner',
  location TEXT NOT NULL DEFAULT '',
  otp_hash TEXT NOT NULL,
  delivery_channel TEXT NOT NULL DEFAULT 'outbox_webhook',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'expired')),
  tenant_id TEXT,
  ip_hash TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_self_serve_signups_email ON self_serve_signups (email, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_self_serve_signups_slug ON self_serve_signups (requested_slug, status);

CREATE TABLE IF NOT EXISTS ai_catalog_description_drafts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  original_description TEXT NOT NULL DEFAULT '',
  draft_description TEXT NOT NULL,
  draft_seo_title TEXT NOT NULL DEFAULT '',
  model_used TEXT NOT NULL DEFAULT 'deterministic',
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved', 'rejected')),
  approved_by_staff_id TEXT REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_catalog_drafts_tenant_status ON ai_catalog_description_drafts (tenant_id, status, created_at DESC);
