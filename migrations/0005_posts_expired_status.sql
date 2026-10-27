-- Correction round B1/B2: give posts the persisted final status 'expired'
-- (written by the FeedChannel DO when an unclaimed request passes its
-- cutoff) while PRESERVING everything the original 0004 broke: the foreign
-- keys to labs/user/stores from 0002, the CHECK constraint, and both
-- indexes. No rows and no column data are removed.
--
-- SQLite cannot ALTER a CHECK constraint, so the table is rebuilt. D1
-- enforces foreign keys by default, and the child tables (responses,
-- claims, structured, post_translations, notifications) reference posts, so
-- a plain DROP TABLE posts fails once any child row exists. The supported
-- mechanism is PRAGMA defer_foreign_keys inside ONE transaction: the batch
-- runs as a single implicit transaction and the deferred FK checks at
-- commit see the renamed replacement table, so the swap is atomic and safe
-- (https://developers.cloudflare.com/d1/sql-api/foreign-keys/). wrangler
-- applies each migration file exactly that way, as one transactional batch,
-- and the vitest harness must apply this file through env.DB.batch too
-- (see tests/helpers/schema.ts).
--
-- The stores table is intentionally NOT touched: no renames here, so old
-- and new worker versions can both query stores during the migration and
-- deploy window (expand/contract, B2). Comments contain no semicolons
-- because the test harness splits migration SQL on them.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE posts__new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('request', 'offer')),
  lab_id TEXT NOT NULL REFERENCES labs (id),
  author_id TEXT NOT NULL REFERENCES user (id),
  body TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'zh-TW',
  store_id TEXT REFERENCES stores (id),
  meet_at INTEGER,
  cutoff_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'claimed', 'closed', 'cancelled', 'expired')),
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
INSERT INTO posts__new (id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at, closed_at)
  SELECT id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at, closed_at
  FROM posts;
DROP TABLE posts;
ALTER TABLE posts__new RENAME TO posts;
CREATE INDEX IF NOT EXISTS idx_posts_feed ON posts (lab_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_cutoff ON posts (status, cutoff_at);
PRAGMA defer_foreign_keys = OFF;
