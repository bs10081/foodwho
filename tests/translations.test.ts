import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'

import worker from '../worker/index.ts'
import {
  cleanModelTranslation,
  detectTextLang,
  isSuspiciouslyTruncated,
} from '../worker/ai/translate.ts'
import { sha256Hex } from '../worker/auth/magic-rate-limit.ts'
import { applyAppSchema } from './helpers/schema.ts'
import { seedSmtpTestConfig } from './helpers/auth.ts'

const BASE = 'http://foodwho.test'
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>

let aliceCookie = ''
let bobCookie = ''
let strangerCookie = ''
let aliceId = ''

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

async function login(email: string, name: string): Promise<{ cookie: string; id: string }> {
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
  const cookie = verify.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const user = await env.DB.prepare('SELECT id FROM user WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  await env.DB.prepare('UPDATE user SET name = ? WHERE id = ?').bind(name, user!.id).run()
  return { cookie, id: user!.id }
}

async function seedTextTranslation(
  sourceText: string,
  targetLang: 'zh-TW' | 'en',
  translated: string,
) {
  const hash = await sha256Hex(sourceText.trim())
  await env.DB.prepare(
    `INSERT INTO text_translations (content_hash, target_lang, source_lang, translated, model, created_at)
     VALUES (?, ?, 'zh-TW', ?, 'local-test-model', ?)
     ON CONFLICT (content_hash, target_lang) DO UPDATE SET translated = excluded.translated`,
  )
    .bind(hash, targetLang, translated, Date.now())
    .run()
}

beforeAll(async () => {
  await applyAppSchema()
  await seedSmtpTestConfig(env)
  const a = await login('tr-alice@example.com', 'Alice')
  const b = await login('tr-bob@example.com', 'Bob')
  const s = await login('tr-stranger@example.com', 'Stranger')
  aliceCookie = a.cookie
  aliceId = a.id
  bobCookie = b.cookie
  strangerCookie = s.cookie
})

describe('Language detection & LLM translation cleanup', () => {
  it('detects zh-TW, English, other scripts, and neutral text accurately', () => {
    expect(detectTextLang('我 11 點要去訂清真，有人要嗎？')).toBe('zh-TW')
    expect(detectTextLang('Anyone heading to Puli town for 50Lan?')).toBe('en')
    expect(detectTextLang('こんにちは、お弁当をお願いできますか？')).toBe('other')
    expect(detectTextLang('👍👍 12345')).toBe('neutral')
    expect(detectTextLang('https://foodwho.shareby.cc/p/123')).toBe('neutral')
  })

  it('strips <think> reasoning tags, code fences, prefixes, and wrapper quotes', () => {
    expect(
      cleanModelTranslation('<think>let me translate carefully</think>\nTranslation: "Heading to 50Lan at 11am!"'),
    ).toBe('Heading to 50Lan at 11am!')
    expect(cleanModelTranslation('```\n我 11 點要去 50嵐買飲料\n```')).toBe('我 11 點要去 50嵐買飲料')
  })

  it('catches thinking-model truncation like single-word "Heading" while allowing short dish translations', () => {
    const napoliPost =
      '晚上六點去拿坡里，五點結單，在MOLi（管理學院237）面交，不需要跑腿費，大概18:30會回來吧'
    expect(isSuspiciouslyTruncated(napoliPost, 'Heading', 'en')).toBe(true)
    expect(isSuspiciouslyTruncated(napoliPost, '<think>working out...', 'en')).toBe(true)
    expect(
      isSuspiciouslyTruncated(
        napoliPost,
        'Heading to Napoli Pizza at 6pm, cutoff at 5pm, pickup at MOLi (Management Bldg 237), no errand fee, back around 18:30.',
        'en',
      ),
    ).toBe(false)
    // Short dish names and store names must NEVER false-positive
    expect(isSuspiciouslyTruncated('拿坡里', 'Napoli', 'en')).toBe(false)
    expect(isSuspiciouslyTruncated('清真', 'Halal', 'en')).toBe(false)
    expect(isSuspiciouslyTruncated('羊肉面加面', 'Lamb Noodles (Extra Noodles)', 'en')).toBe(false)
    expect(isSuspiciouslyTruncated('夏威夷，能不能幫我加飲料可樂', 'Hawaiian, could you add a Coke for me?', 'en')).toBe(false)
  })
})

describe('User autoTranslate preference in user_prefs (0023)', () => {
  it('defaults to false and persists toggle via PATCH /api/me -> GET /api/me', async () => {
    const before = await (await call(aliceCookie, 'GET', '/api/me')).json<{
      prefs: { autoTranslate: boolean }
    }>()
    expect(before.prefs.autoTranslate).toBe(false)

    const patchOn = await call(aliceCookie, 'PATCH', '/api/me', { autoTranslate: true })
    expect(patchOn.status).toBe(200)
    const afterOn = await (await call(aliceCookie, 'GET', '/api/me')).json<{
      prefs: { autoTranslate: boolean }
    }>()
    expect(afterOn.prefs.autoTranslate).toBe(true)

    const patchOff = await call(aliceCookie, 'PATCH', '/api/me', { autoTranslate: false })
    expect(patchOff.status).toBe(200)
    const afterOff = await (await call(aliceCookie, 'GET', '/api/me')).json<{
      prefs: { autoTranslate: boolean }
    }>()
    expect(afterOff.prefs.autoTranslate).toBe(false)
  })
})

describe('In-app translation endpoints across posts, comments, chats, requests, reviews & notes', () => {
  it('translates posts & comments (public, cached) and respects hidden/deleted guards', async () => {
    const pid = 'tr-post-1'
    const postBody = '我 12 點要去買雞腿便當，有人要嗎？'
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES (?, 'offer', NULL, ?, ?, 'zh-TW', ?, 'open', ?)`,
    )
      .bind(pid, aliceId, postBody, Date.now() + 3_600_000, Date.now() - 60_000)
      .run()

    // Same-language noop returns original text without calling AI
    const sameLang = await call('', 'POST', `/api/posts/${pid}/translate`, { lang: 'zh-TW' })
    expect(sameLang.status).toBe(200)
    expect(await sameLang.json<{ translated: string; model: string }>()).toMatchObject({
      translated: postBody,
      model: 'noop',
    })

    // Seed cache for en translation & verify anonymous read works + mirrors into post_translations
    await seedTextTranslation(postBody, 'en', 'Heading out for chicken leg bento at 12:00, anyone want one?')
    const postTr = await call('', 'POST', `/api/posts/${pid}/translate`, { lang: 'en' })
    expect(postTr.status).toBe(200)
    const postTrData = await postTr.json<{ translated: string; cached: boolean; sourceLang: string }>()
    expect(postTrData.translated).toBe('Heading out for chicken leg bento at 12:00, anyone want one?')
    expect(postTrData.cached).toBe(true)
    expect(postTrData.sourceLang).toBe('zh-TW')

    // Comment translation (public) + deleted comment returns 404
    const commentBody = 'Can you grab me an iced green tea?'
    const cmRes = await call(bobCookie, 'POST', `/api/posts/${pid}/comments`, { body: commentBody })
    expect(cmRes.status).toBe(201)
    const commentId = (await cmRes.json<{ comment: { id: string } }>()).comment.id

    await seedTextTranslation(commentBody, 'zh-TW', '可以順便幫我買一杯冰綠茶嗎？')
    const cmTr = await call('', 'POST', `/api/posts/${pid}/comments/${commentId}/translate`, {
      lang: 'zh-TW',
    })
    expect(cmTr.status).toBe(200)
    expect((await cmTr.json<{ translated: string }>()).translated).toBe('可以順便幫我買一杯冰綠茶嗎？')

    // Soft-deleted comment cannot be translated
    await call(bobCookie, 'DELETE', `/api/posts/${pid}/comments/${commentId}`)
    const deletedTr = await call('', 'POST', `/api/posts/${pid}/comments/${commentId}/translate`, {
      lang: 'zh-TW',
    })
    expect(deletedTr.status).toBe(404)
  })

  it('translates order chat messages (single + batch) for participants only and blocks outsiders', async () => {
    const pid = 'tr-chat-offer'
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES (?, 'offer', NULL, ?, '清真揪團', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(pid, aliceId, Date.now() + 3_600_000, Date.now() - 60_000)
      .run()

    const join = await call(bobCookie, 'POST', `/api/posts/${pid}/join`, { itemText: '羊肉麵', qty: 1 })
    const orderId = (await join.json<{ order_id: string }>()).order_id

    const msg1Text = '我在管院一樓門口等你喔！'
    const msg2Text = 'On my way down from 3F, thanks!'
    const m1 = await (
      await call(aliceCookie, 'POST', `/api/chat/orders/${orderId}/messages`, { body: msg1Text })
    ).json<{ id: string }>()
    const m2 = await (
      await call(bobCookie, 'POST', `/api/chat/orders/${orderId}/messages`, { body: msg2Text })
    ).json<{ id: string }>()

    await seedTextTranslation(msg1Text, 'en', 'Waiting for you at Management bldg 1F entrance!')
    await seedTextTranslation(msg2Text, 'zh-TW', '我正從三樓下來，謝謝！')

    // Outsider gets 404 on both single & batch endpoints
    const outSingle = await call(
      strangerCookie,
      'POST',
      `/api/chat/orders/${orderId}/messages/${m1.id}/translate`,
      { lang: 'en' },
    )
    expect(outSingle.status).toBe(404)
    const outBatch = await call(strangerCookie, 'POST', `/api/chat/orders/${orderId}/translate`, {
      lang: 'en',
      messageIds: [m1.id],
    })
    expect(outBatch.status).toBe(404)

    // Buyer translates runner's Chinese message into English (single)
    const singleOk = await call(
      bobCookie,
      'POST',
      `/api/chat/orders/${orderId}/messages/${m1.id}/translate`,
      { lang: 'en' },
    )
    expect(singleOk.status).toBe(200)
    expect((await singleOk.json<{ translated: string }>()).translated).toBe(
      'Waiting for you at Management bldg 1F entrance!',
    )

    // Runner batch-translates conversation into zh-TW (m1 is already zh-TW noop -> skipped; m2 translates!)
    const batchOk = await call(aliceCookie, 'POST', `/api/chat/orders/${orderId}/translate`, {
      lang: 'zh-TW',
      messageIds: [m1.id, m2.id],
    })
    expect(batchOk.status).toBe(200)
    const batchData = await batchOk.json<{
      translations: Record<string, { translated: string }>
    }>()
    expect(batchData.translations[m1.id]).toBeUndefined()
    expect(batchData.translations[m2.id]?.translated).toBe('我正從三樓下來，謝謝！')
  })

  it('translates private requests (parties only), public reviews, and authenticated /api/ai/translate notes', async () => {
    const reqText = 'Could you help grab a chicken bento from Puli town?'
    const prRes = await call(bobCookie, 'POST', '/api/private-requests', {
      toUserId: aliceId,
      kind: 'ask_buy',
      body: reqText,
      feeOffered: 30,
    })
    expect(prRes.status).toBe(201)
    const reqId = (await prRes.json<{ id: string }>()).id

    await seedTextTranslation(reqText, 'zh-TW', '可以幫我從埔里市區帶一份雞腿便當嗎？')

    // Stranger gets 404
    const strangerReqTr = await call(strangerCookie, 'POST', `/api/private-requests/${reqId}/translate`, {
      lang: 'zh-TW',
    })
    expect(strangerReqTr.status).toBe(404)

    // Recipient translates cleanly
    const aliceReqTr = await call(aliceCookie, 'POST', `/api/private-requests/${reqId}/translate`, {
      lang: 'zh-TW',
    })
    expect(aliceReqTr.status).toBe(200)
    expect((await aliceReqTr.json<{ translated: string }>()).translated).toBe(
      '可以幫我從埔里市區帶一份雞腿便當嗎？',
    )

    // Accept request -> settle -> submit review -> anonymous review translation works!
    const acc = await (
      await call(aliceCookie, 'POST', `/api/private-requests/${reqId}/accept`)
    ).json<{ orderId: string }>()
    await call(aliceCookie, 'POST', `/api/orders/${acc.orderId}/transitions`, { action: 'start_buying' })
    await call(bobCookie, 'POST', `/api/orders/${acc.orderId}/transitions`, { action: 'settle' })
    const revComment = '超準時又熱騰騰，感謝！'
    const revRes = await call(bobCookie, 'POST', `/api/reviews/orders/${acc.orderId}`, {
      score: 5,
      tags: ['punctual'],
      comment: revComment,
    })
    const revId = (await revRes.json<{ id: string }>()).id
    await seedTextTranslation(revComment, 'en', 'Super punctual and still hot, thanks!')

    const revTr = await call('', 'POST', `/api/reviews/${revId}/translate`, { lang: 'en' })
    expect(revTr.status).toBe(200)
    expect((await revTr.json<{ translated: string }>()).translated).toBe(
      'Super punctual and still hot, thanks!',
    )

    // Authenticated /api/ai/translate requires login, translates order notes via cache
    const anonAi = await call('', 'POST', '/api/ai/translate', {
      text: '已到圖書館門口',
      lang: 'en',
    })
    expect(anonAi.status).toBe(401)

    await seedTextTranslation('已到圖書館門口', 'en', 'Arrived at the library entrance')
    const authedAi = await call(bobCookie, 'POST', '/api/ai/translate', {
      text: '已到圖書館門口',
      lang: 'en',
      context: 'note',
    })
    expect(authedAi.status).toBe(200)
    expect((await authedAi.json<{ translated: string }>()).translated).toBe(
      'Arrived at the library entrance',
    )
  })

  it('filters poisoned truncated body_translated on read, batch-translates post fields with strict privacy, and supports /api/ai/translate-batch', async () => {
    const pid = 'tr-fields-post-1'
    const longBody =
      '晚上六點去拿坡里，五點結單，在MOLi（管理學院237）面交，不需要跑腿費，大概18:30會回來吧'
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, area, cutoff_at, status, created_at)
       VALUES (?, 'offer', NULL, ?, ?, 'zh-TW', '暨大管理學院', ?, 'open', ?)`,
    )
      .bind(pid, aliceId, longBody, Date.now() + 3_600_000, Date.now() - 60_000)
      .run()

    // Inject poisoned truncated "Heading" into post_translations -> GET /api/posts/:id & feed must strip it to null!
    await env.DB.prepare(
      `INSERT INTO post_translations (post_id, lang, body_translated, model, created_at)
       VALUES (?, 'en', 'Heading', 'qwen4-35b-a3b', ?)`,
    )
      .bind(pid, Date.now())
      .run()

    const detailPoisoned = await (await call('', 'GET', `/api/posts/${pid}?lang=en`)).json<{
      post: { body_translated: string | null }
    }>()
    expect(detailPoisoned.post.body_translated).toBeNull()

    // Add reference menu + Bob joins with a private custom dish & note
    await env.DB.prepare('INSERT INTO post_menu (post_id, items, updated_at) VALUES (?, ?, ?)')
      .bind(pid, JSON.stringify([{ name: '小披薩+4隻炸雞翅', price: 199 }]), Date.now())
      .run()
    await call(bobCookie, 'POST', `/api/posts/${pid}/join`, {
      itemText: '羊肉面加面',
      qty: 1,
      note: '夏威夷，能不能幫我加飲料可樂',
      priceEst: 160,
    })

    // Seed D1 text_translations cache for all strings so test runs deterministically offline
    await seedTextTranslation('暨大管理學院', 'en', 'NCNU Management Building')
    await seedTextTranslation('小披薩+4隻炸雞翅', 'en', 'Small Pizza + 4 Fried Chicken Wings')
    await seedTextTranslation('羊肉面加面', 'en', 'Lamb Noodles (Extra Noodles)')
    await seedTextTranslation(
      '夏威夷，能不能幫我加飲料可樂',
      'en',
      'Hawaiian, could you add a Coke for me?',
    )

    // Stranger gets ONLY public menu & area — NEVER Bob's private ordered dish or note!
    const strangerFields = await (
      await call(strangerCookie, 'POST', `/api/posts/${pid}/translate-fields`, { lang: 'en' })
    ).json<{ translations: Record<string, string> }>()
    expect(strangerFields.translations['小披薩+4隻炸雞翅']).toBe('Small Pizza + 4 Fried Chicken Wings')
    expect(strangerFields.translations['暨大管理學院']).toBe('NCNU Management Building')
    expect(strangerFields.translations['羊肉面加面']).toBeUndefined()
    expect(strangerFields.translations['夏威夷，能不能幫我加飲料可樂']).toBeUndefined()

    // Host (Alice) and Buyer (Bob) BOTH receive the ordered dish + note translations!
    const hostFields = await (
      await call(aliceCookie, 'POST', `/api/posts/${pid}/translate-fields`, { lang: 'en' })
    ).json<{ translations: Record<string, string> }>()
    expect(hostFields.translations['羊肉面加面']).toBe('Lamb Noodles (Extra Noodles)')
    expect(hostFields.translations['夏威夷，能不能幫我加飲料可樂']).toBe(
      'Hawaiian, could you add a Coke for me?',
    )

    // /api/ai/translate-batch requires auth (401 anon) and returns cached items in one call
    const anonBatch = await call('', 'POST', '/api/ai/translate-batch', {
      lang: 'en',
      items: [{ text: '羊肉面加面', context: 'item' }],
    })
    expect(anonBatch.status).toBe(401)

    const authedBatch = await (
      await call(bobCookie, 'POST', '/api/ai/translate-batch', {
        lang: 'en',
        items: [
          { text: '羊肉面加面', context: 'item' },
          { text: '小披薩+4隻炸雞翅', context: 'item' },
        ],
      })
    ).json<{ translations: Record<string, string> }>()
    expect(authedBatch.translations['羊肉面加面']).toBe('Lamb Noodles (Extra Noodles)')
    expect(authedBatch.translations['小披薩+4隻炸雞翅']).toBe('Small Pizza + 4 Fried Chicken Wings')
  })

  it('translates large 65-item beverage menus without cutting off at 35 items', async () => {
    const pid = 'tr-big-menu-post'
    await env.DB.prepare(
      `INSERT INTO posts (id, kind, lab_id, author_id, body, lang, cutoff_at, status, created_at)
       VALUES (?, 'offer', NULL, ?, '50嵐順路團', 'zh-TW', ?, 'open', ?)`,
    )
      .bind(pid, aliceId, Date.now() + 3_600_000, Date.now() - 60_000)
      .run()

    const bigMenu = Array.from({ length: 65 }, (_, i) => ({
      name: `五十嵐特調飲品編號${i + 1}`,
      price: 50,
    }))
    await env.DB.prepare('INSERT INTO post_menu (post_id, items, updated_at) VALUES (?, ?, ?)')
      .bind(pid, JSON.stringify(bigMenu), Date.now())
      .run()

    // Seed all 65 translations in D1 cache so we verify chunked IN-clause lookup + >35 item support
    for (let i = 0; i < bigMenu.length; i++) {
      await seedTextTranslation(bigMenu[i].name, 'en', `50Lan Special Drink #${i + 1}`)
    }

    const res = await call('', 'POST', `/api/posts/${pid}/translate-fields`, { lang: 'en' })
    expect(res.status).toBe(200)
    const data = await res.json<{ translations: Record<string, string> }>()
    expect(data.translations[bigMenu[0].name]).toBe('50Lan Special Drink #1')
    expect(data.translations[bigMenu[35].name]).toBe('50Lan Special Drink #36')
    expect(data.translations[bigMenu[64].name]).toBe('50Lan Special Drink #65')
  })
})
