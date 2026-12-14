import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

// R1.5 guardrails contract: anonymous reads never carry per-person ids
// or personal notes; private pickup point names never travel with a
// post; the anonymous GET surface is a route whitelist (default deny);
// per-account live-post cap + fee cap; report + block semantics; the
// rate bucket table is pruned from the DO maintenance pass.

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let annaCookie = ''
let benCookie = ''
let caraCookie = ''
let annaId = ''
let benId = ''
const ADMIN_EMAIL = 'admin@example.test'

async function call(
  cookie: string,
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
      ...(headers ?? {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<{ cookie: string; id: string }> {
  const start = await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  const cookie = verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const user = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return { cookie, id: user!.id }
}

// backdated on creation (business rule: 1 post / 2 min per author)
async function createPost(cookie: string, body: Record<string, unknown>) {
  const res = await call(cookie, 'POST', '/api/posts', body)
  if (res.status !== 201) return { id: '', res }
  const { id } = await res.json<{ id: string }>()
  await env.DB.prepare('UPDATE posts SET created_at = ? WHERE id = ?')
    .bind(Date.now() - 3_600_000, id)
    .run()
  return { id, res }
}

let annasPostId = ''
let annasOfferId = ''
let annasPrivatePpId = ''
const AnnaFillerIds: string[] = []

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  env.ADMIN_EMAILS = ADMIN_EMAIL
  const a = await login('anna-r15@example.test')
  const b = await login('ben-r15@example.test')
  const c = await login(ADMIN_EMAIL)
  annaCookie = a.cookie
  benCookie = b.cookie
  caraCookie = c.cookie
  annaId = a.id
  benId = b.id
  await call(annaCookie, 'PATCH', '/api/me', { name: 'AnnaR15' })
  await call(benCookie, 'PATCH', '/api/me', { name: 'BenR15' })
})

describe('r1.5 anonymous detail privacy', () => {
  beforeAll(async () => {
    const pp = await call(annaCookie, 'POST', '/api/pickup-points', {
      name: 'Anna 的私人點',
      area: '公館',
      visibility: 'private',
    })
    annasPrivatePpId = (await pp.json<{ id: string }>()).id
    const p = await createPost(annaCookie, {
      kind: 'request',
      labId: null,
      body: '幫我帶午餐，備註裡有私人資訊 confidential-note-xyz',
      lang: 'zh-TW',
      area: '公館',
      pickupPointId: annasPrivatePpId,
      feeOffered: 50,
      items: [{ name: '便當', qty: 1, note: 'item-private-note-abc' }],
    })
    annasPostId = p.id
    const o = await createPost(annaCookie, {
      kind: 'offer',
      labId: null,
      body: '要去買飲料，誰要＋1（含個人備註 confidential-note-xyz）',
      lang: 'zh-TW',
      cutoffAt: Date.now() + 2 * 3_600_000,
    })
    annasOfferId = o.id
    // Ben joins the offer with a personal note + price estimate.
    await call(benCookie, 'POST', `/api/posts/${annasOfferId}/join`, {
      itemText: '珍煮丹',
      qty: 1,
      note: 'ben-personal-note-def',
      priceEst: 60,
    })
  })

  it('anonymous GET /:id: no user ids, no notes, no price estimates', async () => {
    const res = await call('', 'GET', `/api/posts/${annasPostId}`)
    expect(res.status).toBe(200)
    const body = await res.json<{
      post: { author_id: string | null; pickup_point_id: string | null }
      structured: { note: string | null }[] | null
      responses: { user_id: unknown; note: unknown; price_est: unknown }[]
      claim: unknown
    }>()
    expect(JSON.stringify(body)).toContain('confidential-note-xyz') // post body stays public
    expect(body.post.author_id).toBeNull()
    expect(body.post.pickup_point_id).toBeNull() // opaque id also hidden from anonymous
    for (const s of body.structured ?? []) expect(s.note).toBeNull()
    for (const r of body.responses) {
      expect(r.user_id).toBeNull()
      expect(r.note).toBeNull()
      expect(r.price_est).toBeNull()
    }
  })

  it('the author (involved) still sees their own notes and ids', async () => {
    const res = await call(annaCookie, 'GET', `/api/posts/${annasPostId}`)
    const body = await res.json<{
      post: { author_id: string }
      structured: { note: string | null }[]
    }>()
    expect(body.post.author_id).toBe(annaId)
    expect(body.structured?.[0]?.note).toBe('item-private-note-abc')
  })

  it('anonymous feed hides PRIVATE pickup point names; the author still sees it', async () => {
    const anon = await call('', 'GET', '/api/posts/feed')
    const anonBody = await anon.json<{ posts: Record<string, unknown>[] }>()
    const row = anonBody.posts.find((p) => p.id === annasPostId)!
    expect(row.pickup_point_name).toBeNull()
    expect(row.pickup_point_id).toBeNull() // not even the opaque id for anonymous
    expect(row.area).toBe('公館') // coarse area stays
    expect(row.author_id).toBeNull()
    expect(row.author_name).toBe('AnnaR15')

    const mine = await call(annaCookie, 'GET', '/api/posts/feed')
    const mineBody = await mine.json<{ posts: Record<string, unknown>[] }>()
    const mineRow = mineBody.posts.find((p) => p.id === annasPostId)!
    expect(mineRow.pickup_point_name).toBe('Anna 的私人點')
    expect(mineRow.pickup_point_id).toBe(annasPrivatePpId)
  })

  it('order-sheet: 4-tier visibility (anonymous hidden, signed-in items only, participant names, author full)', async () => {
    // 1. Anonymous: sees nothing (empty lines, no others, no total) -> UI prompts login
    const anon = await call('', 'GET', `/api/posts/${annasOfferId}/order-sheet`)
    expect(anon.status).toBe(200)
    const anonBody = await anon.json<{
      visibility: string
      restricted: boolean
      lines: unknown[]
      others: unknown
      total: unknown
    }>()
    expect(anonBody.visibility).toBe('anonymous')
    expect(anonBody.restricted).toBe(true)
    expect(anonBody.lines).toEqual([])
    expect(anonBody.others).toBeNull()
    expect(anonBody.total).toBeNull()

    // 2. Participant (Ben): sees all merged items + buyer names + own note/price; no subtotals/total
    const ben = await call(benCookie, 'GET', `/api/posts/${annasOfferId}/order-sheet`)
    const benBody = await ben.json<{
      visibility: string
      restricted: boolean
      lines: { subtotal: unknown; buyers: { note: string | null; price_est: unknown; is_me?: boolean }[] }[]
      others: unknown
      total: unknown
    }>()
    expect(benBody.visibility).toBe('participant')
    expect(benBody.restricted).toBe(true)
    expect(benBody.total).toBeNull()
    const allBuyers = benBody.lines.flatMap((l) => l.buyers)
    expect(allBuyers.some((b) => b.note === 'ben-personal-note-def' && b.is_me === true)).toBe(true)
    for (const l of benBody.lines) expect(l.subtotal).toBeNull()

    // 3. Signed-in non-participant (Cara): Scheme B — aggregated items + qty only, NO buyer names/notes/prices
    const cara = await call(caraCookie, 'GET', `/api/posts/${annasOfferId}/order-sheet`)
    const caraBody = await cara.json<{
      visibility: string
      restricted: boolean
      lines: { item: string | null; qty: number; subtotal: unknown; buyers: unknown[] }[]
      others: { people: number; qty: number } | null
      total: unknown
    }>()
    expect(caraBody.visibility).toBe('signed_in')
    expect(caraBody.restricted).toBe(true)
    expect(caraBody.lines.length).toBeGreaterThan(0)
    for (const l of caraBody.lines) {
      expect(l.subtotal).toBeNull()
      expect(l.buyers).toEqual([])
    }
    expect(caraBody.total).toBeNull()
    expect(caraBody.others!.people).toBe(1)
    expect(caraBody.others!.qty).toBeGreaterThanOrEqual(1)
  })
})

describe('r1.5 anonymous GET surface is a route whitelist', () => {
  it('unknown GET paths under /api/posts require auth (default deny)', async () => {
    const res = await call('', 'GET', '/api/posts/anything/newer-route')
    expect(res.status).toBe(401)
  })
  it('the whitelisted reads still work anonymously', async () => {
    expect((await call('', 'GET', '/api/posts/feed')).status).toBe(200)
    expect((await call('', 'GET', '/api/posts/areas')).status).toBe(200)
  })
})

describe('r1.5 abuse caps', () => {
  it('feeOffered above 500 is rejected (400 invalid_body)', async () => {
    const res = await call(benCookie, 'POST', '/api/posts', {
      kind: 'request',
      labId: null,
      body: '超出上限的跑腿費測試 should be rejected',
      lang: 'zh-TW',
      feeOffered: 501,
    })
    expect(res.status).toBe(400)
  })
  it('a sixth live post for one author hits the active cap (429)', async () => {
    // Anna already has the request + offer from above (2 live). Create 3
    // more backdated live posts, then the 6th must be rejected.
    for (let i = 0; i < 3; i++) {
      const { id, res } = await createPost(annaCookie, {
        kind: 'request',
        labId: null,
        body: `進行中第 ${i + 3} 篇，湊到上限邊緣`,
        lang: 'zh-TW',
      })
      expect(res.status).toBe(201)
      AnnaFillerIds.push(id)
    }
    const over = await call(annaCookie, 'POST', '/api/posts', {
      kind: 'request',
      labId: null,
      body: '第六篇應該被進行中上限擋掉',
      lang: 'zh-TW',
    })
    expect(over.status).toBe(429)
    expect(((await over.json()) as { error: string }).error).toBe('active_posts_limit')
  })

  it('past-cutoff posts do not hold a slot (the next create is accepted)', async () => {
    // Move one filler's cutoff into the past: effectiveStatus -> expired,
    // the live count drops, and the next create goes through again.
    await env.DB
      .prepare('UPDATE posts SET cutoff_at = ? WHERE id = ?')
      .bind(Date.now() - 60_000, AnnaFillerIds[0])
      .run()
    const { res } = await createPost(annaCookie, {
      kind: 'request',
      labId: null,
      body: '有一篇已過截止後，這一篇應該可以發',
      lang: 'zh-TW',
    })
    expect(res.status).toBe(201)
  })

  it('fee exactly at the cap is accepted (500 -> 201)', async () => {
    const { res } = await createPost(benCookie, {
      kind: 'request',
      labId: null,
      body: '刚好在跑腿費上限的合法發文 boundary-500',
      lang: 'zh-TW',
      feeOffered: 500,
    })
    expect(res.status).toBe(201)
  })
})

describe('r1.5 blocking', () => {
  let offenerId = ''
  let blockedTargetId = ''
  let offerByOffener = ''

  beforeAll(async () => {
    // ben opens an offer; anna tries to act on it after ben blocks her.
    const o = await createPost(benCookie, {
      kind: 'offer',
      labId: null,
      body: 'Ben 的團，封鎖後 Anna 不能加入',
      lang: 'zh-TW',
      cutoffAt: Date.now() + 3 * 3_600_000,
    })
    offerByOffener = o.id
    offenerId = benId
    blockedTargetId = annaId
  })

  it('blocking is idempotent and listed back to me', async () => {
    const first = await call(benCookie, 'POST', '/api/guardrails/blocks', { userId: annaId })
    expect(first.status).toBe(200)
    const again = await call(benCookie, 'POST', '/api/guardrails/blocks', { userId: annaId })
    expect(again.status).toBe(200)
    const list = await call(benCookie, 'GET', '/api/guardrails/blocks')
    const body = await list.json<{ blocks: { blocked_user_id: string }[] }>()
    expect(body.blocks.some((b) => b.blocked_user_id === annaId)).toBe(true)
  })

  it('a blocked user does not see the blocker posts in feed (and vice versa)', async () => {
    const feedAsAnna = await call(annaCookie, 'GET', '/api/posts/feed')
    const a = await feedAsAnna.json<{ posts: { id: string }[] }>()
    expect(a.posts.some((p) => p.id === offerByOffener)).toBe(false)
    const feedAsBen = await call(benCookie, 'GET', '/api/posts/feed')
    const b = await feedAsBen.json<{ posts: { id: string }[] }>()
    expect(b.posts.some((p) => p.id === annasPostId)).toBe(false)
  })

  it('a blocked user cannot open the blocker detail nor join their offer', async () => {
    const detail = await call(annaCookie, 'GET', `/api/posts/${offerByOffener}`)
    expect(detail.status).toBe(404)
    const join = await call(annaCookie, 'POST', `/api/posts/${offerByOffener}/join`, {})
    expect(join.status).toBe(403)
    expect(((await join.json()) as { error: string }).error).toBe('blocked')
  })

  it('unblocking restores visibility', async () => {
    await call(benCookie, 'DELETE', `/api/guardrails/blocks/${annaId}`)
    const feedAsAnna = await call(annaCookie, 'GET', '/api/posts/feed')
    const a = await feedAsAnna.json<{ posts: { id: string }[] }>()
    expect(a.posts.some((p) => p.id === offerByOffener)).toBe(true)
    expect(offenerId === benId && blockedTargetId === annaId).toBe(true)
  })

  it('the reverse direction blocks actions too (join + claim)', async () => {
    // First Ben helps on Anna's request (no block yet) so there is a
    // responder to try to claim later.
    const help = await call(benCookie, 'POST', `/api/posts/${annasPostId}/help`)
    expect(help.status).toBe(200)
    // Now ANNA blocks BEN: she must not act on HIS posts either.
    const block = await call(annaCookie, 'POST', '/api/guardrails/blocks', { userId: benId })
    expect(block.status).toBe(200)
    const join = await call(annaCookie, 'POST', `/api/posts/${offerByOffener}/join`, {})
    expect(join.status).toBe(403)
    expect(((await join.json()) as { error: string }).error).toBe('blocked')
    // And she may not hand her request to the user she blocked.
    const claim = await call(annaCookie, 'POST', `/api/posts/${annasPostId}/claim`, {
      responderId: benId,
    })
    expect(claim.status).toBe(403)
    expect(((await claim.json()) as { error: string }).error).toBe('blocked')
    await call(annaCookie, 'DELETE', `/api/guardrails/blocks/${benId}`)
  })
})

describe('r1.5 reporting', () => {
  it('reports a post and a user; repeats are idempotent no-ops', async () => {
    const r1 = await call(benCookie, 'POST', '/api/guardrails/reports', {
      kind: 'post',
      targetId: annasPostId,
      reason: 'r1.5 test report',
    })
    expect(r1.status).toBe(200)
    const r2 = await call(benCookie, 'POST', '/api/guardrails/reports', {
      kind: 'post',
      targetId: annasPostId,
    })
    expect(r2.status).toBe(200)
    const r3 = await call(annaCookie, 'POST', '/api/guardrails/reports', {
      kind: 'user',
      targetId: benId,
    })
    expect(r3.status).toBe(200)
    const rows = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports').first<{ n: number }>()
    expect(Number(rows.n)).toBe(2) // deduped by (reporter, kind, target)
  })

  it('self-report and ghost target are refused; anonymous cannot report', async () => {
    expect((await call(annaCookie, 'POST', '/api/guardrails/reports', { kind: 'user', targetId: annaId })).status).toBe(400)
    expect((await call(annaCookie, 'POST', '/api/guardrails/reports', { kind: 'post', targetId: 'nope' })).status).toBe(404)
    expect((await call('', 'POST', '/api/guardrails/reports', { kind: 'post', targetId: annasPostId })).status).toBe(401)
  })

  it('anonymous cannot read blocks/reports; self-block refused; long reason 400', async () => {
    expect((await call('', 'GET', '/api/guardrails/blocks')).status).toBe(401)
    expect((await call('', 'GET', '/api/guardrails/reports')).status).toBe(401)
    expect(
      (await call(annaCookie, 'POST', '/api/guardrails/blocks', { userId: annaId })).status,
    ).toBe(400)
    const longReason = '長'.repeat(201)
    expect(
      (await call(annaCookie, 'POST', '/api/guardrails/reports', {
        kind: 'post',
        targetId: annasOfferId,
        reason: longReason,
      })).status,
    ).toBe(400)
  })

  it('admin sees the read-only list; a non-admin gets 403', async () => {
    const admin = await call(caraCookie, 'GET', '/api/guardrails/reports')
    expect(admin.status).toBe(200)
    const body = await admin.json<{ reports: { kind: string; target_label: string | null }[] }>()
    expect(body.reports.length).toBe(2)
    expect(body.reports.some((r) => r.kind === 'post' && r.target_label != null)).toBe(true)
    const notAdmin = await call(benCookie, 'GET', '/api/guardrails/reports')
    expect(notAdmin.status).toBe(403)
  })
})

describe('r1.5 rate bucket housekeeping (DO pass prunes stale buckets)', () => {
  it('stale rows are removed by processDue, fresh ones kept', async () => {
    await env.DB.prepare(
      `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES
        ('magic:email:stale-bucket', 3, ?),
        ('magic:global:99999', 1, ?)`,
    )
      .bind(Date.now() - 3 * 24 * 3600_000, Date.now() - 60_000)
      .run()
    const stub = env.FEED_CHANNELS.get(env.FEED_CHANNELS.idFromName('open-marketplace'))
    const out = await stub.fetch(new Request('http://do/process-due'))
    expect(out.status).toBe(200)
    const gone = await env.DB.prepare('SELECT id FROM rate_limit_bucket WHERE id = ?')
      .bind('magic:email:stale-bucket')
      .first()
    expect(gone).toBeNull()
    const kept = await env.DB.prepare('SELECT id FROM rate_limit_bucket WHERE id = ?')
      .bind('magic:global:99999')
      .first()
    expect(kept).not.toBeNull()
  })
})
