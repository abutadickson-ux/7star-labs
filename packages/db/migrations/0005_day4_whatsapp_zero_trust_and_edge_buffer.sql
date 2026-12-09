-- ============================================================================
-- 0005_day4_whatsapp_zero_trust_and_edge_buffer.sql
-- Day 4: Zero-Trust WhatsApp Edge Ingress, Gemini 4 Stateful Continuity,
--        Atomic AI Rate-Limit Counters, BSUID Privacy & Human Takeover Inbox
-- ============================================================================

-- 1. Allow per-tenant or platform-sealed `gemini_api_key` in AES-256-GCM vault
ALTER TABLE platform.credential_vault
  DROP CONSTRAINT IF EXISTS credential_vault_secret_kind_check;

ALTER TABLE platform.credential_vault
  ADD CONSTRAINT credential_vault_secret_kind_check CHECK (secret_kind IN (
    'meta_whatsapp_token',
    'meta_app_secret',
    'daraja_consumer_key',
    'daraja_consumer_secret',
    'daraja_passkey',
    'stripe_secret_key',
    'stripe_webhook_secret',
    'paypal_client_id',
    'paypal_client_secret',
    'paypal_webhook_id',
    'google_wallet_service_account_json',
    'gemini_api_key'
  ));

-- 2. Enhance hospitality.wa_threads with Meta v26 BSUID, Gemini 4 previous_interaction_id & Takeover attribution
ALTER TABLE hospitality.wa_threads
  ADD COLUMN IF NOT EXISTS bsuid TEXT,
  ADD COLUMN IF NOT EXISTS last_gemini_interaction_id TEXT,
  ADD COLUMN IF NOT EXISTS human_takeover_by_principal_id TEXT REFERENCES platform.principals(id),
  ADD COLUMN IF NOT EXISTS escalation_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_hospitality_wa_threads_tenant_updated
  ON hospitality.wa_threads (tenant_id, updated_at DESC);

-- 3. Enhance hospitality.wa_messages with structured type, tool call audit & risk score
ALTER TABLE hospitality.wa_messages
  ADD COLUMN IF NOT EXISTS message_type TEXT NOT NULL DEFAULT 'text'
    CHECK (message_type IN ('text', 'template', 'interactive', 'audio', 'system_notice')),
  ADD COLUMN IF NOT EXISTS tool_calls_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS risk_score INTEGER NOT NULL DEFAULT 0
    CHECK (risk_score BETWEEN 0 AND 100);

CREATE INDEX IF NOT EXISTS idx_hospitality_wa_messages_thread_created
  ON hospitality.wa_messages (tenant_id, thread_id, created_at ASC);

-- 4. Atomic Per-Tenant & Per-Sender AI Turn Rate-Limit Counters (Anti-DoS / Anti-Wallet-Drain)
CREATE TABLE IF NOT EXISTS hospitality.ai_turn_counters (
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  bucket_kind TEXT NOT NULL CHECK (bucket_kind IN ('tenant_minute', 'tenant_day', 'sender_minute')),
  bucket_key TEXT NOT NULL,
  turn_count INTEGER NOT NULL DEFAULT 0 CHECK (turn_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, bucket_kind, bucket_key)
);

ALTER TABLE hospitality.ai_turn_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE hospitality.ai_turn_counters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_tenant_isolation ON hospitality.ai_turn_counters;
CREATE POLICY rls_tenant_isolation ON hospitality.ai_turn_counters
  USING ((SELECT platform.is_hq_admin()) OR tenant_id = (SELECT platform.current_tenant_id()))
  WITH CHECK ((SELECT platform.is_hq_admin()) OR tenant_id = (SELECT platform.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON hospitality.ai_turn_counters TO sevenstar_tenant_app;

-- 5. Durable Edge Webhook Ingress Buffer (Zero-SPOF Meta/Stripe/Daraja Buffering)
CREATE TABLE IF NOT EXISTS platform.edge_webhook_inbox (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('meta_whatsapp', 'daraja', 'stripe')),
  routing_key TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  signature_header TEXT NOT NULL DEFAULT '',
  raw_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'buffered'
    CHECK (status IN ('buffered', 'processed', 'failed_retryable', 'quarantined')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT NOT NULL DEFAULT '',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_platform_edge_inbox_status
  ON platform.edge_webhook_inbox (status, received_at ASC);

GRANT SELECT, INSERT, UPDATE ON platform.edge_webhook_inbox TO sevenstar_tenant_app;
