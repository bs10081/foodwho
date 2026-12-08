-- R5: Telegram Mini App links, one-time bind tokens, and live message/widget tracking

CREATE TABLE IF NOT EXISTS telegram_links (
  user_id TEXT PRIMARY KEY REFERENCES user (id) ON DELETE CASCADE,
  telegram_user_id TEXT NOT NULL UNIQUE,
  chat_id TEXT,
  username TEXT,
  first_name TEXT,
  notify_enabled INTEGER NOT NULL DEFAULT 1,
  group_claim_mode TEXT NOT NULL DEFAULT 'confirm' CHECK (group_claim_mode IN ('quick', 'confirm')),
  linked_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tg_links_chat ON telegram_links (chat_id);

CREATE TABLE IF NOT EXISTS telegram_link_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('deep_link', 'email_otp')),
  target_tg_user_id TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tg_link_tokens_user ON telegram_link_tokens (user_id, created_at);

CREATE TABLE IF NOT EXISTS telegram_order_messages (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  render_mode TEXT NOT NULL DEFAULT 'card' CHECK (render_mode IN ('card', 'widget')),
  role TEXT NOT NULL CHECK (role IN ('buyer', 'runner')),
  last_status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (order_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_tg_order_msgs_order ON telegram_order_messages (order_id);

CREATE TABLE IF NOT EXISTS telegram_post_cards (
  inline_message_id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  shared_by_user_id TEXT REFERENCES user (id) ON DELETE SET NULL,
  render_mode TEXT NOT NULL DEFAULT 'card' CHECK (render_mode IN ('card', 'widget')),
  claim_mode TEXT NOT NULL DEFAULT 'confirm' CHECK (claim_mode IN ('quick', 'confirm')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tg_post_cards_post ON telegram_post_cards (post_id);
