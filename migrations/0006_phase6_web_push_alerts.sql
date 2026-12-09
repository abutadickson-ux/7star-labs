-- ============================================================================
-- 7Star Enterprise Hospitality OS — Phase 6 Migration
--   Real VAPID Web Push Lockscreen Alerts (RFC 8291 aes128gcm + RFC 8292 VAPID)
--   Targets: Staff KDS (Kitchen / Bar / DJ), Live WhatsApp Inbox & VIP Alerts
-- ============================================================================
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_push_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  endpoint_hash TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  notify_kds INTEGER NOT NULL DEFAULT 1 CHECK (notify_kds IN (0, 1)),
  notify_inbox INTEGER NOT NULL DEFAULT 1 CHECK (notify_inbox IN (0, 1)),
  notify_vip INTEGER NOT NULL DEFAULT 1 CHECK (notify_vip IN (0, 1)),
  station_filter TEXT CHECK (station_filter IS NULL OR station_filter IN ('kitchen', 'bar', 'dj')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_success_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, endpoint_hash)
);

CREATE INDEX IF NOT EXISTS idx_push_subs_tenant_active
  ON staff_push_subscriptions(tenant_id, is_active, notify_kds, notify_inbox);

CREATE INDEX IF NOT EXISTS idx_push_subs_staff
  ON staff_push_subscriptions(tenant_id, staff_id, is_active);

CREATE TABLE IF NOT EXISTS staff_push_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id TEXT REFERENCES staff_push_subscriptions(id) ON DELETE SET NULL,
  staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('kds_ticket', 'inbox_message', 'inbox_human_takeover', 'vip_reservation', 'test_alert')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  http_status INTEGER,
  status TEXT NOT NULL
    CHECK (status IN ('sent', 'failed', 'pruned_gone', 'skipped_unconfigured')),
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_tenant_created
  ON staff_push_deliveries(tenant_id, created_at DESC);
