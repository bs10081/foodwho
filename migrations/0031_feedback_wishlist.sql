-- 0031: User feedback, bug reports & public campus feature wishlist with voting

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES user (id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (category IN ('bug', 'feature', 'ux', 'other')),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  title TEXT,
  body TEXT NOT NULL,
  rating TEXT CHECK (rating IS NULL OR rating IN ('great', 'ok', 'rough')),
  page_path TEXT,
  app_version TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'reviewing', 'planned', 'done', 'dismissed')),
  admin_reply TEXT,
  replied_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_wishlist ON feedback (visibility, status, created_at DESC);

CREATE TABLE IF NOT EXISTS feedback_votes (
  feedback_id TEXT NOT NULL REFERENCES feedback (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (feedback_id, user_id)
);
