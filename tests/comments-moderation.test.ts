import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'
import sql0022 from '../migrations/0022_comments_moderation.sql?raw'

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>
const ADMIN_EMAIL = 'mod-admin@example.test'

let aliceCookie = ''
let bobCookie = ''
let adminCookie = ''
let aliceId = ''
let bobId = ''
let postId = ''

async function call(cookie: string, method: string, path: string, body?: unknown) {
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

async function login(email: string): Promise<{ cookie: string; id: string }> {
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
  const cookie = verify.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  const u = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return { cookie, id: u!.id }
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  env.ADMIN_EMAILS = ADMIN_EMAIL

  const a = await login('cm-alice@example.test')
  const b = await login('cm-bob@example.test')
  const adm = await login(ADMIN_EMAIL)
  aliceCookie = a.cookie
  bobCookie = b.cookie
  adminCookie = adm.cookie
  aliceId = a.id
  bobId = b.id

  await call(aliceCookie, 'PATCH', '/api/me', { name: '達克' })
  await call(bobCookie, 'PATCH', '/api/me', { name: '阿明' })
  await call(adminCookie, 'PATCH', '/api/me', { name: '管理員' })

  const create = await call(aliceCookie, 'POST', '/api/posts', {
    kind: 'request',
    body: '有沒有人可以幫我買野狼125化油器？',
    lang: 'zh-TW',
    area: '人文學院',
  })
  expect(create.status).toBe(201)
  postId = ((await create.json()) as { id: string }).id
})

describe('R4 comments & reactions', () => {
  let bobCommentId = ''

  it('creates comments + replies, notifies author, and strips author_id for anonymous reads', async () => {
    const c1 = await call(bobCookie, 'POST', `/api/posts/${postId}/comments`, {
      body: '化油器要去埔里車行買欸笑死',
    })
    expect(c1.status).toBe(201)
    const j1 = (await c1.json()) as {
      comment: { id: string; author_name: string; is_post_author: boolean }
    }
    bobCommentId = j1.comment.id
    expect(j1.comment.author_name).toBe('阿明')
    expect(j1.comment.is_post_author).toBe(false)

    // Alice replies to Bob
    const c2 = await call(aliceCookie, 'POST', `/api/posts/${postId}/comments`, {
      body: '真的嗎幫我問問看！',
      replyToId: bobCommentId,
    })
    expect(c2.status).toBe(201)
    const j2 = (await c2.json()) as {
      comment: { is_post_author: boolean; reply_to_author_name: string }
    }
    expect(j2.comment.is_post_author).toBe(true)
    expect(j2.comment.reply_to_author_name).toBe('阿明')

    // Anonymous read: sees comments, NEVER sees author_id
    const anon = await call('', 'GET', `/api/posts/${postId}/comments`)
    expect(anon.status).toBe(200)
    const anonBody = (await anon.json()) as {
      comments: { author_id: string | null; body: string }[]
    }
    expect(anonBody.comments.length).toBe(2)
    for (const c of anonBody.comments) expect(c.author_id).toBeNull()

    // Feed enriches comment_count + latest_comments
    const feedRes = await call(bobCookie, 'GET', '/api/posts/feed')
    const feed = (await feedRes.json()) as {
      posts: { id: string; comment_count: number; latest_comments: { body: string }[] }[]
    }
    const row = feed.posts.find((p) => p.id === postId)!
    expect(row.comment_count).toBe(2)
    expect(row.latest_comments.length).toBe(2)

    // Alice received post_comment notification; Bob received comment_reply
    const aliceNotifs = (await (await call(aliceCookie, 'GET', '/api/notifications')).json()) as {
      notifications: { kind: string }[]
    }
    expect(aliceNotifs.notifications.some((n) => n.kind === 'post_comment')).toBe(true)
  })

  it('toggles 1-tap reactions cleanly and rejects anonymous reaction', async () => {
    expect(
      (await call('', 'POST', `/api/posts/${postId}/reactions`, { emoji: 'laugh' })).status,
    ).toBe(401)

    const on = await call(bobCookie, 'POST', `/api/posts/${postId}/reactions`, { emoji: 'laugh' })
    expect(on.status).toBe(200)
    const onJson = (await on.json()) as { active: boolean; counts: { laugh: number } }
    expect(onJson.active).toBe(true)
    expect(onJson.counts.laugh).toBe(1)

    const off = await call(bobCookie, 'POST', `/api/posts/${postId}/reactions`, { emoji: 'laugh' })
    const offJson = (await off.json()) as { active: boolean; counts: { laugh: number } }
    expect(offJson.active).toBe(false)
    expect(offJson.counts.laugh).toBe(0)
  })

  it('forbids deleting another user comment unless admin', async () => {
    const forbidden = await call(aliceCookie, 'DELETE', `/api/posts/${postId}/comments/${bobCommentId}`)
    expect(forbidden.status).toBe(403)
  })
})

describe('R4 structured reporting + admin moderation + user suspension', () => {
  it('supports reporting a comment with category, admin resolves + deletes, and logs audit', async () => {
    const c = await call(bobCookie, 'POST', `/api/posts/${postId}/comments`, {
      body: '廣告連結請點這裡 spam',
    })
    const commentId = ((await c.json()) as { comment: { id: string } }).comment.id

    // Non-admin cannot access /api/admin/mod/overview
    expect((await call(bobCookie, 'GET', '/api/admin/mod/overview')).status).toBe(403)

    // Alice reports Bob's comment with category
    const rep = await call(aliceCookie, 'POST', '/api/guardrails/reports', {
      kind: 'comment',
      targetId: commentId,
      category: 'spam',
      reason: '亂發廣告',
    })
    expect(rep.status).toBe(200)

    const listRes = await call(adminCookie, 'GET', '/api/guardrails/reports?status=open')
    expect(listRes.status).toBe(200)
    const list = (await listRes.json()) as {
      reports: { id: string; kind: string; category: string; target_id: string }[]
    }
    const found = list.reports.find((r) => r.target_id === commentId)!
    expect(found.kind).toBe('comment')
    expect(found.category).toBe('spam')

    // Admin resolves report and removes the comment
    const resolve = await call(adminCookie, 'POST', `/api/admin/mod/reports/${found.id}/resolve`, {
      status: 'resolved',
      hideTarget: true,
      note: 'spam_removed',
    })
    expect(resolve.status).toBe(200)

    // Comment is now gone from public list
    const after = (await (await call('', 'GET', `/api/posts/${postId}/comments`)).json()) as {
      comments: { id: string }[]
    }
    expect(after.comments.some((cm) => cm.id === commentId)).toBe(false)

    // Audit log recorded
    const ov = (await (await call(adminCookie, 'GET', '/api/admin/mod/overview')).json()) as {
      audit: { action: string; target_id: string }[]
    }
    expect(ov.audit.some((a) => a.target_id === commentId)).toBe(true)
  })

  it('admin can hide and restore a post; hidden post is absent from feed/detail/share', async () => {
    const hide = await call(adminCookie, 'POST', `/api/admin/mod/posts/${postId}/hide`, {
      reason: 'off_topic_troll',
    })
    expect(hide.status).toBe(200)

    const feed = (await (await call('', 'GET', '/api/posts/feed')).json()) as {
      posts: { id: string }[]
    }
    expect(feed.posts.some((p) => p.id === postId)).toBe(false)
    expect((await call('', 'GET', `/api/posts/${postId}`)).status).toBe(404)
    expect((await call('', 'GET', `/api/og/post/${postId}.png`)).status).toBe(404)
    // Admin can still view hidden post detail
    expect((await call(adminCookie, 'GET', `/api/posts/${postId}`)).status).toBe(200)

    // Restore makes it public again
    const restore = await call(adminCookie, 'POST', `/api/admin/mod/posts/${postId}/restore`)
    expect(restore.status).toBe(200)
    expect((await call('', 'GET', `/api/posts/${postId}`)).status).toBe(200)
  })

  it('admin can suspend and unsuspend a user, blocking new posts/comments/requests while suspended', async () => {
    const susp = await call(adminCookie, 'POST', `/api/admin/mod/users/${bobId}/moderate`, {
      action: 'suspend_24h',
      reason: '重複洗版',
    })
    expect(susp.status).toBe(200)

    const blockedPost = await call(bobCookie, 'POST', '/api/posts', {
      kind: 'request',
      body: '被禁言期間試著發文應該被擋掉',
      lang: 'zh-TW',
    })
    expect(blockedPost.status).toBe(403)
    expect(((await blockedPost.json()) as { error: string }).error).toBe('user_suspended')

    const blockedComment = await call(bobCookie, 'POST', `/api/posts/${postId}/comments`, {
      body: '被禁言留言',
    })
    expect(blockedComment.status).toBe(403)

    const blockedPr = await call(bobCookie, 'POST', '/api/private-requests', {
      toUserId: aliceId,
      kind: 'ask_buy',
      body: '被禁言傳私人請求測試',
    })
    expect(blockedPr.status).toBe(403)

    // Unsuspend restores commenting
    const unsusp = await call(adminCookie, 'POST', `/api/admin/mod/users/${bobId}/moderate`, {
      action: 'unsuspend',
    })
    expect(unsusp.status).toBe(200)
    const okComment = await call(bobCookie, 'POST', `/api/posts/${postId}/comments`, {
      body: '已解除限制，正常留言！',
    })
    expect(okComment.status).toBe(201)
  })

  it('migration 0022 follows D1 harness conventions', () => {
    for (const line of sql0022.split('\n')) {
      if (line.trim().startsWith('--')) expect(line.includes(';')).toBe(false)
    }
    expect(sql0022.trimEnd().endsWith(';')).toBe(true)
  })
})
