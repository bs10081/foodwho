import { env } from 'cloudflare:workers'

import worker from '../../worker/index.ts'
import sql0001 from '../../migrations/0001_init.sql?raw'
import sql0002 from '../../migrations/0002_domain.sql?raw'
import sql0003 from '../../migrations/0003_order_sheet.sql?raw'
import sql0004 from '../../migrations/0004_request_expired_status.sql?raw'
import sql0005 from '../../migrations/0005_posts_expired_status.sql?raw'
import sql0006 from '../../migrations/0006_notify_outbox.sql?raw'
import sql0007 from '../../migrations/0007_delivery_claims.sql?raw'
import sql0008 from '../../migrations/0008_open_marketplace_expand.sql?raw'
import sql0009 from '../../migrations/0009_open_marketplace_guardrails.sql?raw'
import sql0010 from '../../migrations/0010_orders_core.sql?raw'
import sql0011 from '../../migrations/0011_terms_consent.sql?raw'
import sql0012 from '../../migrations/0012_schools.sql?raw'
import sql0013 from '../../migrations/0013_private_requests.sql?raw'
import sql0014 from '../../migrations/0014_orders_private_request_expand.sql?raw'
import sql0015 from '../../migrations/0015_reviews.sql?raw'
import sql0016 from '../../migrations/0016_chat.sql?raw'
import sql0017 from '../../migrations/0017_push_subscriptions.sql?raw'
import sql0018 from '../../migrations/0018_colleges.sql?raw'
import sql0019 from '../../migrations/0019_student_verifications.sql?raw'
import sql0020 from '../../migrations/0020_store_menu.sql?raw'
import sql0021 from '../../migrations/0021_student_verify_dual.sql?raw'
import sql0022 from '../../migrations/0022_comments_moderation.sql?raw'
import sql0023 from '../../migrations/0023_translations.sql?raw'
import sql0024 from '../../migrations/0024_post_menu.sql?raw'
import sql0025 from '../../migrations/0025_menu_media_links.sql?raw'
import sql0026 from '../../migrations/0026_telegram.sql?raw'
import sql0027 from '../../migrations/0027_request_logs.sql?raw'
import sql0028 from '../../migrations/0028_ux_pickup_and_store_menu_url.sql?raw'
import sql0029 from '../../migrations/0029_contact_payment_sharing.sql?raw'
import sql0030 from '../../migrations/0030_user_favorite_stores.sql?raw'
import sql0031 from '../../migrations/0031_feedback_wishlist.sql?raw'
import sql0032 from '../../migrations/0032_store_wiki_proposals.sql?raw'
import sql0033 from '../../migrations/0033_order_prepaid.sql?raw'
import sql0034 from '../../migrations/0034_profile_avatar_and_chat_media.sql?raw'
import sql0035 from '../../migrations/0035_mcp_oauth.sql?raw'
import sql0036 from '../../migrations/0036_tokenbar_binding.sql?raw'
import sql0037 from '../../migrations/0037_group_messages.sql?raw'

/** Run each statement separately (fine for plain DDL/DML files). */
export async function execSql(sql: string): Promise<void> {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

/**
 * Run a whole migration file as ONE batch (single implicit transaction).
 * Required for 0005: its PRAGMA defer_foreign_keys only has scope within
 * one transaction — exactly how wrangler applies migration files.
 */
export async function execBatch(sql: string): Promise<void> {
  const stmts = sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => env.DB.prepare(s))
  await env.DB.batch(stmts)
}

/**
 * Apply the current app schema exactly like `wrangler d1 migrations apply`,
 * INCLUDING the bootstrap it requires:
 *
 * 0005 touches the posts table while posts carries `REFERENCES user (id)`,
 * and D1 demands the parent table to exist for any DML on an FK table —
 * so better-auth's tables must exist first. That is why the fresh-database
 * runbook deploys, runs /_bootstrap/auth-migrate, and only then applies
 * migrations (see README). This helper reproduces that order.
 */
export async function applyAppSchema(): Promise<void> {
  await execSql(sql0001)
  await execSql(sql0002)
  await execSql(sql0003)
  await execSql(sql0004) // superseded no-op
  const res = await worker.fetch(
    new Request('http://foodwho.local/api/_bootstrap/auth-migrate', {
      method: 'POST',
      headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET as string },
    }),
    env,
  )
  if (res.status !== 200) throw new Error('auth-migrate failed: ' + res.status)
  await execBatch(sql0005) // must be one transaction (PRAGMA defer_foreign_keys)
  await execSql(sql0006)
  await execSql(sql0007)
  await execBatch(sql0008) // posts rebuild again (defer_foreign_keys) — one transaction like wrangler
  await execSql(sql0009) // R1.5 reports/blocks tables
  await execBatch(sql0010) // R2 orders core + backfill (one batch like wrangler)
  await execSql(sql0011) // P0 terms-consent column on user_prefs
  await execSql(sql0012) // R3 schools + school_members + posts.school_id
  await execSql(sql0013) // R3 private_requests (one-to-one, own lifecycle)
  await execBatch(sql0014) // orders rebuild (post_id nullable + private_request_id + source) — defer_foreign_keys needs one transaction
  await execSql(sql0015) // R3 Phase 5 reviews
  await execSql(sql0016) // R3 Phase 7 chat (conversations + messages)
  await execSql(sql0017) // R3 Phase 4 push_subscriptions
  await execSql(sql0018) // R3 NCNU colleges as community-tag units
  await execSql(sql0019) // R3 student_verifications (inbound-email verification)
  await execSql(sql0020) // R3 AI enhancement: store_menu (shared store menu)
  await execSql(sql0021) // R3 student verification v2 (outbound OTP/token + inbound logs)
  await execBatch(sql0022) // R4 comments, reactions, user_moderation, reports rebuild (defer_foreign_keys)
  await execSql(sql0023) // R4 user_prefs.auto_translate + text_translations cache
  await execSql(sql0024) // R4 post_menu (reference menu separate from author's own items)
  await execSql(sql0025) // R4 menu_url, post_menu_images (R2), user_prefs.onboarding_seen_at
  await execSql(sql0026) // R5 Telegram Mini App links, bind tokens, live order/post cards
  await execSql(sql0027) // R5.5 Structured traffic, error, Telegram, and client debug log capture
  await execSql(sql0028) // v0.7.0-beta posts.pickup_at + store_menu.menu_url
  await execSql(sql0029) // v0.7.0-beta encrypted user_contact_payment + order_info_shares
  await execSql(sql0030) // user-submitted store maps_url + user_favorite_stores
  await execSql(sql0031) // user feedback, bug reports & public wishlist voting
  await execSql(sql0032) // shared campus store wiki proposals & weighted votes
  await execSql(sql0033) // early payment (paid_at) on orders
  await execSql(sql0034) // profile avatar/bio, chat image attachments, R2 7-day retention
  await execSql(sql0035) // Remote MCP OAuth 2.1 + PKCE + DCR + confirm tokens
  await execSql(sql0036) // Tokenbar agent bindings, 15m bind codes & webhook dedupe
  await execSql(sql0037) // Group chatroom messages + Tokenbar/MCP bidirectional sync
}
