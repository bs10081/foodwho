-- v0.7.0-beta UX expand-only migration (no table rebuilds, 100% reverse-compatible).
-- Adds optional estimated pickup/handover time on posts and shared store menu URL.
-- Keep semicolons out of comments because the test harness splits on them.
ALTER TABLE posts ADD COLUMN pickup_at INTEGER;
ALTER TABLE store_menu ADD COLUMN menu_url TEXT;
