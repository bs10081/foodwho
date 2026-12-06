-- R3 private requests (Plan 2026-12-06, D4): one-to-one requests between
-- two users, both directions. A sends B "help me buy X" (ask_buy) or B
-- sends A "I am going to buy X, want in?" (offer_run).
--
-- v1 design decision: private requests have their OWN lifecycle
-- (pending -> accepted / declined / cancelled / expired) and do NOT join
-- the orders state machine. Reason: orders.post_id is NOT NULL and the
-- orders queries/state machine are deeply coupled to posts, so integrating
-- would require a risky orders rebuild. Accepted requests are coordinated
-- by the two parties directly, matching the platform's intermediary
-- (居間媒合, direct payment) positioning. Order integration can be added
-- later as a deliberate migration.
--
-- post_id is an OPTIONAL link to a public post (e.g. "I saw your post...").
-- fee_offered is the errand fee the sender offers (NTD, same cap as posts).
-- expires_at is when a pending request auto-expires (lazy evaluation on
-- read — no DO alarm in v1).

CREATE TABLE IF NOT EXISTS private_requests (
  id TEXT PRIMARY KEY,
  from_user_id TEXT NOT NULL REFERENCES user (id),
  to_user_id TEXT NOT NULL REFERENCES user (id),
  kind TEXT NOT NULL CHECK (kind IN ('ask_buy','offer_run')),
  body TEXT NOT NULL,
  post_id TEXT REFERENCES posts (id),
  fee_offered INTEGER,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','declined','cancelled','expired')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  responded_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pr_to ON private_requests (to_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pr_from ON private_requests (from_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pr_expiry ON private_requests (status, expires_at);
