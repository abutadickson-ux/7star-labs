-- ============================================================================
-- 7Star Enterprise Hospitality OS — Migration 0008
--   #1 Edge Prompt-Injection Shield & Persistent WhatsApp Number Blocklist
--   #2 RFC 6238 TOTP Two-Factor Authentication (2FA) & Password Hygiene
-- ============================================================================
PRAGMA foreign_keys = ON;

-- 1. Persistent tenant-scoped WhatsApp blocklist (auto-populated on prompt injection or manual admin block)
CREATE TABLE IF NOT EXISTS whatsapp_blocked_numbers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  reason_code TEXT NOT NULL DEFAULT 'prompt_injection',
  severity TEXT NOT NULL DEFAULT 'critical'
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  risk_score INTEGER NOT NULL DEFAULT 100 CHECK (risk_score >= 0),
  trigger_excerpt TEXT NOT NULL DEFAULT '',
  matched_rules_json TEXT NOT NULL DEFAULT '[]',
  blocked_by TEXT NOT NULL DEFAULT 'prompt_shield',
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  blocked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  unblocked_at TEXT,
  unblocked_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  unblock_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, phone_e164)
);

CREATE INDEX IF NOT EXISTS idx_wa_blocked_tenant_active
  ON whatsapp_blocked_numbers (tenant_id, active, last_attempt_at DESC);

-- 2. Append-only security telemetry log for prompt-injection blocks, repeat drops & unblocks
CREATE TABLE IF NOT EXISTS whatsapp_security_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('prompt_injection_auto_blocked', 'blocked_repeat_drop', 'manual_block', 'manual_unblock')),
  severity TEXT NOT NULL DEFAULT 'high'
    CHECK (severity IN ('info', 'low', 'medium', 'high', 'critical')),
  risk_score INTEGER NOT NULL DEFAULT 0,
  matched_rules_json TEXT NOT NULL DEFAULT '[]',
  message_excerpt TEXT NOT NULL DEFAULT '',
  actor_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  request_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_wa_sec_events_tenant_created
  ON whatsapp_security_events (tenant_id, created_at DESC);

-- 3. Staff TOTP 2FA & Password Hygiene Columns (Zero-lockout additive migration)
ALTER TABLE staff_users ADD COLUMN totp_secret_enc TEXT;
ALTER TABLE staff_users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (totp_enabled IN (0, 1));
ALTER TABLE staff_users ADD COLUMN totp_enrolled_at TEXT;
ALTER TABLE staff_users ADD COLUMN totp_recovery_hashes_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE staff_users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1));
ALTER TABLE staff_users ADD COLUMN password_changed_at TEXT;
