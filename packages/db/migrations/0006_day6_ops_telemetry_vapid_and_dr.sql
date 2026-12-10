-- ============================================================================
-- 0006_day6_ops_telemetry_vapid_and_dr.sql
-- Day 6: Cluster Health Heartbeats, Authenticated AEAD DR Restore Metrics &
--        SSRF-Guarded RFC 8292 VAPID Web Push Subscriptions
-- ============================================================================

-- 1. Upgrade hq.dr_backup_runs with scratch-restore verification row/table metrics & AEAD cipher default
ALTER TABLE hq.dr_backup_runs
  ALTER COLUMN cipher SET DEFAULT 'aes-256-gcm-hkdf-sha256';

ALTER TABLE hq.dr_backup_runs
  ADD COLUMN IF NOT EXISTS restored_tables_count INTEGER NOT NULL DEFAULT 0 CHECK (restored_tables_count >= 0),
  ADD COLUMN IF NOT EXISTS restored_rows_count BIGINT NOT NULL DEFAULT 0 CHECK (restored_rows_count >= 0);

-- 2. HQ Cluster Telemetry Heartbeats (5-Minute Authenticated GCE / Docker / DB Health)
CREATE TABLE IF NOT EXISTS hq.cluster_heartbeats (
  id BIGSERIAL PRIMARY KEY,
  node_id TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('development', 'staging', 'production')),
  postgres_ok BOOLEAN NOT NULL,
  pgbouncer_ok BOOLEAN NOT NULL,
  core_api_ok BOOLEAN NOT NULL,
  disk_used_pct INTEGER NOT NULL CHECK (disk_used_pct BETWEEN 0 AND 100),
  mem_used_pct INTEGER NOT NULL CHECK (mem_used_pct BETWEEN 0 AND 100),
  active_db_connections INTEGER NOT NULL DEFAULT 0 CHECK (active_db_connections >= 0),
  edge_buffered_webhooks INTEGER NOT NULL DEFAULT 0 CHECK (edge_buffered_webhooks >= 0),
  status TEXT NOT NULL CHECK (status IN ('healthy', 'warning', 'critical')),
  notes TEXT NOT NULL DEFAULT '',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_hq_cluster_heartbeats_recorded
  ON hq.cluster_heartbeats (recorded_at DESC);

-- 3. RFC 8292 VAPID Lockscreen Web Push Subscriptions (HTTPS-Only Endpoint Constraint)
CREATE TABLE IF NOT EXISTS platform.vapid_subscriptions (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES platform.principals(id) ON DELETE CASCADE,
  tenant_id TEXT,
  endpoint_url TEXT NOT NULL CHECK (endpoint_url LIKE 'https://%'),
  p256dh_base64url TEXT NOT NULL,
  auth_base64url TEXT NOT NULL,
  user_agent_label TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (principal_id, endpoint_url)
);
CREATE INDEX IF NOT EXISTS idx_platform_vapid_tenant_active
  ON platform.vapid_subscriptions (tenant_id, active);

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.vapid_subscriptions TO sevenstar_tenant_app;
