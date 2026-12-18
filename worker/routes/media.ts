import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app.ts'
import { isAdminEmail, requireUser } from '../auth/session.ts'
import { completeVision } from '../ai/complete.ts'
import { findKnownStoreByAlias } from '../ai/extract.ts'
import { getUserSuspension } from '../moderation/guard.ts'
import {
  CHAT_MEDIA_TTL_MS,
  deleteR2Object,
  getR2StorageStats,
  purgeExpiredR2Media,
  recordR2Object,
} from '../lib/r2-retention.ts'

/**
 * R4+ R2 media storage (Cloudflare R2 `MEDIA` bucket `foodwho-media`):
 * - `menus/:userId/:file`: persistent menu photos + optional local-AI OCR
 * - `avatars/:userId/:file`: persistent user profile avatars (replaces/deletes previous)
 * - `chat/:orderId/:file`: participant-only order chat photos with strict 7-day TTL
 *
 * Strict MIME + magic-byte validation, size caps, and daily per-user rate limits.
 */

const ALLOWED_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const
type AllowedMime = (typeof ALLOWED_MIMES)[number]

const MIME_EXT: Record<AllowedMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MB
const MAX_AVATAR_BYTES = 2 * 1024 * 1024 // 2 MB
const MAX_UPLOADS_PER_DAY = 30
const MAX_CHAT_UPLOADS_PER_DAY = 40
const MAX_AVATAR_UPLOADS_PER_DAY = 20

const uploadMenuSchema = z.object({
  imageBase64: z.string().min(20).max(7_200_000),
  mimeType: z.enum(ALLOWED_MIMES),
  width: z.number().int().min(1).max(10_000).nullable().optional(),
  height: z.number().int().min(1).max(10_000).nullable().optional(),
  runOcr: z.boolean().optional(),
})

const uploadAvatarSchema = z.object({
  imageBase64: z.string().min(20).max(3_000_000),
  mimeType: z.enum(ALLOWED_MIMES),
})

const uploadChatSchema = z.object({
  orderId: z.string().min(1).max(80),
  imageBase64: z.string().min(20).max(7_200_000),
  mimeType: z.enum(ALLOWED_MIMES),
  width: z.number().int().min(1).max(10_000).nullable().optional(),
  height: z.number().int().min(1).max(10_000).nullable().optional(),
})

const MENU_OCR_PROMPT =
  'Read this restaurant/drink menu image (usually Traditional Chinese in Taiwan). ' +
  'Extract the store name (if visible) and menu items with unit price (NTD integer if shown). ' +
  'Return ONLY a JSON object with shape: ' +
  '{"storeName": string|null, "items": [{"name": string, "price": number|null, "qty": 1}]}. ' +
  'Max 80 items. Skip decorative text; include item sizes/variants in name when distinct.'

function decodeBase64(raw: string): Uint8Array | null {
  const cleaned = raw.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').replace(/\s+/g, '')
  if (!cleaned) return null
  try {
    const bin = atob(cleaned)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

function matchesMagicBytes(bytes: Uint8Array, mime: AllowedMime): boolean {
  if (bytes.byteLength < 12) return false
  if (mime === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (mime === 'image/png') {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  }
  if (mime === 'image/webp') {
    return (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    )
  }
  return false
}

export const media = new Hono<AppEnv>()

/** Public immutable read of stored menu images from R2. */
media.get('/menus/:userId/:file', async (c) => {
  const userId = c.req.param('userId') ?? ''
  const file = c.req.param('file') ?? ''
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(userId) || !/^[a-zA-Z0-9_-]{1,80}\.(jpg|png|webp)$/.test(file)) {
    return c.json({ error: 'not_found' }, 404)
  }
  if (!c.env.MEDIA) {
    return c.json({ error: 'storage_not_configured' }, 503)
  }
  const key = `menus/${userId}/${file}`
  const obj = await c.env.MEDIA.get(key)
  if (!obj) return c.json({ error: 'not_found' }, 404)

  const contentType = obj.httpMetadata?.contentType ?? 'image/jpeg'
  return new Response(obj.body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=31536000, immutable',
    },
  })
})

/** Public immutable read of user profile avatars from R2. */
media.get('/avatars/:userId/:file', async (c) => {
  const userId = c.req.param('userId') ?? ''
  const file = c.req.param('file') ?? ''
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(userId) || !/^[a-zA-Z0-9_-]{1,80}\.(jpg|png|webp)$/.test(file)) {
    return c.json({ error: 'not_found' }, 404)
  }
  if (!c.env.MEDIA) {
    return c.json({ error: 'storage_not_configured' }, 503)
  }
  const key = `avatars/${userId}/${file}`
  const obj = await c.env.MEDIA.get(key)
  if (!obj) return c.json({ error: 'not_found' }, 404)

  const contentType = obj.httpMetadata?.contentType ?? 'image/jpeg'
  return new Response(obj.body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=31536000, immutable',
    },
  })
})

/** Participant-only read of 7-day-TTL order chat images from R2. */
media.get('/chat/:orderId/:file', requireUser, async (c) => {
  const user = c.get('user')
  const orderId = c.req.param('orderId') ?? ''
  const file = c.req.param('file') ?? ''
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(orderId) || !/^[a-zA-Z0-9_-]{1,80}\.(jpg|png|webp)$/.test(file)) {
    return c.json({ error: 'not_found' }, 404)
  }
  if (!c.env.MEDIA) {
    return c.json({ error: 'storage_not_configured' }, 503)
  }

  const order = await c.env.DB.prepare('SELECT buyer_id, runner_id FROM orders WHERE id = ?')
    .bind(orderId)
    .first<{ buyer_id: string; runner_id: string }>()
  if (
    !order ||
    (order.buyer_id !== user.id && order.runner_id !== user.id && !isAdminEmail(c.env, user.email))
  ) {
    return c.json({ error: 'not_found' }, 404)
  }

  const key = `chat/${orderId}/${file}`
  const tracking = await c.env.DB.prepare(
    'SELECT expires_at FROM r2_media_objects WHERE r2_key = ?',
  )
    .bind(key)
    .first<{ expires_at: number | null }>()
    .catch(() => null)

  if (tracking?.expires_at != null && tracking.expires_at <= Date.now()) {
    c.executionCtx.waitUntil(deleteR2Object(c.env, key))
    return c.json({ error: 'media_expired' }, 410)
  }

  const obj = await c.env.MEDIA.get(key)
  if (!obj) return c.json({ error: 'not_found' }, 404)

  const metaExpires = Number(obj.customMetadata?.expiresAt ?? 0)
  if (metaExpires > 0 && metaExpires <= Date.now()) {
    c.executionCtx.waitUntil(deleteR2Object(c.env, key))
    return c.json({ error: 'media_expired' }, 410)
  }

  const contentType = obj.httpMetadata?.contentType ?? 'image/jpeg'
  return new Response(obj.body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=86400',
    },
  })
})

/** Authenticated user avatar upload (replaces & deletes previous avatar from R2). */
media.post('/avatar', requireUser, async (c) => {
  const user = c.get('user')
  const susp = await getUserSuspension(c.env.DB, user.id)
  if (susp.suspended) {
    return c.json(
      { error: 'user_suspended', suspendedUntil: susp.suspendedUntil, reason: susp.reason },
      403,
    )
  }
  if (!c.env.MEDIA) {
    return c.json({ error: 'storage_not_configured' }, 503)
  }

  const parsed = uploadAvatarSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const bytes = decodeBase64(parsed.data.imageBase64)
  if (!bytes || bytes.byteLength > MAX_AVATAR_BYTES || !matchesMagicBytes(bytes, parsed.data.mimeType)) {
    return c.json({ error: 'invalid_image' }, 400)
  }

  const day = Math.floor(Date.now() / 86_400_000)
  const rl = await c.env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
     RETURNING count`,
  )
    .bind(`media:avatar:${user.id}:${day}`, Date.now())
    .first<{ count: number }>()
  if (Number(rl?.count ?? 1) > MAX_AVATAR_UPLOADS_PER_DAY) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const prev = await c.env.DB.prepare(
    'SELECT avatar_r2_key FROM user_prefs WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ avatar_r2_key: string | null }>()
    .catch(() => null)

  const ext = MIME_EXT[parsed.data.mimeType]
  const fileId = crypto.randomUUID().replace(/-/g, '')
  const r2Key = `avatars/${user.id}/${fileId}.${ext}`
  const now = Date.now()

  await c.env.MEDIA.put(r2Key, bytes, {
    httpMetadata: {
      contentType: parsed.data.mimeType,
      cacheControl: 'public, max-age=31536000, immutable',
    },
    customMetadata: {
      kind: 'avatar',
      ownerId: user.id,
      createdAt: String(now),
    },
  })

  await c.env.DB.prepare(
    `INSERT INTO user_prefs (user_id, avatar_r2_key, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET
       avatar_r2_key = excluded.avatar_r2_key,
       updated_at = excluded.updated_at`,
  )
    .bind(user.id, r2Key, now)
    .run()

  await recordR2Object(c.env.DB, {
    r2Key,
    kind: 'avatar',
    ownerId: user.id,
    byteSize: bytes.byteLength,
    createdAt: now,
    expiresAt: null,
  })

  if (prev?.avatar_r2_key && prev.avatar_r2_key !== r2Key) {
    c.executionCtx.waitUntil(deleteR2Object(c.env, prev.avatar_r2_key))
  }

  return c.json(
    {
      avatarKey: r2Key,
      avatarUrl: `/api/media/${r2Key}`,
    },
    201,
  )
})

/** Authenticated user avatar removal (deletes object from R2). */
media.delete('/avatar', requireUser, async (c) => {
  const user = c.get('user')
  const prev = await c.env.DB.prepare(
    'SELECT avatar_r2_key FROM user_prefs WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ avatar_r2_key: string | null }>()
    .catch(() => null)

  await c.env.DB.prepare(
    'UPDATE user_prefs SET avatar_r2_key = NULL, updated_at = ? WHERE user_id = ?',
  )
    .bind(Date.now(), user.id)
    .run()

  if (prev?.avatar_r2_key) {
    await deleteR2Object(c.env, prev.avatar_r2_key)
  }

  return c.json({ ok: true })
})

/** Authenticated chat image upload (strict 7-day R2 retention TTL). */
media.post('/chat', requireUser, async (c) => {
  const user = c.get('user')
  const susp = await getUserSuspension(c.env.DB, user.id)
  if (susp.suspended) {
    return c.json(
      { error: 'user_suspended', suspendedUntil: susp.suspendedUntil, reason: susp.reason },
      403,
    )
  }
  if (!c.env.MEDIA) {
    return c.json({ error: 'storage_not_configured' }, 503)
  }

  const parsed = uploadChatSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const order = await c.env.DB.prepare(
    'SELECT id, buyer_id, runner_id, status FROM orders WHERE id = ?',
  )
    .bind(parsed.data.orderId)
    .first<{ id: string; buyer_id: string; runner_id: string; status: string }>()
  if (!order || (order.buyer_id !== user.id && order.runner_id !== user.id)) {
    return c.json({ error: 'not_found' }, 404)
  }
  if (order.status === 'settled' || order.status === 'cancelled' || order.status === 'expired') {
    return c.json({ error: 'read_only' }, 409)
  }

  const bytes = decodeBase64(parsed.data.imageBase64)
  if (!bytes || bytes.byteLength > MAX_IMAGE_BYTES || !matchesMagicBytes(bytes, parsed.data.mimeType)) {
    return c.json({ error: 'invalid_image' }, 400)
  }

  const day = Math.floor(Date.now() / 86_400_000)
  const rl = await c.env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
     RETURNING count`,
  )
    .bind(`media:chat:${user.id}:${day}`, Date.now())
    .first<{ count: number }>()
  if (Number(rl?.count ?? 1) > MAX_CHAT_UPLOADS_PER_DAY) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const ext = MIME_EXT[parsed.data.mimeType]
  const fileId = crypto.randomUUID().replace(/-/g, '')
  const r2Key = `chat/${order.id}/${fileId}.${ext}`
  const now = Date.now()
  const expiresAt = now + CHAT_MEDIA_TTL_MS

  await c.env.MEDIA.put(r2Key, bytes, {
    httpMetadata: {
      contentType: parsed.data.mimeType,
      cacheControl: 'private, max-age=86400',
    },
    customMetadata: {
      kind: 'chat',
      ownerId: user.id,
      orderId: order.id,
      createdAt: String(now),
      expiresAt: String(expiresAt),
    },
  })

  await recordR2Object(c.env.DB, {
    r2Key,
    kind: 'chat',
    ownerId: user.id,
    orderId: order.id,
    byteSize: bytes.byteLength,
    createdAt: now,
    expiresAt,
  })

  // Opportunistic purge keeps local .wrangler R2 & production R2 clean even without cron.
  c.executionCtx.waitUntil(purgeExpiredR2Media(c.env, 30))

  return c.json(
    {
      image: {
        r2Key,
        url: `/api/media/${r2Key}`,
        mimeType: parsed.data.mimeType,
        width: parsed.data.width ?? null,
        height: parsed.data.height ?? null,
        expiresAt,
      },
    },
    201,
  )
})

/** Admin-only R2 storage stats & manual retention purge. */
media.get('/stats', requireUser, async (c) => {
  const user = c.get('user')
  if (!isAdminEmail(c.env, user.email)) {
    return c.json({ error: 'forbidden' }, 403)
  }
  const stats = await getR2StorageStats(c.env.DB)
  return c.json(stats)
})

media.post('/purge', requireUser, async (c) => {
  const user = c.get('user')
  if (!isAdminEmail(c.env, user.email)) {
    return c.json({ error: 'forbidden' }, 403)
  }
  const result = await purgeExpiredR2Media(c.env, 500)
  return c.json({ ok: true, ...result })
})

/** Authenticated menu photo upload (persists original to R2 + optional local-AI OCR). */
media.post('/menu', requireUser, async (c) => {
  const user = c.get('user')
  const susp = await getUserSuspension(c.env.DB, user.id)
  if (susp.suspended) {
    return c.json(
      { error: 'user_suspended', suspendedUntil: susp.suspendedUntil, reason: susp.reason },
      403,
    )
  }
  if (!c.env.MEDIA) {
    return c.json({ error: 'storage_not_configured' }, 503)
  }

  const parsed = uploadMenuSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)

  const bytes = decodeBase64(parsed.data.imageBase64)
  if (!bytes || bytes.byteLength > MAX_IMAGE_BYTES || !matchesMagicBytes(bytes, parsed.data.mimeType)) {
    return c.json({ error: 'invalid_image' }, 400)
  }

  const day = Math.floor(Date.now() / 86_400_000)
  const rl = await c.env.DB.prepare(
    `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
     RETURNING count`,
  )
    .bind(`media:menu:${user.id}:${day}`, Date.now())
    .first<{ count: number }>()
  if (Number(rl?.count ?? 1) > MAX_UPLOADS_PER_DAY) {
    return c.json({ error: 'rate_limited' }, 429)
  }

  const ext = MIME_EXT[parsed.data.mimeType]
  const fileId = crypto.randomUUID().replace(/-/g, '')
  const r2Key = `menus/${user.id}/${fileId}.${ext}`
  const now = Date.now()

  await c.env.MEDIA.put(r2Key, bytes, {
    httpMetadata: {
      contentType: parsed.data.mimeType,
      cacheControl: 'public, max-age=31536000, immutable',
    },
  })

  await recordR2Object(c.env.DB, {
    r2Key,
    kind: 'menu',
    ownerId: user.id,
    byteSize: bytes.byteLength,
    createdAt: now,
    expiresAt: null,
  }).catch(() => {})

  const image = {
    r2Key,
    url: `/api/media/${r2Key}`,
    mimeType: parsed.data.mimeType,
    width: parsed.data.width ?? null,
    height: parsed.data.height ?? null,
  }

  if (!parsed.data.runOcr) {
    return c.json({ image }, 201)
  }

  // Optional same-request local-AI OCR (never fails the upload if OCR struggles).
  let storeName: string | null = null
  let store: { id: string | null; canonical_name: string } | null = null
  let items: { name: string; price: number | null; note: string | null }[] = []
  let ocrFailed = false

  try {
    const cleanB64 = parsed.data.imageBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
    const raw = await completeVision(c.env, MENU_OCR_PROMPT, cleanB64, parsed.data.mimeType, {
      jsonMode: true,
      maxTokens: 2048,
    })
    const stripped = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
    const match = stripped.match(/\{[\s\S]*\}/)
    if (match) {
      const result = JSON.parse(match[0]) as {
        storeName?: string | null
        items?: { name?: string; price?: number | null }[]
      }
      storeName = typeof result.storeName === 'string' && result.storeName.trim()
        ? result.storeName.trim().slice(0, 80)
        : null
      items = (result.items ?? [])
        .filter((it) => it && typeof it.name === 'string' && it.name.trim().length > 0)
        .slice(0, 300)
        .map((it) => {
          const priceNum =
            it.price != null && Number.isFinite(Number(it.price)) && Number(it.price) >= 0
              ? Math.min(10_000, Math.floor(Number(it.price)))
              : null
          return {
            name: it.name!.trim().slice(0, 200),
            price: priceNum,
            note: null,
          }
        })
      if (storeName) {
        try {
          const known = await findKnownStoreByAlias(c.env, storeName)
          store = known
            ? { id: known.id, canonical_name: known.canonical_name }
            : { id: null, canonical_name: storeName }
        } catch {
          /* advisory only */
        }
      }
    } else {
      ocrFailed = true
    }
  } catch (err) {
    console.warn('[media:menu] OCR advisory failed (image saved)', String(err))
    ocrFailed = true
  }

  return c.json({ image, storeName, store, items, ocrFailed }, 201)
})
