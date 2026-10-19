-- Foodwho app-owned tables (better-auth tables are created via /api/_bootstrap/auth-migrate)
-- Dates are numeric epoch milliseconds to match better-auth's storage format.

CREATE TABLE IF NOT EXISTS labs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
