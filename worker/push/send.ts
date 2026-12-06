/**
 * R3 Phase 4 web push sender — uses the standard `web-push` library for
 * VAPID (RFC 8292) + message encryption (RFC 8291), which is the correct,
 * maintained implementation (hand-rolling the ECDH/aes128gcm key schedule is
 * error-prone). Runs on the Workers runtime via nodejs_compat.
 *
 * Best-effort by design: email (Resend) remains the reliable path; push only
 * accelerates. If VAPID keys are not configured (VAPID_PUBLIC_KEY /
 * VAPID_PRIVATE_KEY secrets), sendPush is a no-op that reports skipped.
 *
 * NOTE: actual delivery depends on the push service accepting the request and
 * the runtime supporting web-push's HTTP layer; verify with a real device once
 * VAPID keys are set. Gone subscriptions (404/410) are pruned automatically.
 */
import { setVapidDetails, sendNotification } from 'web-push'

export type PushSubscriptionRow = {
  id: string
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
}

export type PushSendResult =
  | { status: 'skipped'; reason: string }
  | { status: 'sent'; ok: number; gone: number }

let vapidConfiguredFor = ''

function ensureVapid(env: Env): boolean {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return false
  const sig = `${env.VAPID_PUBLIC_KEY}|${env.VAPID_PRIVATE_KEY}`
  if (vapidConfiguredFor !== sig) {
    setVapidDetails(
      env.VAPID_SUBJECT || 'mailto:admin@foodwho.local',
      env.VAPID_PUBLIC_KEY,
      env.VAPID_PRIVATE_KEY,
    )
    vapidConfiguredFor = sig
  }
  return true
}

/**
 * Send a push notification to all of a user's subscriptions. No-op (skipped)
 * when VAPID keys are not configured. Gone subscriptions are deleted.
 */
export async function sendPush(
  env: Env,
  userId: string,
  payload: { title: string; body: string; url?: string },
): Promise<PushSendResult> {
  if (!ensureVapid(env)) {
    return { status: 'skipped', reason: 'vapid_not_configured' }
  }
  const subs = await env.DB.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?')
    .bind(userId)
    .all<PushSubscriptionRow>()
  const rows = subs.results ?? []
  if (rows.length === 0) return { status: 'skipped', reason: 'no_subscriptions' }

  const text = JSON.stringify(payload)
  let ok = 0
  let gone = 0
  for (const sub of rows) {
    try {
      await sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        text,
      )
      ok++
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode
      if (code === 404 || code === 410) {
        gone++
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run()
      }
      // best-effort: a failing subscription must not block the others
    }
  }
  return { status: 'sent', ok, gone }
}
