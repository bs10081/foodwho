import { DurableObject } from 'cloudflare:workers'

/**
 * One FeedChannel instance per lab channel.
 *
 * Responsible for (M5):
 * - fan-out of new posts to connected clients (WS hibernation, later)
 * - per-post alarms: cutoff reminders, unclaimed-request reminders
 *
 * Intentionally an empty shell in M0 so the binding + DO migrations are
 * wired from day one.
 */
export class FeedChannel extends DurableObject<Env> {
  async hasPendingAlarm(): Promise<boolean> {
    return (await this.ctx.storage.getAlarm()) != null
  }
}
