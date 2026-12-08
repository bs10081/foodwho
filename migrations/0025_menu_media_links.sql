-- R4: Dedicated menu URL, original uploaded menu images in R2, and onboarding flag
ALTER TABLE posts ADD COLUMN menu_url TEXT;

CREATE TABLE IF NOT EXISTS post_menu_images (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_post_menu_images_post ON post_menu_images (post_id, sort_order);

ALTER TABLE user_prefs ADD COLUMN onboarding_seen_at INTEGER;
