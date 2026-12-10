-- Kadi v2 (TryTappi UK Parity + 7Star Multi-Rail Pay-First Engine)
-- Additive forward migration on Cloudflare D1 `kadi-db` (zero data loss on existing merchants/programs/customers)

-- 1. Expand `programs` with all 7 TryTappi UK card formats, Tap-to-Review links, Geofencing, Automations & Payment Rails
ALTER TABLE programs ADD COLUMN prepaid_topup_price INTEGER NOT NULL DEFAULT 2000;
ALTER TABLE programs ADD COLUMN prepaid_bonus_pct INTEGER NOT NULL DEFAULT 10;
ALTER TABLE programs ADD COLUMN membership_price INTEGER NOT NULL DEFAULT 2500;
ALTER TABLE programs ADD COLUMN membership_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE programs ADD COLUMN pass_visits INTEGER NOT NULL DEFAULT 10;
ALTER TABLE programs ADD COLUMN pass_price INTEGER NOT NULL DEFAULT 5000;
ALTER TABLE programs ADD COLUMN google_review_url TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN tripadvisor_url TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN review_bonus_points INTEGER NOT NULL DEFAULT 25;
ALTER TABLE programs ADD COLUMN latitude REAL;
ALTER TABLE programs ADD COLUMN longitude REAL;
ALTER TABLE programs ADD COLUMN geofence_radius_m INTEGER NOT NULL DEFAULT 150;
ALTER TABLE programs ADD COLUMN geofence_message TEXT NOT NULL DEFAULT 'Welcome back! Pop in today and scan your loyalty card.';
ALTER TABLE programs ADD COLUMN auto_birthday_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE programs ADD COLUMN birthday_message TEXT NOT NULL DEFAULT 'Happy birthday! Show your loyalty card this week for a birthday treat on us.';
ALTER TABLE programs ADD COLUMN auto_winback_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE programs ADD COLUMN winback_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE programs ADD COLUMN winback_message TEXT NOT NULL DEFAULT 'We miss you! Visit this week and keep earning toward your next reward.';
ALTER TABLE programs ADD COLUMN stripe_checkout_url TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN paypal_checkout_url TEXT NOT NULL DEFAULT '';
ALTER TABLE programs ADD COLUMN mpesa_till TEXT NOT NULL DEFAULT '';

-- 2. Expand `customers` with Prepaid Wallet Balance, Multi-Visit Punch Pass, Membership Expiry & Automation Stamps
ALTER TABLE customers ADD COLUMN prepaid_balance INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN pass_remaining INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN membership_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN last_review_bonus_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN last_birthday_year INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN last_winback_at INTEGER NOT NULL DEFAULT 0;

-- 3. Expand `transactions` undo snapshots to cover prepaid_balance, pass_remaining & membership_until
ALTER TABLE transactions ADD COLUMN prev_prepaid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transactions ADD COLUMN prev_pass INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transactions ADD COLUMN prev_membership_until INTEGER NOT NULL DEFAULT 0;

-- 4. Tap-to-Review & Private Manager Service-Recovery Inbox
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  customer_id INTEGER,
  customer_code TEXT NOT NULL DEFAULT '',
  guest_name TEXT NOT NULL,
  guest_contact TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
  routed_to TEXT NOT NULL, -- 'google' | 'tripadvisor' | 'private_recovery'
  comment TEXT NOT NULL DEFAULT '',
  bonus_awarded INTEGER NOT NULL DEFAULT 0,
  resolved INTEGER NOT NULL DEFAULT 0,
  manager_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reviews_program ON reviews(program_id, resolved, created_at DESC);

-- 5. Pay-First 0%-Commission Checkouts (Prepaid Top-Ups, Memberships & Multi-Visit Passes)
CREATE TABLE IF NOT EXISTS payment_checkouts (
  id TEXT PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  purchase_kind TEXT NOT NULL, -- 'prepaid_topup' | 'membership' | 'multivisit_pass'
  rail TEXT NOT NULL,          -- 'stripe_card' | 'paypal' | 'mpesa_stk' | 'till_verified'
  currency TEXT NOT NULL,
  expected_amount INTEGER NOT NULL CHECK (expected_amount > 0),
  credit_value INTEGER NOT NULL CHECK (credit_value > 0),
  paid_amount INTEGER NOT NULL DEFAULT 0,
  provider_ref TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'settled' | 'underpaid' | 'cancelled'
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_checkouts_customer ON payment_checkouts(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_checkouts_program ON payment_checkouts(program_id, status, created_at DESC);

-- 6. Customer Lock-Screen Web Push Subscriptions & Campaign Broadcast Ledger
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_program ON push_subscriptions(program_id, active);

CREATE TABLE IF NOT EXISTS push_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  kind TEXT NOT NULL, -- 'manual_broadcast' | 'geofence' | 'auto_birthday' | 'auto_winback'
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  target_segment TEXT NOT NULL DEFAULT 'all',
  targeted_count INTEGER NOT NULL DEFAULT 0,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_campaigns_prog ON push_campaigns(program_id, created_at DESC);
