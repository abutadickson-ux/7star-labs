-- 7Star Enterprise Hospitality OS — Migration 0001
-- Normalized Multi-Tenant Schema with Immutability Triggers, Idempotency Constraints & Transactional Outbox

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  business_name TEXT NOT NULL,
  location TEXT NOT NULL,
  motto TEXT NOT NULL DEFAULT 'RELAX. EAT. DRINK. REPEAT',
  brand_accent TEXT NOT NULL DEFAULT '#DC2626',
  latitude REAL NOT NULL DEFAULT -1.2921,
  longitude REAL NOT NULL DEFAULT 36.8219,
  geofence_radius_m INTEGER NOT NULL DEFAULT 120 CHECK (geofence_radius_m BETWEEN 30 AND 500),
  timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
  currency TEXT NOT NULL DEFAULT 'KES',
  wallet_class_id TEXT NOT NULL DEFAULT '',
  door_qr_secret TEXT NOT NULL,
  kitchen_open INTEGER NOT NULL DEFAULT 1 CHECK (kitchen_open IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS staff_users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  username TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'venue_owner', 'manager', 'cashier', 'kitchen', 'bar', 'dj', 'bouncer')),
  station_scope TEXT CHECK (station_scope IS NULL OR station_scope IN ('kitchen', 'bar', 'dj')),
  password_hash TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, username)
);
CREATE INDEX IF NOT EXISTS idx_staff_tenant_role ON staff_users (tenant_id, role, active);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES staff_users(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  refresh_token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_staff_active ON auth_sessions (staff_id, revoked_at);

CREATE TABLE IF NOT EXISTS venue_zones (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity > 0),
  tables_csv TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS menu_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  sku TEXT NOT NULL,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  price_kes INTEGER NOT NULL CHECK (price_kes >= 50),
  station TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'dj')),
  available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
  updated_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_menu_tenant_cat ON menu_items (tenant_id, category, available);

CREATE TABLE IF NOT EXISTS guests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  phone_e164 TEXT NOT NULL,
  full_name TEXT NOT NULL,
  card_code TEXT NOT NULL,
  birth_date TEXT NOT NULL DEFAULT '',
  vip_tier TEXT NOT NULL DEFAULT 'bronze' CHECK (vip_tier IN ('bronze', 'silver', 'gold', 'diamond')),
  loyalty_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  loyalty_stamps INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_stamps >= 0),
  visits_count INTEGER NOT NULL DEFAULT 0 CHECK (visits_count >= 0),
  total_spend_kes INTEGER NOT NULL DEFAULT 0 CHECK (total_spend_kes >= 0),
  active_table_label TEXT NOT NULL DEFAULT '',
  referred_by TEXT NOT NULL DEFAULT '',
  ai_paused_until TEXT,
  last_checkin_day TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, phone_e164),
  UNIQUE (tenant_id, card_code)
);
CREATE INDEX IF NOT EXISTS idx_guests_tenant_points ON guests (tenant_id, loyalty_points DESC);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  order_ref TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  table_label TEXT NOT NULL,
  guest_id TEXT REFERENCES guests(id),
  guest_name TEXT NOT NULL,
  guest_phone TEXT NOT NULL DEFAULT '',
  subtotal_kes INTEGER NOT NULL CHECK (subtotal_kes >= 0),
  total_kes INTEGER NOT NULL CHECK (total_kes >= 0),
  paid_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_kes >= 0),
  status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment', 'paid', 'preparing', 'dispatched', 'refund_flagged', 'void')),
  mpesa_receipt TEXT,
  created_by_staff_id TEXT REFERENCES staff_users(id),
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, order_ref),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_time ON orders (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_status ON orders (tenant_id, status);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  item_name TEXT NOT NULL,
  station TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'dj')),
  unit_price_kes INTEGER NOT NULL CHECK (unit_price_kes > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total_kes INTEGER NOT NULL CHECK (line_total_kes = unit_price_kes * quantity),
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

CREATE TABLE IF NOT EXISTS payment_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('mpesa_stk', 'cash', 'card_pdq', 'manual_till', 'refund_flag', 'bar_credit_adjustment')),
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit', 'flag')),
  expected_amount_kes INTEGER NOT NULL CHECK (expected_amount_kes >= 0),
  amount_kes INTEGER NOT NULL CHECK (amount_kes >= 0),
  provider_receipt TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  verified_by_server INTEGER NOT NULL DEFAULT 1 CHECK (verified_by_server IN (0, 1)),
  actor_staff_id TEXT REFERENCES staff_users(id),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, provider_receipt),
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_ledger_tenant_time ON payment_ledger (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_order ON payment_ledger (order_id);

CREATE TRIGGER IF NOT EXISTS trg_payment_ledger_no_update
BEFORE UPDATE ON payment_ledger
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: payment_ledger rows cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_payment_ledger_no_delete
BEFORE DELETE ON payment_ledger
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_LEDGER: payment_ledger rows cannot be deleted');
END;

CREATE TABLE IF NOT EXISTS station_tickets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_ref TEXT NOT NULL,
  station TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'dj')),
  table_label TEXT NOT NULL,
  items_summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'preparing', 'dispatched')),
  fifo_seq INTEGER NOT NULL,
  dispatched_by_staff_id TEXT REFERENCES staff_users(id),
  dispatched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, order_id, station)
);
CREATE INDEX IF NOT EXISTS idx_tickets_fifo ON station_tickets (tenant_id, station, status, fifo_seq ASC);

CREATE TABLE IF NOT EXISTS door_passes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  pass_code TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  guest_phone TEXT NOT NULL DEFAULT '',
  event_name TEXT NOT NULL,
  party_size INTEGER NOT NULL DEFAULT 1 CHECK (party_size > 0),
  booth_code TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'checked_in', 'revoked', 'expired')),
  issued_by_staff_id TEXT REFERENCES staff_users(id),
  checked_in_by_staff_id TEXT REFERENCES staff_users(id),
  checked_in_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, pass_code)
);
CREATE INDEX IF NOT EXISTS idx_door_passes_tenant_status ON door_passes (tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS door_scans (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  scanned_code TEXT NOT NULL,
  scan_type TEXT NOT NULL CHECK (scan_type IN ('card', 'pass')),
  token_mode TEXT NOT NULL CHECK (token_mode IN ('rotating', 'wallet_signed', 'pass_signed', 'legacy')),
  verification_status TEXT NOT NULL,
  admitted INTEGER NOT NULL CHECK (admitted IN (0, 1)),
  guest_id TEXT REFERENCES guests(id),
  guest_name TEXT NOT NULL DEFAULT '',
  vip_tier TEXT NOT NULL DEFAULT '',
  points_awarded INTEGER NOT NULL DEFAULT 0,
  bouncer_staff_id TEXT REFERENCES staff_users(id),
  bouncer_label TEXT NOT NULL DEFAULT 'Main Gate',
  scanned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_door_scans_tenant_time ON door_scans (tenant_id, scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_door_scans_status ON door_scans (tenant_id, verification_status);

CREATE TABLE IF NOT EXISTS wallet_push_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  push_scope TEXT NOT NULL CHECK (push_scope IN ('test_guest', 'broadcast', 'individual')),
  trigger_type TEXT NOT NULL,
  target_phone TEXT NOT NULL DEFAULT '',
  header_text TEXT NOT NULL,
  body_text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'skipped_no_wallet', 'dry_run', 'error')),
  actor_staff_id TEXT REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_push_quota ON wallet_push_log (tenant_id, push_scope, status, created_at DESC);

CREATE TABLE IF NOT EXISTS outbox_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  event_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT NOT NULL DEFAULT '',
  next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events (status, next_attempt_at ASC);
CREATE INDEX IF NOT EXISTS idx_outbox_tenant ON outbox_events (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  actor_staff_id TEXT REFERENCES staff_users(id),
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_time ON audit_log (tenant_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT: audit_log rows cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT: audit_log rows cannot be deleted');
END;
