import { env } from 'cloudflare:workers'
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'
import { parseMapsUrl } from '../worker/ai/mapurl.ts'

const BASE = 'http://foodwho.local'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>
const PLACE_ID = 'ChIJTestPlaceId00000'

let cookie = ''

async function call(method: string, path: string, body?: unknown) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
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

beforeAll(async () => {
  await applyAppSchema()
  const req = new IncomingRequest(`${BASE}/api/_bootstrap/auth-migrate`, {
    method: 'POST',
    headers: { 'x-bootstrap-key': env.BOOTSTRAP_SECRET },
  })
  const ctx = createExecutionContext()
  await worker.fetch(req, env, ctx)
  await waitOnExecutionContext(ctx)
  await seedSmtpTestConfig(env)

  // A store with a known place ID, for link-resolution dedupe tests.
  await env.DB.prepare(
    'INSERT OR IGNORE INTO stores (id, canonical_name, aliases, place_id, enriched_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)',
  )
    .bind('store-pl', '測試店', '[]', PLACE_ID, Date.now())
    .run()

  cookie = await login('dave@example.edu')
})

describe('parseMapsUrl (pure)', () => {
  it('reads place_id from query params', () => {
    const a = parseMapsUrl(`https://maps.google.com/?place_id=${PLACE_ID}`)
    expect(a.placeId).toBe(PLACE_ID)
    const b = parseMapsUrl(`https://www.google.com/maps/search/?api=1&query=X&query_place_id=${PLACE_ID}`)
    expect(b.placeId).toBe(PLACE_ID)
  })

  it('reads a hex pair from a data payload', () => {
    const a = parseMapsUrl(
      'https://www.google.com/maps/data=!4m5!1s0x844c2fc4f3555555:0x3b83c8d18e555555',
    )
    expect(a.placeId).toBe('0x844c2fc4f3555555:0x3b83c8d18e555555')
  })

  it('reads a decoded name slug from /place/', () => {
    const slug = '南門頓陽豆漿'
    const a = parseMapsUrl(`https://www.google.com/maps/place/${encodeURIComponent(slug)}/`)
    expect(a.slug).toBe(slug)
    expect(a.placeId).toBeNull()
  })

  it('rejects non-Maps hosts and garbage', () => {
    expect(parseMapsUrl('https://example.com/place/x')).toEqual({ placeId: null, slug: null })
    expect(parseMapsUrl('not a url')).toEqual({ placeId: null, slug: null })
    // short links carry no parseable data before redirect
    expect(parseMapsUrl('https://maps.app.goo.gl/ABC')).toEqual({ placeId: null, slug: null })
  })
})

describe('store link resolution + shared menu', () => {
  it('resolves a link to the store by place ID', async () => {
    const res = await call('POST', '/api/stores/resolve-link', {
      mapsUrl: `https://www.google.com/maps/place/?place_id=${PLACE_ID}`,
    })
    expect(res.status).toBe(200)
    const body = await res.json<{ store: { id: string; canonical_name: string } }>()
    expect(body.store.id).toBe('store-pl')
    expect(body.store.canonical_name).toBe('測試店')
  })

  it('creates a store from a slug URL and reuses it on the second link', async () => {
    const url = 'https://www.google.com/maps/place/%E6%96%B0%E6%B8%AC%E8%A9%A6%E5%BB%A0/'
    const first = await call('POST', '/api/stores/resolve-link', { mapsUrl: url })
    expect(first.status).toBe(200)
    const a = await first.json<{ store: { id: string; canonical_name: string; created: boolean } }>()
    expect(a.store.canonical_name).toBe('新測試廠')
    const second = await call('POST', '/api/stores/resolve-link', { mapsUrl: url })
    const b = await second.json<{ store: { id: string } }>()
    expect(b.store.id).toBe(a.store.id) // dedupe: same link → same store
  })

  it('parse accepts mapsUrl and returns the linked store + menu shape', async () => {
    const res = await call('POST', '/api/ai/parse', {
      text: '幫我去測試店帶東西，有人一起嗎',
      mapsUrl: `https://www.google.com/maps/place/?place_id=${PLACE_ID}`,
    })
    expect(res.status).toBe(200)
    const body = await res.json<{
      draft: { cutoffAt: number | null; runAt: number | null }
      store: { id: string } | null
      menu: unknown
    }>()
    expect(body.store?.id).toBe('store-pl')
    expect('cutoffAt' in body.draft).toBe(true)
    expect('runAt' in body.draft).toBe(true)
  })

  it('posts sync the shared menu and a later post updates it', async () => {
    const first = await call('POST', '/api/posts', {
      kind: 'offer',
      body: '測試店菜單同步測試第一版',
      cutoffAt: Date.now() + 2 * 3600_000,
      storeId: 'store-pl',
      items: [{ name: '豆漿', qty: 1 }],
      updateMenu: true,
    })
    expect(first.status).toBe(201)

    let res = await call('POST', '/api/stores/resolve-link', {
      mapsUrl: `https://www.google.com/maps/place/?place_id=${PLACE_ID}`,
    })
    let body = await res.json<{ menu: { items: { name: string }[] } | null }>()
    expect(body.menu?.items.map((i) => i.name)).toEqual(['豆漿'])

    // rate limit: backdate the first post so the second creation is allowed
    await env.DB.prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(Date.now() - 3 * 60_000, (await first.json<{ id: string }>()).id)
      .run()

    const second = await call('POST', '/api/posts', {
      kind: 'offer',
      body: '測試店菜單同步測試第二版更新',
      cutoffAt: Date.now() + 2 * 3600_000,
      storeId: 'store-pl',
      items: [
        { name: '豆漿', qty: 2 },
        { name: '油條', qty: 1 },
      ],
      updateMenu: true,
    })
    expect(second.status).toBe(201)

    res = await call('POST', '/api/stores/resolve-link', {
      mapsUrl: `https://www.google.com/maps/place/?place_id=${PLACE_ID}`,
    })
    body = await res.json<{ menu: { items: { name: string }[] } | null }>()
    expect(body.menu?.items.map((i) => i.name)).toEqual(['豆漿', '油條'])
  })
})