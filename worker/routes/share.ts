import { Hono } from 'hono'
import type { AppEnv } from '../app.ts'
import { mapsUrlForPlace } from '../ai/mapslink.ts'
import { renderPostOgPng } from '../og/png.ts'
import { renderPostOgSvg } from '../og/svg.ts'

/**
 * Shareable group-buy links (`/p/:id`) and dynamic Open Graph preview images
 * (`/api/og/post/:id.png` and `/api/og/post/:id.svg`).
 *
 * Privacy invariant (matches R1.5 / R2 anonymous contracts):
 * - NEVER queries or emits emails, user IDs, private pickup point names, or
 *   per-buyer item_text / notes / price estimates.
 * - Only public post metadata (store name, author display name, public body,
 *   coarse area, PUBLIC pickup point name, cutoff/meet times, join/help counts,
 *   capacity, fee offered, school name, and note-stripped structured items).
 */

type PublicPostRow = {
  id: string
  kind: 'offer' | 'request'
  body: string
  lang: string
  meet_at: number | null
  cutoff_at: number | null
  pickup_at: number | null
  status: string
  created_at: number
  area: string | null
  fee_offered: number | null
  capacity: number | null
  author_name: string
  store_name: string | null
  store_place_id: string | null
  pickup_point_name: string | null
  pickup_visibility: string | null
  school_name: string | null
  join_count: number
  help_count: number
  claim_name: string | null
  structured_items: string | null
}

type PublicSummary = {
  id: string
  kind: 'offer' | 'request'
  status: string
  body: string
  lang: string
  meet_at: number | null
  cutoff_at: number | null
  pickup_at: number | null
  created_at: number
  area: string | null
  pickup_point_name: string | null
  fee_offered: number | null
  capacity: number | null
  author_name: string
  store_name: string | null
  store_maps_uri: string | null
  school_name: string | null
  join_count: number
  help_count: number
  claim_name: string | null
  items: { name: string; qty: number }[]
}

const TAIPEI_OFFSET_MS = 8 * 3600_000

function fmtTaipeiClock(ms: number | null): string | null {
  if (ms == null) return null
  const d = new Date(ms + TAIPEI_OFFSET_MS)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function effectiveStatus(row: { status: string; cutoff_at: number | null }, now: number): string {
  if (row.status === 'open' && row.cutoff_at != null && row.cutoff_at < now) return 'expired'
  return row.status
}

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function safeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
}

async function loadPublicPost(db: D1Database, id: string): Promise<PublicSummary | null> {
  const row = await db
    .prepare(
      `SELECT p.id, p.kind, p.body, p.lang, p.meet_at, p.cutoff_at, p.pickup_at, p.status,
              p.created_at, p.area, p.fee_offered, p.capacity,
              u.name AS author_name,
              s.canonical_name AS store_name,
              s.place_id AS store_place_id,
              pp.name AS pickup_point_name,
              pp.visibility AS pickup_visibility,
              sch.name AS school_name,
              (SELECT COUNT(*) FROM orders o WHERE o.post_id = p.id AND o.status NOT IN ('cancelled','expired')) AS join_count,
              (SELECT COUNT(*) FROM responses r WHERE r.post_id = p.id AND r.kind = 'help') AS help_count,
              (SELECT u2.name FROM claims c JOIN user u2 ON u2.id = c.responder_id WHERE c.post_id = p.id) AS claim_name,
              (SELECT st.items FROM structured st WHERE st.post_id = p.id) AS structured_items
         FROM posts p
         JOIN user u ON u.id = p.author_id
         LEFT JOIN stores s ON s.id = p.store_id
         LEFT JOIN pickup_points pp ON pp.id = p.pickup_point_id
         LEFT JOIN schools sch ON sch.id = p.school_id
        WHERE p.id = ?1 AND p.hidden_at IS NULL`,
    )
    .bind(id)
    .first<PublicPostRow>()
  if (!row) return null

  const status = effectiveStatus(row, Date.now())
  const publicPickup = row.pickup_visibility === 'public' ? row.pickup_point_name : null
  const storeMapsUri =
    row.store_place_id && row.store_place_id.length > 0
      ? mapsUrlForPlace(row.store_place_id, row.store_name ?? '')
      : null

  let items: { name: string; qty: number }[] = []
  if (row.structured_items) {
    try {
      const parsed = JSON.parse(row.structured_items) as { name?: string; qty?: number }[]
      items = parsed
        .filter((it) => it && typeof it.name === 'string' && it.name.trim().length > 0)
        .map((it) => ({ name: it.name!.trim(), qty: Math.max(1, Number(it.qty) || 1) }))
    } catch {
      items = []
    }
  }

  return {
    id: row.id,
    kind: row.kind,
    status,
    body: row.body,
    lang: row.lang,
    meet_at: row.meet_at,
    cutoff_at: row.cutoff_at,
    pickup_at: row.pickup_at ?? null,
    created_at: row.created_at,
    area: row.area,
    pickup_point_name: publicPickup,
    fee_offered: row.fee_offered,
    capacity: row.capacity,
    author_name: row.author_name,
    store_name: row.store_name,
    store_maps_uri: storeMapsUri,
    school_name: row.school_name,
    join_count: Number(row.join_count ?? 0),
    help_count: Number(row.help_count ?? 0),
    claim_name: row.claim_name ?? null,
    items,
  }
}

const STATUS_ZH: Record<string, string> = {
  open: '開放中',
  claimed: '已認領',
  closed: '已結單',
  cancelled: '已取消',
  expired: '已截止',
}

function buildOgMeta(post: PublicSummary, origin: string) {
  const isOffer = post.kind === 'offer'
  const statusLabel = STATUS_ZH[post.status] ?? post.status
  const kindLabel = isOffer ? '順路團' : '求代買'
  const cutoffClock = fmtTaipeiClock(post.cutoff_at)
  const meetClock = fmtTaipeiClock(post.meet_at)
  const pickupClock = fmtTaipeiClock(post.pickup_at)
  const headline = post.store_name
    ? post.store_name
    : post.body.replace(/\s+/g, ' ').slice(0, 26) + (post.body.length > 26 ? '…' : '')

  // Compact, information-rich title so LINE/Discord/Telegram readers immediately know the deal.
  const titleBits: string[] = [`[${kindLabel}・${statusLabel}] ${headline}`]
  if (cutoffClock && post.status === 'open') titleBits.push(`${cutoffClock} 截止`)
  if (isOffer && post.join_count > 0) {
    titleBits.push(
      post.capacity != null ? `${post.join_count}/${post.capacity} 人` : `已有 ${post.join_count} 人 +1`,
    )
  }
  if (post.fee_offered != null && (!isOffer || post.fee_offered > 0)) {
    titleBits.push(`跑腿費 $${post.fee_offered}`)
  }
  const ogTitle = `${titleBits.join(' · ')}｜Foodwho`

  // Rich description with author, times, location, items, and snippet.
  const descBits: string[] = [isOffer ? `👤 ${post.author_name} 開團` : `👤 ${post.author_name} 委託`]
  if (cutoffClock) descBits.push(`⏰ ${cutoffClock} 截止`)
  if (meetClock) descBits.push(`🚶 ${meetClock} 購買`)
  if (pickupClock) descBits.push(`🛍 ${pickupClock} 取單`)
  if (post.pickup_point_name) descBits.push(`📍 ${post.pickup_point_name}`)
  else if (post.area) descBits.push(`📍 ${post.area}`)
  if (post.fee_offered != null) descBits.push(`💰 跑腿費 $${post.fee_offered}`)
  if (post.items.length > 0) {
    const previewItems = post.items
      .slice(0, 4)
      .map((it) => it.name)
      .join('、')
    descBits.push(`🧋 品項：${previewItems}${post.items.length > 4 ? '等' : ''}`)
  }
  const cleanBody = post.body.replace(/\s+/g, ' ').trim()
  const snippet = cleanBody.length > 90 ? `${cleanBody.slice(0, 89)}…` : cleanBody
  const ogDescription = `${descBits.join(' · ')} — ${snippet}`

  const version = `${post.status}-${post.join_count}-${post.help_count}`
  const ogUrl = `${origin}/p/${encodeURIComponent(post.id)}`
  const ogImage = `${origin}/api/og/post/${encodeURIComponent(post.id)}.png?v=${encodeURIComponent(version)}`

  return {
    ogTitle,
    ogDescription,
    ogUrl,
    ogImage,
    statusLabel,
    kindLabel,
    cutoffClock,
    meetClock,
    headline,
    snippet,
  }
}

const FALLBACK_HTML = `<!doctype html>
<html lang="zh-TW">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Foodwho</title>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`

export const ogRoutes = new Hono<AppEnv>()

ogRoutes.get('/post/:idAndExt', async (c) => {
  const raw = c.req.param('idAndExt') ?? ''
  const isSvg = raw.endsWith('.svg')
  const isPng = raw.endsWith('.png')
  const id = isSvg || isPng ? raw.slice(0, -4) : raw
  if (!id) return c.json({ error: 'not_found' }, 404)

  const post = await loadPublicPost(c.env.DB, id)
  if (!post) return c.json({ error: 'not_found' }, 404)

  const cutoffClock = fmtTaipeiClock(post.cutoff_at)
  const meetClock = fmtTaipeiClock(post.meet_at)
  const pickupClock = fmtTaipeiClock(post.pickup_at)

  if (isSvg) {
    const statusLabel = STATUS_ZH[post.status] ?? post.status
    const kindLabel = post.kind === 'offer' ? '順路團・我要去買' : '求代買・委託'
    const title = post.store_name ?? post.body.replace(/\s+/g, ' ').slice(0, 22)
    const bodySnippet =
      post.body.replace(/\s+/g, ' ').slice(0, 42) + (post.body.length > 42 ? '…' : '')
    const svg = renderPostOgSvg({
      kind: post.kind,
      status: post.status,
      statusLabel,
      kindLabel,
      title,
      bodySnippet,
      authorName: post.author_name,
      schoolName: post.school_name,
      area: post.area,
      pickupPointName: post.pickup_point_name,
      cutoffText: cutoffClock,
      meetText: pickupClock ? `取單 ${pickupClock}` : meetClock,
      joinCount: post.join_count,
      helpCount: post.help_count,
      capacity: post.capacity,
      feeOffered: post.fee_offered,
      items: post.items.map((it) => it.name),
    })
    return new Response(svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': 'public, max-age=30, s-maxage=30',
      },
    })
  }

  const png = await renderPostOgPng({
    kind: post.kind,
    status: post.status,
    cutoffText: cutoffClock,
    meetText: meetClock,
    joinCount: post.join_count,
    helpCount: post.help_count,
    capacity: post.capacity,
    feeOffered: post.fee_offered,
    hasStore: Boolean(post.store_name),
    itemCount: post.items.length,
  })
  return new Response(png as unknown as BodyInit, {
    status: 200,
    headers: {
      'content-type': 'image/png',
      'cache-control': 'public, max-age=30, s-maxage=30',
    },
  })
})

export const sharePageRoutes = new Hono<AppEnv>()

sharePageRoutes.get('/:id', async (c) => {
  const id = c.req.param('id') ?? ''
  const reqUrl = new URL(c.req.url)
  const origin = reqUrl.origin

  // Load SPA shell HTML from static ASSETS binding when available.
  let html = FALLBACK_HTML
  if (c.env.ASSETS) {
    try {
      const assetReq = new Request(new URL('/index.html', reqUrl.origin), { method: 'GET' })
      const assetRes = await c.env.ASSETS.fetch(assetReq)
      if (assetRes.ok) {
        html = await assetRes.text()
      }
    } catch {
      /* fallback template */
    }
  }

  const post = id ? await loadPublicPost(c.env.DB, id) : null
  if (!post) {
    const notFoundTags = [
      `<title>找不到貼文｜Foodwho</title>`,
      `<meta property="og:title" content="Foodwho 校園午餐代買媒合" />`,
      `<meta property="og:description" content="這筆揪團或委託可能已不存在，點開看看校園目前有哪些順路團！" />`,
    ].join('\n    ')
    const out = html
      .replace(/<title>[\s\S]*?<\/title>/i, '')
      .replace('</head>', `    ${notFoundTags}\n  </head>`)
    return new Response(out, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    })
  }

  const meta = buildOgMeta(post, origin)
  const headTags = [
    `<title>${escHtml(meta.ogTitle)}</title>`,
    `<meta name="description" content="${escHtml(meta.ogDescription)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Foodwho" />`,
    `<meta property="og:url" content="${escHtml(meta.ogUrl)}" />`,
    `<meta property="og:title" content="${escHtml(meta.ogTitle)}" />`,
    `<meta property="og:description" content="${escHtml(meta.ogDescription)}" />`,
    `<meta property="og:image" content="${escHtml(meta.ogImage)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escHtml(meta.ogTitle)}" />`,
    `<meta name="twitter:description" content="${escHtml(meta.ogDescription)}" />`,
    `<meta name="twitter:image" content="${escHtml(meta.ogImage)}" />`,
    `<script id="__FOODWHO_POST__" type="application/json">${safeJsonForScript(post)}</script>`,
  ].join('\n    ')

  const injected = html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+(?:name="description"|property="og:[^"]*"|name="twitter:[^"]*")[^>]*>\s*/gi, '')
    .replace('</head>', `    ${headTags}\n  </head>`)

  return new Response(injected, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=15, s-maxage=30',
    },
  })
})
