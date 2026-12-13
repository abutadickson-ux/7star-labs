-- ============================================================================
-- 7Star Master Business OS — Migration 0017 (Phase 16: Odoo-Killer Master Suite)
--   1. B2B Quotes, Proforma Invoices, Installments & Debt Chaser
--      (b2b_invoices, b2b_invoice_lines, b2b_invoice_payments)
--   2. Multi-Branch Group Rollup & Store-to-Counter / Inter-Branch Transfers
--      (tenants.parent_group_id, tenants.branch_label, stock_locations,
--       stock_location_balances, stock_transfers)
--   3. CPA Double-Entry Accounting & Bank / M-Pesa Statement Reconciliation
--      (statement_reconciliations, statement_reconciliation_lines)
--   4. Product Variants, Pack-Breaking (Box -> Strip -> Single) & Batch Prep
--      (product_variants, batch_production_runs)
--   5. Client Sales Deals & Follow-Up Pipeline (crm_deals)
--   6. Owner-Approved 1-Tap M-Pesa B2C Payouts (b2c_payouts)
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE tenants ADD COLUMN parent_group_id TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN branch_label TEXT NOT NULL DEFAULT 'Main Branch';

CREATE INDEX IF NOT EXISTS idx_tenants_parent_group
  ON tenants (parent_group_id) WHERE parent_group_id != '';

-- 1. B2B Quotes, Proformas & Credit Invoices (Accounts Receivable)
CREATE TABLE IF NOT EXISTS b2b_invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  doc_number TEXT NOT NULL,
  doc_type TEXT NOT NULL DEFAULT 'quote' CHECK (
    doc_type IN ('quote', 'proforma', 'credit_invoice')
  ),
  client_name TEXT NOT NULL,
  client_phone TEXT NOT NULL DEFAULT '',
  client_email TEXT NOT NULL DEFAULT '',
  client_kra_pin TEXT NOT NULL DEFAULT '',
  lpo_reference TEXT NOT NULL DEFAULT '',
  subtotal_kes INTEGER NOT NULL CHECK (subtotal_kes >= 0),
  vat_kes INTEGER NOT NULL DEFAULT 0 CHECK (vat_kes >= 0),
  total_kes INTEGER NOT NULL CHECK (total_kes >= 50),
  paid_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_kes >= 0),
  status TEXT NOT NULL DEFAULT 'draft_quote' CHECK (
    status IN ('draft_quote', 'sent', 'partial_paid', 'paid', 'cancelled')
  ),
  due_date TEXT NOT NULL,
  last_reminded_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, doc_number)
);

CREATE INDEX IF NOT EXISTS idx_b2b_invoices_due
  ON b2b_invoices (tenant_id, doc_type, status, due_date ASC);

CREATE TABLE IF NOT EXISTS b2b_invoice_lines (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES b2b_invoices(id) ON DELETE CASCADE,
  menu_item_id TEXT REFERENCES menu_items(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_price_kes INTEGER NOT NULL CHECK (unit_price_kes >= 1),
  line_total_kes INTEGER NOT NULL CHECK (line_total_kes >= 1)
);

CREATE INDEX IF NOT EXISTS idx_b2b_invoice_lines_inv
  ON b2b_invoice_lines (tenant_id, invoice_id);

CREATE TABLE IF NOT EXISTS b2b_invoice_payments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES b2b_invoices(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes >= 1),
  payment_method TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  recorded_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, idempotency_key)
);

-- 2. Internal Storerooms & Multi-Branch Stock Transfers
CREATE TABLE IF NOT EXISTS stock_locations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  location_type TEXT NOT NULL DEFAULT 'storeroom' CHECK (
    location_type IN ('storeroom', 'counter', 'kitchen', 'dispensary')
  ),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS stock_location_balances (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL REFERENCES stock_locations(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  qty INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (tenant_id, location_id, stock_item_id)
);

CREATE TABLE IF NOT EXISTS stock_transfers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  transfer_ref TEXT NOT NULL,
  transfer_scope TEXT NOT NULL DEFAULT 'internal_store' CHECK (
    transfer_scope IN ('internal_store', 'inter_branch')
  ),
  from_location_label TEXT NOT NULL,
  to_location_label TEXT NOT NULL,
  target_tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  transfer_qty INTEGER NOT NULL CHECK (transfer_qty >= 1),
  cost_value_kes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (
    status IN ('pending', 'completed', 'cancelled')
  ),
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, transfer_ref)
);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_tenant
  ON stock_transfers (tenant_id, created_at DESC);

-- 3. Bank & M-Pesa Statement Auto-Reconciliation Runs
CREATE TABLE IF NOT EXISTS statement_reconciliations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  recon_ref TEXT NOT NULL,
  statement_source TEXT NOT NULL DEFAULT 'mpesa_till',
  total_lines INTEGER NOT NULL DEFAULT 0,
  matched_lines INTEGER NOT NULL DEFAULT 0,
  unmatched_lines INTEGER NOT NULL DEFAULT 0,
  matched_amount_kes INTEGER NOT NULL DEFAULT 0,
  unmatched_amount_kes INTEGER NOT NULL DEFAULT 0,
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, recon_ref)
);

CREATE TABLE IF NOT EXISTS statement_reconciliation_lines (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reconciliation_id TEXT NOT NULL REFERENCES statement_reconciliations(id) ON DELETE CASCADE,
  external_ref TEXT NOT NULL,
  statement_amount_kes INTEGER NOT NULL,
  match_status TEXT NOT NULL CHECK (
    match_status IN ('matched', 'amount_mismatch', 'unmatched_in_books')
  ),
  matched_source TEXT NOT NULL DEFAULT '',
  book_amount_kes INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT ''
);

-- 4. Product Variants / Pack-Breaking & Batch Production Runs
CREATE TABLE IF NOT EXISTS product_variants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  variant_label TEXT NOT NULL,
  sku TEXT NOT NULL,
  barcode TEXT NOT NULL DEFAULT '',
  deplete_stock_qty INTEGER NOT NULL CHECK (deplete_stock_qty >= 1),
  price_kes INTEGER NOT NULL CHECK (price_kes >= 50),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, sku)
);

CREATE TABLE IF NOT EXISTS batch_production_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  batch_ref TEXT NOT NULL,
  input_stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  consumed_qty INTEGER NOT NULL CHECK (consumed_qty >= 1),
  output_stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  produced_qty INTEGER NOT NULL CHECK (produced_qty >= 1),
  transferred_cost_kes INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, batch_ref)
);

-- 5. Built-In Client Sales Deals & Follow-Up Pipeline
CREATE TABLE IF NOT EXISTS crm_deals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_ref TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_phone TEXT NOT NULL,
  title TEXT NOT NULL,
  expected_value_kes INTEGER NOT NULL CHECK (expected_value_kes >= 0),
  stage TEXT NOT NULL DEFAULT 'new_inquiry' CHECK (
    stage IN ('new_inquiry', 'quote_sent', 'negotiation', 'deposit_paid', 'won', 'lost')
  ),
  follow_up_date TEXT NOT NULL DEFAULT '',
  linked_invoice_id TEXT REFERENCES b2b_invoices(id) ON DELETE SET NULL,
  owner_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, deal_ref)
);

CREATE INDEX IF NOT EXISTS idx_crm_deals_stage
  ON crm_deals (tenant_id, stage, follow_up_date ASC);

-- 6. Owner-Approved 1-Tap M-Pesa B2C Payouts
CREATE TABLE IF NOT EXISTS b2c_payouts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  payout_ref TEXT NOT NULL,
  payout_type TEXT NOT NULL CHECK (
    payout_type IN ('payroll_run', 'supplier_bill', 'adhoc_vendor')
  ),
  source_record_id TEXT NOT NULL DEFAULT '',
  recipient_name TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes >= 10),
  status TEXT NOT NULL CHECK (
    status IN ('queued_approval', 'disbursed', 'failed')
  ),
  mode TEXT NOT NULL CHECK (
    mode IN ('daraja_b2c_live', 'ledger_recorded')
  ),
  mpesa_conversation_id TEXT NOT NULL DEFAULT '',
  approved_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_b2c_payouts_tenant
  ON b2c_payouts (tenant_id, created_at DESC);
