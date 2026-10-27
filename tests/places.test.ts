import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { enrichStore, needsEnrichment } from '../worker/ai/places.ts'
import { mapsUrlForPlace } from '../worker/ai/mapslink.ts'
import { applyAppSchema, execSql } from './helpers/schema.ts'
import sql0002 from '../migrations/0002_domain.sql?raw'

beforeAll(async () => {
  await applyAppSchema()
})

const PLACE = {
  id: 'places/fake-place-id-1',
  displayName: { text: ' fake-store ', languageCode: 'zh-TW' },
  formattedAddress: '台北市',
  googleMapsUri: 'https://maps.google.com/?cid=1',
  businessStatus: 'OPERATIONAL',
}

async function insertStore(name: string): Promise<string> {
  const id = `store-${name}`
  await env.DB
    .prepare('INSERT INTO stores (id, canonical_name, aliases, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, name, '[]', Date.now())
    .run()
  return id
}

function mockPlacesFetch(body: unknown, ok = true) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (!url.includes('places.googleapis.com')) return realFetch(input, init)
    calls.push({
      url,
      headers: Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>),
      ),
    })
    return new Response(JSON.stringify(body), {
      status: ok ? 200 : 500,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = realFetch) }
}

/** Run `fn` with a test API key and an optional restored env afterwards. */
async function withTestKey(fn: () => Promise<void>): Promise<void> {
  const hadKey = env.GOOGLE_MAPS_API_KEY
  ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = 'test-key-not-secret'
  try {
    await fn()
  } finally {
    ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = hadKey
  }
}

describe('places: ID-Only request and storage (B4)', () => {
  it('the field mask requests places.id ONLY — no display fields to leak', async () => {
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      await withTestKey(async () => {
        const storeId = await insertStore('mask-test 商店')
        await enrichStore(env, { id: storeId, canonical_name: 'mask-test 商店' })
      })
      expect(mock.calls.length).toBe(1)
      const mask = mock.calls[0]!.headers['X-Goog-FieldMask']
      expect(mask).toBeDefined()
      const fields = mask.split(',')
      for (const f of fields) expect(f.startsWith('places.')).toBe(true)
      expect(fields).toEqual(['places.id'])
      expect(fields.some((f) => /display|address|mapsuri|business|opening|menu/i.test(f))).toBe(false)
    } finally {
      mock.restore()
    }
  })

  it('stores ONLY the place id + our own timestamp; legacy display JSON stays untouched', async () => {
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      let storeId = ''
      await withTestKey(async () => {
        storeId = await insertStore('idonly-test 商店')
        // pre-existing legacy display value (old row) — must not be modified,
        // and must NOT be re-written with new Google data either.
        await env.DB
          .prepare('UPDATE stores SET map_meta = ? WHERE id = ?')
          .bind('{"googleMapsUri":"https://legacy.example/old"}', storeId)
          .run()
        await enrichStore(env, { id: storeId, canonical_name: 'idonly-test 商店' })
      })
      const row = await env.DB
        .prepare('SELECT place_id, map_meta, enriched_at FROM stores WHERE id = ?')
        .bind(storeId)
        .first<{ place_id: string | null; map_meta: string | null; enriched_at: number | null }>()
      expect(row?.place_id).toBe(PLACE.id)
      expect(row?.enriched_at).not.toBeNull()
      // the OLD value survives byte-for-byte (deletion needs approval), and
      // no new Google display payload was written anywhere.
      expect(row?.map_meta).toBe('{"googleMapsUri":"https://legacy.example/old"}')
      expect(JSON.stringify(row).includes(PLACE.googleMapsUri)).toBe(false)
    } finally {
      mock.restore()
    }
  })

  it('KV caches name -> place id only, under the versioned v2 key (never a response payload)', async () => {
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      await withTestKey(async () => {
        const storeId = await insertStore('kvid-test 商店')
        await enrichStore(env, { id: storeId, canonical_name: 'kvid-test 商店' })
      })
      const cached = await env.CACHE.get('places:v2:id:kvid-test 商店')
      expect(cached).toBe(PLACE.id)
      expect(cached?.includes(PLACE.displayName.text)).toBe(false)
      expect(cached?.includes('台北市')).toBe(false)
    } finally {
      mock.restore()
    }
  })

  it('a response entry missing id never nulls out an existing place_id', async () => {
    // B4 regression: COALESCE keeps the id we already have.
    const storeId = await insertStore('noid-test 商店')
    await env.DB
      .prepare('UPDATE stores SET place_id = ? WHERE id = ?')
      .bind('places/existing-id', storeId)
      .run()
    const mock = mockPlacesFetch({ places: [{ displayName: { text: 'no id here' } }] })
    try {
      await withTestKey(async () => {
        await enrichStore(env, { id: storeId, canonical_name: 'noid-test 商店' })
      })
    } finally {
      mock.restore()
    }
    const row = await env.DB
      .prepare('SELECT place_id FROM stores WHERE id = ?')
      .bind(storeId)
      .first<{ place_id: string | null }>()
    expect(row?.place_id).toBe('places/existing-id')
  })

  it('second lookup within the cache TTL does not call the API again', async () => {
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      await withTestKey(async () => {
        const storeId = await insertStore('cache-test 商店')
        await enrichStore(env, { id: storeId, canonical_name: 'cache-test 商店' })
        await enrichStore(env, { id: storeId, canonical_name: 'cache-test 商店' })
      })
      expect(mock.calls.length).toBe(1)
    } finally {
      mock.restore()
    }
  })

  it('negative result is cached as a marker and not re-queried', async () => {
    const mock = mockPlacesFetch({})
    try {
      await withTestKey(async () => {
        const storeId = await insertStore('neg-test 商店')
        await enrichStore(env, { id: storeId, canonical_name: 'neg-test 商店' })
        await enrichStore(env, { id: storeId, canonical_name: 'neg-test 商店' })
      })
      expect(mock.calls.length).toBe(1)
      const cached = await env.CACHE.get('places:v2:id:neg-test 商店')
      expect(cached).toBe('null')
    } finally {
      mock.restore()
    }
  })

  it('a legacy full-JSON KV entry is never read or overwritten (data preservation)', async () => {
    // Correction round 2: writing over the legacy key would DELETE old data
    // without approval. Legacy places:<name> entries must stay byte-for-byte
    // and expire on their own TTL; new data lives under places:v2:id:.
    const legacyKey = 'places:legacy-test 商店'
    const legacyValue = JSON.stringify(PLACE)
    await env.CACHE.put(legacyKey, legacyValue, { expirationTtl: 30 * 24 * 3600 })
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      await withTestKey(async () => {
        const storeId = await insertStore('legacy-test 商店')
        await enrichStore(env, { id: storeId, canonical_name: 'legacy-test 商店' })
      })
    } finally {
      mock.restore()
    }
    // legacy entry untouched, byte-for-byte
    expect(await env.CACHE.get(legacyKey)).toBe(legacyValue)
    // the legacy entry is also NOT treated as a cache hit (fresh lookup ran)
    expect(mock.calls.length).toBe(1)
    // and new data is under the v2 key, ID-only
    expect(await env.CACHE.get('places:v2:id:legacy-test 商店')).toBe(PLACE.id)
  })

  it('API failure leaves the store row untouched (manual store path stays usable)', async () => {
    const mock = mockPlacesFetch({}, false)
    const errSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await withTestKey(async () => {
        const storeId = await insertStore('fail-test 商店')
        await enrichStore(env, { id: storeId, canonical_name: 'fail-test 商店' })
        const row = await env.DB
          .prepare('SELECT place_id, map_meta FROM stores WHERE id = ?')
          .bind(storeId)
          .first<{ place_id: string | null; map_meta: string | null }>()
        expect(row?.place_id).toBeNull()
        expect(row?.map_meta).toBeNull()
      })
    } finally {
      errSpy.mockRestore()
      mock.restore()
    }
  })

  it('no API key configured = strict no-op (no network, no writes)', async () => {
    const hadKey = env.GOOGLE_MAPS_API_KEY
    ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = undefined
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      const storeId = await insertStore('nokey-test 商店')
      await enrichStore(env, { id: storeId, canonical_name: 'nokey-test 商店' })
      expect(mock.calls.length).toBe(0)
    } finally {
      mock.restore()
      ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = hadKey
    }
  })
})

describe('places: enrichment freshness rule', () => {
  it('never enriched or stale -> needs refresh', () => {
    expect(needsEnrichment({ place_id: null, enriched_at: null })).toBe(true)
    expect(
      needsEnrichment({ place_id: 'x', enriched_at: Date.now() - 31 * 24 * 3600_000 }),
    ).toBe(true)
    expect(needsEnrichment({ place_id: 'x', enriched_at: null })).toBe(true)
  })

  it('recent enrichment -> no refresh needed', () => {
    expect(needsEnrichment({ place_id: 'x', enriched_at: Date.now() - 1000 })).toBe(false)
  })
})

describe('maps link derived from place id (B4)', () => {
  it('uses the official cross-platform Maps URL form with query + query_place_id', () => {
    const url = mapsUrlForPlace('ChIJ-fake id', 'MIT 早餐店')
    const u = new URL(url)
    expect(u.origin + u.pathname).toBe('https://www.google.com/maps/search/')
    expect(u.searchParams.get('api')).toBe('1')
    expect(u.searchParams.get('query')).toBe('MIT 早餐店')
    expect(u.searchParams.get('query_place_id')).toBe('ChIJ-fake id')
  })
})

// keep the harness import used (sql0002 referenced for a schema note test)
describe('schema note', () => {
  it('stores keeps the original map_meta column name (no destructive rename in 0005)', async () => {
    await execSql('SELECT 1')
    const cols = await env.DB.prepare("SELECT name FROM pragma_table_info('stores')").all<{
      name: string
    }>()
    const names = (cols.results ?? []).map((c) => c.name)
    expect(names).toContain('map_meta')
    expect(names).toContain('place_id')
    expect(names).toContain('enriched_at')
    expect(names).not.toContain('map_meta_json')
    expect(sql0002).toContain('map_meta TEXT')
  })
})
