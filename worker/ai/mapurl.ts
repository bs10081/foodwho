/**
 * Google Maps URL parsing — the URL is USER INPUT (whatever the author
 * pasted), so the strings we extract from it (place ID, name slug) are
 * treated the same as text the author typed: storable. We never call the
 * Places API here and never persist any Google response payload — this keeps
 * the storage rules in places.ts intact (only place IDs may be persisted).
 *
 * Recognized forms (all user-pasteable):
 * - place_id / query_place_id query params (ChIJ… or 0x…:0x… hex pair)
 * - hex pair inside a `data=!4m…!1s0x…:0x…` payload (or anywhere in search)
 * - `/place/<slug>/` path segment (name slug, URL-decoded)
 * Short links (maps.app.goo.gl / goo.gl) redirect to the full URL; we follow
 * the redirect once and read ONLY the final URL string (no body stored).
 */

export type MapsLinkInfo = { placeId: string | null; slug: string | null }

const EMPTY: MapsLinkInfo = { placeId: null, slug: null }

const HEX_PAIR = /0x[0-9a-f]{8,}:0x[0-9a-f]{8,}/i
const PLACE_ID_PARAM = /^[A-Za-z0-9_-]{10,}$/

function isMapsHost(host: string): boolean {
  const h = host.toLowerCase()
  return (
    h === 'goo.gl' ||
    h === 'maps.app.goo.gl' ||
    h === 'maps.app.link' ||
    h === 'maps.google.com' ||
    h === 'www.google.com' ||
    h.endsWith('.google.com') ||
    h.endsWith('.google.com.tw')
  )
}

/** Pure parse of a (already-resolved) Maps URL. */
export function parseMapsUrl(raw: string): MapsLinkInfo {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return EMPTY
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return EMPTY
  if (!isMapsHost(url.hostname)) return EMPTY

  // 1. Explicit place-ID params.
  for (const key of ['place_id', 'query_place_id']) {
    const v = url.searchParams.get(key)
    if (v && PLACE_ID_PARAM.test(v)) return { placeId: v, slug: slugFrom(url) }
  }
  // 2. Hex pair anywhere in the URL (data= payload or bare).
  const hex = HEX_PAIR.exec(url.search) ?? HEX_PAIR.exec(url.pathname)
  if (hex) return { placeId: hex[0], slug: slugFrom(url) }

  return { placeId: null, slug: slugFrom(url) }
}

function slugFrom(url: URL): string | null {
  const m = /\/place\/([^/]+)/.exec(url.pathname)
  if (!m) return null
  const slug = decodeURIComponent(m[1].replace(/\+/g, ' ')).trim()
  return slug.length > 0 ? slug.slice(0, 200) : null
}

const SHORT_HOSTS = new Set(['goo.gl', 'maps.app.goo.gl', 'maps.app.link'])

/**
 * Resolve short links by following redirects once, then parse. Only the final
 * URL string is kept; response bodies are discarded unread. Full Google Maps
 * URLs are parsed as-is — fetching them redirects to consent/home pages that
 * carry no place data, and shorteners are the only hosts that need it.
 */
export async function resolveMapsUrl(raw: string): Promise<MapsLinkInfo> {
  const trimmed = raw.trim()
  if (!trimmed) return EMPTY
  let final = trimmed
  try {
    const host = new URL(trimmed).hostname.toLowerCase()
    if (SHORT_HOSTS.has(host)) {
      const res = await fetch(trimmed, { redirect: 'follow' })
      // res.url is the final URL after redirects; nothing else is read.
      if (res.url) final = res.url
    }
  } catch {
    /* offline / blocked shortener: parse what we were given */
  }
  return parseMapsUrl(final)
}