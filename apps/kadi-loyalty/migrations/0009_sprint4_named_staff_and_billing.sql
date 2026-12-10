-- Kadi v2.9 — Sprint 4: Named Per-Cashier Staff PINs (Shift Accountability) &
-- Automated Pay-First M-Pesa STK / Ratiba / C2B / Pesapal KES SaaS Subscription Billing
-- Strictly additive migration on Cloudflare D1 `kadi-db` (zero data loss)

-- 1. Merchant SaaS Billing State (Billing Cycle, Paid Period End, M-Pesa Ratiba Standing Order Flag)
ALTER TABLE merchants ADD COLUMN billing_cycle TEXT NOT NULL DEFAULT 'monthly';
ALTER TABLE merchants ADD COLUMN plan_expires_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE merchants ADD COLUMN ratiba_active INTEGER NOT NULL DEFAULT 0;
ALTER TABLE merchants ADD COLUMN billing_phone TEXT NOT NULL DEFAULT '';

-- 2. Named Per-Cashier / Per-Waiter Staff PINs (Individual Shift Accountability)
CREATE TABLE IF NOT EXISTS staff_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'cashier' CHECK (role IN ('cashier', 'waiter', 'barista', 'supervisor', 'manager')),
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  last_login_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_staff_members_prog ON staff_members(program_id, active);

-- 3. Staff Attribution on Sessions & Transactions (Preserves cashier name even if later suspended)
ALTER TABLE sessions ADD COLUMN staff_member_id INTEGER;
ALTER TABLE sessions ADD COLUMN staff_name TEXT NOT NULL DEFAULT '';

ALTER TABLE transactions ADD COLUMN staff_member_id INTEGER;
ALTER TABLE transactions ADD COLUMN staff_name TEXT NOT NULL DEFAULT '';

-- 4. Pay-First Kenyan Shilling SaaS Subscription Invoices (M-Pesa STK, Ratiba, Paybill C2B & Pesapal KES)
CREATE TABLE IF NOT EXISTS saas_billing_invoices (
  id TEXT PRIMARY KEY,
  account_ref TEXT NOT NULL UNIQUE,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id),
  target_plan TEXT NOT NULL CHECK (target_plan IN ('duka', 'biashara', 'enterprise')),
  billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('monthly', 'annual')),
  rail TEXT NOT NULL CHECK (rail IN ('mpesa_stk', 'mpesa_ratiba', 'mpesa_paybill', 'pesapal_card')),
  payer_phone_e164 TEXT NOT NULL DEFAULT '',
  payer_phone_norm TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'KES',
  expected_amount_kes INTEGER NOT NULL CHECK (expected_amount_kes > 0),
  paid_amount_kes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'underpaid', 'failed', 'expired')),
  checkout_request_id TEXT NOT NULL DEFAULT '',
  provider_receipt TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  period_end_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_inv_receipt
  ON saas_billing_invoices(provider_receipt)
  WHERE provider_receipt IS NOT NULL AND provider_receipt != '';
CREATE INDEX IF NOT EXISTS idx_saas_inv_merchant ON saas_billing_invoices(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_saas_inv_chkreq ON saas_billing_invoices(checkout_request_id);
