import { app } from './app.ts'
import { FeedChannel } from './durable-objects/feed-channel.ts'
import { runEmailJob } from './email/send.ts'
import { processNotification } from './notify/service.ts'
import type { NotificationKind } from './notify/templates.ts'

export { FeedChannel }

type QueueJob =
  | { type: 'magic_link'; to: string; url: string }
  | {
      type: 'notification'
      kind: NotificationKind
      postId: string
      actorName?: string
      itemText?: string
      dedupeSuffix?: string
    }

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
          await processNotification(env, {
            kind: job.kind,
            postId: job.postId,
            actorName: job.actorName,
            itemText: job.itemText,
            dedupeSuffix: job.dedupeSuffix,
          })
        }
        message.ack()
      } catch (err) {
        console.error('[queue] failed', job?.type, String(err))
        message.retry()
      }
    }
  },
} satisfies ExportedHandler<Env>
