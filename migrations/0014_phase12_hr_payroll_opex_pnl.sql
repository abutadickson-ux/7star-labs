-- ============================================================================
-- 7Star Enterprise Hospitality OS — Migration 0014 (Phase 12: ERP Phase 3)
--   #1 Geofenced Staff Shift Attendance (Anti-Buddy-Punch Haversine Verification)
--   #2 Staff Compensation Profiles (Salaried vs Casual Daily + Sales Commission)
--   #3 Kenyan Statutory Payroll Runs (KRA PAYE, SHIF 2.75%, NSSF 6%, AHL 1.5% + M-Pesa B2C)
--   #4 Operating Expenses (OPEX) Ledger with Claimable 16% Input VAT & Full P&L
-- ============================================================================
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_attendance_shifts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  staff_name TEXT NOT NULL,
  staff_role TEXT NOT NULL,
  station_scope TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'auto_closed')),
  clock_in_at TEXT NOT NULL,
  clock_out_at TEXT,
  worked_minutes INTEGER NOT NULL DEFAULT 0 CHECK (worked_minutes >= 0),
  clock_in_lat REAL,
  clock_in_lng REAL,
  distance_meters INTEGER,
  geofence_status TEXT NOT NULL DEFAULT 'gps_unavailable' CHECK (
    geofence_status IN ('verified_onsite', 'outside_geofence', 'gps_unavailable')
  ),
  device_label TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_attendance_tenant_staff_status
  ON staff_attendance_shifts (tenant_id, staff_id, status);

CREATE INDEX IF NOT EXISTS idx_attendance_tenant_clockin
  ON staff_attendance_shifts (tenant_id, clock_in_at DESC);

CREATE TABLE IF NOT EXISTS staff_comp_profiles (
  staff_id TEXT PRIMARY KEY REFERENCES staff_users(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employment_type TEXT NOT NULL DEFAULT 'monthly_salaried' CHECK (
    employment_type IN ('monthly_salaried', 'casual_daily')
  ),
  base_rate_kes INTEGER NOT NULL DEFAULT 0 CHECK (base_rate_kes >= 0),
  commission_bps INTEGER NOT NULL DEFAULT 0 CHECK (commission_bps >= 0 AND commission_bps <= 5000),
  mpesa_payout_phone TEXT NOT NULL DEFAULT '',
  kra_pin TEXT NOT NULL DEFAULT '',
  updated_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_staff_comp_tenant
  ON staff_comp_profiles (tenant_id);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  run_number TEXT NOT NULL,
  period_label TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'paid')),
  staff_count INTEGER NOT NULL DEFAULT 0,
  total_gross_kes INTEGER NOT NULL DEFAULT 0,
  total_paye_kes INTEGER NOT NULL DEFAULT 0,
  total_shif_kes INTEGER NOT NULL DEFAULT 0,
  total_nssf_employee_kes INTEGER NOT NULL DEFAULT 0,
  total_nssf_employer_kes INTEGER NOT NULL DEFAULT 0,
  total_ahl_employee_kes INTEGER NOT NULL DEFAULT 0,
  total_ahl_employer_kes INTEGER NOT NULL DEFAULT 0,
  total_net_pay_kes INTEGER NOT NULL DEFAULT 0,
  total_employer_cost_kes INTEGER NOT NULL DEFAULT 0,
  payment_ref TEXT NOT NULL DEFAULT '',
  paid_at TEXT,
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, run_number)
);

CREATE INDEX IF NOT EXISTS idx_payroll_runs_tenant_created
  ON payroll_runs (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payroll_run_lines (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  staff_name TEXT NOT NULL,
  staff_role TEXT NOT NULL,
  kra_pin TEXT NOT NULL DEFAULT '',
  mpesa_payout_phone TEXT NOT NULL DEFAULT '',
  employment_type TEXT NOT NULL,
  shifts_worked INTEGER NOT NULL DEFAULT 0,
  hours_worked REAL NOT NULL DEFAULT 0,
  attributed_sales_kes INTEGER NOT NULL DEFAULT 0,
  base_pay_kes INTEGER NOT NULL DEFAULT 0,
  commission_kes INTEGER NOT NULL DEFAULT 0,
  bonus_kes INTEGER NOT NULL DEFAULT 0,
  gross_pay_kes INTEGER NOT NULL DEFAULT 0,
  nssf_employee_kes INTEGER NOT NULL DEFAULT 0,
  nssf_employer_kes INTEGER NOT NULL DEFAULT 0,
  shif_employee_kes INTEGER NOT NULL DEFAULT 0,
  ahl_employee_kes INTEGER NOT NULL DEFAULT 0,
  ahl_employer_kes INTEGER NOT NULL DEFAULT 0,
  taxable_pay_kes INTEGER NOT NULL DEFAULT 0,
  paye_kes INTEGER NOT NULL DEFAULT 0,
  advance_deduction_kes INTEGER NOT NULL DEFAULT 0,
  net_pay_kes INTEGER NOT NULL DEFAULT 0,
  employer_total_cost_kes INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, staff_id)
);

CREATE INDEX IF NOT EXISTS idx_payroll_lines_run
  ON payroll_run_lines (tenant_id, run_id);

CREATE TABLE IF NOT EXISTS operating_expenses (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  expense_ref TEXT NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'rent',
      'utilities_power',
      'entertainment_dj',
      'security',
      'licenses_permits',
      'marketing',
      'repairs_maintenance',
      'cleaning_supplies',
      'transport_logistics',
      'other'
    )
  ),
  vendor_name TEXT NOT NULL,
  vendor_kra_pin TEXT NOT NULL DEFAULT '',
  vendor_etims_cu_no TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  amount_kes INTEGER NOT NULL CHECK (amount_kes >= 1),
  input_vat_kes INTEGER NOT NULL DEFAULT 0 CHECK (input_vat_kes >= 0),
  paid_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_kes >= 0),
  payment_method TEXT NOT NULL DEFAULT 'mpesa_stk',
  payment_ref TEXT NOT NULL DEFAULT '',
  payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('unpaid', 'partial', 'paid')),
  incurred_at TEXT NOT NULL,
  recorded_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, expense_ref)
);

CREATE INDEX IF NOT EXISTS idx_opex_tenant_incurred
  ON operating_expenses (tenant_id, incurred_at DESC);
