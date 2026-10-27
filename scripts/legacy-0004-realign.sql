-- ONE-OFF realign for developer-local databases where the ORIGINAL 0004 was
-- already applied before the correction round (the remote database never
-- applied it, and fresh databases do not need this at all).
--
-- It brings the stores schema back to the canonical 0002 shape so that
-- 0005_posts_expired_status.sql then applies identically to every database.
-- Non-destructive:
--   - RENAME COLUMN preserves every stored value (map_meta_json -> map_meta).
--   - map_meta_at only ever held a copy of enriched_at (the superseded 0004
--     set it from enriched_at and nothing else), a derived timestamp, not
--     business data.
-- Run it ONCE, only on such a database, BEFORE `wrangler d1 migrations
-- apply --local`:
--   npx wrangler d1 execute foodwho-db --local --file=scripts/legacy-0004-realign.sql
-- Proof both lineages converge: scripts/verify-migrations.sh
ALTER TABLE stores RENAME COLUMN map_meta_json TO map_meta;
ALTER TABLE stores DROP COLUMN map_meta_at
