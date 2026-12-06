-- R3 Phase 7 chat (Plan 2026-12-06): in-app conversation between the two
-- parties of an order (post-based OR private-request). v1 scope: one
-- conversation per order, participants = buyer + runner only (no free
--全站私訊 — smallest abuse surface). Settled/cancelled orders become
-- read-only at the route level.
--
-- Realtime: new messages broadcast via RealtimeHub (scope 'message').
-- Notifications: in-app rows via the existing notifications table
-- (post-bound orders keep the outbox — private-request orders skip it,
-- same rule as order_update).

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders (id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id),
  sender_id TEXT NOT NULL REFERENCES user (id),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (conversation_id, created_at);
