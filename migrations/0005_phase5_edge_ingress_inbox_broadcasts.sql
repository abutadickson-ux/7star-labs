-- ============================================================================
-- 7Star Enterprise Hospitality OS — Phase 5 Migration
--   #1 Zero-SPOF Cloudflare Edge Ingress + Durable Queue & Dead-Letter Replay
--   #2 Manager Portal "Human Takeover Inbox" (Unified Timeline & Live Reply)
--   #3 VIP Broadcast, Meta Template Registry & Birthday/Win-Back Automations
-- ============================================================================
PRAGMA foreign_keys = ON;

-- 1. Extend tenants with Meta Cloud API ingress & broadcast compliance settings
ALTER TABLE tenants ADD COLUMN whatsapp_phone_number_id TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN whatsapp_waba_id TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN whatsapp_verify_token TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN whatsapp_upstream_url TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN daily_broadcast_limit INTEGER NOT NULL DEFAULT 5;

-- Seed The Tribe Lounge production Edge Ingress settings (idempotent)
UPDATE tenants
SET whatsapp_phone_number_id = CASE WHEN whatsapp_phone_number_id = '' THEN '1365302496667215' ELSE whatsapp_phone_number_id END,
    whatsapp_upstream_url = CASE WHEN whatsapp_upstream_url = '' THEN 'https://sonnyai.duckdns.org/webhook/the-tribe/whatsapp' ELSE whatsapp_upstream_url END,
    whatsapp_verify_token = CASE WHEN whatsapp_verify_token = '' THEN '7star_tribe_' || lower(hex(randomblob(12))) ELSE whatsapp_verify_token END
WHERE id = 'tenant_the_tribe';

-- 2. Extend guests with inbox activity counters & strict marketing opt-out compliance
ALTER TABLE guests ADD COLUMN marketing_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (marketing_opt_out IN (0, 1));
ALTER TABLE guests ADD COLUMN marketing_opt_out_at TEXT;
ALTER TABLE guests ADD COLUMN last_message_at TEXT;
ALTER TABLE guests ADD COLUMN unread_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guests ADD COLUMN last_broadcast_at TEXT;

CREATE INDEX IF NOT EXISTS idx_guests_tenant_last_msg
  ON guests(tenant_id, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_guests_tenant_optout
  ON guests(tenant_id, marketing_opt_out, vip_tier);

-- 3. Zero-SPOF Cloudflare Edge Ingress Queue (atomic dedup + retry + dead-letter)
CREATE TABLE IF NOT EXISTS whatsapp_ingress_queue (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  external_message_id TEXT NOT NULL,
  sender_phone TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  message_type TEXT NOT NULL DEFAULT 'text',
  message_text TEXT NOT NULL DEFAULT '',
  raw_payload_json TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'forwarding', 'delivered', 'paused_for_human', 'opt_out_handled', 'dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 6,
  next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_http_status INTEGER,
  last_latency_ms INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, external_message_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_ingress_due
  ON whatsapp_ingress_queue(status, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_wa_ingress_tenant_created
  ON whatsapp_ingress_queue(tenant_id, created_at DESC);

-- 4. Unified WhatsApp Conversation Timeline for Human Takeover Inbox
CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  guest_id TEXT REFERENCES guests(id) ON DELETE SET NULL,
  phone_e164 TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('guest', 'ai_concierge', 'human_staff', 'broadcast', 'system')),
  staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  staff_name TEXT NOT NULL DEFAULT '',
  external_message_id TEXT NOT NULL DEFAULT '',
  message_type TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL,
  template_name TEXT NOT NULL DEFAULT '',
  delivery_status TEXT NOT NULL DEFAULT 'received'
    CHECK (delivery_status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed')),
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_wa_messages_thread
  ON whatsapp_messages(tenant_id, phone_e164, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wa_messages_tenant_created
  ON whatsapp_messages(tenant_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_messages_dedup
  ON whatsapp_messages(tenant_id, external_message_id)
  WHERE external_message_id != '';

-- 5. Zero-Markup Meta WhatsApp Templates Registry
CREATE TABLE IF NOT EXISTS whatsapp_templates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  template_name TEXT NOT NULL,
  language_code TEXT NOT NULL DEFAULT 'en',
  category TEXT NOT NULL DEFAULT 'MARKETING'
    CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION')),
  header_text TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL,
  footer_text TEXT NOT NULL DEFAULT 'Reply STOP to opt out',
  variables_json TEXT NOT NULL DEFAULT '["guest_name"]',
  meta_status TEXT NOT NULL DEFAULT 'approved'
    CHECK (meta_status IN ('approved', 'pending', 'rejected', 'draft')),
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, template_name, language_code)
);

CREATE INDEX IF NOT EXISTS idx_wa_templates_tenant
  ON whatsapp_templates(tenant_id, meta_status, updated_at DESC);

-- 6. VIP Broadcast Campaigns & Per-Guest Idempotent Recipients
CREATE TABLE IF NOT EXISTS whatsapp_campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  template_id TEXT REFERENCES whatsapp_templates(id) ON DELETE SET NULL,
  template_name TEXT NOT NULL,
  language_code TEXT NOT NULL DEFAULT 'en',
  segment_type TEXT NOT NULL
    CHECK (segment_type IN ('all_opted_in', 'vip_gold_diamond', 'high_spenders', 'inactive_winback', 'upcoming_birthdays', 'active_today')),
  segment_params_json TEXT NOT NULL DEFAULT '{}',
  rendered_preview TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sending'
    CHECK (status IN ('draft', 'scheduled', 'sending', 'completed', 'partial_failed', 'cancelled')),
  total_recipients INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_opt_out INTEGER NOT NULL DEFAULT 0,
  skipped_cooldown INTEGER NOT NULL DEFAULT 0,
  estimated_cost_kes INTEGER NOT NULL DEFAULT 0,
  delivery_mode TEXT NOT NULL DEFAULT 'sandbox_outbox'
    CHECK (delivery_mode IN ('meta_live', 'sandbox_outbox')),
  created_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE SET NULL,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_wa_campaigns_tenant_created
  ON whatsapp_campaigns(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS whatsapp_campaign_recipients (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES whatsapp_campaigns(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  guest_id TEXT REFERENCES guests(id) ON DELETE SET NULL,
  phone_e164 TEXT NOT NULL,
  guest_name TEXT NOT NULL DEFAULT '',
  variables_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'failed', 'skipped_opt_out', 'skipped_cooldown')),
  meta_message_id TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (campaign_id, phone_e164)
);

CREATE INDEX IF NOT EXISTS idx_wa_camp_recip_due
  ON whatsapp_campaign_recipients(status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_wa_camp_recip_campaign
  ON whatsapp_campaign_recipients(campaign_id, status);

-- 7. Automated Daily Birthday & Win-Back Rules
CREATE TABLE IF NOT EXISTS whatsapp_automation_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('birthday_vip', 'winback_inactive')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  template_name TEXT NOT NULL,
  trigger_days INTEGER NOT NULL DEFAULT 7,
  cooldown_days INTEGER NOT NULL DEFAULT 30,
  last_run_at TEXT,
  total_sent INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, rule_type)
);

-- Seed starter templates & automation rules for The Tribe Lounge only if tenant exists
INSERT OR IGNORE INTO whatsapp_templates (
  id, tenant_id, template_name, language_code, category, header_text, body_text, footer_text, variables_json, meta_status
)
SELECT
  'tpl_tribe_birthday', id, 'tribe_birthday_vip', 'en', 'MARKETING',
  'Happy Birthday VIP!',
  'Hey {{1}}! Celebrate your birthday week at The Tribe Lounge with a complimentary welcome cocktail & priority VIP booth booking. Reply BOOK to reserve your table!',
  'The Tribe Lounge • Reply STOP to opt out',
  '["guest_name"]',
  'approved'
FROM tenants WHERE id = 'tenant_the_tribe';

INSERT OR IGNORE INTO whatsapp_templates (
  id, tenant_id, template_name, language_code, category, header_text, body_text, footer_text, variables_json, meta_status
)
SELECT
  'tpl_tribe_winback', id, 'tribe_winback_vip', 'en', 'MARKETING',
  'We Miss You at The Tribe!',
  'Hey {{1}}, your VIP status ({{2}} tier • {{3}} pts) is waiting! Drop by this weekend for live decks, signature platters & chilled cocktails. Reply MENU or BOOK anytime.',
  'The Tribe Lounge • Reply STOP to opt out',
  '["guest_name","vip_tier","loyalty_points"]',
  'approved'
FROM tenants WHERE id = 'tenant_the_tribe';

INSERT OR IGNORE INTO whatsapp_templates (
  id, tenant_id, template_name, language_code, category, header_text, body_text, footer_text, variables_json, meta_status
)
SELECT
  'tpl_tribe_weekend', id, 'tribe_weekend_lineup', 'en', 'MARKETING',
  'VIP Weekend Lineup',
  'Hey {{1}}! Tonight at The Tribe Lounge: live DJ lineup from 8PM, chilled bottle packages & zero-wait VIP table ordering. Reply VIP to lock your booth early.',
  'The Tribe Lounge • Reply STOP to opt out',
  '["guest_name"]',
  'approved'
FROM tenants WHERE id = 'tenant_the_tribe';

INSERT OR IGNORE INTO whatsapp_automation_rules (
  id, tenant_id, rule_type, enabled, template_name, trigger_days, cooldown_days
)
SELECT 'auto_tribe_bday', id, 'birthday_vip', 0, 'tribe_birthday_vip', 7, 330
FROM tenants WHERE id = 'tenant_the_tribe';

INSERT OR IGNORE INTO whatsapp_automation_rules (
  id, tenant_id, rule_type, enabled, template_name, trigger_days, cooldown_days
)
SELECT 'auto_tribe_winback', id, 'winback_inactive', 0, 'tribe_winback_vip', 21, 30
FROM tenants WHERE id = 'tenant_the_tribe';
