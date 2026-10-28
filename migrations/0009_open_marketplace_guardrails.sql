-- R1.5 guardrails (expand only): reporting, blocking, and abuse limits.
-- Everything here is additive: two new tables and their indexes. No
-- existing table, column, or child row is renamed or dropped.
--
-- reports: any signed-in user can report a post or another user. The
-- row is advisory for admins (a read-only listing under /settings). No
-- automated action is taken in R1.5. target_id has no FK on purpose:
-- kind decides whether it points at a posts.id or a user.id, and a
-- SQLite FK cannot be conditional on another column. The route layer
-- validates existence.
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('post', 'user')),
  target_id TEXT NOT NULL,
  reporter_id TEXT NOT NULL REFERENCES user (id),
  reason TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (reporter_id, kind, target_id)
);
CREATE INDEX IF NOT EXISTS idx_reports_recent ON reports (created_at DESC);
-- blocks: A blocks B. B stops seeing A's posts (feed and detail), and B
-- cannot join or help on A's posts. The reverse visibility rule (A also
-- stops seeing B's posts) is intentional: blocking should not require
-- the blocked party to cooperate.
CREATE TABLE IF NOT EXISTS blocks (
  user_id TEXT NOT NULL REFERENCES user (id),
  blocked_user_id TEXT NOT NULL REFERENCES user (id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, blocked_user_id)
);
