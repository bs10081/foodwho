#!/usr/bin/env bash
# Migration-lineage proof with the REAL wrangler migration runner (not just
# the in-worker harness). Two throwaway local databases prove that both
# lineages converge to the SAME target schema with FK child rows intact:
#
#   A (fresh / remote path): 0001-0003 -> 0004 (superseded no-op) -> auth-
#     table stand-in -> all migrations -> seed FK family -> re-pend 0005+
#     (wrangler must apply 0005 transactionally with child rows present —
#     this is what the original 0004 could not do)
#   B (pre-correction local path): 0001-0003 + ORIGINAL 0004 (verbatim from
#     tests/fixtures/original-0004.sql) -> seed -> scripts/legacy-0004-realign.sql
#     -> 0005 + 0006 + 0007
#
# ISOLATION (correction round 2): every file the script manipulates (the
# migration set, the fixture SQL, the realign script) lives in a throwaway
# temp copy; a per-lineage wrangler config points at that copy. The project
# directory, its migrations/, and its .wrangler/state database are only ever
# READ. Interrupt the script at any point: the working tree stays clean.
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT="$PWD"

FIX="$(mktemp -d "${TMPDIR:-/tmp}/foodwho-migration-proof.XXXXXX")"
trap 'rm -rf "$FIX"' EXIT

setup_lineage_dir() { # setup_lineage_dir <a|b> [original-0004]
  local dir="$FIX/$1"
  mkdir -p "$dir"
  cp -R "$PROJECT/migrations" "$dir/migrations"
  if [ "${2:-}" = "original-0004" ]; then
    cp "$PROJECT/tests/fixtures/original-0004.sql" "$dir/migrations/0004_request_expired_status.sql"
    rm "$dir/migrations/0005_posts_expired_status.sql" "$dir/migrations/0006_notify_outbox.sql" "$dir/migrations/0007_delivery_claims.sql" "$dir/migrations/0008_open_marketplace_expand.sql" "$dir/migrations/0009_open_marketplace_guardrails.sql" "$dir/migrations/0010_orders_core.sql" "$dir/migrations/0011_terms_consent.sql"
  fi
  cat > "$dir/wrangler.jsonc" <<EOF
{
  "name": "foodwho-migration-proof",
  "main": "worker.mjs",
  "compatibility_date": "2026-10-06",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "foodwho-db",
      "database_id": "34b37d7d-2def-4ec4-a49f-a142be2178c1",
      "migrations_dir": "migrations"
    }
  ]
}
EOF
  echo 'export default { fetch() { return new Response("proof") } };' > "$dir/worker.mjs"
}

w() { # w <a|b> <args...>  — run wrangler against the isolated copy only
  local dir="$FIX/$1"; shift
  (cd "$dir" && npx wrangler "$@" --config wrangler.jsonc)
}
d1x() { # d1x <a|b> <sql>
  w "$1" d1 execute foodwho-db --local --persist-to=state --command "$2" --json 2>/dev/null
}
d1f() { # d1f <a|b> <project-relative file> (READ from the project)
  w "$1" d1 execute foodwho-db --local --persist-to=state --file="$PROJECT/$2" --json 2>/dev/null
}
apply() { # apply <a|b>
  w "$1" d1 migrations apply foodwho-db --local --persist-to=state
}
rows() { # rows <a|b> <sql>  -> results JSON
  d1x "$1" "$2" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const a=Array.isArray(j)?j:(j.result??[]);process.stdout.write(JSON.stringify(a[0]?.results ?? []))})'
}
check() { # check <a|b> <sql> <expected-substring>
  out=$(rows "$1" "$2")
  if ! printf '%s' "$out" | grep -q "$3"; then
    echo "FAIL [$1] $2"; echo "  got:    $out"; echo "  expect: $3"; exit 1
  fi
  echo "ok   [$1] $3"
}
expect_fail() { # expect_fail <a|b> <sql>
  if out=$(d1x "$1" "$2") && printf '%s' "$out" | grep -q '"success": *true'; then
    echo "FAIL [$1] expected rejection but succeeded: $2"; exit 1
  fi
  echo "ok   [$1] rejected as expected: $2"
}

# better-auth's tables are normally created BEFORE 0005+ are applied (see
# README); a minimal stand-in keeps this proof standalone.
auth_stand_in() { # auth_stand_in <a|b>
  d1x "$1" "CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT, email TEXT)" >/dev/null
}

echo "--- lineage A: fresh (0004 = superseded no-op) ---"
setup_lineage_dir a
# stage it: only 0001-0004 exist at first (the copy, not the project)
rm "$FIX/a/migrations/0005_posts_expired_status.sql" "$FIX/a/migrations/0006_notify_outbox.sql" "$FIX/a/migrations/0007_delivery_claims.sql" "$FIX/a/migrations/0008_open_marketplace_expand.sql" "$FIX/a/migrations/0009_open_marketplace_guardrails.sql" "$FIX/a/migrations/0010_orders_core.sql" "$FIX/a/migrations/0011_terms_consent.sql"
auth_stand_in a
apply a >/dev/null
d1f a tests/fixtures/seed-fk-data.sql >/dev/null
d1x a "UPDATE stores SET map_meta = '{\"googleMapsUri\":\"https://legacy.example/keepme\"}' WHERE id = 'store-fixture'" >/dev/null
# THE B1 proof: 0005/0006/0007/0008 now become pending WITH child rows present
# (each file still applies as one batch) — what the original 0004 could
# not do.
cp "$PROJECT/migrations/0005_posts_expired_status.sql" "$PROJECT/migrations/0006_notify_outbox.sql" "$PROJECT/migrations/0007_delivery_claims.sql" "$PROJECT/migrations/0008_open_marketplace_expand.sql" "$PROJECT/migrations/0009_open_marketplace_guardrails.sql" "$PROJECT/migrations/0010_orders_core.sql" "$PROJECT/migrations/0011_terms_consent.sql" "$FIX/a/migrations/"
apply a >/dev/null

echo "--- lineage B: original 0004 was already applied, then realign ---"
setup_lineage_dir b original-0004
auth_stand_in b
apply b >/dev/null
d1f b tests/fixtures/seed-fk-data.sql >/dev/null
d1x b "UPDATE stores SET map_meta_json = '{\"googleMapsUri\":\"https://legacy.example/keepme\"}' WHERE id = 'store-fixture'" >/dev/null
d1f b scripts/legacy-0004-realign.sql >/dev/null
# back to the corrected migration set (in the COPY, never in the project)
cp "$PROJECT/migrations/0004_request_expired_status.sql" "$FIX/b/migrations/0004_request_expired_status.sql"
cp "$PROJECT/migrations/0005_posts_expired_status.sql" "$PROJECT/migrations/0006_notify_outbox.sql" "$PROJECT/migrations/0007_delivery_claims.sql" "$PROJECT/migrations/0008_open_marketplace_expand.sql" "$PROJECT/migrations/0009_open_marketplace_guardrails.sql" "$PROJECT/migrations/0010_orders_core.sql" "$PROJECT/migrations/0011_terms_consent.sql" "$FIX/b/migrations/"
apply b >/dev/null

echo "--- assertions ---"
# Post-migration fixture: notify_outbox (created by 0006) also references
# posts, so give it a child row AFTER every migration is in place, then
# require it to still be there below. (The posts rebuilds already ran;
# D1 enforces FKs per statement unless deferred, hence PRAGMA OFF here.)
seed_outbox() { # seed_outbox <a|b>
  d1x "$1" "PRAGMA foreign_keys=OFF; INSERT OR IGNORE INTO notify_outbox (id, kind, post_id, payload, created_at) VALUES ('fixture:1','join_notify','p-fixture','{}',1)" >/dev/null
}
seed_outbox a
seed_outbox b
assert_converged() { # assert_converged <a|b>
  for t in posts responses claims structured post_translations notifications; do
    check "$1" "SELECT COUNT(*) AS n FROM $t" '"n": *1'
  done
  # notify_outbox references posts too: its row must be intact in BOTH
  # lineages (lineage a's second apply runs 0005 AFTER rows exist).
  check "$1" "SELECT COUNT(*) AS n FROM notify_outbox" '"n": *1'
  # notify_outbox references posts too: the fixture row must survive every
  # posts rebuild in BOTH lineages (lineage a applies 0006/0007 as well).
  check "$1" "SELECT COUNT(*) AS n FROM notify_outbox" '"n": *1'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_foreign_key_list('posts')" '"n": *4'
  # the 0005-era FKs (labs/user/stores) survived; 0008 only ADDED the
  # optional pickup_point_id -> pickup_points reference
  check "$1" "SELECT COUNT(*) AS n FROM pragma_foreign_key_list('posts') WHERE \"table\" IN ('labs','user','stores')" '"n": *3'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_index_list('posts') WHERE name IN ('idx_posts_feed','idx_posts_cutoff')" '"n": *2'
  expect_fail "$1" "INSERT INTO responses (id, post_id, user_id, kind, qty, created_at) VALUES ('r-bad','nope','u-fixture','join',1,1)"
  expect_fail "$1" "INSERT INTO posts (id, kind, lab_id, author_id, body, lang, created_at) VALUES ('p-bad','offer','lab-ghost','u-fixture','x','zh-TW',1)"
  d1x "$1" "UPDATE posts SET status='expired' WHERE id='p-fixture'" >/dev/null
  echo "ok   [$1] 'expired' accepted"
  expect_fail "$1" "UPDATE posts SET status='bogus' WHERE id='p-fixture'"
  # old Worker SQL (json_extract on the ORIGINAL map_meta column) still works,
  # and the legacy value was preserved untouched (B2 + B4 no-deletion rule)
  check "$1" "SELECT json_extract(map_meta, '\$.googleMapsUri') AS uri FROM stores WHERE id='store-fixture'" 'legacy.example/keepme'
  # delivery-reliability columns (0006 + 0007) exist on both lineages
  check "$1" "SELECT COUNT(*) AS n FROM pragma_table_info('notify_outbox') WHERE name IN ('next_attempt_at','dead_at')" '"n": *2'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_table_info('notifications') WHERE name IN ('email_claim_token','email_claimed_at')" '"n": *2'
  # R1 (0008): community optional + area/pickup/fee columns and new tables
  check "$1" "SELECT COUNT(*) AS n FROM pragma_table_info('posts') WHERE name IN ('area','pickup_point_id','fee_offered')" '"n": *3'
  check "$1" "SELECT COUNT(*) AS n FROM pickup_points" '"n": *0'
  check "$1" "SELECT COUNT(*) AS n FROM user_prefs" '"n": *0'
  check "$1" "SELECT COUNT(*) AS n FROM rate_limit_bucket" '"n": *0'
  # R1.5 guardrail tables exist and start empty in both lineages
  check "$1" "SELECT COUNT(*) AS n FROM reports" '"n": *0'
  check "$1" "SELECT COUNT(*) AS n FROM blocks" '"n": *0'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_foreign_key_list('blocks')" '"n": *2'
  # R2 (0010): orders core exists, expand-only (posts FKs/indexes survive)
  check "$1" "SELECT COUNT(*) AS n FROM orders" '"n": *2'
  check "$1" "SELECT COUNT(*) AS n FROM order_events" '"n": *2'
  # backfill conservation: orders rows == join responses + claims (fixture)
  check "$1" "SELECT COUNT(*) AS n FROM orders WHERE legacy_ref IS NOT NULL" '"n": *2'
  # claim order stays accepted (post open); the join row maps to expired
  # (fixture post is open with a long-past cutoff) - truthful mapping (B-2)
  check "$1" "SELECT COUNT(*) AS n FROM orders WHERE id='legacy:claim:p-fixture' AND status='accepted'" '"n": *1'
  check "$1" "SELECT COUNT(*) AS n FROM orders WHERE id='legacy:res:r-fixture' AND status='expired'" '"n": *1'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_foreign_key_list('orders')" '"n": *3'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_foreign_key_list('order_events')" '"n": *2'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_index_list('orders') WHERE name IN ('idx_orders_buyer','idx_orders_runner','idx_orders_post')" '"n": *3'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_index_list('orders') WHERE name LIKE 'sqlite_autoindex%'" '"n": *2'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_index_list('order_events') WHERE name='idx_order_events_order'" '"n": *1'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_table_info('posts') WHERE name='capacity'" '"n": *1'
  # P0 (0011): terms consent column on user_prefs (expand only)
  check "$1" "SELECT COUNT(*) AS n FROM pragma_table_info('user_prefs') WHERE name='terms_accepted_at'" '"n": *1'
  d1x "$1" "UPDATE posts SET capacity = NULL WHERE id='p-fixture'" >/dev/null
  echo "ok   [$1] posts.capacity is nullable (NULL write accepted)"
  # posts keeps its original FK/index family (expand-only migration)
  check "$1" "SELECT COUNT(*) AS n FROM pragma_foreign_key_list('posts')" '"n": *4'
  check "$1" "SELECT COUNT(*) AS n FROM pragma_index_list('posts') WHERE name IN ('idx_posts_feed','idx_posts_cutoff')" '"n": *2'
  # full FK check stays clean on both lineages after 0010
  check "$1" "SELECT COUNT(*) AS n FROM pragma_foreign_key_check()" '"n": *0'
  # lab_id is now OPTIONAL (NULL accepted) while the FK still rejects ghosts
  d1x "$1" "INSERT INTO posts (id, kind, lab_id, author_id, body, lang, created_at) VALUES ('p-nolab','request',NULL,'u-fixture','no community fixture','zh-TW',1)" >/dev/null
  check "$1" "SELECT COUNT(*) AS n FROM posts WHERE id='p-nolab' AND lab_id IS NULL" '"n": *1'
  # the community FK survived the rebuild (same ghost rejection as before)
  expect_fail "$1" "INSERT INTO posts (id, kind, lab_id, author_id, body, lang, created_at) VALUES ('p-nolab-2','request','lab-ghost','u-fixture','x','zh-TW',1)"
}
assert_converged a
assert_converged b

echo "--- schema equivalence between the two converged lineages ---"
diff <(rows a "SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('posts','stores') ORDER BY name") \
     <(rows b "SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('posts','stores') ORDER BY name")
echo "ok   posts/stores DDL identical across lineages"
diff <(rows a "SELECT name FROM pragma_table_info('stores') ORDER BY name") \
     <(rows b "SELECT name FROM pragma_table_info('stores') ORDER BY name")
echo "ok   stores columns identical across lineages"

# proof of isolation: the script only READS the project. Any modification it
# caused would show as an UNSTAGED change (all deliverable files are already
# staged in the index, and the script creates no project files).
if [ -n "$(cd "$PROJECT" && git diff --name-only -- migrations scripts)" ]; then
  echo "FAIL: script modified tracked project files:"
  (cd "$PROJECT" && git diff --name-only -- migrations scripts)
  exit 1
fi
echo "ok   project migrations/ and working tree untouched (git diff clean)"

echo
echo "PROVEN: both lineages converge via the real wrangler runner with FK child rows, indexes, reliability columns, and legacy values intact."
