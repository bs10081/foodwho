-- R3 Phase 4 web push (Plan 2026-12-06): browser push subscriptions for the
-- best-effort push acceleration layer on top of email. One row per
-- (user, endpoint) — a user may have several devices.
--
-- endpoint/p256dh/auth come from the Browser PushSubscription JSON. They
-- are NOT secrets in the same sense as API keys, but they identify a
-- subscription, so they stay server-side. Deleting a row stops pushes to
-- that device.
--
-- v1 note: actual push delivery requires VAPID keys (PUBLIC_KEY var +
-- PRIVATE_KEY secret) configured by the admin — without them the subscribe
-- endpoints work but sendPush is a no-op (email remains the reliable path).

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user (id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions (user_id);
