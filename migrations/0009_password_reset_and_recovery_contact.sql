-- ============================================================================
-- 7Star Enterprise Hospitality OS — Migration 0009
--   Self-Service & Manager-Assisted Password Reset + Staff Recovery Contacts
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE staff_users ADD COLUMN recovery_phone TEXT;
ALTER TABLE staff_users ADD COLUMN recovery_email TEXT;

CREATE INDEX IF NOT EXISTS idx_staff_recovery_phone
  ON staff_users (tenant_id, recovery_phone);

CREATE INDEX IF NOT EXISTS idx_staff_recovery_email
  ON staff_users (tenant_id, recovery_email);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email', 'outbox', 'manager_code')),
  destination_masked TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  requested_ip_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_pwd_reset_staff_active
  ON password_reset_tokens (tenant_id, staff_id, used_at, created_at DESC);
