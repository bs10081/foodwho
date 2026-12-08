/**
 * R4 moderation helpers + batch post engagement loaders (comments & reactions).
 */

export const REACTION_EMOJIS = ['like', 'laugh', 'fire', 'eyes'] as const
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number]

export const REPORT_CATEGORIES = [
  'spam',
  'troll',
  'prohibited',
  'harassment',
  'no_show',
  'other',
] as const
export type ReportCategory = (typeof REPORT_CATEGORIES)[number]

export type ReactionCounts = Record<ReactionEmoji, number>

export function emptyReactionCounts(): ReactionCounts {
  return { like: 0, laugh: 0, fire: 0, eyes: 0 }
}

export type SuspensionStatus = {
  suspended: boolean
  suspendedUntil: number | null
  reason: string | null
}

/** Check if the user is currently suspended (fails open on pre-0022 schema). */
export async function getUserSuspension(
  db: D1Database,
  userId: string,
): Promise<SuspensionStatus> {
  try {
    const row = await db
      .prepare('SELECT suspended_until, reason FROM user_moderation WHERE user_id = ?')
      .bind(userId)
      .first<{ suspended_until: number | null; reason: string | null }>()
    if (row?.suspended_until != null && row.suspended_until > Date.now()) {
      return { suspended: true, suspendedUntil: row.suspended_until, reason: row.reason }
    }
    return { suspended: false, suspendedUntil: null, reason: null }
  } catch {
    return { suspended: false, suspendedUntil: null, reason: null }
  }
}

/** Record an admin moderation action in `admin_audit_logs`. */
export async function writeAuditLog(
  db: D1Database,
  entry: {
    adminId: string
    action: string
    targetKind: 'post' | 'comment' | 'user' | 'report'
    targetId: string
    note?: string | null
  },
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO admin_audit_logs (id, admin_id, action, target_kind, target_id, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        entry.adminId,
        entry.action,
        entry.targetKind,
        entry.targetId,
        entry.note ? entry.note.slice(0, 300) : null,
        Date.now(),
      )
      .run()
  } catch (err) {
    console.warn('[admin-audit] write failed', String(err).slice(0, 120))
  }
}

export type CommentPreview = {
  id: string
  author_name: string
  body: string
  created_at: number
}

export type PostEngagement = {
  comment_count: number
  reactions: ReactionCounts
  my_reactions: ReactionEmoji[]
  latest_comments: CommentPreview[]
}

/**
 * Batch-load comment counts, reaction counts, viewer's active reactions, and
 * latest 2 comment previews for a set of post IDs (avoids N+1 on feed reads).
 */
export async function loadEngagementForPosts(
  db: D1Database,
  postIds: string[],
  viewerId: string | null,
): Promise<Map<string, PostEngagement>> {
  const out = new Map<string, PostEngagement>()
  for (const id of postIds) {
    out.set(id, {
      comment_count: 0,
      reactions: emptyReactionCounts(),
      my_reactions: [],
      latest_comments: [],
    })
  }
  if (postIds.length === 0) return out

  const placeholders = postIds.map(() => '?').join(', ')
  const vid = viewerId ?? ''

  try {
    const [reactRows, myReactRows, commentRows] = await Promise.all([
      db
        .prepare(
          `SELECT post_id, emoji, COUNT(*) AS n
             FROM post_reactions
            WHERE post_id IN (${placeholders})
            GROUP BY post_id, emoji`,
        )
        .bind(...postIds)
        .all<{ post_id: string; emoji: ReactionEmoji; n: number }>(),
      viewerId
        ? db
            .prepare(
              `SELECT post_id, emoji
                 FROM post_reactions
                WHERE post_id IN (${placeholders}) AND user_id = ?`,
            )
            .bind(...postIds, viewerId)
            .all<{ post_id: string; emoji: ReactionEmoji }>()
        : Promise.resolve({ results: [] as { post_id: string; emoji: ReactionEmoji }[] }),
      db
        .prepare(
          `SELECT c.id, c.post_id, c.body, c.created_at, u.name AS author_name
             FROM post_comments c
             JOIN user u ON u.id = c.author_id
            WHERE c.post_id IN (${placeholders})
              AND c.deleted_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM blocks b
                 WHERE (b.user_id = c.author_id AND b.blocked_user_id = ?)
                    OR (b.user_id = ? AND b.blocked_user_id = c.author_id)
              )
            ORDER BY c.created_at DESC`,
        )
        .bind(...postIds, vid, vid)
        .all<{
          id: string
          post_id: string
          body: string
          created_at: number
          author_name: string
        }>(),
    ])

    for (const r of reactRows.results ?? []) {
      const entry = out.get(r.post_id)
      if (entry && r.emoji in entry.reactions) {
        entry.reactions[r.emoji] = Number(r.n)
      }
    }
    for (const r of myReactRows.results ?? []) {
      const entry = out.get(r.post_id)
      if (entry) entry.my_reactions.push(r.emoji)
    }
    for (const c of commentRows.results ?? []) {
      const entry = out.get(c.post_id)
      if (!entry) continue
      entry.comment_count += 1
      if (entry.latest_comments.length < 2) {
        entry.latest_comments.push({
          id: c.id,
          author_name: c.author_name,
          body: c.body,
          created_at: c.created_at,
        })
      }
    }
    // Reverse previews so chronological order (older -> newer) feels natural.
    for (const entry of out.values()) {
      entry.latest_comments.reverse()
    }
  } catch {
    /* pre-0022 fallback */
  }
  return out
}
