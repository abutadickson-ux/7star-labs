-- ============================================================================
-- 7Star Enterprise Hospitality OS — Migration 0013 (Phase 11: ERP Phase 2)
--   #1 EAN/Case Barcodes on Raw Stock Items
--   #2 Suppliers, Purchase Orders (POs) & Barcode Goods Received Notes (GRNs)
--      with Weighted-Average Costing, Price-Creep Alerts & Input VAT Claim Tracking
--   #3 KRA eTIMS OSCU Configuration (AES-256-GCM Sealed CMC Key) & Sequential
--      Fiscal Tax Invoices / Credit Notes
--   #4 Shift Z-Report Output VAT, Claimable Input VAT & Delivery Spend Columns
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE stock_items ADD COLUMN barcode TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_stock_items_barcode
  ON stock_items (tenant_id, barcode);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kra_pin TEXT NOT NULL DEFAULT '',
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, name)
);

CREATE INDEX IF NOT EXISTS idx_suppliers_tenant_active
  ON suppliers (tenant_id, active, name);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  po_number TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'partially_received', 'received', 'cancelled')
  ),
  expected_total_kes INTEGER NOT NULL DEFAULT 0 CHECK (expected_total_kes >= 0),
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, po_number)
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_tenant_status
  ON purchase_orders (tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id TEXT PRIMARY KEY,
  po_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  ordered_packs INTEGER NOT NULL CHECK (ordered_packs >= 1),
  received_packs INTEGER NOT NULL DEFAULT 0 CHECK (received_packs >= 0),
  agreed_pack_cost_kes INTEGER NOT NULL CHECK (agreed_pack_cost_kes >= 0),
  UNIQUE (po_id, stock_item_id)
);

CREATE TABLE IF NOT EXISTS goods_received_notes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  grn_number TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  po_id TEXT REFERENCES purchase_orders(id) ON DELETE SET NULL,
  supplier_invoice_ref TEXT NOT NULL DEFAULT '',
  supplier_etims_cu_no TEXT NOT NULL DEFAULT '',
  total_cost_kes INTEGER NOT NULL DEFAULT 0 CHECK (total_cost_kes >= 0),
  input_vat_kes INTEGER NOT NULL DEFAULT 0 CHECK (input_vat_kes >= 0),
  paid_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_kes >= 0),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (
    payment_status IN ('unpaid', 'partial', 'paid')
  ),
  price_creep_lines_count INTEGER NOT NULL DEFAULT 0,
  price_creep_total_kes INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  received_by_staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  received_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, grn_number)
);

CREATE INDEX IF NOT EXISTS idx_grn_tenant_created
  ON goods_received_notes (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS goods_received_lines (
  id TEXT PRIMARY KEY,
  grn_id TEXT NOT NULL REFERENCES goods_received_notes(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  stock_code TEXT NOT NULL,
  stock_name TEXT NOT NULL,
  barcode TEXT NOT NULL DEFAULT '',
  base_unit TEXT NOT NULL,
  pack_size INTEGER NOT NULL,
  received_packs INTEGER NOT NULL CHECK (received_packs >= 0),
  loose_units INTEGER NOT NULL DEFAULT 0 CHECK (loose_units >= 0),
  total_raw_qty_added INTEGER NOT NULL CHECK (total_raw_qty_added >= 1),
  prev_pack_cost_kes INTEGER NOT NULL DEFAULT 0,
  received_pack_cost_kes INTEGER NOT NULL CHECK (received_pack_cost_kes >= 0),
  new_weighted_pack_cost_kes INTEGER NOT NULL DEFAULT 0,
  price_creep_per_pack_kes INTEGER NOT NULL DEFAULT 0,
  line_total_cost_kes INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_grn_lines_grn
  ON goods_received_lines (tenant_id, grn_id);

CREATE TABLE IF NOT EXISTS tenant_etims_configs (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  kra_pin TEXT NOT NULL,
  bhf_id TEXT NOT NULL DEFAULT '00',
  device_serial TEXT NOT NULL DEFAULT '',
  cmc_key_sealed TEXT NOT NULL DEFAULT '',
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  oscu_base_url TEXT NOT NULL DEFAULT '',
  default_tax_type TEXT NOT NULL DEFAULT 'B' CHECK (default_tax_type IN ('A', 'B', 'C', 'D', 'E')),
  auto_fiscalize_paid_orders INTEGER NOT NULL DEFAULT 1 CHECK (auto_fiscalize_paid_orders IN (0, 1)),
  next_invoice_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_invoice_seq >= 1),
  updated_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS etims_fiscal_invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  order_ref TEXT NOT NULL,
  doc_type TEXT NOT NULL DEFAULT 'sale' CHECK (doc_type IN ('sale', 'credit_note')),
  invc_no INTEGER NOT NULL CHECK (invc_no >= 1),
  org_invc_no INTEGER NOT NULL DEFAULT 0,
  cu_invoice_number TEXT NOT NULL,
  seller_kra_pin TEXT NOT NULL,
  bhf_id TEXT NOT NULL DEFAULT '00',
  buyer_kra_pin TEXT NOT NULL DEFAULT '',
  buyer_name TEXT NOT NULL DEFAULT 'Walk-In Guest',
  payment_type_code TEXT NOT NULL DEFAULT '04',
  tax_type_code TEXT NOT NULL DEFAULT 'B',
  tax_rate_pct INTEGER NOT NULL DEFAULT 16,
  gross_amount_kes INTEGER NOT NULL,
  taxable_amount_kes INTEGER NOT NULL,
  vat_amount_kes INTEGER NOT NULL,
  oscu_status TEXT NOT NULL CHECK (
    oscu_status IN ('transmitted_oscu', 'queued_oscu', 'failed_oscu')
  ),
  rcpt_sign TEXT NOT NULL DEFAULT '',
  intrl_data TEXT NOT NULL DEFAULT '',
  sdc_id TEXT NOT NULL DEFAULT '',
  mrc_no TEXT NOT NULL DEFAULT '',
  qr_verification_url TEXT NOT NULL DEFAULT '',
  oscu_error TEXT NOT NULL DEFAULT '',
  raw_oscu_payload_json TEXT NOT NULL DEFAULT '{}',
  issued_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  transmitted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, invc_no),
  UNIQUE (tenant_id, order_id, doc_type)
);

CREATE INDEX IF NOT EXISTS idx_etims_invoices_tenant_created
  ON etims_fiscal_invoices (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_etims_invoices_status
  ON etims_fiscal_invoices (tenant_id, oscu_status);

ALTER TABLE shift_closes ADD COLUMN output_vat_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shift_closes ADD COLUMN input_vat_claimable_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shift_closes ADD COLUMN grn_deliveries_kes INTEGER NOT NULL DEFAULT 0;
