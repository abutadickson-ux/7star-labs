-- ============================================================================
-- 7Star Universal Autonomous Business OS — Migration 0016 (Phase 15: Multi-Industry)
--   #1 Industry Operating Mode on Tenants:
--        'hospitality' | 'retail_pharmacy' | 'salon_clinic' | 'fleet_property'
--   #2 Retail & Pharmacy Batch/Lot + Expiry Date FEFO Ledger (stock_lot_batches)
--   #3 Salon, Spa, Medical & Dental Specialist Appointments (service_appointments)
--   #4 Car Hire, Safari Fleet & Real Estate Units + Date-Range Bookings
--      (bookable_assets + asset_bookings)
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE tenants ADD COLUMN industry_mode TEXT NOT NULL DEFAULT 'hospitality'
  CHECK (industry_mode IN ('hospitality', 'retail_pharmacy', 'salon_clinic', 'fleet_property'));

CREATE TABLE IF NOT EXISTS stock_lot_batches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  batch_number TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  initial_qty INTEGER NOT NULL CHECK (initial_qty >= 1),
  remaining_qty INTEGER NOT NULL CHECK (remaining_qty >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'depleted', 'expired_quarantined')
  ),
  supplier_ref TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, stock_item_id, batch_number)
);

CREATE INDEX IF NOT EXISTS idx_lot_batches_expiry
  ON stock_lot_batches (tenant_id, status, expiry_date ASC);

CREATE TABLE IF NOT EXISTS service_appointments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  appointment_ref TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_phone TEXT NOT NULL,
  service_menu_item_id TEXT REFERENCES menu_items(id) ON DELETE SET NULL,
  service_name TEXT NOT NULL,
  price_kes INTEGER NOT NULL CHECK (price_kes >= 50),
  specialist_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  specialist_name TEXT NOT NULL,
  room_or_chair TEXT NOT NULL DEFAULT 'Chair 1',
  appointment_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  duration_mins INTEGER NOT NULL DEFAULT 45 CHECK (duration_mins BETWEEN 10 AND 600),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (
    status IN ('scheduled', 'in_progress', 'completed', 'cancelled', 'no_show')
  ),
  linked_order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, appointment_ref)
);

CREATE INDEX IF NOT EXISTS idx_appointments_schedule
  ON service_appointments (tenant_id, appointment_date, specialist_name, status);

CREATE TABLE IF NOT EXISTS bookable_assets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  asset_code TEXT NOT NULL,
  name TEXT NOT NULL,
  asset_category TEXT NOT NULL DEFAULT 'vehicle' CHECK (
    asset_category IN ('vehicle', 'safari_package', 'property_unit', 'equipment')
  ),
  rate_kes INTEGER NOT NULL CHECK (rate_kes >= 50),
  rate_unit TEXT NOT NULL DEFAULT 'per_day' CHECK (
    rate_unit IN ('per_day', 'per_night', 'per_month', 'fixed')
  ),
  status TEXT NOT NULL DEFAULT 'available' CHECK (
    status IN ('available', 'booked', 'maintenance', 'inactive')
  ),
  service_due_date TEXT NOT NULL DEFAULT '',
  specs_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, asset_code)
);

CREATE INDEX IF NOT EXISTS idx_bookable_assets_tenant
  ON bookable_assets (tenant_id, status, asset_category);

CREATE TABLE IF NOT EXISTS asset_bookings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  booking_ref TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES bookable_assets(id) ON DELETE RESTRICT,
  client_name TEXT NOT NULL,
  client_phone TEXT NOT NULL,
  client_id_number TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  units_count INTEGER NOT NULL DEFAULT 1 CHECK (units_count >= 1),
  total_kes INTEGER NOT NULL CHECK (total_kes >= 50),
  deposit_paid_kes INTEGER NOT NULL DEFAULT 0 CHECK (deposit_paid_kes >= 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (
    status IN ('reserved', 'active_checked_out', 'returned_closed', 'cancelled')
  ),
  linked_order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, booking_ref)
);

CREATE INDEX IF NOT EXISTS idx_asset_bookings_dates
  ON asset_bookings (tenant_id, asset_id, status, start_date, end_date);
