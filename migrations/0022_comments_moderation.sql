-- R4 community engagement and full admin moderation:
-- 1. post_comments + post_reactions for interactive campus threads
-- 2. posts.hidden_at/hidden_by/hidden_reason for reversible admin hide
-- 3. user_moderation table (keeps better-auth user table untouched)
-- 4. rebuild reports table to add comment target, category, and resolution workflow
-- 5. admin_audit_logs for transparent moderation history

PRAGMA defer_foreign_keys = ON;

CREATE TABLE IF NOT EXISTS post_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id),
  author_id TEXT NOT NULL REFERENCES user (id),
  reply_to_id TEXT REFERENCES post_comments (id),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  deleted_by TEXT REFERENCES user (id),
  delete_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_post_comments_post ON post_comments (post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_post_comments_author ON post_comments (author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS post_reactions (
  post_id TEXT NOT NULL REFERENCES posts (id),
  user_id TEXT NOT NULL REFERENCES user (id),
  emoji TEXT NOT NULL CHECK (emoji IN ('like', 'laugh', 'fire', 'eyes')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id, emoji)
);
CREATE INDEX IF NOT EXISTS idx_post_reactions_post ON post_reactions (post_id);

ALTER TABLE posts ADD COLUMN hidden_at INTEGER;
ALTER TABLE posts ADD COLUMN hidden_by TEXT REFERENCES user (id);
ALTER TABLE posts ADD COLUMN hidden_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_posts_hidden ON posts (hidden_at, created_at DESC);

CREATE TABLE IF NOT EXISTS user_moderation (
  user_id TEXT PRIMARY KEY REFERENCES user (id),
  suspended_until INTEGER,
  reason TEXT,
  warn_count INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT REFERENCES user (id),
  updated_at INTEGER NOT NULL
);

CREATE TABLE reports_v2 (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('post', 'user', 'comment')),
  target_id TEXT NOT NULL,
  reporter_id TEXT NOT NULL REFERENCES user (id),
  category TEXT CHECK (category IS NULL OR category IN ('spam', 'troll', 'prohibited', 'harassment', 'no_show', 'other')),
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolved_at INTEGER,
  resolved_by TEXT REFERENCES user (id),
  resolution_note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (reporter_id, kind, target_id)
);

INSERT INTO reports_v2 (id, kind, target_id, reporter_id, reason, status, created_at)
SELECT id, kind, target_id, reporter_id, reason, 'open', created_at FROM reports;

DROP TABLE reports;
ALTER TABLE reports_v2 RENAME TO reports;

CREATE INDEX IF NOT EXISTS idx_reports_recent ON reports (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_target ON reports (kind, target_id);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES user (id),
  action TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit_logs (created_at DESC);
