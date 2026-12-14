-- v0.13: User profile avatar + bio, chat image attachments, and 7-day R2 retention tracking.

ALTER TABLE user_prefs ADD COLUMN avatar_r2_key TEXT;
ALTER TABLE user_prefs ADD COLUMN bio TEXT;

ALTER TABLE messages ADD COLUMN image_r2_key TEXT;
ALTER TABLE messages ADD COLUMN image_width INTEGER;
ALTER TABLE messages ADD COLUMN image_height INTEGER;
ALTER TABLE messages ADD COLUMN image_expires_at INTEGER;

CREATE TABLE IF NOT EXISTS r2_media_objects (
  r2_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  order_id TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_r2_media_expires
  ON r2_media_objects (expires_at)
  WHERE expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_r2_media_owner
  ON r2_media_objects (owner_id, kind);
