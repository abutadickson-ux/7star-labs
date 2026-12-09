-- 7Star Enterprise Hospitality OS — Migration 0003 (Phase 3)
-- Dedicated Client Subdomains, M-Pesa Daraja Payment Reconciliation,
-- WhatsApp Ingress Guardrails & Autonomous Transactional Outbox Delivery Log

PRAGMA foreign_keys = ON;

-- 1. Extend tenants with dedicated client subdomain & integration config
ALTER TABLE tenants ADD COLUMN custom_hostname TEXT;
ALTER TABLE tenants ADD COLUMN mpesa_shortcode TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN mpesa_webhook_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN outbox_webhook_url TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN whatsapp_webhook_secret TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_custom_hostname
  ON tenants (custom_hostname)
  WHERE custom_hostname IS NOT NULL AND custom_hostname != '';

-- Assign dedicated client subdomain for The Tribe Lounge (NEVER apex 7starlabs.com!)
UPDATE tenants
SET custom_hostname = 'tribe.7starlabs.com',
    mpesa_shortcode = '4138219',
    mpesa_webhook_secret = CASE
      WHEN mpesa_webhook_secret = '' THEN lower(hex(randomblob(24)))
      ELSE mpesa_webhook_secret
    END,
    whatsapp_webhook_secret = CASE
      WHEN whatsapp_webhook_secret = '' THEN lower(hex(randomblob(24)))
      ELSE whatsapp_webhook_secret
    END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'tenant_the_tribe';

-- 2. M-Pesa / Payment Provider Attempt & Callback Reconciliation Table
CREATE TABLE IF NOT EXISTS payment_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  provider TEXT NOT NULL DEFAULT 'mpesa_daraja' CHECK (provider IN ('mpesa_daraja', 'card_gateway', 'manual_till')),
  checkout_request_id TEXT NOT NULL,
  merchant_request_id TEXT NOT NULL DEFAULT '',
  phone_e164 TEXT NOT NULL,
  expected_amount_kes INTEGER NOT NULL CHECK (expected_amount_kes > 0),
  paid_amount_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_kes >= 0),
  mpesa_receipt TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'settled', 'failed', 'cancelled', 'underpaid')),
  result_code INTEGER,
  result_desc TEXT NOT NULL DEFAULT '',
  raw_callback_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, checkout_request_id)
);
CREATE INDEX IF NOT EXISTS idx_pay_attempts_order ON payment_attempts (tenant_id, order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pay_attempts_status ON payment_attempts (tenant_id, status, created_at DESC);

-- 3. Append-Only Transactional Outbox Delivery Audit Log
CREATE TABLE IF NOT EXISTS outbox_delivery_log (
  id TEXT PRIMARY KEY,
  outbox_event_id TEXT NOT NULL REFERENCES outbox_events(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  connector TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '',
  http_status INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL CHECK (outcome IN ('delivered', 'retry_scheduled', 'dead_letter', 'skipped_unconfigured')),
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_outbox_delivery_event ON outbox_delivery_log (outbox_event_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_outbox_delivery_tenant ON outbox_delivery_log (tenant_id, created_at DESC);

-- 4. Update tests/helpers compatibility: ensure no update/delete on outbox_delivery_log
CREATE TRIGGER IF NOT EXISTS trg_outbox_delivery_no_update
BEFORE UPDATE ON outbox_delivery_log
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_OUTBOX_LOG: outbox_delivery_log rows cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_outbox_delivery_no_delete
BEFORE DELETE ON outbox_delivery_log
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_OUTBOX_LOG: outbox_delivery_log rows cannot be deleted');
END;
