-- R1 open-marketplace expand (Plan B approved by PM 2026-10-28):
-- make the community tag (historically lab_id) OPTIONAL at the DDL level,
-- plus pickup points, coarse areas, offered fees, and magic-link rate
-- limiting buckets.
--
-- SQLite has no ALTER COLUMN, so lab_id cannot go from NOT NULL to nullable
-- by adding anything. The only D1-faithful path is the SAME rebuild pattern
-- proven in 0005: rebuild posts inside ONE transaction with PRAGMA
-- defer_foreign_keys so child tables (responses, claims, structured,
-- post_translations, notifications, notify_outbox) keep referencing it.
-- Columns are byte-identical to 0005 EXCEPT lab_id drops NOT NULL (its
-- REFERENCES labs(id) is kept - a NULL FK is simply unchecked, which is
-- exactly the optional community semantic). Nothing is renamed or dropped.
-- Old Worker code keeps inserting non-null lab_id and runs unchanged on
-- this schema (expand-first, rollback = code only).
--
-- A post without a community is scheduled on the shared channel DO id
-- 'open-marketplace' by the new code (the DO scans all due posts from D1
-- regardless of channel, so this is scheduling-only, not state).
PRAGMA defer_foreign_keys = ON;
CREATE TABLE posts__new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('request', 'offer')),
  lab_id TEXT REFERENCES labs (id),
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

-- User-owned meeting places (coarse, user-defined, never an exact home
-- address in public responses). visibility gates whether OTHER users may
-- pick it, owners always see their own.
CREATE TABLE IF NOT EXISTS pickup_points (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  area TEXT,
  visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'public')),
  owner_id TEXT NOT NULL REFERENCES user (id),
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pickup_owner ON pickup_points (owner_id, archived_at);

-- Per-user app preferences (default browsing area). Kept OUT of the
-- better-auth user table so auth-owned schema never drifts.
CREATE TABLE IF NOT EXISTS user_prefs (
  user_id TEXT PRIMARY KEY REFERENCES user (id),
  default_area TEXT,
  updated_at INTEGER NOT NULL
);

-- Durable counters protecting the Resend Free daily quota: buckets keyed
-- by scope+period+subject-hash (SHA-256 of the address, never the raw
-- address). Writes go through INSERT ... ON CONFLICT DO UPDATE in one
-- statement - D1 serialises writes so the counter is race-free.
CREATE TABLE IF NOT EXISTS rate_limit_bucket (
  id TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- New post fields for the open marketplace. Added after the rebuild so
-- the area/pickup indexes below can reference real columns (CREATE INDEX
-- on a missing column fails even inside a transaction).
ALTER TABLE posts ADD COLUMN area TEXT;
ALTER TABLE posts ADD COLUMN pickup_point_id TEXT REFERENCES pickup_points (id);
ALTER TABLE posts ADD COLUMN fee_offered INTEGER;
CREATE INDEX IF NOT EXISTS idx_posts_area ON posts (area, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_area_cutoff ON posts (area, status, cutoff_at);
CREATE INDEX IF NOT EXISTS idx_posts_pickup ON posts (pickup_point_id);
PRAGMA defer_foreign_keys = OFF;
