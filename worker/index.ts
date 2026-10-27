import { app } from './app.ts'
import { FeedChannel } from './durable-objects/feed-channel.ts'
import { EmailNotConfiguredError, runEmailJob } from './email/send.ts'
import { markOutboxDelivered, type NotificationJob } from './notify/outbox.ts'
import { ClaimBusyError, processNotification } from './notify/service.ts'

export { FeedChannel }

type QueueJob =
  | { type: 'magic_link'; to: string; url: string }
  | NotificationJob

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) =>
    app.fetch(request, env, ctx),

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
