import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { enrichStore, needsEnrichment } from '../worker/ai/places.ts'
import sql0001 from '../migrations/0001_init.sql?raw'
import sql0002 from '../migrations/0002_domain.sql?raw'
import sql0003 from '../migrations/0003_order_sheet.sql?raw'
import sql0004 from '../migrations/0004_request_expired_status.sql?raw'

async function execSql(sql: string) {
  for (const stmt of sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await env.DB.prepare(stmt).run()
  }
}

beforeAll(async () => {
  await execSql(sql0001)
  await execSql(sql0002)
  await execSql(sql0003)
  await execSql(sql0004)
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

describe('places: request format (M1)', () => {
  it('the Text Search field mask uses the places. prefix and requests id', async () => {
    // 測試前提：API key 用明確的測試值，不打真實 API。
    const hadKey = env.GOOGLE_MAPS_API_KEY
    ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = 'test-key-not-secret'
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      const storeId = await insertStore('mask-test 商店')
      await enrichStore(env, { id: storeId, canonical_name: 'mask-test 商店' })
      expect(mock.calls.length).toBe(1)
      const mask = mock.calls[0]!.headers['X-Goog-FieldMask']
      expect(mask).toBeDefined()
      const fields = mask.split(',')
      // Every requested field must carry the places. namespace prefix, and
      // the place id must be explicitly requested (it is what we store
      // permanently). No menuUri: Places New does not offer one.
      for (const f of fields) expect(f.startsWith('places.')).toBe(true)
      expect(fields).toContain('places.id')
      expect(fields.some((f) => f.toLowerCase().includes('menu'))).toBe(false)
    } finally {
      mock.restore()
      ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = hadKey
    }
  })

  it('writes the place id permanently and the display fields as a stamped cache', async () => {
    const hadKey = env.GOOGLE_MAPS_API_KEY
    ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = 'test-key-not-secret'
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      const storeId = await insertStore('stamp-test 商店')
      await enrichStore(env, { id: storeId, canonical_name: 'stamp-test 商店' })
      const row = await env.DB
        .prepare(
          'SELECT place_id, map_meta_json, map_meta_at, enriched_at FROM stores WHERE id = ?',
        )
        .bind(storeId)
        .first<{
          place_id: string | null
          map_meta_json: string | null
          map_meta_at: number | null
          enriched_at: number | null
        }>()
      expect(row?.place_id).toBe(PLACE.id)
      expect(row?.map_meta_at).not.toBeNull()
      expect(row?.enriched_at).not.toBeNull()
      expect(row?.map_meta_json).toContain(PLACE.googleMapsUri)
    } finally {
      mock.restore()
      ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = hadKey
    }
  })

  it('a second lookup within the cache TTL does not call the API again', async () => {
    const hadKey = env.GOOGLE_MAPS_API_KEY
    ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = 'test-key-not-secret'
    const mock = mockPlacesFetch({ places: [PLACE] })
    try {
      const storeId = await insertStore('cache-test 商店')
      await enrichStore(env, { id: storeId, canonical_name: 'cache-test 商店' })
      await enrichStore(env, { id: storeId, canonical_name: 'cache-test 商店' })
      expect(mock.calls.length).toBe(1)
    } finally {
      mock.restore()
      ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = hadKey
    }
  })

  it('API failure leaves the store row untouched (manual store path stays usable)', async () => {
    const hadKey = env.GOOGLE_MAPS_API_KEY
    ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = 'test-key-not-secret'
    const mock = mockPlacesFetch({}, false)
    const errSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const storeId = await insertStore('fail-test 商店')
      await enrichStore(env, { id: storeId, canonical_name: 'fail-test 商店' })
      const row = await env.DB
        .prepare('SELECT place_id, map_meta_json FROM stores WHERE id = ?')
        .bind(storeId)
        .first<{ place_id: string | null; map_meta_json: string | null }>()
      expect(row?.place_id).toBeNull()
      expect(row?.map_meta_json).toBeNull()
    } finally {
      errSpy.mockRestore()
      mock.restore()
      ;(env as { GOOGLE_MAPS_API_KEY?: string }).GOOGLE_MAPS_API_KEY = hadKey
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

describe('places: enrichment freshness rule (M1)', () => {
  it('never enriched or stale display cache -> needs refresh', () => {
    expect(needsEnrichment({ place_id: null, map_meta_at: null })).toBe(true)
    expect(
      needsEnrichment({ place_id: 'x', map_meta_at: Date.now() - 31 * 24 * 3600_000 }),
    ).toBe(true)
    expect(needsEnrichment({ place_id: 'x', map_meta_at: null })).toBe(true)
  })

  it('recent display cache -> no refresh needed', () => {
    expect(needsEnrichment({ place_id: 'x', map_meta_at: Date.now() - 1000 })).toBe(false)
  })
})
