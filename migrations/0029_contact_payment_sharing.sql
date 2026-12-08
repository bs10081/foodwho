-- v0.7.0-beta opt-in encrypted payment & contact sharing (default OFF).
-- Encrypted JSON payload is protected via HKDF + AES-GCM (worker/crypto/vault.ts).
-- Per-order overrides are tri-state: NULL = follow user default, 1 = share, 0 = hide.
CREATE TABLE IF NOT EXISTS user_contact_payment (
  user_id TEXT PRIMARY KEY REFERENCES user (id) ON DELETE CASCADE,
  encrypted_payload TEXT NOT NULL,
  auto_share_payment INTEGER NOT NULL DEFAULT 0,
  auto_share_contact INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS order_info_shares (
  order_id TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  share_payment INTEGER,
  share_contact INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (order_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_order_info_shares_user ON order_info_shares (user_id, order_id);
