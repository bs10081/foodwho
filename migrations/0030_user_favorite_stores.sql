-- 0030: User-submitted Google Maps links on stores + personal favorite stores list
-- Compliance: maps_url stores only user-submitted links (not Google Places API display fields)

ALTER TABLE stores ADD COLUMN maps_url TEXT;

CREATE TABLE IF NOT EXISTS user_favorite_stores (
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  store_id TEXT NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, store_id)
);

CREATE INDEX IF NOT EXISTS idx_user_favorite_stores_user
  ON user_favorite_stores (user_id, created_at DESC);
