-- R5.5: Structured traffic, error, Telegram, and client debug log capture

CREATE TABLE IF NOT EXISTS app_logs (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
  category TEXT NOT NULL,
  method TEXT,
  path TEXT,
  status INTEGER,
  duration_ms INTEGER,
  source TEXT NOT NULL DEFAULT 'web',
  user_id TEXT,
  ip_hash TEXT,
  cf_ray TEXT,
  user_agent TEXT,
  message TEXT,
  meta TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_app_logs_created ON app_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_level_created ON app_logs (level, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_cat_created ON app_logs (category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_logs_req ON app_logs (request_id);
