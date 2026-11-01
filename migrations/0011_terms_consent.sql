-- P0-4 terms consent (expand only): record WHEN a user accepted the
-- Beta terms of service (居間媒合定位 + prohibited items + adult consent
-- checkbox). Kept OUT of the better-auth user table - same convention as
-- default_area in 0008 (auth-owned schema never drifts). NULL / missing
-- row = never accepted: the app asks for the checkbox at next login.
-- No rename, no DROP, no rebuild.
ALTER TABLE user_prefs ADD COLUMN terms_accepted_at INTEGER;
