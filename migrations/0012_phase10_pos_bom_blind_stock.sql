-- ============================================================================
-- 7Star Enterprise Hospitality OS — Migration 0012 (Phase 10: POS & Stock ERP)
--   #1 Raw Liquid / Kitchen / Packaged Stock Items (ml, g, unit)
--   #2 Menu SKU -> Raw Stock Recipe Bill of Materials (BOM)
--   #3 Immutable Raw Stock Movements Ledger
--   #4 Anti-Theft Blind Closing Stock Counts & Line-Level Variance Forensics
--   #5 Shift Z-Report Recipe COGS & Stock Shrinkage Columns
-- ============================================================================
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS stock_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  station TEXT NOT NULL CHECK (station IN ('bar', 'kitchen', 'dj')),
  base_unit TEXT NOT NULL CHECK (base_unit IN ('ml', 'g', 'unit')),
  pack_size INTEGER NOT NULL DEFAULT 1 CHECK (pack_size >= 1),
  pack_cost_kes INTEGER NOT NULL DEFAULT 0 CHECK (pack_cost_kes >= 0),
  retail_value_per_pack_kes INTEGER NOT NULL DEFAULT 0 CHECK (retail_value_per_pack_kes >= 0),
  current_qty INTEGER NOT NULL DEFAULT 0,
  par_level_qty INTEGER NOT NULL DEFAULT 0 CHECK (par_level_qty >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_stock_items_tenant_station
  ON stock_items (tenant_id, station, active);

CREATE TABLE IF NOT EXISTS recipe_bom_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  qty_per_sale INTEGER NOT NULL CHECK (qty_per_sale >= 1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, menu_item_id, stock_item_id)
);

CREATE INDEX IF NOT EXISTS idx_recipe_bom_menu
  ON recipe_bom_items (tenant_id, menu_item_id);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN ('restock', 'sale_depletion', 'wastage', 'blind_count_reconcile', 'adjustment')
  ),
  delta_qty INTEGER NOT NULL,
  qty_before INTEGER NOT NULL,
  qty_after INTEGER NOT NULL,
  unit_cost_impact_kes INTEGER NOT NULL DEFAULT 0,
  reference_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  actor_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_created
  ON stock_movements (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_item
  ON stock_movements (tenant_id, stock_item_id, created_at DESC);

CREATE TABLE IF NOT EXISTS blind_stock_counts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  station TEXT NOT NULL CHECK (station IN ('bar', 'kitchen', 'dj', 'all')),
  shift_label TEXT NOT NULL,
  submitted_by_staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  submitted_by_name TEXT NOT NULL,
  submitted_by_role TEXT NOT NULL,
  items_counted INTEGER NOT NULL CHECK (items_counted >= 1),
  shortage_lines_count INTEGER NOT NULL DEFAULT 0,
  surplus_lines_count INTEGER NOT NULL DEFAULT 0,
  total_shortage_cost_kes INTEGER NOT NULL DEFAULT 0,
  total_shortage_retail_kes INTEGER NOT NULL DEFAULT 0,
  total_surplus_cost_kes INTEGER NOT NULL DEFAULT 0,
  reconciled_stock INTEGER NOT NULL DEFAULT 1 CHECK (reconciled_stock IN (0, 1)),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_blind_counts_tenant_created
  ON blind_stock_counts (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS blind_stock_count_lines (
  id TEXT PRIMARY KEY,
  count_id TEXT NOT NULL REFERENCES blind_stock_counts(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stock_item_id TEXT NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  stock_code TEXT NOT NULL,
  stock_name TEXT NOT NULL,
  station TEXT NOT NULL,
  base_unit TEXT NOT NULL,
  pack_size INTEGER NOT NULL,
  expected_qty INTEGER NOT NULL,
  counted_qty INTEGER NOT NULL,
  variance_qty INTEGER NOT NULL,
  variance_cost_kes INTEGER NOT NULL,
  variance_retail_kes INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_blind_count_lines_count
  ON blind_stock_count_lines (tenant_id, count_id);

ALTER TABLE shift_closes ADD COLUMN recipe_cogs_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shift_closes ADD COLUMN stock_shortage_cost_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shift_closes ADD COLUMN stock_shortage_retail_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shift_closes ADD COLUMN blind_counts_submitted INTEGER NOT NULL DEFAULT 0;
