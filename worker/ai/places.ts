const PLACES_FIELDS = [
  'displayName',
  'formattedAddress',
  'googleMapsUri',
  'websiteUri',
  'businessStatus',
  'currentOpeningDateTime',
  'regularOpeningHours.openNow',
]

/**
 * Google Places enrichment (Places API New). Cached per query in KV.
 * No-op when GOOGLE_MAPS_API_KEY is not configured.
 */
export async function enrichStore(
  env: Env,
  store: { id: string; canonical_name: string },
): Promise<void> {
  if (!env.GOOGLE_MAPS_API_KEY) return

  const cacheKey = `places:${store.canonical_name.toLowerCase()}`
  let meta: unknown = null

  const cached = await env.CACHE.get(cacheKey)
  if (cached) {
    meta = JSON.parse(cached)
  } else {
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': env.GOOGLE_MAPS_API_KEY,
        'X-Goog-FieldMask': PLACES_FIELDS.join(','),
      },
      body: JSON.stringify({
        textQuery: store.canonical_name,
        languageCode: 'zh-TW',
        regionCode: 'TW',
        maxResultCount: 1,
      }),
    })
    if (!res.ok) {
      console.warn('[places] search failed', res.status)
      return
    }
    const body = (await res.json()) as { places?: Record<string, unknown>[] }
    meta = body.places?.[0] ?? null
    if (meta) {
      await env.CACHE.put(cacheKey, JSON.stringify(meta), {
        expirationTtl: 30 * 24 * 3600,
        metadata: { cachedAt: Date.now() },
      })
    } else {
      await env.CACHE.put(cacheKey, 'null', { expirationTtl: 24 * 3600 })
    }
  }

  if (!meta) return
  const place = meta as Record<string, unknown>
  await env.DB.prepare(
    `UPDATE stores
     SET place_id = ?, map_meta = ?, enriched_at = ?
     WHERE id = ?`,
  )
    .bind(
      (place.id as string | undefined) ?? null,
      JSON.stringify(place),
      Date.now(),
      store.id,
    )
    .run()
}
