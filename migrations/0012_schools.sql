-- R3 school expansion (Plan 2026-12-06): schools replace labs as the
-- primary community unit, starting with National Chi Nan University.
-- Expand-first: labs table and posts.lab_id stay untouched (legacy
-- community tags keep working), school_id is added as a nullable column.
--
-- schools: directory of schools. domains is a JSON array of email domains
-- (case-insensitive at match time) — membership is auto-verified when a
-- user signs up or signs in with a matching email domain.
-- school_members: many-to-many membership (supports future multi-school —
-- UI v1 shows the primary school). source: domain = auto-verified by email
-- domain, admin = granted manually by an admin.
-- posts.school_id: nullable school tag. NULL = open marketplace post
-- (continues the 0008 community-less semantics).

CREATE TABLE IF NOT EXISTS schools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domains TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS school_members (
  user_id TEXT NOT NULL REFERENCES user (id),
  school_id TEXT NOT NULL REFERENCES schools (id),
  verified_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'domain' CHECK (source IN ('domain','admin')),
  PRIMARY KEY (user_id, school_id)
);
CREATE INDEX IF NOT EXISTS idx_school_members_school ON school_members (school_id);

ALTER TABLE posts ADD COLUMN school_id TEXT REFERENCES schools (id);
CREATE INDEX IF NOT EXISTS idx_posts_school ON posts (school_id, created_at DESC);
