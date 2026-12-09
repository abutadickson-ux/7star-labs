-- ============================================================================
-- 7Star Labs — Phase 7 Migration: Sovereign Agency Revenue Funnel on Cloudflare Edge
--   Eliminates external DuckDNS/n8n SPOF for 7starlabs.com & 7starlabs.com/pilot/
--   Tables:
--     1. agency_leads             (Blueprint & inbound website lead CRM)
--     2. agency_pilots            (KES 15,000 14-Day Paid Pilots & Retainers)
--     3. agency_onboarding_kits   (48-Hour Client Onboarding Launch Kits)
--     4. agency_payment_attempts  (Daraja STK Push + server-verified callbacks)
-- ============================================================================
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agency_leads (
  id TEXT PRIMARY KEY,
  lead_ref TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  business_name TEXT NOT NULL,
  industry TEXT NOT NULL DEFAULT 'other',
  stage TEXT NOT NULL DEFAULT 'new'
    CHECK (stage IN ('new', 'contacted', 'demo_booked', 'pilot_started', 'won', 'lost')),
  estimated_deal_kes INTEGER NOT NULL DEFAULT 49900 CHECK (estimated_deal_kes >= 0),
  follow_up_step INTEGER NOT NULL DEFAULT 0 CHECK (follow_up_step BETWEEN 0 AND 3),
  last_message TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'website_blueprint',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_agency_leads_created
  ON agency_leads(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agency_leads_phone
  ON agency_leads(phone_e164, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agency_leads_stage
  ON agency_leads(stage, created_at DESC);

CREATE TABLE IF NOT EXISTS agency_pilots (
  id TEXT PRIMARY KEY,
  pilot_ref TEXT NOT NULL UNIQUE,
  idempotency_key TEXT UNIQUE,
  owner_name TEXT NOT NULL,
  business_name TEXT NOT NULL,
  owner_phone_e164 TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  industry TEXT NOT NULL DEFAULT 'lounge',
  selected_tier TEXT NOT NULL
    CHECK (selected_tier IN ('Starter SME', 'Essential', 'Signature Hero', 'Royal Enterprise')),
  pilot_deposit_kes INTEGER NOT NULL DEFAULT 15000 CHECK (pilot_deposit_kes > 0),
  setup_fee_kes INTEGER NOT NULL CHECK (setup_fee_kes >= 0),
  monthly_retainer_kes INTEGER NOT NULL CHECK (monthly_retainer_kes > 0),
  payment_status TEXT NOT NULL DEFAULT 'pending_stk'
    CHECK (payment_status IN ('pending_stk', 'stk_sent', 'paid', 'active_retainer', 'failed', 'cancelled', 'refunded')),
  mpesa_receipt TEXT,
  paid_amount_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_kes >= 0),
  paid_at TEXT,
  onboarding_status TEXT NOT NULL DEFAULT 'awaiting_intake'
    CHECK (onboarding_status IN ('awaiting_intake', 'intake_submitted', 'provisioning', 'live')),
  next_billing_date TEXT NOT NULL,
  lead_id TEXT REFERENCES agency_leads(id) ON DELETE SET NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_agency_pilots_created
  ON agency_pilots(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agency_pilots_phone
  ON agency_pilots(owner_phone_e164, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agency_pilots_status
  ON agency_pilots(payment_status, created_at DESC);

CREATE TABLE IF NOT EXISTS agency_onboarding_kits (
  id TEXT PRIMARY KEY,
  pilot_id TEXT NOT NULL UNIQUE REFERENCES agency_pilots(id) ON DELETE CASCADE,
  pilot_ref TEXT NOT NULL UNIQUE,
  business_whatsapp TEXT NOT NULL,
  mpesa_till_or_paybill TEXT NOT NULL,
  hours_and_location TEXT NOT NULL,
  services_catalog TEXT NOT NULL,
  brand_notes TEXT NOT NULL DEFAULT '',
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS agency_payment_attempts (
  id TEXT PRIMARY KEY,
  pilot_id TEXT NOT NULL REFERENCES agency_pilots(id) ON DELETE CASCADE,
  pilot_ref TEXT NOT NULL,
  charge_type TEXT NOT NULL CHECK (charge_type IN ('pilot_deposit', 'monthly_retainer')),
  provider TEXT NOT NULL DEFAULT 'mpesa_daraja',
  mode TEXT NOT NULL DEFAULT 'daraja_live'
    CHECK (mode IN ('daraja_live', 'awaiting_daraja_config')),
  checkout_request_id TEXT NOT NULL UNIQUE,
  merchant_request_id TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  expected_amount_kes INTEGER NOT NULL CHECK (expected_amount_kes > 0),
  paid_amount_kes INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_kes >= 0),
  mpesa_receipt TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'initiated'
    CHECK (status IN ('initiated', 'settled', 'failed', 'cancelled', 'underpaid')),
  result_code INTEGER,
  result_desc TEXT NOT NULL DEFAULT '',
  raw_callback_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_agency_pay_attempts_pilot
  ON agency_payment_attempts(pilot_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agency_pay_receipt_unique
  ON agency_payment_attempts(mpesa_receipt)
  WHERE mpesa_receipt <> '';
