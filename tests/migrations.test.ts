import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { execBatch, execSql } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'
import sql0003 from '../migrations/0003_order_sheet.sql?raw'
import sql0004 from '../migrations/0004_request_expired_status.sql?raw'
import sql0005 from '../migrations/0005_posts_expired_status.sql?raw'
// The verbatim original of the superseded migration (tests/fixtures/original-0004.sql),
// and the one-off realign script for databases that already applied it.
import original0004 from './fixtures/original-0004.sql?raw'
import realign from '../scripts/legacy-0004-realign.sql?raw'

/**
 * Migration evolution proof (correction round B1/B2).
 *
 * Lineage 1 (fresh / remote): 0001-0003 -> 0004 (superseded no-op) -> 0005.
 * Lineage 2 (pre-correction local DBs): 0001-0003 -> ORIGINAL 0004 ->
 *   scripts/legacy-0004-realign.sql -> 0005.
 * Both must land on the same target schema with FK child rows intact. The
 * wrangler CLI runner itself is exercised end-to-end by
 * scripts/verify-migrations.sh; this file pins the semantics inside the
 * same D1 engine the tests use.
 */

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let cookie = ''

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<string> {
  await call('POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
    newUserCallbackURL: '/welcome',
  })
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

async function count(table: string): Promise<number> {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>()
  return r?.n ?? 0
}

async function seedFamily(userId: string) {
  await env.DB.batch([
    env.DB
      .prepare('INSERT OR IGNORE INTO labs (id, name, created_at) VALUES (?, ?, ?)')
      .bind('lab-mig', 'Mig Lab', 1),
    env.DB
      .prepare(
        'INSERT OR IGNORE INTO stores (id, canonical_name, aliases, place_id, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind('store-mig', 'Mig Store', '[]', 'places/mig', 1),
    env.DB
      .prepare(
        `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, store_id, cutoff_at, status, created_at)
         VALUES ('p-mig', 'offer', 'lab-mig', ?, 'parent', 'zh-TW', 'store-mig', 999, 'open', 1)`,
      )
      .bind(userId),
    env.DB
      .prepare(
        `INSERT INTO responses (id, post_id, user_id, kind, qty, created_at)
         VALUES ('r-mig', 'p-mig', ?, 'join', 1, 1)`,
      )
      .bind(userId),
    env.DB
      .prepare('INSERT INTO claims (post_id, responder_id, created_at) VALUES (?, ?, 1)')
      .bind('p-mig', userId),
    env.DB
      .prepare('INSERT INTO structured (post_id, items, updated_at) VALUES (?, ?, 1)')
      .bind('p-mig', '[]'),
    env.DB
      .prepare(
        'INSERT INTO post_translations (post_id, lang, body_translated, model, created_at) VALUES (?, ?, ?, ?, 1)',
      )
      .bind('p-mig', 'en', 'parent-en', 'test'),
    env.DB
      .prepare(
        `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
         VALUES ('n-mig', ?, 'mig:1', 'join_notify', 'p-mig', '{}', 1)`,
      )
      .bind(userId),
  ])
}

let userId = ''

beforeAll(async () => {
  // Lineage start shared by both paths: 0001-0003 + the SUPERSEDED no-op 0004.
  await execSql(sql0001)
  await execSql(sql0002)
  await execSql(sql0003)
  await execSql(sql0004)
  const migrate = await call('POST', '/api/_bootstrap/auth-migrate', undefined, {
    'x-bootstrap-key': env.BOOTSTRAP_SECRET as string,
  })
  expect(migrate.status).toBe(200)
  await seedSmtpTestConfig(env)
  cookie = await login('mig@example.edu')
  const u = await env.DB
    .prepare("SELECT id FROM user WHERE email = 'mig@example.edu'")
    .first<{ id: string }>()
  userId = u!.id
})

describe('B1: the original 0004 really fails when posts has FK child rows', () => {
  it('statement-by-statement original 0004 hits FOREIGN KEY constraint and preserves data', async () => {
    await seedFamily(userId)
    const countsBefore = {
      posts: await count('posts'),
      responses: await count('responses'),
      claims: await count('claims'),
      structured: await count('structured'),
      post_translations: await count('post_translations'),
      notifications: await count('notifications'),
    }
    expect(countsBefore.posts).toBe(1)

    await expect(execSql(original0004)).rejects.toThrow(/FOREIGN KEY/)

    // The parent row and every child survive untouched (this is also why
    // wrangler's transactional rollback made the consultant's fixture safe).
    expect(await count('posts')).toBe(countsBefore.posts)
    expect(await count('responses')).toBe(countsBefore.responses)
    expect(await count('claims')).toBe(countsBefore.claims)
    expect(await count('structured')).toBe(countsBefore.structured)
    expect(await count('post_translations')).toBe(countsBefore.post_translations)
    expect(await count('notifications')).toBe(countsBefore.notifications)

    // statement-by-statement leaves the half-built table behind; clean up
    // the fixture artifact (wrangler's batch mode would roll it back).
    await execSql('DROP TABLE IF EXISTS posts__new')

    // and the old CHECK (without 'expired') is still the one in force
    await expect(
      env.DB.prepare("UPDATE posts SET status = 'expired' WHERE id = 'p-mig'").run(),
    ).rejects.toThrow(/CHECK/)
  })

  it('the superseded no-op 0004 is harmless even with child rows present', async () => {
    await execSql(sql0004) // must not throw, must not change anything
    expect(await count('posts')).toBe(1)
  })
})

describe('B1/B2: the pre-correction lineage (original 0004 applied on empty tables, then realign, then 0005)', () => {
  it('original 0004 applies cleanly to the empty posts table (reproduces local history)', async () => {
    // The real local DB had 0 business rows when 0004 was applied.
    await env.DB.batch([
      env.DB.prepare('DELETE FROM notifications'),
      env.DB.prepare('DELETE FROM post_translations'),
      env.DB.prepare('DELETE FROM structured'),
      env.DB.prepare('DELETE FROM claims'),
      env.DB.prepare('DELETE FROM responses'),
      env.DB.prepare("DELETE FROM posts WHERE id = 'p-mig'"),
    ])
    await execSql(original0004) // succeeds with no child rows (this was the blind spot)
    const cols = await env.DB.prepare("SELECT name FROM pragma_table_info('stores')").all<{
      name: string
    }>()
    const names = (cols.results ?? []).map((c) => c.name)
    expect(names).toContain('map_meta_json') // legacy rename happened
    expect(names).not.toContain('map_meta')
  })

  it('realign restores the canonical stores shape without touching stored values', async () => {
    await env.DB
      .prepare('UPDATE stores SET map_meta_json = ? WHERE id = ?')
      .bind('{"googleMapsUri":"https://legacy.example/mig"}', 'store-mig')
      .run()
    await execSql(realign)
    const cols = await env.DB.prepare("SELECT name FROM pragma_table_info('stores')").all<{
      name: string
    }>()
    const names = (cols.results ?? []).map((c) => c.name)
    expect(names).toContain('map_meta')
    expect(names).not.toContain('map_meta_json')
    expect(names).not.toContain('map_meta_at')
    const row = await env.DB
      .prepare('SELECT map_meta FROM stores WHERE id = ?')
      .bind('store-mig')
      .first<{ map_meta: string | null }>()
    expect(row?.map_meta).toBe('{"googleMapsUri":"https://legacy.example/mig"}') // value preserved
  })

  it('0005 applied as one batch converges the lineage with child rows present', async () => {
    await seedFamily(userId)
    await execBatch(sql0005) // PRAGMA defer_foreign_keys only works per-transaction

    // row + relation counts preserved
    expect(await count('posts')).toBe(1)
    expect(await count('responses')).toBe(1)
    expect(await count('claims')).toBe(1)
    expect(await count('structured')).toBe(1)
    expect(await count('post_translations')).toBe(1)
    expect(await count('notifications')).toBe(1)

    // the original foreign keys are BACK on posts
    const fks = await env.DB.prepare("SELECT \"table\" AS t FROM pragma_foreign_key_list('posts')").all<{
      t: string
    }>()
    expect((fks.results ?? []).map((f) => f.t).sort()).toEqual(['labs', 'stores', 'user'])

    // children still reference posts (their FKs were never touched)
    await expect(
      env.DB
        .prepare(
          `INSERT INTO responses (id, post_id, user_id, kind, qty, created_at)
           VALUES ('r-bad', 'nope', ?, 'join', 1, 1)`,
        )
        .bind(userId)
        .run(),
    ).rejects.toThrow(/FOREIGN KEY/)

    // posts FK enforcement too
    await expect(
      env.DB
        .prepare(
          `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, created_at)
           VALUES ('p-bad', 'offer', 'lab-ghost', ?, 'x', 'zh-TW', 1)`,
        )
        .bind(userId)
        .run(),
    ).rejects.toThrow(/FOREIGN KEY/)

    // indexes preserved
    const idx = await env.DB
      .prepare(
        `SELECT name FROM pragma_index_list('posts')
         WHERE name IN ('idx_posts_feed','idx_posts_cutoff')`,
      )
      .all<{ name: string }>()
    expect((idx.results ?? []).length).toBe(2)

    // CHECK only gained 'expired'
    const ok = await env.DB
      .prepare("UPDATE posts SET status = 'expired' WHERE id = 'p-mig'")
      .run()
    expect(ok.meta.changes).toBe(1)
    await expect(
      env.DB.prepare("UPDATE posts SET status = 'bogus' WHERE id = 'p-mig'").run(),
    ).rejects.toThrow(/CHECK/)

    // old deployed Worker SQL (json_extract on map_meta) still runs — the
    // expand/contract window stays safe
    const legacy = await env.DB
      .prepare(
        `SELECT json_extract(s.map_meta, '$.googleMapsUri') AS uri FROM stores s WHERE s.id = 'store-mig'`,
      )
      .first<{ uri: string | null }>()
    expect(legacy?.uri).toBe('https://legacy.example/mig')
  })

  it('converged schema matches the target schema (structural equivalence for both lineages)', async () => {
    // The fresh lineage runs the SAME 0005 (tests elsewhere apply the full
    // chain through applyAppSchema). Here we pin the structural target the
    // converged posts table must have, so both lineages can only land here.
    const postsSql = await env.DB
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'posts'")
      .first<{ sql: string }>()
    expect(postsSql?.sql).toContain("CHECK (status IN ('open', 'claimed', 'closed', 'cancelled', 'expired'))")
    expect(postsSql?.sql).toContain('REFERENCES labs (id)')
    expect(postsSql?.sql).toContain('REFERENCES user (id)')
    expect(postsSql?.sql).toContain('REFERENCES stores (id)')
    const storeCols = await env.DB.prepare("SELECT name FROM pragma_table_info('stores')").all<{
      name: string
    }>()
    const names = (storeCols.results ?? []).map((c) => c.name)
    expect(names).toContain('map_meta') // original name kept (no rename in 0005)
    expect(names).not.toContain('map_meta_json') // legacy lineage realigned away
  })
})
