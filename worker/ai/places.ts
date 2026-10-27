/**
 * Google Places API (New) — Text Search field mask.
 *
 * Field masks MUST carry the `places.` prefix and the `id` field must be
 * requested explicitly (the response shape is places[] with namespaced
 * fields). See:
 * https://developers.google.com/maps/documentation/places/web-service/text-search
 */
const PLACES_FIELDS = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.googleMapsUri',
  'places.businessStatus',
  'places.currentOpeningDateTime',
  'places.regularOpeningHours.openNow',
]

/**
 * Display-cache TTL. Google's caching rules are per-field, not blanket:
 * - place_id is exempt from caching restrictions and may be stored
 *   indefinitely (stored in stores.place_id).
 * - latitude/longitude may be cached for at most 30 consecutive days.
 * - everything else must not be pre-fetched or stored beyond what the
 *   documentation allows; treat display fields as a short-lived cache.
 * So: KV entries expire (30 days for a successful lookup, 1 day for a
 * negative lookup); D1 keeps the place_id plus a JSON *display cache*
 * (map_meta_json) stamped with map_meta_at. We do NOT claim a blanket
 * 30-day storage right for all fields; re-enrichment refreshes the cache.
 * https://developers.google.com/maps/documentation/places/web-service/policies
 */
const POSITIVE_CACHE_TTL_S = 30 * 24 * 3600
const NEGATIVE_CACHE_TTL_S = 24 * 3600

/** Cache age after which we re-call the API for an existing store. */
export const ENRICH_FRESH_MS = 30 * 24 * 3600_000

/**
 * Whether a stores row needs (re-)enrichment: never enriched, or the
 * display cache is older than ENRICH_FRESH_MS. The place_id itself is kept
 * forever, so re-enrichment is a refresh, not a fresh discovery.
 */
export function needsEnrichment(store: {
  place_id: string | null
  map_meta_at: number | null
}): boolean {
  if (!store.place_id) return true
  return store.map_meta_at == null || Date.now() - store.map_meta_at > ENRICH_FRESH_MS
}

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
    meta = cached === 'null' ? null : JSON.parse(cached)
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
        expirationTtl: POSITIVE_CACHE_TTL_S,
        metadata: { cachedAt: Date.now() },
      })
    } else {
      await env.CACHE.put(cacheKey, 'null', { expirationTtl: NEGATIVE_CACHE_TTL_S })
    }
  }

  if (!meta) return
  const place = meta as Record<string, unknown>
  const now = Date.now()
  // Per-field storage: the place_id is permanent (allowed); the remaining
  // fields go into a stamped, refreshable display cache (map_meta_json),
  // not an unlabeled permanent record. The legacy map_meta column is left
  // untouched (production data is not deleted by this change).
  await env.DB.prepare(
    `UPDATE stores
     SET place_id = ?, map_meta_json = ?, map_meta_at = ?, enriched_at = ?
     WHERE id = ?`,
  )
    .bind(
      (place.id as string | undefined) ?? null,
      JSON.stringify(place),
      now,
      now,
      store.id,
    )
    .run()
}
