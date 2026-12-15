-- Tokenbar agent identity bindings, 15-minute one-time bind codes, and webhook dedupe
CREATE TABLE IF NOT EXISTS user_tokenbar_bindings (
  user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  tokenbar_address TEXT NOT NULL UNIQUE,
  share_with_group INTEGER NOT NULL DEFAULT 0,
  notify_enabled INTEGER NOT NULL DEFAULT 1,
  verified_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tokenbar_bind_codes (
  code TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  share_with_group INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokenbar_bind_codes_user ON tokenbar_bind_codes(user_id, expires_at);

CREATE TABLE IF NOT EXISTS tokenbar_inbound_dedupe (
  message_id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
);
