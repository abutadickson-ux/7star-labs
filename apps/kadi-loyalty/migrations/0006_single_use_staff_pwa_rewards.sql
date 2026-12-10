-- Kadi v2.4 — Staff-Only Single-Use Reward Nonces & Anti-Replay Ledger
-- Additive forward migration on Cloudflare D1 `kadi-db` (zero data loss)

-- 1. Cryptographic single-use nonce per customer (rotates immediately on every reward redemption)
ALTER TABLE customers ADD COLUMN reward_nonce TEXT NOT NULL DEFAULT '';

-- 2. Immutable anti-replay ledger of burned single-use reward nonces & 6-char claim codes ("scans once" enforcement)
CREATE TABLE IF NOT EXISTS used_reward_nonces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  nonce_hash TEXT NOT NULL UNIQUE,
  claim_code_hash TEXT NOT NULL DEFAULT '',
  redeemed_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_used_reward_nonces_prog ON used_reward_nonces(program_id, redeemed_at DESC);
CREATE INDEX IF NOT EXISTS idx_used_reward_claim_hash ON used_reward_nonces(program_id, claim_code_hash);
