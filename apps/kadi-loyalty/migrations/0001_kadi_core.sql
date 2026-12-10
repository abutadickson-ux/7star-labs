-- Consolidated baseline Kadi core schema (0001 + 0002 + 0003) for clean test/fresh bootstrap
CREATE TABLE IF NOT EXISTS merchants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  pass_salt TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  recovery_hash TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  c1 TEXT NOT NULL DEFAULT '#3b2314',
  c2 TEXT NOT NULL DEFAULT '#f4a823',
  fg TEXT NOT NULL DEFAULT '#ffffff',
  kind TEXT NOT NULL DEFAULT 'stamp',
  currency TEXT NOT NULL DEFAULT '£',
  stamp_goal INTEGER NOT NULL DEFAULT 10,
  stamp_min_spend INTEGER NOT NULL DEFAULT 0,
  spend_per_point INTEGER NOT NULL DEFAULT 100,
  point_goal INTEGER NOT NULL DEFAULT 100,
  silver_at INTEGER NOT NULL DEFAULT 500,
  gold_at INTEGER NOT NULL DEFAULT 1500,
  reward TEXT NOT NULL DEFAULT 'Free item',
  welcome_stamps INTEGER NOT NULL DEFAULT 0,
  staff_pin_hash TEXT NOT NULL,
  staff_pin_salt TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_programs_merchant ON programs(merchant_id);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id),
  token TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  birthday TEXT NOT NULL DEFAULT '',
  stamps INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  lifetime_points INTEGER NOT NULL DEFAULT 0,
  rewards_available INTEGER NOT NULL DEFAULT 0,
  rewards_redeemed INTEGER NOT NULL DEFAULT 0,
  visits INTEGER NOT NULL DEFAULT 0,
  last_visit INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customers_program ON customers(program_id, created_at);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  undone INTEGER NOT NULL DEFAULT 0,
  prev_stamps INTEGER,
  prev_points INTEGER,
  prev_lifetime INTEGER,
  prev_rewards INTEGER,
  prev_redeemed INTEGER,
  prev_visits INTEGER,
  prev_last_visit INTEGER,
  created_at INTEGER NOT NULL,
  client_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_tx_customer ON transactions(customer_id, id);
CREATE INDEX IF NOT EXISTS idx_tx_program ON transactions(program_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_client ON transactions(program_id, client_id) WHERE client_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
