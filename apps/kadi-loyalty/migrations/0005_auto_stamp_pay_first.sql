-- Kadi v2.1 — Mandatory Table-Scan Phone Linking & Pay-First Auto-Stamp Engine
-- Additive forward migration on Cloudflare D1 `kadi-db` (zero data loss)

-- 1. Merchant Auto-Stamp & Split-Bill Anti-Farming Controls
ALTER TABLE programs ADD COLUMN auto_stamp_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE programs ADD COLUMN auto_stamp_cooldown_min INTEGER NOT NULL DEFAULT 30;
ALTER TABLE programs ADD COLUMN require_phone_on_join INTEGER NOT NULL DEFAULT 1;

-- 2. Customer Normalized Phone Match Key, Active Table Tag & Cooldown Timestamp
ALTER TABLE customers ADD COLUMN phone_norm TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN active_table TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN last_auto_stamp_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_customers_prog_phone ON customers(program_id, phone_norm);

-- 3. Track Table Label on Pay-First Checkouts (supports `bill_auto_stamp`)
ALTER TABLE payment_checkouts ADD COLUMN table_label TEXT NOT NULL DEFAULT '';
