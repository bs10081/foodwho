import { app } from './app.ts'
import { FeedChannel } from './durable-objects/feed-channel.ts'
import { runEmailJob, type EmailJob } from './email/send.ts'

export { FeedChannel }

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) =>
    app.fetch(request, env, ctx),

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const job = message.body as EmailJob
      try {
        await runEmailJob(env, job)
        message.ack()
      } catch (err) {
        console.error('[queue] failed', job?.type, String(err))
        message.retry()
      }
    }
  },
} satisfies ExportedHandler<Env>
