-- R2 orders core (expand only): unified orders + per-order event timeline,
-- plus an optional capacity column for offer runs. No rebuild, no rename,
-- no DROP. Old responses/claims rows stay exactly as they are - rollback of
-- behavior is a code rollback, the schema is kept.
-- (Comments here must never contain a semicolon - the migration runner
-- splits files on that character.)

ALTER TABLE posts ADD COLUMN capacity INTEGER;

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id),
  buyer_id TEXT NOT NULL REFERENCES user (id),
  -- offer runs: the runner is the post author from creation (B-1).
  -- request runs: the runner is the claimed helper (set at claim time).
  runner_id TEXT NOT NULL REFERENCES user (id),
  item_text TEXT,
  note TEXT,
  qty INTEGER NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 10),
  meal_price_est INTEGER CHECK (meal_price_est IS NULL OR meal_price_est BETWEEN 0 AND 100000),
  meal_price_actual INTEGER CHECK (meal_price_actual IS NULL OR meal_price_actual BETWEEN 0 AND 100000),
  -- meal-price CHECK keeps a 2x buffer over the historical price_est cap
  -- (100000) so backfill never silently drops a row. API-side validation
  -- uses the tighter MEAL_PRICE_MAX constant instead.
  fee_amount INTEGER NOT NULL DEFAULT 0 CHECK (fee_amount BETWEEN 0 AND 500),
  status TEXT NOT NULL DEFAULT 'accepted' CHECK (status IN
    ('requested','accepted','buying','bought','at_pickup','picked_up','settled','cancelled','expired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  legacy_ref TEXT,
  UNIQUE (post_id, buyer_id)
);
CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders (buyer_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_runner ON orders (runner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_post ON orders (post_id);

CREATE TABLE IF NOT EXISTS order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  type TEXT NOT NULL,
  actor_id TEXT,
  at INTEGER NOT NULL,
  data TEXT,
  FOREIGN KEY (actor_id) REFERENCES user (id)
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events (order_id, at);

-- Backfill 1: claims (request flow) into orders. Fixed legacy ids keep the
-- lineage traceable and verifiable. Values outside the new ranges are
-- down-loaded (price -> NULL, fee -> MIN cap) instead of dropped, and the
-- conflict target is the UNIQUE key only (never OR IGNORE, which would
-- also swallow CHECK violations silently).
INSERT INTO orders (id, post_id, buyer_id, runner_id, qty, meal_price_est, meal_price_actual, fee_amount, status, created_at, updated_at, legacy_ref)
SELECT 'legacy:claim:' || c.post_id, c.post_id, p.author_id, c.responder_id, 1,
       NULL, NULL,
       MIN(COALESCE(p.fee_offered, 0), 500),
       CASE WHEN p.status = 'cancelled' THEN 'cancelled' ELSE 'accepted' END,
       c.created_at, c.created_at, 'legacy:claim:' || c.post_id
FROM claims c JOIN posts p ON p.id = c.post_id
ON CONFLICT (post_id, buyer_id) DO NOTHING;

INSERT INTO order_events (id, order_id, type, actor_id, at, data)
SELECT 'legacy:claim:evt:' || c.post_id, 'legacy:claim:' || c.post_id, 'backfilled', NULL, c.created_at, '{"source":"claims"}'
FROM claims c
WHERE EXISTS (SELECT 1 FROM orders o WHERE o.id = 'legacy:claim:' || c.post_id)
ON CONFLICT (id) DO NOTHING;

-- Backfill 2: join responses into orders. help rows never become orders
-- (a raised hand only turns into an order via claim). Status mapping
-- follows post state truthfully (B-2): an offer that reached its cutoff is
-- 'closed', and its join rows were never promised a future transaction ->
-- 'expired'. A live offer keeps its joins 'accepted' (auto-accept parity).
INSERT INTO orders (id, post_id, buyer_id, runner_id, item_text, note, qty, meal_price_est, meal_price_actual, fee_amount, status, created_at, updated_at, legacy_ref)
SELECT 'legacy:res:' || r.id, r.post_id, r.user_id, p.author_id, r.item_text, r.note,
       MIN(MAX(r.qty, 1), 10),
       CASE WHEN r.price_est BETWEEN 0 AND 100000 THEN r.price_est ELSE NULL END,
       NULL,
       MIN(COALESCE(p.fee_offered, 0), 500),
       CASE
         WHEN p.status = 'cancelled' THEN 'cancelled'
         WHEN p.status = 'closed' THEN 'expired'
         WHEN p.status IN ('open','claimed') AND p.cutoff_at IS NOT NULL
              AND p.cutoff_at < CAST(strftime('%s','now') AS INTEGER) * 1000 THEN 'expired'
         ELSE 'accepted'
       END,
       r.created_at, r.created_at, 'legacy:res:' || r.id
FROM responses r JOIN posts p ON p.id = r.post_id
WHERE r.kind = 'join'
ON CONFLICT (post_id, buyer_id) DO NOTHING;

INSERT INTO order_events (id, order_id, type, actor_id, at, data)
SELECT 'legacy:res:evt:' || r.id, 'legacy:res:' || r.id, 'backfilled', NULL, r.created_at, '{"source":"responses.join"}'
FROM responses r
WHERE r.kind = 'join'
  AND EXISTS (SELECT 1 FROM orders o WHERE o.id = 'legacy:res:' || r.id)
ON CONFLICT (id) DO NOTHING;
