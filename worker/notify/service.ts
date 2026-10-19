import type { NotificationKind } from './templates.ts'
import { renderNotification } from './templates.ts'
import { sendMail } from '../email/send.ts'

/**
 * Materializes an in-app notification row (dedupe-protected) for each
 * recipient and emails them when their preference allows it. Safe to call
 * more than once (at-least-once alarms): duplicates are ignored via
 * notifications.dedupe_key.
 */
export async function processNotification(
  env: Env,
  event: {
    kind: NotificationKind
    postId: string
    actorName?: string
    itemText?: string
    dedupeSuffix?: string
  },
): Promise<{ created: number }> {
  const post = await env.DB.prepare(
    'SELECT id, kind, author_id, body FROM posts WHERE id = ?',
  )
    .bind(event.postId)
    .first<{ id: string; kind: string; author_id: string; body: string }>()
  if (!post) return { created: 0 }

  type Recipient = { userId: string; vars: Record<string, string | number> }
  const preview = post.body.slice(0, 60)
  const recipients: Recipient[] = []

  if (event.kind === 'offer_cutoff') {
    const joins = await env.DB.prepare(
      `SELECT r.user_id, r.item_text, r.qty, u.name AS user_name
       FROM responses r JOIN user u ON u.id = r.user_id
       WHERE r.post_id = ? AND r.kind = 'join'`,
    )
      .bind(post.id)
      .all<{ user_id: string; item_text: string | null; qty: number; user_name: string }>()
    const summary = (joins.results ?? [])
      .map((j) => `${j.user_name}: ${j.item_text ?? '—'} ×${j.qty}`)
      .join('; ')
    const vars = { preview, count: (joins.results ?? []).length, summary: summary || '（無）' }
    recipients.push({ userId: post.author_id, vars })
    for (const j of joins.results ?? []) {
      recipients.push({ userId: j.user_id, vars })
    }
  } else if (event.kind === 'request_unclaimed') {
    recipients.push({ userId: post.author_id, vars: { preview } })
  } else if (event.kind === 'join_notify') {
    recipients.push({
      userId: post.author_id,
      vars: {
        preview,
        name: event.actorName ?? 'someone',
        item: event.itemText ?? '—',
      },
    })
  }

  let created = 0
  for (const r of recipients) {
    const dedupe =
      `${event.kind}:${post.id}:${r.userId}` +
      (event.dedupeSuffix ? `:${event.dedupeSuffix}` : '')

    const info = await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, dedupe_key, kind, post_id, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(dedupe_key) DO NOTHING`,
    )
      .bind(
        crypto.randomUUID(),
        r.userId,
        dedupe,
        event.kind,
        post.id,
        JSON.stringify(r.vars),
        Date.now(),
      )
      .run()
    if ((info.meta?.changes ?? 0) > 0) created++

    // Email to this recipient if preferred and not already sent for this event.
    const user = await env.DB.prepare(
      'SELECT email, lang, notifyEmail FROM user WHERE id = ?',
    )
      .bind(r.userId)
      .first<{ email: string; lang: string; notifyEmail: number }>()
    if (!user?.notifyEmail) continue

    const row = await env.DB.prepare(
      'SELECT id, email_sent_at, created_at FROM notifications WHERE dedupe_key = ?',
    )
      .bind(dedupe)
      .first<{ id: string; email_sent_at: number | null; created_at: number }>()
    if (!row || row.email_sent_at != null) continue

    const { subject, body } = renderNotification(user.lang ?? 'zh-TW', event.kind, r.vars)
    try {
      await sendMail(env, {
        to: user.email,
        subject: `🍱 ${subject}`,
        text: [body, '', `— Foodwho · post ${post.id}`].join('\n'),
      })
      await env.DB.prepare('UPDATE notifications SET email_sent_at = ? WHERE id = ?')
        .bind(Date.now(), row.id)
        .run()
    } catch (err) {
      console.error('[notify] email failed', event.kind, String(err))
    }
  }

  return { created }
}
