-- R3 Phase 2 fix (follow plan: accepted private requests join the orders
-- state machine). The orders table is rebuilt to make post_id NULLABLE and
-- add private_request_id + source. Same proven pattern as 0005/0008:
-- rebuild inside ONE transaction with PRAGMA defer_foreign_keys so the
-- child table order_events keeps referencing orders across the swap.
--
-- Mapping for private-request orders (see worker/orders/core.ts):
--   ask_buy  -> behaves like a 'request' post: buyer = sender, author = buyer
--   offer_run -> behaves like an 'offer' post: runner = sender, author = runner
-- so roleOf / cancelAllowed / isHostDecline work unchanged.
--
-- UNIQUE(post_id, buyer_id) is kept: SQLite treats NULL post_id as distinct,
-- so many private-request orders per buyer are allowed while post orders stay
-- one-per-buyer-per-post.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE orders__new (
  id TEXT PRIMARY KEY,
  post_id TEXT REFERENCES posts (id),
  private_request_id TEXT REFERENCES private_requests (id),
  source TEXT NOT NULL DEFAULT 'post' CHECK (source IN ('post','private_request')),
  buyer_id TEXT NOT NULL REFERENCES user (id),
  runner_id TEXT NOT NULL REFERENCES user (id),
  item_text TEXT,
  note TEXT,
  qty INTEGER NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 10),
  meal_price_est INTEGER CHECK (meal_price_est IS NULL OR meal_price_est BETWEEN 0 AND 100000),
  meal_price_actual INTEGER CHECK (meal_price_actual IS NULL OR meal_price_actual BETWEEN 0 AND 100000),
  fee_amount INTEGER NOT NULL DEFAULT 0 CHECK (fee_amount BETWEEN 0 AND 500),
  status TEXT NOT NULL DEFAULT 'accepted' CHECK (status IN
    ('requested','accepted','buying','bought','at_pickup','picked_up','settled','cancelled','expired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  legacy_ref TEXT,
  UNIQUE (post_id, buyer_id)
);

-- Copy existing rows (all are post orders: source defaults to 'post',
-- private_request_id stays NULL).
INSERT INTO orders__new
  (id, post_id, buyer_id, runner_id, item_text, note, qty,
   meal_price_est, meal_price_actual, fee_amount, status, created_at, updated_at, legacy_ref)
SELECT id, post_id, buyer_id, runner_id, item_text, note, qty,
       meal_price_est, meal_price_actual, fee_amount, status, created_at, updated_at, legacy_ref
FROM orders;

DROP TABLE orders;
ALTER TABLE orders__new RENAME TO orders;

CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders (buyer_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_runner ON orders (runner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_post ON orders (post_id);
CREATE INDEX IF NOT EXISTS idx_orders_private_request ON orders (private_request_id);

PRAGMA defer_foreign_keys = OFF;
