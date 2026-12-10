-- Kadi v3.0 — Sprint 5: Native iOS Apple Wallet `.pkpass` & PassKit Push Service,
-- Zero-Trust n8n WhatsApp / Google Wallet Bridge Operations, and 1-Click Self-Serve Till Linking Wizard.
-- Strictly additive migration on Cloudflare D1 `kadi-db` (zero data loss).

-- 1. Per-Programme Self-Serve Till / Payment Gateway Webhook Columns
ALTER TABLE programs ADD COLUMN till_webhook_token TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN till_provider TEXT NOT NULL DEFAULT 'daraja_c2b';
ALTER TABLE programs ADD COLUMN till_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE programs ADD COLUMN till_last_ping_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE programs ADD COLUMN till_last_ping_ref TEXT NOT NULL DEFAULT '';

-- 2. Customer Pass Update Timestamp for Apple PassKit `passesUpdatedSince` Lock-Screen Sync
ALTER TABLE customers ADD COLUMN pass_updated_at INTEGER NOT NULL DEFAULT 0;

-- 3. One-Time HMAC-Verified Bridge Operations (Kadi Worker <-> n8n Vault Messaging & Google Wallet RS256 Signer)
CREATE TABLE IF NOT EXISTS bridge_operations (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('send_whatsapp', 'sign_google_wallet')),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'consumed', 'expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bridge_ops_status_exp ON bridge_operations(status, expires_at);

-- 4. Apple Wallet PassKit Web Service v1 Device Registrations (Native iPhone Lock-Screen Updates)
CREATE TABLE IF NOT EXISTS apple_wallet_registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_library_id TEXT NOT NULL,
  push_token TEXT NOT NULL,
  pass_type_id TEXT NOT NULL,
  serial_number TEXT NOT NULL,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  created_at INTEGER NOT NULL,
  UNIQUE(device_library_id, pass_type_id, serial_number)
);
CREATE INDEX IF NOT EXISTS idx_apple_reg_device ON apple_wallet_registrations(device_library_id, pass_type_id);
CREATE INDEX IF NOT EXISTS idx_apple_reg_customer ON apple_wallet_registrations(customer_id);

-- 5. Isolated Self-Serve Till Wizard Test Ping Audit Log (Zero Pollution of Live Revenue or Customer Balances)
CREATE TABLE IF NOT EXISTS till_ping_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  provider TEXT NOT NULL,
  ping_ref TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  amount_kes INTEGER NOT NULL,
  matched_customer_code TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_till_pings_prog ON till_ping_logs(program_id, created_at DESC);
