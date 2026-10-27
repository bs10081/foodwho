-- M1: give requests a persisted final state 'expired' (written by the
-- FeedChannel DO when an unclaimed request passes its cutoff), so the DB
-- status column matches what the read layer already displays.
--
-- SQLite cannot ALTER a CHECK constraint, so this rebuilds the table. The
-- CHECK list only gains 'expired', and no rows are removed. The comments
-- avoid semicolons because the vitest harness splits migration SQL on them.
-- The rebuild intentionally omits the REFERENCES clauses: SQLite validates
-- FK target tables at DML time against a fresh D1 (where better-auth's
-- user table is created by /api/_bootstrap/auth-migrate, after migrations),
-- and D1 does not enforce FKs by default (see AGENTS.md). FK documentation
-- for these columns stays in 0002_domain.sql.
CREATE TABLE posts__new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('request', 'offer')),
  lab_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'zh-TW',
  store_id TEXT,
  meet_at INTEGER,
  cutoff_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'claimed', 'closed', 'cancelled', 'expired')),
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
INSERT INTO posts__new
  SELECT id, kind, lab_id, author_id, body, lang, store_id, meet_at, cutoff_at, status, created_at, closed_at
  FROM posts;
DROP TABLE posts;
ALTER TABLE posts__new RENAME TO posts;
CREATE INDEX IF NOT EXISTS idx_posts_feed ON posts (lab_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_cutoff ON posts (status, cutoff_at);
-- M1 (Places policy): make the Google display cache self-describing. The
-- map_meta column is renamed (all existing data is preserved, nothing is
-- deleted) and gains a fetch timestamp so the display cache can be
-- refreshed per Google's per-field caching rules. stores.place_id stays the
-- permanent field (Google allows storing place IDs indefinitely).
ALTER TABLE stores RENAME COLUMN map_meta TO map_meta_json;
ALTER TABLE stores ADD COLUMN map_meta_at INTEGER;
UPDATE stores SET map_meta_at = enriched_at WHERE map_meta_at IS NULL AND map_meta_json IS NOT NULL;
