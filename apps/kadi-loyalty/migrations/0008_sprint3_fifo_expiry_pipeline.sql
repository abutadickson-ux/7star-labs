-- Kadi v2.8 — Sprint 3: 365-Day FIFO Point Redemption, Breakage Liability Accounting,
-- Consolidated 30d/7d Meta Utility Alerts (kadi_points_expiry_notice_v1), SMS Failover & KDPA STOP/TOKA Suppression
-- Strictly additive migration on Cloudflare D1 `kadi-db` (zero data loss)

-- 1. Programme Point Redemption Value in KSh (default 1 pt = KSh 1 for liability & breakage accounting)
ALTER TABLE programs ADD COLUMN ksh_per_point INTEGER NOT NULL DEFAULT 1;

-- 2. Immutable Breakage Accounting Ledger (`BREAKAGE_EXPIRE` rows for clean merchant liability retirement)
CREATE TABLE IF NOT EXISTS loyalty_breakage_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  batch_id INTEGER NOT NULL UNIQUE REFERENCES loyalty_point_batches(id),
  event_kind TEXT NOT NULL DEFAULT 'BREAKAGE_EXPIRE',
  points_expired INTEGER NOT NULL CHECK (points_expired > 0),
  ksh_liability_retired INTEGER NOT NULL DEFAULT 0,
  expired_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_breakage_prog_time ON loyalty_breakage_logs(program_id, expired_at DESC);

-- 3. Consolidated 30d/7d Utility Alert & Webhook Failover Ledger (Guarantees Zero Duplicate Sends)
CREATE TABLE IF NOT EXISTS expiry_notification_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id),
  program_id INTEGER NOT NULL REFERENCES programs(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  notice_window TEXT NOT NULL CHECK (notice_window IN ('30d', '7d')),
  bucket_key TEXT NOT NULL UNIQUE,
  batch_ids_json TEXT NOT NULL,
  total_points INTEGER NOT NULL CHECK (total_points > 0),
  earliest_expires_at INTEGER NOT NULL,
  template_name TEXT NOT NULL DEFAULT 'kadi_points_expiry_notice_v1',
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp_utility', 'sms_fallback', 'queued_local', 'suppressed_optout', 'suppressed_quota')),
  provider_msg_id TEXT NOT NULL DEFAULT '',
  delivery_status TEXT NOT NULL DEFAULT 'dispatched' CHECK (delivery_status IN ('dispatched', 'delivered', 'whatsapp_failed_sms_sent', 'quota_exhausted', 'suppressed', 'failed')),
  estimated_cost_kes REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expiry_notif_prog ON expiry_notification_logs(program_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expiry_notif_msgid ON expiry_notification_logs(provider_msg_id);
