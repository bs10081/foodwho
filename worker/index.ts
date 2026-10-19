import { app } from './app.ts'
import { FeedChannel } from './durable-objects/feed-channel.ts'

export { FeedChannel }

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) =>
    app.fetch(request, env, ctx),

  async queue(batch: MessageBatch<unknown>, _env: Env): Promise<void> {
    // M5: dispatch in-app + email notifications with dedupe.
    // For now messages are consumed and logged so the queue path works locally.
    for (const message of batch.messages) {
      console.log('[queue:foodwho-notify] received', message.body)
      message.ack()
    }
  },
} satisfies ExportedHandler<Env>
