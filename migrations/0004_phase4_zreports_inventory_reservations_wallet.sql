-- 7Star Enterprise Hospitality OS — Migration 0004 (Phase 4)
-- Tamper-Evident Chained Shift Z-Reports, Inventory Stock & Auto-86 Ledger,
-- VIP Table/Booth Reservations, Google Wallet Issuer Config & Domain Provisioning Status

PRAGMA foreign_keys = ON;

-- 1. Extend tenants with domain provisioning lifecycle & Google Wallet issuer ID
ALTER TABLE tenants ADD COLUMN domain_status TEXT NOT NULL DEFAULT 'pending_dns'
  CHECK (domain_status IN ('pending_dns', 'provisioning', 'active', 'failed'));
ALTER TABLE tenants ADD COLUMN wallet_issuer_id TEXT NOT NULL DEFAULT '';

-- Mark The Tribe Lounge subdomain active immediately (verified live on tribe.7starlabs.com)
UPDATE tenants
SET domain_status = 'active',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'tenant_the_tribe';

-- 2. Extend menu_items with optional real-time stock tracking & Auto-86 threshold
-- stock_qty NULL = unlimited (untracked); INTEGER >= 0 = strictly tracked bottle/plate inventory
ALTER TABLE menu_items ADD COLUMN stock_qty INTEGER CHECK (stock_qty IS NULL OR stock_qty >= 0);
ALTER TABLE menu_items ADD COLUMN low_stock_threshold INTEGER NOT NULL DEFAULT 3 CHECK (low_stock_threshold >= 0);

-- 3. Append-Only Inventory Movement Audit Ledger
CREATE TABLE IF NOT EXISTS inventory_movements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('sale', 'restock', 'wastage', 'adjustment', 'auto_86')),
  delta_qty INTEGER NOT NULL,
  qty_before INTEGER,
  qty_after INTEGER,
  reference_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  actor_staff_id TEXT REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_inv_movements_tenant_time ON inventory_movements (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inv_movements_item ON inventory_movements (tenant_id, menu_item_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_inventory_movements_no_update
BEFORE UPDATE ON inventory_movements
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_INVENTORY_LOG: inventory_movements rows cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_inventory_movements_no_delete
BEFORE DELETE ON inventory_movements
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_INVENTORY_LOG: inventory_movements rows cannot be deleted');
END;

-- 4. Cryptographically Chained End-of-Shift Financial Z-Reports (Immutable)
CREATE TABLE IF NOT EXISTS shift_closes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  shift_seq INTEGER NOT NULL CHECK (shift_seq > 0),
  shift_label TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  orders_total INTEGER NOT NULL DEFAULT 0 CHECK (orders_total >= 0),
  orders_paid INTEGER NOT NULL DEFAULT 0 CHECK (orders_paid >= 0),
  orders_unpaid INTEGER NOT NULL DEFAULT 0 CHECK (orders_unpaid >= 0),
  refund_flags_count INTEGER NOT NULL DEFAULT 0 CHECK (refund_flags_count >= 0),
  gross_settled_kes INTEGER NOT NULL DEFAULT 0 CHECK (gross_settled_kes >= 0),
  mpesa_verified_kes INTEGER NOT NULL DEFAULT 0 CHECK (mpesa_verified_kes >= 0),
  manual_till_kes INTEGER NOT NULL DEFAULT 0 CHECK (manual_till_kes >= 0),
  expected_cash_kes INTEGER NOT NULL DEFAULT 0 CHECK (expected_cash_kes >= 0),
  declared_cash_kes INTEGER NOT NULL DEFAULT 0 CHECK (declared_cash_kes >= 0),
  cash_variance_kes INTEGER NOT NULL DEFAULT 0,
  expected_pdq_kes INTEGER NOT NULL DEFAULT 0 CHECK (expected_pdq_kes >= 0),
  declared_pdq_kes INTEGER NOT NULL DEFAULT 0 CHECK (declared_pdq_kes >= 0),
  pdq_variance_kes INTEGER NOT NULL DEFAULT 0,
  door_admissions INTEGER NOT NULL DEFAULT 0 CHECK (door_admissions >= 0),
  door_rejections INTEGER NOT NULL DEFAULT 0 CHECK (door_rejections >= 0),
  avg_dispatch_seconds INTEGER NOT NULL DEFAULT 0 CHECK (avg_dispatch_seconds >= 0),
  notes TEXT NOT NULL DEFAULT '',
  prev_close_hash TEXT NOT NULL,
  close_hash TEXT NOT NULL,
  closed_by_staff_id TEXT NOT NULL REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, shift_seq),
  UNIQUE (tenant_id, close_hash)
);
CREATE INDEX IF NOT EXISTS idx_shift_closes_tenant_seq ON shift_closes (tenant_id, shift_seq DESC);

CREATE TRIGGER IF NOT EXISTS trg_shift_closes_no_update
BEFORE UPDATE ON shift_closes
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_Z_REPORT: shift_closes rows cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_shift_closes_no_delete
BEFORE DELETE ON shift_closes
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_Z_REPORT: shift_closes rows cannot be deleted');
END;

-- 5. VIP Table & Bottle-Service Booth Reservations
CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  reservation_code TEXT NOT NULL,
  guest_id TEXT REFERENCES guests(id),
  guest_name TEXT NOT NULL,
  guest_phone TEXT NOT NULL,
  zone_name TEXT NOT NULL,
  table_label TEXT NOT NULL DEFAULT '',
  reservation_date TEXT NOT NULL,
  time_slot TEXT NOT NULL,
  party_size INTEGER NOT NULL CHECK (party_size BETWEEN 1 AND 40),
  bottle_package TEXT NOT NULL DEFAULT '',
  deposit_required_kes INTEGER NOT NULL DEFAULT 0 CHECK (deposit_required_kes >= 0),
  deposit_paid_kes INTEGER NOT NULL DEFAULT 0 CHECK (deposit_paid_kes >= 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'seated', 'completed', 'cancelled', 'no_show')),
  door_pass_id TEXT REFERENCES door_passes(id),
  special_requests TEXT NOT NULL DEFAULT '',
  handled_by_staff_id TEXT REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, reservation_code)
);
CREATE INDEX IF NOT EXISTS idx_reservations_tenant_date ON reservations (tenant_id, reservation_date DESC, status);
