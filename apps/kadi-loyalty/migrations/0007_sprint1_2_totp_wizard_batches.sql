-- Kadi v2.7 — Sprint 1 & Sprint 2 Foundation:
-- 1) 120-Second Rotating TOTP Replay Lock & Pass Key Versioning
-- 2) 365-Day Append-Only FIFO Point Batches & Reversible Undo Consumptions
-- 3) 14-Day `trial_paylock` Entitlements, OTP Auth & 6-Char Counter `join_code`
-- Strictly additive migration on Cloudflare D1 `kadi-db` (zero data loss)

-- 1. Merchant Entitlements, Safaricom Phone & Monthly Utility Alert Quotas
ALTER TABLE merchants ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE merchants ADD COLUMN plan_tier TEXT NOT NULL DEFAULT 'trial_paylock';
ALTER TABLE merchants ADD COLUMN trial_ends_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE merchants ADD COLUMN msg_quota_limit INTEGER NOT NULL DEFAULT 50;
ALTER TABLE merchants ADD COLUMN msg_quota_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE merchants ADD COLUMN quota_cycle_ym TEXT NOT NULL DEFAULT '';

-- 2. Programme 6-Char Counter Join Code, Industry Preset, Brand Monogram & 365-Day Point TTL
ALTER TABLE programs ADD COLUMN join_code TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN industry TEXT NOT NULL DEFAULT 'cafe';
ALTER TABLE programs ADD COLUMN logo_monogram TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN point_ttl_days INTEGER NOT NULL DEFAULT 365;
CREATE INDEX IF NOT EXISTS idx_programs_joincode ON programs(join_code);

-- 3. Customer 120-Second TOTP Secret Version, Monotonic Replay Step Lock & KDPA Opt-Out
ALTER TABLE customers ADD COLUMN qr_secret_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE customers ADD COLUMN last_redeemed_step INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN marketing_opt_out INTEGER NOT NULL DEFAULT 0;

-- 4. Append-Only 365-Day FIFO Point Batch Ledger (Records TTL on every earn event from day one)
CREATE TABLE IF NOT EXISTS loyalty_point_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  provider_ref TEXT NOT NULL DEFAULT '',
  points_earned INTEGER NOT NULL CHECK (points_earned > 0),
  points_remaining INTEGER NOT NULL CHECK (points_remaining >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DEPLETED', 'EXPIRED', 'FROZEN')),
  earned_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  warned_30d_at INTEGER,
  warned_7d_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_point_batches_fifo ON loyalty_point_batches(program_id, customer_id, status, expires_at ASC);
CREATE INDEX IF NOT EXISTS idx_point_batches_expiry ON loyalty_point_batches(status, expires_at ASC);

-- 5. Reversible FIFO Batch Consumption Log (Restores exact batches on 15-minute Staff Undo)
CREATE TABLE IF NOT EXISTS point_batch_consumptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id INTEGER NOT NULL,
  batch_id INTEGER NOT NULL REFERENCES loyalty_point_batches(id),
  points_deducted INTEGER NOT NULL CHECK (points_deducted > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_batch_cons_tx ON point_batch_consumptions(transaction_id);

-- 6. Passwordless Mobile Phone OTP Challenges (Supports /start 50-second merchant signup)
CREATE TABLE IF NOT EXISTS merchant_otps (
  phone_norm TEXT PRIMARY KEY,
  phone_e164 TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  otp_salt TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
