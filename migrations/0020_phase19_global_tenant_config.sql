-- ============================================================================
-- 7Star Master Business OS — Migration 0020
--   Phase 19 (A1): Global tenant configuration
--   Country, region, money minor-unit exponent, locale and tax settings per tenant.
--   Every existing tenant keeps today's Kenyan values (KES, exponent 0, 16% inclusive VAT).
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE tenants ADD COLUMN country_code TEXT NOT NULL DEFAULT 'KE';
ALTER TABLE tenants ADD COLUMN region TEXT NOT NULL DEFAULT 'africa';
ALTER TABLE tenants ADD COLUMN money_exponent INTEGER NOT NULL DEFAULT 0 CHECK (money_exponent BETWEEN 0 AND 3);
ALTER TABLE tenants ADD COLUMN locale TEXT NOT NULL DEFAULT 'en-KE';
ALTER TABLE tenants ADD COLUMN tax_label TEXT NOT NULL DEFAULT 'VAT';
ALTER TABLE tenants ADD COLUMN tax_rate_bps INTEGER NOT NULL DEFAULT 1600 CHECK (tax_rate_bps BETWEEN 0 AND 5000);
ALTER TABLE tenants ADD COLUMN tax_inclusive INTEGER NOT NULL DEFAULT 1 CHECK (tax_inclusive IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_tenants_country ON tenants (country_code, status);
