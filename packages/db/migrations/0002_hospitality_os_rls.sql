-- ============================================================================
-- 0002_hospitality_os_rls.sql
-- Product #1: 7Star Hospitality & WhatsApp Concierge OS (Single DB + Strict RLS)
-- ============================================================================

CREATE TABLE IF NOT EXISTS hospitality.tenants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES hq.clients(id) ON DELETE RESTRICT,
  slug TEXT NOT NULL UNIQUE,
  business_name TEXT NOT NULL,
  location TEXT NOT NULL,
  custom_hostname TEXT NOT NULL UNIQUE,
  domain_status TEXT NOT NULL DEFAULT 'pending_dns' CHECK (domain_status IN ('pending_dns', 'active', 'failed')),
  timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
  currency TEXT NOT NULL DEFAULT 'KES',
  brand_accent TEXT NOT NULL DEFAULT '#DC2626',
  mpesa_shortcode TEXT NOT NULL DEFAULT '',
  mpesa_webhook_secret_sha256 TEXT NOT NULL,
  whatsapp_phone_number_id TEXT,
  whatsapp_verify_token TEXT NOT NULL,
  door_qr_hmac_secret TEXT NOT NULL,
  google_review_url TEXT NOT NULL DEFAULT '',
  kitchen_open BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hospitality_wa_phone_id
  ON hospitality.tenants (whatsapp_phone_number_id)
  WHERE whatsapp_phone_number_id IS NOT NULL AND btrim(whatsapp_phone_number_id) <> '';

CREATE TABLE IF NOT EXISTS hospitality.tenant_quotas (
  tenant_id TEXT PRIMARY KEY REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  plan_tier TEXT NOT NULL DEFAULT 'growth' CHECK (plan_tier IN ('starter', 'growth', 'enterprise')),
  max_ai_turns_per_min INTEGER NOT NULL DEFAULT 60 CHECK (max_ai_turns_per_min BETWEEN 5 AND 5000),
  max_ai_turns_per_day INTEGER NOT NULL DEFAULT 10000 CHECK (max_ai_turns_per_day BETWEEN 100 AND 500000),
  daily_broadcast_limit INTEGER NOT NULL DEFAULT 5 CHECK (daily_broadcast_limit BETWEEN 0 AND 100),
  is_throttled BOOLEAN NOT NULL DEFAULT FALSE,
  throttle_reason TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hospitality.staff_memberships (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL REFERENCES platform.principals(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('venue_owner', 'manager', 'cashier', 'bartender', 'kitchen', 'dj', 'host')),
  station_scope TEXT CHECK (station_scope IS NULL OR station_scope IN ('kitchen', 'bar', 'dj')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, principal_id),
  UNIQUE (tenant_id, username)
);

CREATE TABLE IF NOT EXISTS hospitality.venue_zones (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  tables_csv TEXT NOT NULL,
  min_spend_kes INTEGER NOT NULL DEFAULT 0 CHECK (min_spend_kes >= 0),
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hospitality.catalog_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  station TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'dj')),
  price_kes INTEGER NOT NULL CHECK (price_kes > 0),
  stock_qty INTEGER,
  available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_hospitality_catalog_avail ON hospitality.catalog_items (tenant_id, available, category);

CREATE TABLE IF NOT EXISTS hospitality.guests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  bsuid TEXT,
  full_name TEXT NOT NULL,
  vip_tier TEXT NOT NULL DEFAULT 'silver' CHECK (vip_tier IN ('silver', 'gold', 'platinum', 'diamond')),
  loyalty_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  lifetime_spend_kes BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_spend_kes >= 0),
  visit_count INTEGER NOT NULL DEFAULT 0 CHECK (visit_count >= 0),
  birthday_mmdd TEXT,
  marketing_opt_out BOOLEAN NOT NULL DEFAULT FALSE,
  marketing_opt_out_at TIMESTAMPTZ,
  ai_paused_until TIMESTAMPTZ,
  last_visit_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, phone_e164)
);

CREATE TABLE IF NOT EXISTS hospitality.orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  order_ref TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  table_label TEXT NOT NULL,
  guest_id TEXT REFERENCES hospitality.guests(id),
  guest_name TEXT NOT NULL,
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  paid_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_kes >= 0),
  status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (
    status IN ('pending_payment', 'paid', 'preparing', 'ready', 'dispatched', 'cancelled', 'refund_flagged')
  ),
  source_channel TEXT NOT NULL DEFAULT 'pos' CHECK (source_channel IN ('pos', 'whatsapp_ai', 'qr_web')),
  created_by_principal_id TEXT REFERENCES platform.principals(id),
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, order_ref),
  UNIQUE (tenant_id, idempotency_key),
  -- Hard Pay-First Invariant at PostgreSQL Engine Level:
  CONSTRAINT chk_hospitality_order_pay_first CHECK (
    status IN ('pending_payment', 'cancelled') OR paid_kes >= total_kes
  )
);
CREATE INDEX IF NOT EXISTS idx_hospitality_orders_tenant_created ON hospitality.orders (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS hospitality.order_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES hospitality.orders(id) ON DELETE CASCADE,
  catalog_item_id TEXT NOT NULL REFERENCES hospitality.catalog_items(id) ON DELETE RESTRICT,
  item_name_snapshot TEXT NOT NULL,
  station TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'dj')),
  unit_price_kes INTEGER NOT NULL CHECK (unit_price_kes > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total_kes INTEGER NOT NULL CHECK (line_total_kes = unit_price_kes * quantity)
);

CREATE TABLE IF NOT EXISTS hospitality.payment_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES hospitality.orders(id) ON DELETE RESTRICT,
  phone_e164 TEXT NOT NULL,
  expected_amount_kes INTEGER NOT NULL CHECK (expected_amount_kes > 0),
  paid_amount_kes INTEGER,
  provider_checkout_id TEXT NOT NULL UNIQUE,
  mpesa_receipt TEXT,
  result_code INTEGER,
  status TEXT NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'settled', 'failed', 'underpaid_rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hospitality.payment_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES hospitality.orders(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'refund_flag_note')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('mpesa_stk', 'mpesa_c2b', 'card_pdq', 'cash')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  provider_receipt TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, payment_method, provider_receipt)
);

CREATE TABLE IF NOT EXISTS hospitality.station_tickets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES hospitality.orders(id) ON DELETE CASCADE,
  station TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'dj')),
  table_label TEXT NOT NULL,
  items_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'preparing', 'ready', 'dispatched')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_id, station)
);
CREATE INDEX IF NOT EXISTS idx_hospitality_kds_fifo
  ON hospitality.station_tickets (tenant_id, station, status, created_at ASC);

CREATE TABLE IF NOT EXISTS hospitality.reservations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  reservation_code TEXT NOT NULL,
  zone_id TEXT NOT NULL REFERENCES hospitality.venue_zones(id) ON DELETE RESTRICT,
  guest_name TEXT NOT NULL,
  guest_phone TEXT NOT NULL,
  party_size INTEGER NOT NULL CHECK (party_size BETWEEN 1 AND 100),
  reservation_date DATE NOT NULL,
  time_slot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending_deposit', 'confirmed', 'seated', 'cancelled', 'no_show')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, reservation_code)
);

CREATE TABLE IF NOT EXISTS hospitality.wa_threads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  guest_name TEXT NOT NULL DEFAULT '',
  last_inbound_at TIMESTAMPTZ,
  ai_paused_until TIMESTAMPTZ,
  unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, phone_e164)
);

CREATE TABLE IF NOT EXISTS hospitality.wa_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES hospitality.wa_threads(id) ON DELETE CASCADE,
  external_message_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound_ai', 'outbound_human', 'outbound_broadcast')),
  body TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'received',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, external_message_id)
);

CREATE TABLE IF NOT EXISTS hospitality.wa_templates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  template_name TEXT NOT NULL,
  language_code TEXT NOT NULL DEFAULT 'en',
  category TEXT NOT NULL CHECK (category IN ('MARKETING', 'UTILITY')),
  body_text TEXT NOT NULL,
  meta_status TEXT NOT NULL DEFAULT 'approved' CHECK (meta_status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, template_name, language_code)
);

CREATE TABLE IF NOT EXISTS hospitality.wa_campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES hospitality.wa_templates(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  segment_type TEXT NOT NULL,
  total_recipients INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hospitality.blocked_senders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES hospitality.tenants(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  risk_score INTEGER NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
  trigger_excerpt TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, phone_e164)
);

-- ============================================================================
-- Mandatory PostgreSQL Engine-Level Tenant Isolation (FORCE ROW LEVEL SECURITY)
-- ============================================================================
ALTER TABLE hospitality.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE hospitality.tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_hospitality_tenants ON hospitality.tenants;
-- Wrap helper functions in (SELECT ...) so PostgreSQL caches via InitPlan once per statement (100x+ faster RLS)
CREATE POLICY rls_hospitality_tenants ON hospitality.tenants
  USING ((SELECT platform.is_hq_admin()) OR id = (SELECT platform.current_tenant_id()))
  WITH CHECK ((SELECT platform.is_hq_admin()) OR id = (SELECT platform.current_tenant_id()));

-- Ensure RLS filter column (tenant_id) is indexed on every child table lacking a leading tenant_id index
CREATE INDEX IF NOT EXISTS idx_hospitality_order_items_tenant_order ON hospitality.order_items (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_hospitality_payment_attempts_tenant_order ON hospitality.payment_attempts (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_hospitality_zones_tenant_sort ON hospitality.venue_zones (tenant_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_hospitality_campaigns_tenant_created ON hospitality.wa_campaigns (tenant_id, created_at DESC);

DO $$
DECLARE
  tbl TEXT;
  scoped_tables TEXT[] := ARRAY[
    'tenant_quotas',
    'staff_memberships',
    'venue_zones',
    'catalog_items',
    'guests',
    'orders',
    'order_items',
    'payment_attempts',
    'payment_ledger',
    'station_tickets',
    'reservations',
    'wa_threads',
    'wa_messages',
    'wa_templates',
    'wa_campaigns',
    'blocked_senders'
  ];
BEGIN
  FOREACH tbl IN ARRAY scoped_tables LOOP
    EXECUTE format('ALTER TABLE hospitality.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE hospitality.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rls_tenant_isolation ON hospitality.%I;', tbl);
    EXECUTE format(
      'CREATE POLICY rls_tenant_isolation ON hospitality.%I
         USING ((SELECT platform.is_hq_admin()) OR tenant_id = (SELECT platform.current_tenant_id()))
         WITH CHECK ((SELECT platform.is_hq_admin()) OR tenant_id = (SELECT platform.current_tenant_id()));',
      tbl
    );
  END LOOP;
END $$;
