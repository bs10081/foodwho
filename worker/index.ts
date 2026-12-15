import { app } from './app.ts'
import { FeedChannel } from './durable-objects/feed-channel.ts'
import { RealtimeHub } from './durable-objects/realtime-hub.ts'
import {
  EmailNotConfiguredError,
  EmailPermanentError,
  runEmailJob,
} from './email/send.ts'
import {
  markOutboxDelivered,
  markOutboxDead,
  type NotificationJob,
} from './notify/outbox.ts'
import { ClaimBusyError, processNotification } from './notify/service.ts'
import { recordLog } from './observability/logger.ts'
import { purgeExpiredR2Media } from './lib/r2-retention.ts'

export { FeedChannel, RealtimeHub }

type QueueJob =
  | { type: 'magic_link'; to: string; url: string; code?: string }
  | NotificationJob

const LEGACY_WORKERS_HOST = 'foodwho.bs10081.workers.dev'

/**
 * Redirect legacy workers.dev links (including old shared /p/:id links,
 * bookmarks, and in-flight magic/verification links) to the canonical custom
 * domain in `env.APP_URL`, preserving pathname + query string.
 */
function maybeRedirectLegacyHost(request: Request, env: Env): Response | null {
  const url = new URL(request.url)
  if (url.hostname.toLowerCase() !== LEGACY_WORKERS_HOST) return null
  let targetOrigin: string
  try {
    const appUrl = new URL(env.APP_URL)
    if (appUrl.hostname.toLowerCase() === LEGACY_WORKERS_HOST) return null
    targetOrigin = appUrl.origin
  } catch {
    return null
  }
  const location = `${targetOrigin}${url.pathname}${url.search}`
  const status = request.method === 'GET' || request.method === 'HEAD' ? 301 : 308
  return new Response(null, {
    status,
    headers: {
      Location: location,
      'Cache-Control': 'public, max-age=300',
    },
  })
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const redirected = maybeRedirectLegacyHost(request, env)
    if (redirected) return redirected

    const { pathname } = new URL(request.url)
    if (
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/p' ||
      pathname.startsWith('/p/') ||
      pathname === '/mcp' ||
      pathname.startsWith('/oauth/') ||
      pathname.startsWith('/.well-known/') ||
      pathname === '/llms.txt'
    ) {
      return app.fetch(request, env, ctx)
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request)
    }
    return app.fetch(request, env, ctx)
  },

  // Student verification uses outbound verification email only; inbound
  // student-sends-email channel is disabled.
  async email(message: ForwardableEmailMessage): Promise<void> {
    message.setReject('Inbound student verification is disabled; please use the verification email link or 6-digit code in Foodwho.')
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const job = message.body as QueueJob
      try {
        if (job.type === 'magic_link') {
          await runEmailJob(env, job)
        } else {
          const result = await processNotification(env, {
            kind: job.kind,
            postId: job.postId,
            actorName: job.actorName,
            itemText: job.itemText,
            dedupeSuffix: job.dedupeSuffix,
            orderId: job.orderId,
            recipientId: job.recipientId,
            eventType: job.eventType,
          })
          if (result.claimsBusy > 0) {
            // Another worker holds a live email claim: this job has NOT
            // finished (B-R2). Do not stamp the outbox delivered - if the
            // holder later fails, an ack here would permanently lose the
            // email. Throwing routes the attempt through the Queue retry
            // policy (bounded, and counted against the outbox budget).
            throw new ClaimBusyError(
              `${result.claimsBusy} email(s) claimed by another worker`,
            )
          }
          // Stamp completion only after the job really finished, so the
          // outbox row stays recoverable for as long as processing failed.
          await markOutboxDelivered(env.DB, job.outboxId)
        }
        message.ack()
      } catch (err) {
        if (err instanceof EmailNotConfiguredError) {
          // Permanent configuration error: classify loudly and ack — an
          // unconfigured SMTP must not loop through the retry policy
          // forever. Transient send failures throw elsewhere and retry.
          console.error('[queue:email-not-configured] acked, not retried', job?.type)
          await recordLog(env, {
            level: 'warn',
            category: 'queue',
            source: 'queue',
            method: 'QUEUE',
            path: `queue/${job?.type ?? 'unknown'}`,
            message: 'email_not_configured',
          })
          message.ack()
        } else if (err instanceof EmailPermanentError) {
          // Configured-but-invalid provider state (bad key, unverified
          // domain, unsupported host): retrying the SAME request cannot
          // help. Stop here with an observable reason — NOT delivered, and
          // NOT a success. For notification jobs the outbox row moves to
          // the dead terminal state (drain/alarm never re-send it); for a
          // magic_link job (no outbox row) the clear failure log IS the
          // record — the sign-in attempt did not get its email.
          console.error(
            '[queue:email-permanent] not retried, not delivered',
            JSON.stringify({ type: job?.type, reason: err.reason }),
          )
          await recordLog(env, {
            level: 'error',
            category: 'email',
            source: 'queue',
            method: 'QUEUE',
            path: `queue/${job?.type ?? 'unknown'}`,
            message: 'email_permanent_error',
            meta: { reason: err.reason, kind: job?.type === 'magic_link' ? 'magic_link' : (job as NotificationJob)?.kind },
          })
          if (job?.type !== 'magic_link') {
            await markOutboxDead(env.DB, (job as NotificationJob).outboxId, err.reason)
          }
          message.ack()
        } else if (err instanceof ClaimBusyError) {
          // Claim held elsewhere: retry with a delay (the holder usually
          // finishes or releases within seconds), outbox stays undelivered.
          console.warn('[queue:claim-busy] retry with delay, not marked delivered', job?.type)
          await recordLog(env, {
            level: 'warn',
            category: 'queue',
            source: 'queue',
            method: 'QUEUE',
            path: `queue/${job?.type ?? 'unknown'}`,
            message: 'claim_busy_retry',
          })
          message.retry({ delaySeconds: 60 })
        } else {
          console.error('[queue] failed', job?.type, String(err))
          await recordLog(env, {
            level: 'error',
            category: 'queue',
            source: 'queue',
            method: 'QUEUE',
            path: `queue/${job?.type ?? 'unknown'}`,
            message: 'queue_retry',
            meta: { error: String(err) },
          })
          message.retry()
        }
      }
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(purgeExpiredR2Media(env, 500))
  },
} satisfies ExportedHandler<Env>
