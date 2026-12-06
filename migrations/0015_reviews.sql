-- R3 Phase 5 reviews (Plan 2026-12-06): mutual rating after an order is
-- settled. One review per direction per order (UNIQUE order_id+rater_id),
-- score 1-5, optional tags (JSON array) + comment. Reputation aggregates
-- are computed on read (no denormalized table in v1 — campus scale is small).
--
-- Only settled orders are reviewable — the route enforces that. Reviews are
-- public (order page + profile). A low-reputation hint badge is computed
-- client-side from avg + count.

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  rater_id TEXT NOT NULL REFERENCES user (id),
  ratee_id TEXT NOT NULL REFERENCES user (id),
  score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  tags TEXT,
  comment TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (order_id, rater_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_ratee ON reviews (ratee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_order ON reviews (order_id);
