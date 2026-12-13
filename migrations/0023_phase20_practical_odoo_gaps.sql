-- Phase 20 (B1-B4): 4 Practical Odoo Gaps
-- B1: Delivery Zones, Rider Dispatch & 4-Digit Drop-Off PIN
-- B2: Promo Codes, Scheduled Happy-Hour / Tier Pricing & Gift Vouchers
-- B3: Owner Purchase Approval Limits (Maker-Checker) & Fixed Equipment/Asset Register
-- B4: Staff Leave Requests & Employment Contracts / Compliance Documents

-- B1. Delivery Zones & Rider Dispatches
CREATE TABLE IF NOT EXISTS delivery_zones (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  zone_name TEXT NOT NULL,
  delivery_fee_kes INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_kes >= 0),
  est_minutes INTEGER NOT NULL DEFAULT 35 CHECK (est_minutes >= 5 AND est_minutes <= 1440),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, zone_name)
);

CREATE TABLE IF NOT EXISTS delivery_dispatches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  zone_id TEXT REFERENCES delivery_zones(id) ON DELETE SET NULL,
  zone_name TEXT NOT NULL DEFAULT '',
  delivery_fee_kes INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_kes >= 0),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL DEFAULT '',
  dropoff_address TEXT NOT NULL,
  rider_name TEXT NOT NULL DEFAULT '',
  rider_phone TEXT NOT NULL DEFAULT '',
  dropoff_pin_hash TEXT NOT NULL,
  pin_attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'awaiting_rider' CHECK (
    status IN ('awaiting_rider', 'assigned', 'picked_up', 'delivered', 'failed')
  ),
  failure_reason TEXT NOT NULL DEFAULT '',
  assigned_at TEXT,
  picked_up_at TEXT,
  delivered_at TEXT,
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_delivery_dispatches_tenant_status
  ON delivery_dispatches (tenant_id, status, created_at DESC);

-- B2. Promo Codes, Scheduled Happy-Hour / Tiered Pricing & Gift Vouchers
CREATE TABLE IF NOT EXISTS promo_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('promo_code', 'happy_hour', 'tier_discount')),
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent_bps', 'fixed_minor')),
  discount_value INTEGER NOT NULL CHECK (discount_value > 0),
  min_order_kes INTEGER NOT NULL DEFAULT 0 CHECK (min_order_kes >= 0),
  max_discount_kes INTEGER NOT NULL DEFAULT 0 CHECK (max_discount_kes >= 0),
  days_of_week_csv TEXT NOT NULL DEFAULT '0,1,2,3,4,5,6',
  start_hour_utc INTEGER NOT NULL DEFAULT 0 CHECK (start_hour_utc >= 0 AND start_hour_utc <= 23),
  end_hour_utc INTEGER NOT NULL DEFAULT 23 CHECK (end_hour_utc >= 0 AND end_hour_utc <= 23),
  starts_at TEXT,
  ends_at TEXT,
  max_uses INTEGER NOT NULL DEFAULT 0 CHECK (max_uses >= 0),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_promo_rules_tenant_active
  ON promo_rules (tenant_id, active, rule_type);

CREATE TABLE IF NOT EXISTS gift_vouchers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  recipient_name TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL DEFAULT '',
  initial_balance_kes INTEGER NOT NULL CHECK (initial_balance_kes > 0),
  remaining_balance_kes INTEGER NOT NULL CHECK (remaining_balance_kes >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed', 'void')),
  expires_at TEXT,
  issued_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS voucher_redemptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  voucher_id TEXT NOT NULL REFERENCES gift_vouchers(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  actor_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- B3. Owner Purchase Approval Limits (Maker-Checker) & Fixed Asset Register
CREATE TABLE IF NOT EXISTS tenant_approval_policies (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  po_maker_checker_threshold_kes INTEGER NOT NULL DEFAULT 0 CHECK (po_maker_checker_threshold_kes >= 0),
  expense_approval_threshold_kes INTEGER NOT NULL DEFAULT 0 CHECK (expense_approval_threshold_kes >= 0),
  updated_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS purchase_approval_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('purchase_order', 'expense')),
  resource_id TEXT NOT NULL,
  reference_label TEXT NOT NULL DEFAULT '',
  requested_amount_kes INTEGER NOT NULL CHECK (requested_amount_kes >= 0),
  requested_by_staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending_owner' CHECK (status IN ('pending_owner', 'approved', 'rejected')),
  decided_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  decision_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_purchase_approvals_tenant_status
  ON purchase_approval_requests (tenant_id, status, created_at DESC);

ALTER TABLE purchase_orders ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (
  approval_status IN ('approved', 'pending_owner', 'rejected')
);

CREATE TABLE IF NOT EXISTS fixed_assets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  asset_tag TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Equipment',
  serial_number TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  purchase_date TEXT NOT NULL,
  purchase_cost_kes INTEGER NOT NULL CHECK (purchase_cost_kes >= 0),
  salvage_value_kes INTEGER NOT NULL DEFAULT 0 CHECK (salvage_value_kes >= 0),
  useful_life_months INTEGER NOT NULL DEFAULT 60 CHECK (useful_life_months >= 1 AND useful_life_months <= 600),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'disposed')),
  next_maintenance_date TEXT,
  warranty_expiry_date TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, asset_tag)
);

CREATE INDEX IF NOT EXISTS idx_fixed_assets_tenant_status
  ON fixed_assets (tenant_id, status, created_at DESC);

-- B4. Staff Leave Requests & Employment Contract / Document Records
CREATE TABLE IF NOT EXISTS staff_leave_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  leave_type TEXT NOT NULL CHECK (leave_type IN ('annual', 'sick', 'compassionate', 'maternity', 'paternity', 'unpaid')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  days_count INTEGER NOT NULL CHECK (days_count >= 1 AND days_count <= 365),
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reviewed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_staff_leave_tenant_status
  ON staff_leave_requests (tenant_id, status, start_date DESC);

CREATE TABLE IF NOT EXISTS staff_documents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL CHECK (
    doc_type IN ('employment_contract', 'national_id', 'tax_pin', 'food_handler_cert', 'license', 'other')
  ),
  title TEXT NOT NULL,
  document_ref TEXT NOT NULL DEFAULT '',
  issued_date TEXT,
  expiry_date TEXT,
  file_url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  uploaded_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_staff_docs_tenant_staff
  ON staff_documents (tenant_id, staff_id, expiry_date ASC);
