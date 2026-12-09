-- Stage 3: Per-tenant Plan Tier Quotas, Throttle Governance & AES-256-GCM Encrypted WhatsApp Token Vault

ALTER TABLE tenants ADD COLUMN plan_tier TEXT NOT NULL DEFAULT 'growth' CHECK (plan_tier IN ('starter', 'growth', 'enterprise'));
ALTER TABLE tenants ADD COLUMN max_ai_turns_per_min INTEGER NOT NULL DEFAULT 60;
ALTER TABLE tenants ADD COLUMN max_ai_turns_per_day INTEGER NOT NULL DEFAULT 10000;
ALTER TABLE tenants ADD COLUMN is_throttled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenants ADD COLUMN throttle_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN whatsapp_token_enc TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN whatsapp_token_updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_tenants_plan_status ON tenants (plan_tier, status);

-- Align flagship seeded enterprise tenant with PostgreSQL lr_tenant_quotas
UPDATE tenants
SET plan_tier = 'enterprise',
    max_ai_turns_per_min = 180,
    max_ai_turns_per_day = 50000
WHERE id = 'tenant_the_tribe';
