/**
 * Google Places API (New) — Text Search, ID-Only usage.
 *
 * Storage rules (correction round B4, per
 * https://cloud.google.com/maps-platform/terms/maps-service-terms and
 * https://developers.google.com/maps/documentation/places/web-service/policies):
 * - The ONLY Places response data we persist is the place ID, which the
 *   terms explicitly exempt from storage limits (stores.place_id).
 * - We do NOT store display fields (names, addresses, URIs, business
 *   status, opening hours) in D1 or KV: the 30-day allowance concerns
 *   latitude/longitude caching, not a blanket permission, and this request
 *   does not even fetch lat/lng. What we keep alongside place_id is our
 *   own data (canonical_name / aliases).
 * - The request asks for `places.id` only ("Text Search (ID Only)" usage,
 *   which is also the no-cost mode), so there is no display payload to
 *   leak into storage. Field masks MUST carry the `places.` prefix and
 *   must request `places.id` explicitly.
 * - Map links are generated at display time from the place ID (see
 *   worker/ai/mapslink.ts) — Google Maps URLs need no API key and store
 *   nothing on our side.
 * - Legacy rows written before this change may still hold display JSON in
 *   stores.map_meta / map_meta_json, and legacy KV entries under
 *   places:<name> may still hold old response payloads. Deleting or
 *   NULL-ing them is a data deletion that has NOT been approved, so this
 *   round neither reads nor writes them (new data uses the versioned
 *   places:v2:id: namespace); legacy KV entries expire on their own TTL.
 *   A cleanup plan for the D1 values is listed for approval. Do not claim
 *   full historical-storage compliance because of this change.
 */
const PLACES_FIELDS = ['places.id']

/**
 * KV caches name -> place_id (plus negative results) only. The TTL is OUR
 * revalidation policy (bounds staleness of a wrong match), not a claim that
 * Google grants a 30-day storage right — place IDs themselves carry no
 * caching restriction.
 *
 * Versioned key namespace (correction round 2): new entries live under
 * places:v2:id:<name>. The legacy `places:<name>` keys are NEVER read,
 * written or deleted — reading a legacy full-JSON entry and writing back
 * over the same key would overwrite (i.e. delete) historical data without
 * approval. Legacy entries expire on their own original TTL instead.
 */
const POSITIVE_CACHE_TTL_S = 30 * 24 * 3600
const NEGATIVE_CACHE_TTL_S = 24 * 3600
const CACHE_KEY_PREFIX = 'places:v2:id:'

/** Age after which we re-check a store's place ID (our own policy). */
export const ENRICH_FRESH_MS = 30 * 24 * 3600_000

/**
 * Whether a stores row needs (re-)enrichment: never enriched, or the last
 * attempt is older than ENRICH_FRESH_MS. enriched_at is our own timestamp;
 * the place_id itself is kept forever, so re-enrichment is a refresh.
 */
export function needsEnrichment(store: {
  place_id: string | null
  enriched_at: number | null
}): boolean {
  if (!store.place_id) return true
  return store.enriched_at == null || Date.now() - store.enriched_at > ENRICH_FRESH_MS
}

/**
 * Resolve and store a Google place ID for a store row. No-op when
 * GOOGLE_MAPS_API_KEY is not configured (manual store path unchanged).
 */
export async function enrichStore(
  env: Env,
  store: { id: string; canonical_name: string },
): Promise<void> {
  if (!env.GOOGLE_MAPS_API_KEY) return

  const cacheKey = CACHE_KEY_PREFIX + store.canonical_name.toLowerCase()
  let placeId: string | null | undefined // undefined = unknown (no cache hit)

  const cached = await env.CACHE.get(cacheKey)
  if (cached != null) {
    // v2 entries are always a place ID or the 'null' negative marker.
    // Legacy `places:<name>` entries are not read at all (see above).
    placeId = cached === 'null' ? null : cached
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
    const body = (await res.json()) as { places?: { id?: string }[] }
    // A malformed response (entry without id) is treated as no result, and
    // never as "clear the id we already have".
    placeId = body.places?.[0]?.id ?? null
    // Cache holds only the ID (or the negative marker) — never a
    // response payload.
    await env.CACHE.put(cacheKey, placeId ?? 'null', {
      expirationTtl: placeId ? POSITIVE_CACHE_TTL_S : NEGATIVE_CACHE_TTL_S,
    })
  }

  const now = Date.now()
  await env.DB.prepare(
    `UPDATE stores
     SET place_id = COALESCE(?, place_id), enriched_at = ?
     WHERE id = ?`,
  )
    .bind(placeId ?? null, now, store.id)
    .run()
}
