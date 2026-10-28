/**
 * R1 abuse protection for the magic-link sign-in email (the only thing
 * that spends the Resend Free daily quota). Counters live in D1
 * (rate_limit_bucket, 0008) so they are durable across isolates, and each
 * check-and-increment is ONE upsert statement — D1 serialises writes, so
 * the counter is race-free (no read-modify-write window).
 *
 * Subjects are hashed (SHA-256 hex); the raw address is never stored in
 * the bucket table. Limits are fixed constants on purpose (no config
 * drift); raise them together with the Resend plan if ever needed.
 */

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

export const MAGIC_LIMITS = {
  perEmailPerHour: 5,
  perIpPerHour: 10,
  globalPerDay: 80, // stays under Resend Free's 100/day with margin
}

export function sha256Hex(value: string): Promise<string> {
  return crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(value))
    .then((buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''))
}

/** Atomically bump a bucket and return its new count. */
async function bump(db: D1Database, id: string): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO rate_limit_bucket (id, count, updated_at) VALUES (?, 1, ?)
       ON CONFLICT (id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
       RETURNING count`,
    )
    .bind(id, Date.now())
    .first<{ count: number }>()
  return row?.count ?? 1
}

/**
 * True when the request must be rejected (limit already reached). The
 * bucket for the rejected request is still consumed — a client hammering
 * the endpoint keeps hitting its own ceiling, which is the point.
 *
 * Degradation contract: if the bucket table is unavailable (a database
 * predating 0008, or a transient D1 error) the guard FAILS OPEN and the
 * request proceeds. This is abuse protection for the Resend Free quota,
 * not a security boundary; failing it closed would lock everyone out of
 * sign-in over a counters outage.
 */
export async function magicLinkRateLimited(
  db: D1Database,
  ip: string,
  email: string,
): Promise<{ limited: boolean; reason?: string }> {
  const now = Date.now()
  const hour = Math.floor(now / HOUR_MS)
  const day = Math.floor(now / DAY_MS)
  try {
    const ipCount = await bump(db, `magic:ip:${hour}:${ip}`)
    if (ipCount > MAGIC_LIMITS.perIpPerHour) return { limited: true, reason: 'ip_hour' }

    const emailHash = await sha256Hex(email.trim().toLowerCase())
    const emailCount = await bump(db, `magic:email:${hour}:${emailHash}`)
    if (emailCount > MAGIC_LIMITS.perEmailPerHour) return { limited: true, reason: 'email_hour' }

    const globalCount = await bump(db, `magic:global:${day}`)
    if (globalCount > MAGIC_LIMITS.globalPerDay) return { limited: true, reason: 'global_day' }

    return { limited: false }
  } catch (err) {
    console.error('[magic-rate-limit] degraded open (no counters)', String(err))
    return { limited: false }
  }
}
