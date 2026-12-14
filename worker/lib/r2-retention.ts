/**
 * R2 media lifecycle & quota management.
 * - Chat images carry a strict 7-day TTL (`expires_at = created_at + 7 days`)
 *   so ephemeral media never exhausts local `.wrangler` or Cloudflare R2 quota.
 * - User avatars are persistent until replaced or removed (old avatar keys are
 *   deleted immediately on replace/delete).
 */

export const CHAT_MEDIA_TTL_DAYS = 7
export const CHAT_MEDIA_TTL_MS = CHAT_MEDIA_TTL_DAYS * 24 * 60 * 60 * 1000

export type R2MediaKind = 'avatar' | 'chat' | 'menu'

export async function recordR2Object(
  db: D1Database,
  input: {
    r2Key: string
    kind: R2MediaKind
    ownerId: string
    orderId?: string | null
    byteSize: number
    createdAt?: number
    expiresAt?: number | null
  },
): Promise<void> {
  const now = input.createdAt ?? Date.now()
  await db
    .prepare(
      `INSERT INTO r2_media_objects (r2_key, kind, owner_id, order_id, byte_size, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (r2_key) DO UPDATE SET
         kind = excluded.kind,
         owner_id = excluded.owner_id,
         order_id = excluded.order_id,
         byte_size = excluded.byte_size,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`,
    )
    .bind(
      input.r2Key,
      input.kind,
      input.ownerId,
      input.orderId ?? null,
      Math.max(0, Math.floor(input.byteSize)),
      now,
      input.expiresAt ?? null,
    )
    .run()
}

export async function deleteR2Object(env: Env, r2Key: string | null | undefined): Promise<void> {
  if (!r2Key) return
  if (env.MEDIA) {
    try {
      await env.MEDIA.delete(r2Key)
    } catch (err) {
      console.warn('[r2-retention] delete object failed', r2Key, String(err))
    }
  }
  try {
    await env.DB.prepare('DELETE FROM r2_media_objects WHERE r2_key = ?').bind(r2Key).run()
  } catch (err) {
    console.warn('[r2-retention] delete tracking row failed', r2Key, String(err))
  }
}

/**
 * Purge expired R2 objects (e.g. >7-day chat images) from both R2 bucket and D1.
 * Safe to call repeatedly from Cron Triggers, Durable Object alarms, or
 * opportunistic request waitUntil hooks.
 */
export async function purgeExpiredR2Media(
  env: Env,
  batchLimit = 200,
): Promise<{ purged: number; orphanedCleared: number }> {
  const now = Date.now()
  let purged = 0
  let orphanedCleared = 0

  try {
    const expired = await env.DB.prepare(
      `SELECT r2_key
         FROM r2_media_objects
        WHERE expires_at IS NOT NULL AND expires_at <= ?
        ORDER BY expires_at ASC
        LIMIT ?`,
    )
      .bind(now, batchLimit)
      .all<{ r2_key: string }>()

    const keys = (expired.results ?? []).map((r) => r.r2_key).filter(Boolean)
    if (keys.length > 0) {
      if (env.MEDIA) {
        // R2 delete accepts up to 1000 keys per call.
        await env.MEDIA.delete(keys)
      }
      const placeholders = keys.map(() => '?').join(',')
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE messages SET image_r2_key = NULL WHERE image_r2_key IN (${placeholders})`,
        ).bind(...keys),
        env.DB.prepare(
          `DELETE FROM r2_media_objects WHERE r2_key IN (${placeholders})`,
        ).bind(...keys),
      ])
      purged = keys.length
    }
  } catch (err) {
    console.warn('[r2-retention] purgeExpiredR2Media failed', String(err))
  }

  // Safety net: clear any message references whose TTL passed even if tracking row was missing.
  try {
    const res = await env.DB.prepare(
      `SELECT id, image_r2_key
         FROM messages
        WHERE image_r2_key IS NOT NULL
          AND image_expires_at IS NOT NULL
          AND image_expires_at <= ?
        LIMIT ?`,
    )
      .bind(now, batchLimit)
      .all<{ id: string; image_r2_key: string }>()
    const rows = res.results ?? []
    if (rows.length > 0) {
      const keys = rows.map((r) => r.image_r2_key)
      if (env.MEDIA) {
        await env.MEDIA.delete(keys).catch(() => {})
      }
      const ids = rows.map((r) => r.id)
      const placeholders = ids.map(() => '?').join(',')
      await env.DB.prepare(
        `UPDATE messages SET image_r2_key = NULL WHERE id IN (${placeholders})`,
      )
        .bind(...ids)
        .run()
      orphanedCleared = rows.length
    }
  } catch {
    /* ignore */
  }

  return { purged, orphanedCleared }
}

export async function getR2StorageStats(db: D1Database): Promise<{
  totalObjects: number
  totalBytes: number
  expiringCount: number
  byKind: Record<string, { count: number; bytes: number }>
}> {
  const rows = await db
    .prepare(
      `SELECT kind,
              COUNT(*) AS cnt,
              COALESCE(SUM(byte_size), 0) AS bytes,
              SUM(CASE WHEN expires_at IS NOT NULL THEN 1 ELSE 0 END) AS exp_cnt
         FROM r2_media_objects
        GROUP BY kind`,
    )
    .all<{ kind: string; cnt: number; bytes: number; exp_cnt: number }>()

  let totalObjects = 0
  let totalBytes = 0
  let expiringCount = 0
  const byKind: Record<string, { count: number; bytes: number }> = {}

  for (const r of rows.results ?? []) {
    const count = Number(r.cnt ?? 0)
    const bytes = Number(r.bytes ?? 0)
    totalObjects += count
    totalBytes += bytes
    expiringCount += Number(r.exp_cnt ?? 0)
    byKind[r.kind] = { count, bytes }
  }

  return { totalObjects, totalBytes, expiringCount, byKind }
}
