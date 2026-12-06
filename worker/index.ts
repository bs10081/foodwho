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
import { handleInboundEmail } from './email/inbound.ts'

export { FeedChannel, RealtimeHub }

type QueueJob =
  | { type: 'magic_link'; to: string; url: string }
  | NotificationJob

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) =>
    app.fetch(request, env, ctx),

  // R3 student verification: inbound email (verify@shareby.cc via Email
  // Routing) matches code+sender and auto-verifies school membership.
  email: handleInboundEmail,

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
          if (job?.type !== 'magic_link') {
            await markOutboxDead(env.DB, (job as NotificationJob).outboxId, err.reason)
          }
          message.ack()
        } else if (err instanceof ClaimBusyError) {
          // Claim held elsewhere: retry with a delay (the holder usually
          // finishes or releases within seconds), outbox stays undelivered.
          console.warn('[queue:claim-busy] retry with delay, not marked delivered', job?.type)
          message.retry({ delaySeconds: 60 })
        } else {
          console.error('[queue] failed', job?.type, String(err))
          message.retry()
        }
      }
    }
  },
} satisfies ExportedHandler<Env>
