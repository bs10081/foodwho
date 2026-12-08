/**
 * R3 student verification — inbound email handler (Cloudflare Email Workers).
 *
 * The user emails a one-time code FROM their school mailbox TO an inbound
 * address (default `verify@shareby.cc`, configurable via VERIFY_EMAIL_ADDRESS
 * and routed here via Cloudflare Email Routing).
 *
 * v2 fixes (2026-12-07):
 * 1. Full MIME + RFC 2047 decoding via `postal-mime` (handles Base64,
 *    Quoted-Printable, Big5/UTF-8, nested multipart, HTML-only bodies, and
 *    encoded Chinese subjects — raw stream substring matching failed whenever
 *    Gmail/Apple Mail/Roundcube encoded Chinese or mobile signatures).
 * 2. School-domain matching instead of rigid exact email equality: NCNU
 *    students have both `@ncnu.edu.tw` (Webmail) and `@mail1.ncnu.edu.tw`
 *    (Google Cloudmail). Matching by the unique 40-bit code + verifying that
 *    an authenticated sender belongs to the SAME `school_id` handles dual
 *    school mailboxes and Gmail "Send mail as" aliases cleanly.
 * 3. SPF / DKIM / DMARC anti-spoofing check on `Authentication-Results` so
 *    forged `From:` / `MAIL FROM:` headers from unauthorized servers are
 *    rejected.
 * 4. Metadata-only diagnostic logging into `inbound_email_logs` (never stores
 *    message bodies) so admins can verify Email Routing deliveries immediately.
 */

import PostalMime from 'postal-mime'
import { resolveSchoolForEmail, type SchoolRow } from '../auth/school.ts'

type InboundEmail = {
  from: string
  to: string
  headers?: { get(name: string): string | null }
  raw?: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string
}

type PendingRow = {
  id: string
  user_id: string
  school_id: string
  email: string
  code: string
}

export type InboundOutcome =
  | 'verified'
  | 'empty_sender'
  | 'empty_content'
  | 'no_pending_match'
  | 'school_mismatch'
  | 'auth_failed'
  | 'already_handled'

export type InboundResult = {
  outcome: InboundOutcome
  matchedVerificationId?: string
  detail?: string
}

/** Decode simple HTML to searchable plain text (tags -> spaces, basic entities). */
function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
}

/** Extract all `header.d=<domain>` values from passing DKIM clauses in Authentication-Results. */
function extractPassingDkimDomains(authResults: string): string[] {
  const domains: string[] = []
  const parts = authResults.split(';')
  for (const part of parts) {
    if (!/\bdkim=pass\b/i.test(part)) continue
    const match = /\bheader\.d=([a-z0-9.-]+)/i.exec(part)
    if (match?.[1]) domains.push(match[1].toLowerCase().replace(/\.+$/, ''))
  }
  return domains
}

/**
 * Determine which school (if any) is authentically proven by the incoming
 * email's sender addresses and Cloudflare's `Authentication-Results` header.
 *
 * When `Authentication-Results` is present (always true on Cloudflare Email
 * Routing), require cryptographic/SPF alignment:
 * - Envelope sender (`message.from`) is trusted only when `spf=pass`.
 * - Header `From:` is trusted only when `dmarc=pass`, OR a passing DKIM
 *   signature's `header.d` resolves to the exact same school.
 * When `Authentication-Results` is absent (local dev / unit tests), fall back
 * to resolving the sender addresses directly.
 */
async function resolveAuthenticatedSchool(
  db: D1Database,
  envelopeFrom: string,
  headerFrom: string | null,
  authResults: string | null,
): Promise<{
  school: SchoolRow | null
  candidateSchool: SchoolRow | null
  authFailed: boolean
}> {
  const envSchool = envelopeFrom ? await resolveSchoolForEmail(db, envelopeFrom) : null
  const hdrSchool = headerFrom ? await resolveSchoolForEmail(db, headerFrom) : null
  const candidateSchool = envSchool ?? hdrSchool

  if (!candidateSchool) {
    return { school: null, candidateSchool: null, authFailed: false }
  }

  if (!authResults || !authResults.trim()) {
    return { school: candidateSchool, candidateSchool, authFailed: false }
  }

  const spfPass = /\bspf=pass\b/i.test(authResults)
  const dmarcPass = /\bdmarc=pass\b/i.test(authResults)

  if (envSchool && spfPass) {
    return { school: envSchool, candidateSchool, authFailed: false }
  }

  if (hdrSchool) {
    if (dmarcPass) {
      return { school: hdrSchool, candidateSchool, authFailed: false }
    }
    const dkimDomains = extractPassingDkimDomains(authResults)
    for (const d of dkimDomains) {
      const dkimSchool = await resolveSchoolForEmail(db, `dkim@${d}`)
      if (dkimSchool && dkimSchool.id === hdrSchool.id) {
        return { school: hdrSchool, candidateSchool, authFailed: false }
      }
    }
  }

  return { school: null, candidateSchool, authFailed: true }
}

async function readRawBytes(raw: InboundEmail['raw']): Promise<Uint8Array | null> {
  if (!raw) return null
  if (raw instanceof Uint8Array) return raw
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (typeof raw === 'string') return new TextEncoder().encode(raw)
  const buf = await new Response(raw).arrayBuffer()
  return new Uint8Array(buf)
}

/** Extract unique 10-hex-character candidate codes from decoded email text. */
function extractCandidateCodes(text: string): string[] {
  const upper = text.toUpperCase()
  const found = new Set<string>()
  // Standard standalone 10-char hex code (works adjacent to CJK / punctuation too).
  for (const m of upper.matchAll(/(?<![A-F0-9])[A-F0-9]{10}(?![A-F0-9])/g)) {
    found.add(m[0])
    if (found.size >= 20) break
  }
  // Hyphen/space separated form like "4823B-129C4" or "4823B 129C4".
  for (const m of upper.matchAll(/(?<![A-F0-9])([A-F0-9]{4,6})[\s-]+([A-F0-9]{4,6})(?![A-F0-9])/g)) {
    const joined = `${m[1]}${m[2]}`
    if (joined.length === 10) found.add(joined)
    if (found.size >= 30) break
  }
  return [...found]
}

async function logInboundEvent(
  db: D1Database,
  entry: {
    envelopeFrom: string
    headerFrom: string | null
    envelopeTo: string
    subject: string | null
    outcome: InboundOutcome
    detail?: string
    authResults: string | null
    matchedVerificationId?: string
  },
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO inbound_email_logs
           (id, envelope_from, header_from, envelope_to, subject, outcome, detail, auth_results, matched_verification_id, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        entry.envelopeFrom.slice(0, 200),
        entry.headerFrom ? entry.headerFrom.slice(0, 200) : null,
        entry.envelopeTo.slice(0, 200),
        entry.subject ? entry.subject.slice(0, 120) : null,
        entry.outcome,
        entry.detail ? entry.detail.slice(0, 240) : null,
        entry.authResults ? entry.authResults.slice(0, 240) : null,
        entry.matchedVerificationId ?? null,
        Date.now(),
      )
      .run()
  } catch (err) {
    // Logging must never break verification (e.g., pre-0021 schema).
    console.warn('[inbound-email] log write failed', String(err).slice(0, 120))
  }
}

export async function handleInboundEmail(
  message: EmailMessage,
  env: Env,
): Promise<InboundResult> {
  const msg = message as unknown as InboundEmail
  const envelopeFrom = (msg.from || '').trim().toLowerCase()
  const envelopeTo = (msg.to || '').trim().toLowerCase()
  const authResults = msg.headers?.get('authentication-results') ?? null

  console.log(
    '[inbound-email] received',
    JSON.stringify({
      from: envelopeFrom,
      to: envelopeTo,
      hasRaw: !!msg.raw,
      hasHeaders: !!msg.headers,
      hasAuth: !!authResults,
    }),
  )

  if (!envelopeFrom) {
    await logInboundEvent(env.DB, {
      envelopeFrom: '',
      headerFrom: null,
      envelopeTo,
      subject: null,
      outcome: 'empty_sender',
      authResults,
    })
    return { outcome: 'empty_sender' }
  }

  let headerFrom: string | null = null
  let subject = msg.headers?.get('subject') ?? ''
  let textBody = ''
  let htmlBody = ''
  let rawFallback = ''

  try {
    const rawBytes = await readRawBytes(msg.raw)
    if (rawBytes && rawBytes.byteLength > 0) {
      rawFallback = new TextDecoder('utf-8', { fatal: false, ignoreBOM: false }).decode(rawBytes)
      try {
        const parsed = await PostalMime.parse(rawBytes)
        if (parsed.from?.address) headerFrom = parsed.from.address.trim().toLowerCase()
        if (parsed.subject) subject = parsed.subject
        if (parsed.text) textBody = parsed.text
        if (parsed.html) htmlBody = stripHtml(parsed.html)
      } catch (parseErr) {
        console.warn('[inbound-email] postal-mime parse error', String(parseErr).slice(0, 120))
      }
    }
  } catch (readErr) {
    console.warn('[inbound-email] raw read error', String(readErr).slice(0, 120))
  }

  // Fallback header From parsing when PostalMime didn't populate it.
  if (!headerFrom && msg.headers) {
    const rawHdrFrom = msg.headers.get('from') ?? ''
    const m = /([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i.exec(rawHdrFrom)
    if (m?.[1]) headerFrom = m[1].toLowerCase()
  }

  const decodedCorpus = [subject, textBody, htmlBody].filter(Boolean).join('\n')
  const searchCorpus = decodedCorpus || rawFallback

  if (!searchCorpus.trim()) {
    await logInboundEvent(env.DB, {
      envelopeFrom,
      headerFrom,
      envelopeTo,
      subject: subject || null,
      outcome: 'empty_content',
      authResults,
    })
    return { outcome: 'empty_content' }
  }

  // 1. Resolve authenticated school from sender addresses + SPF/DKIM/DMARC.
  const auth = await resolveAuthenticatedSchool(env.DB, envelopeFrom, headerFrom, authResults)
  if (auth.authFailed) {
    console.warn(
      '[inbound-email] sender failed SPF/DKIM/DMARC',
      JSON.stringify({ envelopeFrom, headerFrom, candidateSchool: auth.candidateSchool?.id }),
    )
    await logInboundEvent(env.DB, {
      envelopeFrom,
      headerFrom,
      envelopeTo,
      subject: subject || null,
      outcome: 'auth_failed',
      detail: `candidate=${auth.candidateSchool?.id ?? 'none'}`,
      authResults,
    })
    return { outcome: 'auth_failed' }
  }

  const now = Date.now()
  let row: PendingRow | null = null

  // 2a. Fast path: indexed lookup by extracted 10-hex candidate codes.
  const candidates = extractCandidateCodes(decodedCorpus || rawFallback)
  if (candidates.length > 0) {
    const placeholders = candidates.map(() => '?').join(', ')
    const found = await env.DB
      .prepare(
        `SELECT id, user_id, school_id, email, code FROM student_verifications
          WHERE status = 'pending' AND expires_at > ? AND code IN (${placeholders})
          ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(now, ...candidates)
      .first<PendingRow>()
    if (found) row = found
  }

  // 2b. Fallback: if code was glued to ASCII text (e.g. "CODE4823B129C4") or had
  // unusual spacing, scan active pending rows for the sender's school (small set).
  if (!row && auth.school) {
    const upperCorpus = searchCorpus.toUpperCase()
    const compactCorpus = upperCorpus.replace(/[^A-F0-9]/g, '')
    const pendingRes = await env.DB
      .prepare(
        `SELECT id, user_id, school_id, email, code FROM student_verifications
          WHERE status = 'pending' AND expires_at > ? AND school_id = ?
          ORDER BY created_at DESC LIMIT 50`,
      )
      .bind(now, auth.school.id)
      .all<PendingRow>()
    for (const p of pendingRes.results ?? []) {
      if (upperCorpus.includes(p.code) || compactCorpus.includes(p.code)) {
        row = p
        break
      }
    }
  }

  if (!row) {
    console.warn(
      '[inbound-email] no pending verification matched',
      JSON.stringify({
        envelopeFrom,
        headerFrom,
        school: auth.school?.id ?? null,
        candidateCount: candidates.length,
        corpusLen: searchCorpus.length,
      }),
    )
    await logInboundEvent(env.DB, {
      envelopeFrom,
      headerFrom,
      envelopeTo,
      subject: subject || null,
      outcome: 'no_pending_match',
      detail: `school=${auth.school?.id ?? 'none'} candidates=${candidates.length}`,
      authResults,
    })
    return { outcome: 'no_pending_match' }
  }

  // 3. Verify that the authenticated sender belongs to the SAME school.
  if (!auth.school || auth.school.id !== row.school_id) {
    console.warn(
      '[inbound-email] sender school mismatch',
      JSON.stringify({
        envelopeFrom,
        headerFrom,
        senderSchool: auth.school?.id ?? null,
        expectedSchool: row.school_id,
      }),
    )
    await logInboundEvent(env.DB, {
      envelopeFrom,
      headerFrom,
      envelopeTo,
      subject: subject || null,
      outcome: 'school_mismatch',
      detail: `senderSchool=${auth.school?.id ?? 'none'} expected=${row.school_id}`,
      authResults,
      matchedVerificationId: row.id,
    })
    return { outcome: 'school_mismatch', matchedVerificationId: row.id }
  }

  // 4. Atomically mark verified + grant school membership.
  const results = await env.DB.batch([
    env.DB
      .prepare("UPDATE student_verifications SET status = 'verified' WHERE id = ? AND status = 'pending'")
      .bind(row.id),
    env.DB
      .prepare(
        `INSERT INTO school_members (user_id, school_id, verified_at, source)
         SELECT ?, ?, ?, 'domain'
         WHERE EXISTS (SELECT 1 FROM student_verifications WHERE id = ? AND status = 'verified')
         ON CONFLICT (user_id, school_id) DO NOTHING`,
      )
      .bind(row.user_id, row.school_id, now, row.id),
  ])

  const changed = results[0]?.meta?.changes ?? 0
  const outcome: InboundOutcome = changed > 0 ? 'verified' : 'already_handled'
  console.log(
    '[inbound-email] processed',
    JSON.stringify({ outcome, envelopeFrom, headerFrom, user: row.user_id, school: row.school_id }),
  )

  await logInboundEvent(env.DB, {
    envelopeFrom,
    headerFrom,
    envelopeTo,
    subject: subject || null,
    outcome,
    detail: `user=${row.user_id} school=${row.school_id}`,
    authResults,
    matchedVerificationId: row.id,
  })

  return { outcome, matchedVerificationId: row.id }
}
