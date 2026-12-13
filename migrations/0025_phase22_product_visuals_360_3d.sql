-- Phase 22 (D): Product Visuals — 360° Phone-Shot Turntable, .glb/.usdz 3D/AR Viewer,
-- and Owner-Reviewed AI Photo-to-3D (Beta)

CREATE TABLE IF NOT EXISTS product_visual_assets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('turntable_360', 'model_3d', 'ai_3d_beta')),
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending_review', 'approved', 'rejected')),
  is_beta INTEGER NOT NULL DEFAULT 0 CHECK (is_beta IN (0, 1)),
  frames_json TEXT NOT NULL DEFAULT '[]',
  glb_url TEXT NOT NULL DEFAULT '',
  usdz_url TEXT NOT NULL DEFAULT '',
  poster_url TEXT NOT NULL DEFAULT '',
  source_photos_json TEXT NOT NULL DEFAULT '[]',
  provider_name TEXT NOT NULL DEFAULT '',
  provider_job_id TEXT NOT NULL DEFAULT '',
  review_note TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  reviewed_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_product_visuals_tenant_item
  ON product_visual_assets (tenant_id, menu_item_id, status, updated_at DESC);
