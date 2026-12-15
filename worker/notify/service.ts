import type { NotificationKind } from './templates.ts'
import { renderNotification } from './templates.ts'
import {
  EmailNotConfiguredError,
  EmailPermanentError,
  sendMail,
  type MailInput,
} from '../email/send.ts'
import { sendPush } from '../push/send.ts'
import { sendTokenbarNotificationToUser } from './tokenbar.ts'
import { sendTelegramSimpleNotice } from '../telegram/sync.ts'

/**
 * Materializes an in-app notification row (dedupe-protected) for each
 * recipient and emails them when their preference allows it. Safe to call
 * more than once (at-least-once alarms, Queue retries, and outbox
 * resubmits): in-app rows are ignored via notifications.dedupe_key and
 * already-mailed events via notifications.email_sent_at.
 *
 * Email failure semantics (correction round B3):
 * - transient send failures (SMTP down, network) THROW, so the Queue
 *   consumer retries the whole job; the idempotence above means a retry
 *   never re-creates rows or re-sends already-sent mail,
 * - "SMTP not configured" is a permanent configuration state: it is
 *   classified, counted and logged but does NOT throw — the consumer must
 *   not retry forever on a config error. In-app notifications still exist;
 *   NOTE: emails for events that occurred while SMTP was unconfigured are
 *   permanently skipped (no back-fill after configuring SMTP later),
 * - once an admin configures SMTP, new events mail again.
 * In-app notification rows are always committed before any email attempt, so
 * a mailing failure can never lose the in-site notification itself.
 *
 * Concurrency (correction round 2): before dialing SMTP the worker must
 * win a conditional claim (email_claim_token + email_claimed_at lease) on
 * the notifications row, so two concurrent consumers — e.g. a Queue retry
 * and an outbox resubmit overlapping — never send the same email twice at
 * the same time. Success/failure updates are conditional on the claim
 * token; an abandoned or crashed claim expires after EMAIL_CLAIM_TTL_MS.
 * Losing a claim to another worker is NOT completion: the result carries
 * claimsBusy so the consumer must NOT ack-and-stamp-delivered — it retries
 * with delay instead, otherwise a later failure of the current holder
 * would permanently lose the email. A row whose email_sent_at is already
 * set IS complete and may be acked.
 * Exactly-once mail CANNOT be promised: SMTP has no provider-side
 * idempotency, and a crash between a successful send and recording
 * email_sent_at leaves a window where a later attempt may resend. The
 * honest guarantee is: never concurrent, and duplicates only in that
 * crash window.
 */

export const EMAIL_CLAIM_TTL_MS = 10 * 60_000

/**
 * Thrown by the Queue consumer (worker/index.ts) when processNotification
 * reports claimBusy: some recipient emails are being handled by another
 * worker right now, so this job has NOT finished. Retrying keeps the
 * attempt inside the Queue retry policy and the bounded outbox budget;
 * the outbox row stays undelivered until the email really completes.
 */
export class ClaimBusyError extends Error {}

export async function processNotification(
  env: Env,
  event: {
    kind: NotificationKind
    postId: string
    actorName?: string
    itemText?: string
    dedupeSuffix?: string
    orderId?: string
    recipientId?: string
    eventType?: string
  },
  deps?: { sendMailFn?: (env: Env, mail: MailInput) => Promise<void> },
): Promise<{
  created: number
  emailsSent: number
  emailsNotConfigured: number
  claimsBusy: number
}> {
  const post = await env.DB.prepare(
    'SELECT id, kind, author_id, body FROM posts WHERE id = ?',
  )
    .bind(event.postId)
    .first<{ id: string; kind: string; author_id: string; body: string }>()
  if (!post) return { created: 0, emailsSent: 0, emailsNotConfigured: 0, claimsBusy: 0 }

  type Recipient = { userId: string; vars: Record<string, string | number> }
  const preview = post.body.slice(0, 60)
  const recipients: Recipient[] = []

  if (event.kind === 'offer_cutoff') {
    // R2: the participant list comes from ORDERS (the single authority for
    // group membership). Declined / cancelled / expired buyers dropped out
    // of the run and must not appear here anymore (review B-3).
    const joins = await env.DB.prepare(
      `SELECT o.buyer_id AS user_id, o.item_text, o.qty, u.name AS user_name
       FROM orders o JOIN user u ON u.id = o.buyer_id
       WHERE o.post_id = ?
         AND o.status IN ('accepted','buying','bought','at_pickup','picked_up')`,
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
  } else if (event.kind === 'order_update') {
    // R2: exactly the counterpart of whoever acted (or the affected buyer
    // for system transitions). The writer chose recipientId at transition
    // time; one job per recipient keeps dedupe honest.
    if (event.recipientId) {
      recipients.push({
        userId: event.recipientId,
        vars: { preview, event: event.eventType ?? 'updated', order: event.orderId ?? '' },
      })
    }
  }

  let created = 0
  let emailsSent = 0
  let emailsNotConfigured = 0
  let claimsBusy = 0
  let permanentFailure: EmailPermanentError | undefined
  const mail = deps?.sendMailFn ?? sendMail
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
    const isNew = (info.meta?.changes ?? 0) > 0
    if (isNew) created++

    // R3 Phase 4: best-effort push acceleration for NEW notifications.
    // Wrapped so a push failure NEVER affects the (reliable) in-app row or
    // email. No-op when VAPID keys are unset.
    if (isNew) {
      try {
        const pu = await env.DB.prepare('SELECT lang FROM user WHERE id = ?')
          .bind(r.userId)
          .first<{ lang: string }>()
        const { subject, body } = renderNotification(pu?.lang ?? 'zh-TW', event.kind, r.vars)
        const notifUrl =
          event.kind === 'order_update'
            ? event.orderId
              ? `/orders?order=${encodeURIComponent(event.orderId)}`
              : '/orders'
            : event.kind === 'join_notify'
              ? `/p/${post.id}?focus=activity`
              : `/p/${post.id}`
        await sendPush(env, r.userId, {
          title: subject,
          body,
          url: notifUrl,
        })
        // Best-effort Tokenbar agent notification (no PII/bank info; email remains reliable backbone)
        const baseOrigin = (env.APP_URL || 'https://foodwho.shareby.cc').replace(/\/+$/, '')
        await sendTokenbarNotificationToUser(
          env,
          r.userId,
          `[Foodwho 通知] ${subject}\n${body}\n連結：${baseOrigin}${notifUrl}`,
          `tb:${event.kind}:${post.id}:${r.userId}:${event.dedupeSuffix ?? '0'}`,
        ).catch(() => {})
        // Telegram acceleration for post-level events.
        // Skip order_update (uses live Order Cards) and also skip join_notify/claim_notify
        // if a live Order Card was already pushed to this user for the same post so the
        // Bot chat never receives two duplicate bubbles for the same join.
        if (event.kind !== 'order_update') {
          let skipBecauseOrderCardExists = false
          if (event.kind === 'join_notify') {
            const existingCard = await env.DB.prepare(
              `SELECT 1 AS ok
                 FROM telegram_order_messages m
                 JOIN orders o ON o.id = m.order_id
                WHERE m.user_id = ? AND o.post_id = ? AND m.updated_at >= ?
                LIMIT 1`,
            )
              .bind(r.userId, post.id, Date.now() - 5 * 60_000)
              .first<{ ok: number }>()
              .catch(() => null)
            skipBecauseOrderCardExists = Boolean(existingCard)
          }
          if (!skipBecauseOrderCardExists) {
            await sendTelegramSimpleNotice(env, r.userId, {
              title: subject,
              body,
              path: notifUrl,
            })
          }
        }
      } catch {
        /* best-effort: push is an acceleration layer, never critical */
      }
    }

    // R2: order updates are deliberately IN-APP ONLY. Skipping before the
    // email claim means email_sent_at stays NULL and the Resend budget is
    // never touched (state-machine churn must not become mail spam).
    if (event.kind === 'order_update') continue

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

    // Conditional claim (lease). Only the winner may dial SMTP; an expired
    // lease from a crashed worker becomes claimable again.
    const claimToken = crypto.randomUUID()
    const claimNow = Date.now()
    const claim = await env.DB.prepare(
      `UPDATE notifications
       SET email_claim_token = ?, email_claimed_at = ?
       WHERE id = ? AND email_sent_at IS NULL
         AND (email_claim_token IS NULL OR email_claimed_at IS NULL
              OR email_claimed_at < ?)`,
    )
      .bind(claimToken, claimNow, row.id, claimNow - EMAIL_CLAIM_TTL_MS)
      .run()
    if ((claim.meta?.changes ?? 0) === 0) {
      // Lost the claim race. Distinguish the two cases (B-R2):
      // - the holder already finished the email -> this row IS complete,
      //   the consumer may ack and stamp the outbox delivered;
      // - the holder still holds an unexpired lease -> NOT complete.
      //   Count it as busy so the consumer retries instead of acking:
      //   if the holder later fails, the email must still be recoverable.
      const now = await env.DB
        .prepare('SELECT email_sent_at FROM notifications WHERE id = ?')
        .bind(row.id)
        .first<{ email_sent_at: number | null }>()
      if (now?.email_sent_at == null) claimsBusy++
      continue
    }

    const { subject, body } = renderNotification(user.lang ?? 'zh-TW', event.kind, r.vars)
    const postLink = env.APP_URL ? `${env.APP_URL.replace(/\/$/, '')}/p/${post.id}` : ''
    try {
      await mail(env, {
        to: user.email,
        subject: `🍱 ${subject}`,
        text: [body, ...(postLink ? ['', postLink] : []), '', `— Foodwho · post ${post.id}`].join('\n'),
        // Stable provider idempotency key: the notifications row id is fixed
        // per logical email, so a queue redelivery of the same job replays
        // the same request and Resend dedupes it (24h window) instead of
        // sending twice.
        idempotencyKey: `notif/${row.id}`,
      })
      await env.DB.prepare(
        `UPDATE notifications
         SET email_sent_at = ?, email_claim_token = NULL, email_claimed_at = NULL
         WHERE id = ? AND email_claim_token = ?`,
      )
        .bind(Date.now(), row.id, claimToken)
        .run()
      emailsSent++
    } catch (err) {
      if (err instanceof EmailNotConfiguredError) {
        // Permanent configuration state — classified and observable, but it
        // must NOT trigger endless queue retries. Release the claim; the
        // email for this event stays skipped (documented behaviour).
        emailsNotConfigured++
        console.warn(
          '[notify:email-not-configured]',
          JSON.stringify({ kind: event.kind, postId: post.id }),
        )
        await env.DB.prepare(
          'UPDATE notifications SET email_claim_token = NULL, email_claimed_at = NULL WHERE id = ? AND email_claim_token = ?',
        )
          .bind(row.id, claimToken)
          .run()
        continue
      }
      if (err instanceof EmailPermanentError) {
        // Configured-but-invalid provider state (bad key, unverified domain,
        // unsupported host): NOT success, NOT delivered, and retrying the
        // same request cannot help. Release the claim, remember the FIRST
        // safe reason, finish the loop (in-app rows are already committed
        // for every recipient), then propagate so the consumer marks the
        // outbox row dead with that reason instead of burning the budget.
        permanentFailure ??= err
        console.error(
          '[notify:email-permanent]',
          JSON.stringify({ kind: event.kind, postId: post.id, reason: err.reason }),
        )
        await env.DB.prepare(
          'UPDATE notifications SET email_claim_token = NULL, email_claimed_at = NULL WHERE id = ? AND email_claim_token = ?',
        )
          .bind(row.id, claimToken)
          .run()
        continue
      }
      // Transient send failure — release the claim so the Queue retry can
      // claim again immediately, then propagate so the consumer retries the
      // job. In-app rows and already-sent mail are guarded by dedupe_key,
      // email_sent_at and the claim, so the retry sends nothing twice
      // concurrently.
      console.error('[notify:email-failed-retrying]', event.kind, String(err))
      await env.DB.prepare(
        'UPDATE notifications SET email_claim_token = NULL, email_claimed_at = NULL WHERE id = ? AND email_claim_token = ?',
      )
        .bind(row.id, claimToken)
        .run()
      throw err
    }
  }

  if (permanentFailure) throw permanentFailure

  return { created, emailsSent, emailsNotConfigured, claimsBusy }
}
