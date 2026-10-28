export type NotificationKind = 'join_notify' | 'offer_cutoff' | 'request_unclaimed' | 'order_update'

const T: Record<NotificationKind, Record<'zh-TW' | 'en', { subject: string; body: string }>> = {
  join_notify: {
    'zh-TW': { subject: '有人加入你的揪團', body: '{{name}} 加入了「{{preview}}」（{{item}}）。' },
    en: { subject: 'Someone joined your offer', body: '{{name}} joined "{{preview}}" ({{item}}).' },
  },
  // R2: order state-machine updates. In-app only (never emailed - the
  // consumer skips the email path outright so these never consume the
  // Resend budget). The UI renders the concrete action from payload.event.
  order_update: {
    'zh-TW': { subject: '訂單更新', body: '「{{preview}}」的訂單有更新（{{event}}）。' },
    en: { subject: 'Order update', body: 'The order for "{{preview}}" was updated ({{event}}).' },
  },
  offer_cutoff: {
    'zh-TW': {
      subject: '揪團已截止 — 你的清單',
      body: '「{{preview}}」已截止。{{count}} 人參與：{{summary}}。記得去買！',
    },
    en: {
      subject: 'Order run closed — your list',
      body: '"{{preview}}" is closed. {{count}} participants: {{summary}}. Time to buy!',
    },
  },
  request_unclaimed: {
    'zh-TW': { subject: '你的需求還沒有人認領', body: '「{{preview}}」到時間了還沒有人幫忙，要不要自己買或另想辦法？' },
    en: { subject: 'Your request is still unclaimed', body: 'Nobody picked up "{{preview}}". Buy it yourself or make other plans?' },
  },
}

export function renderNotification(
  lang: string,
  kind: NotificationKind,
  vars: Record<string, string | number>,
): { subject: string; body: string } {
  const pack = T[kind][lang === 'en' ? 'en' : 'zh-TW']
  const fill = (s: string) =>
    s.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars[key] ?? ''))
  return { subject: fill(pack.subject), body: fill(pack.body) }
}
