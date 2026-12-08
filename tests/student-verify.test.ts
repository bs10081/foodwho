import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { handleInboundEmail } from '../worker/email/inbound.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'
import sql0021 from '../migrations/0021_student_verify_dual.sql?raw'

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

async function call(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const request = new IncomingRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const ctx = createExecutionContext()
  const response = await worker.fetch(request, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function login(email: string): Promise<string> {
  const start = await call('', 'POST', '/api/auth/sign-in/magic-link', {
    email,
    callbackURL: '/',
  })
  if (start.status !== 200) throw new Error(`sign-in failed: ${start.status}`)
  const row = await env.DB.prepare(
    `SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%' ORDER BY createdAt DESC LIMIT 1`,
  ).first<{ identifier: string }>()
  const token = row!.identifier.slice('magic-link:'.length)
  const verify = await call('', 'GET', `/api/auth/magic-link/verify?token=${token}`)
  return verify.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

function toBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

function makeEmailMessage(opts: {
  from: string
  to?: string
  raw: string
  authResults?: string
  subjectHeader?: string
}): EmailMessage {
  const headers = new Headers()
  if (opts.authResults) headers.set('authentication-results', opts.authResults)
  if (opts.subjectHeader) headers.set('subject', opts.subjectHeader)
  const rawBytes = new TextEncoder().encode(opts.raw)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(rawBytes)
      controller.close()
    },
  })
  return {
    from: opts.from,
    to: opts.to ?? 'verify@shareby.cc',
    headers,
    raw: stream,
    rawSize: rawBytes.byteLength,
  } as unknown as EmailMessage
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  // Seed NCNU school (same as scripts/seed.sql)
  await env.DB.prepare(
    `INSERT OR IGNORE INTO schools (id, name, domains, is_active, created_at)
     VALUES ('ncnu', '國立暨南國際大學', '["ncnu.edu.tw","mail.ncnu.edu.tw","mail1.ncnu.edu.tw"]', 1, ?)`,
  )
    .bind(Date.now())
    .run()
})

describe('student verification v2 — inbound MIME + dual-domain + anti-spoofing', () => {
  it('verifies Base64 Chinese body sent from @mail1.ncnu.edu.tw for a pending @ncnu.edu.tw request', async () => {
    const cookie = await login('sv-base64@example.test')
    const reqRes = await call(cookie, 'POST', '/api/me/verify-school', {
      email: 's115213516@ncnu.edu.tw',
    })
    expect(reqRes.status).toBe(200)
    const body = (await reqRes.json()) as {
      status: string
      code: string
      address: string
      email: string
      outboundCode?: unknown
      outboundToken?: unknown
    }
    expect(body.status).toBe('pending')
    expect(body.email).toBe('s115213516@ncnu.edu.tw')
    expect(body.address).toBe('verify@shareby.cc')
    // Outbound secrets must NEVER be returned to the browser
    expect(body.outboundCode).toBeUndefined()
    expect(body.outboundToken).toBeUndefined()

    // Simulate Gmail sending from s115213516@mail1.ncnu.edu.tw with Base64 Chinese body + lowercase code
    const encodedSubject = `=?UTF-8?B?${toBase64Utf8('暨大學生認證')}?=`
    const encodedBody = toBase64Utf8(`哈囉，這是我的認證代碼：${body.code.toLowerCase()}\n從我的 iPhone 傳送`)
    const raw = [
      'From: Student <s115213516@mail1.ncnu.edu.tw>',
      'To: verify@shareby.cc',
      `Subject: ${encodedSubject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      encodedBody,
    ].join('\r\n')

    const res = await handleInboundEmail(
      makeEmailMessage({
        from: 's115213516@mail1.ncnu.edu.tw',
        raw,
        authResults:
          'mx.cloudflare.net; spf=pass (mx.cloudflare.net: domain of s115213516@mail1.ncnu.edu.tw designates 209.85.210.45 as permitted sender); dmarc=pass',
      }),
      env,
    )
    expect(res.outcome).toBe('verified')

    const stRes = await call(cookie, 'GET', '/api/me/verify-school')
    const st = (await stRes.json()) as { status: string; school: string }
    expect(st.status).toBe('verified')
    expect(st.school).toBe('國立暨南國際大學')

    // Diagnostic log recorded in D1
    const log = await env.DB.prepare(
      'SELECT outcome, envelope_from FROM inbound_email_logs WHERE matched_verification_id = ?',
    )
      .bind(res.matchedVerificationId)
      .first<{ outcome: string; envelope_from: string }>()
    expect(log?.outcome).toBe('verified')
    expect(log?.envelope_from).toBe('s115213516@mail1.ncnu.edu.tw')
  })

  it('verifies Quoted-Printable soft-wrapped code in HTML-only body', async () => {
    const cookie = await login('sv-qp@example.test')
    const reqRes = await call(cookie, 'POST', '/api/me/verify-school', {
      email: 's115213599@mail1.ncnu.edu.tw',
    })
    const { code } = (await reqRes.json()) as { code: string }
    const wrapped = `${code.slice(0, 5)}=\r\n${code.slice(5)}`
    const raw = [
      'From: s115213599@mail1.ncnu.edu.tw',
      'To: verify@shareby.cc',
      'Subject: verify',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      `<div>Code: <b>${wrapped}</b></div>`,
    ].join('\r\n')

    const res = await handleInboundEmail(
      makeEmailMessage({
        from: 's115213599@mail1.ncnu.edu.tw',
        raw,
        authResults: 'mx.cloudflare.net; spf=pass; dkim=pass header.d=mail1.ncnu.edu.tw',
      }),
      env,
    )
    expect(res.outcome).toBe('verified')
  })

  it('verifies code placed solely in RFC 2047 encoded Chinese Subject', async () => {
    const cookie = await login('sv-subj@example.test')
    const reqRes = await call(cookie, 'POST', '/api/me/verify-school', {
      email: 's115213588@ncnu.edu.tw',
    })
    const { code } = (await reqRes.json()) as { code: string }
    const raw = [
      'From: s115213588@ncnu.edu.tw',
      'To: verify@shareby.cc',
      `Subject: =?UTF-8?B?${toBase64Utf8(`學生認證 ${code}`)}?=`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      '',
      ' ',
    ].join('\r\n')

    const res = await handleInboundEmail(
      makeEmailMessage({
        from: 's115213588@ncnu.edu.tw',
        raw,
        authResults: 'mx.cloudflare.net; spf=pass',
      }),
      env,
    )
    expect(res.outcome).toBe('verified')
  })

  it('rejects spoofed school sender when SPF/DMARC fail or attacker uses own DKIM', async () => {
    const cookie = await login('sv-spoof@example.test')
    const reqRes = await call(cookie, 'POST', '/api/me/verify-school', {
      email: 's115213577@ncnu.edu.tw',
    })
    const { code } = (await reqRes.json()) as { code: string }

    // Attack 1: forged MAIL FROM with spf=softfail
    const spoof1 = await handleInboundEmail(
      makeEmailMessage({
        from: 's115213577@ncnu.edu.tw',
        raw: `From: s115213577@ncnu.edu.tw\r\nTo: verify@shareby.cc\r\nSubject: ${code}\r\n\r\n${code}`,
        authResults: 'mx.cloudflare.net; spf=softfail; dkim=none; dmarc=fail',
      }),
      env,
    )
    expect(spoof1.outcome).toBe('auth_failed')

    // Attack 2: attacker's own SPF+DKIM domain with forged From: ncnu.edu.tw
    const spoof2 = await handleInboundEmail(
      makeEmailMessage({
        from: 'attacker@evil.example',
        raw: `From: s115213577@ncnu.edu.tw\r\nTo: verify@shareby.cc\r\nSubject: ${code}\r\n\r\n${code}`,
        authResults: 'mx.cloudflare.net; spf=pass; dkim=pass header.d=evil.example; dmarc=fail',
      }),
      env,
    )
    expect(spoof2.outcome).toBe('auth_failed')

    // Attack 3: legitimate external Gmail sender (non-school domain)
    const external = await handleInboundEmail(
      makeEmailMessage({
        from: 'random@gmail.com',
        raw: `From: random@gmail.com\r\nTo: verify@shareby.cc\r\nSubject: ${code}\r\n\r\n${code}`,
        authResults: 'mx.cloudflare.net; spf=pass; dmarc=pass',
      }),
      env,
    )
    expect(external.outcome).toBe('school_mismatch')

    // User is STILL pending, NOT verified
    const stRes = await call(cookie, 'GET', '/api/me/verify-school')
    const st = (await stRes.json()) as { status: string }
    expect(st.status).toBe('pending')
  })
})

describe('student verification v2 — outbound OTP, 1-click link, and reset', () => {
  it('verifies with 6-digit outbound OTP and rejects inbound code or wrong OTP', async () => {
    const cookie = await login('sv-otp@example.test')
    const reqRes = await call(cookie, 'POST', '/api/me/verify-school', {
      email: 's115213566@mail1.ncnu.edu.tw',
    })
    expect(reqRes.status).toBe(200)
    const { code } = (await reqRes.json()) as { code: string }

    // Displayed inbound code must NOT work on OTP endpoint
    const bad1 = await call(cookie, 'POST', '/api/me/verify-school/confirm', { otp: code })
    expect(bad1.status).toBe(400)

    const row = await env.DB.prepare(
      `SELECT outbound_code FROM student_verifications WHERE email = 's115213566@mail1.ncnu.edu.tw' ORDER BY created_at DESC LIMIT 1`,
    ).first<{ outbound_code: string }>()
    expect(row?.outbound_code).toMatch(/^\d{6}$/)

    const wrongOtp = row!.outbound_code === '000000' ? '111111' : '000000'
    const bad2 = await call(cookie, 'POST', '/api/me/verify-school/confirm', { otp: wrongOtp })
    expect(bad2.status).toBe(400)

    const okRes = await call(cookie, 'POST', '/api/me/verify-school/confirm', {
      otp: row!.outbound_code,
    })
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as { status: string; school: string }
    expect(okJson.status).toBe('verified')
    expect(okJson.school).toBe('國立暨南國際大學')
  })

  it('supports GET-safe preview + cookie-free POST 1-click token confirmation', async () => {
    const cookie = await login('sv-link@example.test')
    await call(cookie, 'POST', '/api/me/verify-school', {
      email: 's115213555@mail1.ncnu.edu.tw',
    })
    const row = await env.DB.prepare(
      `SELECT outbound_token FROM student_verifications WHERE email = 's115213555@mail1.ncnu.edu.tw' ORDER BY created_at DESC LIMIT 1`,
    ).first<{ outbound_token: string }>()
    const token = row!.outbound_token

    // GET preview without cookies: read-only, masks email, does NOT verify yet
    const prevRes = await call('', 'GET', `/api/schools/verify-preview?token=${token}`)
    expect(prevRes.status).toBe(200)
    const prev = (await prevRes.json()) as {
      valid: boolean
      schoolName: string
      maskedEmail: string
    }
    expect(prev.valid).toBe(true)
    expect(prev.schoolName).toBe('國立暨南國際大學')
    expect(prev.maskedEmail).toBe('s1***@mail1.ncnu.edu.tw')

    // Still pending after GET preview (safe against email link-scanners)
    const stillPending = (await (await call(cookie, 'GET', '/api/me/verify-school')).json()) as {
      status: string
    }
    expect(stillPending.status).toBe('pending')

    // POST confirm without cookies (simulating mobile Gmail in-app browser)
    const confRes = await call('', 'POST', '/api/schools/verify-confirm', { token })
    expect(confRes.status).toBe(200)
    const conf = (await confRes.json()) as { ok: boolean; schoolName: string }
    expect(conf.ok).toBe(true)
    expect(conf.schoolName).toBe('國立暨南國際大學')

    // User is now verified
    const after = (await (await call(cookie, 'GET', '/api/me/verify-school')).json()) as {
      status: string
    }
    expect(after.status).toBe('verified')

    // Second preview reports already_verified
    const prev2 = (await (await call('', 'GET', `/api/schools/verify-preview?token=${token}`)).json()) as {
      valid: boolean
      reason: string
    }
    expect(prev2.valid).toBe(false)
    expect(prev2.reason).toBe('already_verified')
  })

  it('allows cancelling a pending request via DELETE /api/me/verify-school', async () => {
    const cookie = await login('sv-cancel@example.test')
    await call(cookie, 'POST', '/api/me/verify-school', {
      email: 's115213544@ncnu.edu.tw',
    })
    const delRes = await call(cookie, 'DELETE', '/api/me/verify-school')
    expect(delRes.status).toBe(200)
    const st = (await (await call(cookie, 'GET', '/api/me/verify-school')).json()) as {
      status: string
    }
    expect(st.status).toBe('none')
  })

  it('migration 0021 follows D1 harness conventions (no semicolons in comments, trailing semicolon)', () => {
    for (const line of sql0021.split('\n')) {
      if (line.trim().startsWith('--')) expect(line.includes(';')).toBe(false)
    }
    expect(sql0021.trimEnd().endsWith(';')).toBe(true)
  })
})
