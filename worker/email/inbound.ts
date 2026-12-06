/**
 * R3 student verification — inbound email handler (Cloudflare Email Workers).
 *
 * The user emails a one-time code FROM their school mailbox TO an inbound
 * address (verify@shareby.cc, routed here via Cloudflare Email Routing). We
 * match the pending student_verifications row by sender email + the code
 * appearing anywhere in the message, then flip school_members automatically.
 *
 * Inbound (school→us) sidesteps the outbound-delivery problem entirely:
 * NCNU's mail server sending to us is standard outbound and succeeds.
 *
 * NOTE: the bundled EmailMessage type only declares from/to; the runtime also
 * provides `raw` (RFC822 stream) and `headers`. We cast to reach them.
 */

type InboundEmail = {
  from: string
  to: string
  headers?: { get(name: string): string | null }
  raw?: ReadableStream
}

export async function handleInboundEmail(
  message: EmailMessage,
  env: Env,
): Promise<void> {
  const msg = message as unknown as InboundEmail
  const from = (msg.from || '').trim().toLowerCase()
  console.log(
    '[inbound-email] received',
    JSON.stringify({ from, hasRaw: !!msg.raw, hasHeaders: !!msg.headers }),
  )
  if (!from) return

  // Best-effort message text: raw RFC822 stream, else the Subject header.
  let text = ''
  try {
    if (msg.raw) text = await new Response(msg.raw).text()
    if (!text && msg.headers) text = msg.headers.get('subject') ?? ''
  } catch {
    text = ''
  }
  if (!text) return

  // Pending verification for this sender, not expired.
  const row = await env.DB
    .prepare(
      `SELECT id, user_id, school_id, code FROM student_verifications
        WHERE status = 'pending' AND expires_at > ? AND email = ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(Date.now(), from)
    .first<{ id: string; user_id: string; school_id: string; code: string }>()
  if (!row) {
    console.warn('[inbound-email] no pending verification for sender', JSON.stringify({ from }))
    return
  }

  // The code must appear in the message (subject or body).
  if (!text.includes(row.code)) {
    console.warn(
      '[inbound-email] code not found in message',
      JSON.stringify({ from, code: row.code, textLen: text.length }),
    )
    return
  }
  console.log('[inbound-email] verified', JSON.stringify({ from, user: row.user_id }))

  await env.DB.batch([
    env.DB.prepare("UPDATE student_verifications SET status = 'verified' WHERE id = ?").bind(row.id),
    env.DB.prepare(
      `INSERT INTO school_members (user_id, school_id, verified_at, source)
       VALUES (?, ?, ?, 'domain')
       ON CONFLICT (user_id, school_id) DO NOTHING`,
    ).bind(row.user_id, row.school_id, Date.now()),
  ])
}
