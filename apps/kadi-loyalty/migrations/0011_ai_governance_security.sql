-- Kadi AI Governance & Security Layer (Migration 0011)
-- 1. Merchant-scoped AI & Security Governance Policy controls
-- 2. Tamper-evident SHA-256 hash-chained Security & AI Audit Ledger

CREATE TABLE IF NOT EXISTS merchant_governance_policies (
  merchant_id INTEGER PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  ai_support_guardrails INTEGER NOT NULL DEFAULT 1,
  fraud_velocity_guard INTEGER NOT NULL DEFAULT 1,
  max_stamps_per_member_day INTEGER NOT NULL DEFAULT 5,
  auto_pii_redaction INTEGER NOT NULL DEFAULT 1,
  kdpa_consent_enforced INTEGER NOT NULL DEFAULT 1,
  data_retention_days INTEGER NOT NULL DEFAULT 365,
  human_approval_above_kes INTEGER NOT NULL DEFAULT 10000,
  session_idle_timeout_mins INTEGER NOT NULL DEFAULT 480,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS governance_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL,
  program_id INTEGER,
  actor_type TEXT NOT NULL,
  actor_label TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  summary TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gov_audit_merchant_id
  ON governance_audit_logs(merchant_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_gov_audit_severity_time
  ON governance_audit_logs(merchant_id, severity, created_at DESC);
