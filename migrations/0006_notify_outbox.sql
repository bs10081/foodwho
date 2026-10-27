-- Correction round (DO/Queue reliability): a durable notification outbox.
-- Terminal-state transitions (offer closed / request expired) and join
-- notifications write a row here in the SAME D1 batch as the state change,
-- so a failed queue send can always be retried by the FeedChannel drain
-- instead of being lost. Deterministic ids (kind:post[:suffix]) make
-- redelivery duplicate-free. The consumer stamps delivered_at.
CREATE TABLE IF NOT EXISTS notify_outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  post_id TEXT NOT NULL REFERENCES posts (id),
  payload TEXT NOT NULL,           -- JSON queue message body
  created_at INTEGER NOT NULL,
  enqueued_at INTEGER,             -- last successful queue send stamp
  delivered_at INTEGER,            -- consumer finished the job (terminal)
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_undelivered ON notify_outbox (delivered_at, created_at);
