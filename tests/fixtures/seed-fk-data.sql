-- Fixture: a parent post with child rows in EVERY table that references
-- posts (responses, claims, structured, post_translations, notifications),
-- plus a store holding a legacy Google display JSON value. Used by
-- scripts/verify-migrations.sh to prove both migration lineages converge
-- with rows and relations intact. Sentinels are asserted by the script.
-- The minimal user table stands in for better-auth's (migrations never
-- create it; production creates it via /api/_bootstrap/auth-migrate).
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY,
  name TEXT,
  email TEXT
);
INSERT OR IGNORE INTO user (id, name, email) VALUES ('u-fixture', 'Fixture', 'fixture@example.invalid');
-- second user: a join response must not share the (post, buyer) UNIQUE key
-- with the claim backfill when 0010 runs, so both orders really appear.
INSERT OR IGNORE INTO user (id, name, email) VALUES ('u-fixture2', 'Fixture Two', 'fixture2@example.invalid');
INSERT OR IGNORE INTO labs (id, name, created_at) VALUES ('lab-fixture', 'Fixture Lab', 1);
INSERT OR IGNORE INTO stores (id, canonical_name, aliases, place_id, enriched_at, created_at)
VALUES ('store-fixture', 'Fixture Store', '[]', 'ChIJ-FIXTURE-ID', 1, 1);
-- NOTE: the legacy display-JSON value is set by verify-migrations.sh per
-- lineage (map_meta on the fresh lineage, map_meta_json after the original
-- 0004 renamed it), so this shared seed stays lineage-neutral.
INSERT OR IGNORE INTO posts (id, kind, lab_id, author_id, body, lang, store_id, cutoff_at, status, created_at)
VALUES ('p-fixture', 'offer', 'lab-fixture', 'u-fixture', 'fixture parent', 'zh-TW', 'store-fixture', 999, 'open', 1);
INSERT OR IGNORE INTO responses (id, post_id, user_id, kind, qty, created_at)
VALUES ('r-fixture', 'p-fixture', 'u-fixture2', 'join', 1, 1);
INSERT OR IGNORE INTO claims (post_id, responder_id, created_at) VALUES ('p-fixture', 'u-fixture', 1);
INSERT OR IGNORE INTO structured (post_id, items, updated_at) VALUES ('p-fixture', '[]', 1);
INSERT OR IGNORE INTO post_translations (post_id, lang, body_translated, model, created_at)
VALUES ('p-fixture', 'en', 'fixture parent (en)', 'fixture', 1);
INSERT OR IGNORE INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
VALUES ('n-fixture', 'u-fixture', 'fixture:1', 'join_notify', 'p-fixture', '{}', 1);
-- notify_outbox only exists after 0006, and the seed runs BEFORE the later
-- migrations in both lineages (that staging is the point). scripts/
-- verify-migrations.sh inserts a matching row after every migration is
-- applied, so the "child rows survive every posts rebuild" proof covers
-- notify_outbox too.
