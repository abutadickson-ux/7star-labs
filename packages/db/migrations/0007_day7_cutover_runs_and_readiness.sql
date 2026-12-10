-- ============================================================================
-- 0007_day7_cutover_runs_and_readiness.sql
-- Day 7: Idempotent Split-Brain-to-Unified PostgreSQL Cutover Audit Ledger
-- ============================================================================

CREATE TABLE IF NOT EXISTS hq.cutover_migration_runs (
  id TEXT PRIMARY KEY,
  migration_key TEXT NOT NULL UNIQUE,
  source_label TEXT NOT NULL,
  imported_clients_count INTEGER NOT NULL CHECK (imported_clients_count >= 0),
  imported_tenants_count INTEGER NOT NULL CHECK (imported_tenants_count >= 0),
  imported_guests_count INTEGER NOT NULL CHECK (imported_guests_count >= 0),
  imported_orders_count INTEGER NOT NULL CHECK (imported_orders_count >= 0),
  declared_hq_ledger_kes BIGINT NOT NULL CHECK (declared_hq_ledger_kes >= 0),
  verified_hq_ledger_kes BIGINT NOT NULL CHECK (verified_hq_ledger_kes >= 0),
  declared_venue_ledger_kes BIGINT NOT NULL CHECK (declared_venue_ledger_kes >= 0),
  verified_venue_ledger_kes BIGINT NOT NULL CHECK (verified_venue_ledger_kes >= 0),
  parity_verified BOOLEAN NOT NULL CHECK (parity_verified = TRUE),
  executed_by_principal_id TEXT NOT NULL REFERENCES platform.principals(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_cutover_exact_shilling_parity CHECK (
    declared_hq_ledger_kes = verified_hq_ledger_kes
    AND declared_venue_ledger_kes = verified_venue_ledger_kes
  )
);
CREATE INDEX IF NOT EXISTS idx_hq_cutover_runs_created
  ON hq.cutover_migration_runs (created_at DESC);
