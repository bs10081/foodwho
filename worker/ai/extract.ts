import { z } from 'zod'
import { complete, aiModelName } from './complete.ts'
import { sanitizeArea } from './areas.ts'

/**
 * Store-name extraction + post structuring.
 * Always validated with zod; merges deterministic heuristics (alias matching,
 * Taiwan time/location/fee/capacity parsing) so pasting a natural paragraph
 * reliably populates store, times, area, items, fee and seat cap even when
 * the LLM omits a field or is unavailable.
 */

const draftSchema = z.object({
  storeName: z.string().nullable().default(null),
  items: z
    .array(
      z.object({
        name: z.string(),
        qty: z.number().int().min(1).max(20).default(1),
        note: z.string().nullable().default(null),
      }),
    )
    .default([]),
  // R3+v0.7 AI enhancement: advisory time extraction (epoch ms, Asia/Taipei).
  // cutoffAt = order deadline; runAt = planned buy/departure time; pickupAt = estimated pickup/handover time.
  cutoffAt: z.number().int().positive().nullable().default(null),
  runAt: z.number().int().positive().nullable().default(null),
  pickupAt: z.number().int().positive().nullable().default(null),
  // Advisory coarse area / pickup location (e.g. 暨大管院, 埔里市區, 圖書館).
  area: z.string().trim().max(40).nullable().default(null),
  // Advisory errand fee (NTD, 0..500) if mentioned in the text.
  feeOffered: z.number().int().min(0).max(500).nullable().default(null),
  // Advisory seat / cup cap (1..50) for offer runs if mentioned.
  capacity: z.number().int().min(1).max(50).nullable().default(null),
  // Advisory kind hint ('offer' vs 'request') inferred from phrasing.
  suggestedKind: z.enum(['offer', 'request']).nullable().default(null),
})

export type PostDraft = z.infer<typeof draftSchema>

const SYSTEM_PROMPT = `You extract structured data from a Traditional Chinese or English campus meal-run post (often pasted as a long free-form paragraph).
Return JSON exactly:
{"storeName": string|null, "items":[{"name": string, "qty": int, "note": string|null}], "cutoffAt": int|null, "runAt": int|null, "pickupAt": int|null, "area": string|null, "feeOffered": int|null, "capacity": int|null, "suggestedKind": "offer"|"request"|null}
- storeName: the shop/restaurant/drink stall the person plans to visit or wants food from; null if none.
- items: food/drink items mentioned (including menu options or personal items), with qty (int >= 1) and short note (e.g. 微糖去冰, 加蛋, NT$60) if stated; empty array if none.
- cutoffAt: epoch milliseconds of the ORDER DEADLINE if stated (e.g. 11:50截止, 12點前+1, 收單12:00); null if none.
- runAt: epoch milliseconds of the planned BUY/DEPARTURE time if stated (e.g. 12:15要去買, 中午12點出發); null if none.
- pickupAt: epoch milliseconds of the estimated PICKUP/HANDOVER/ARRIVAL time if stated (e.g. 16:30到學校面交, 12:45取餐, 4點半回來拿); null if none.
- area: concise coarse pickup/delivery area or campus building name (2–6 chars, e.g. 管理學院, 科技學院, 圖書館, 學生宿舍, 埔里市區, 桃米, 公館); NEVER put a restaurant/shop/drink-stall name here (put that in storeName only), NEVER put a bare school name (暨大, 國立暨南國際大學), and NEVER include room/floor numbers (104, 237, 一樓) or redundant prefixes (南投埔里暨大); null if none.
- feeOffered: errand fee in NTD (0-500 integer) if stated (e.g. 跑腿費30 -> 30); null if none.
- capacity: max number of orders/people/cups (1-50 integer) if stated (e.g. 最多帶5杯 -> 5, 限3份 -> 3); null if none.
- suggestedKind: "offer" if the author is going to buy and inviting others to join; "request" if asking someone else to buy for them; null if unclear.
- Resolve relative time expressions (中午, 今天下午, 30分鐘後, 明天中午) against the current time given in the user message (Asia/Taipei, UTC+8); round to the nearest minute.
Output ONLY the JSON object.`

const TAIPEI_OFFSET_MS = 8 * 3600_000

/** Convert a Taiwan local wall-clock (hour, minute, dayOffset) to UTC epoch ms. */
function taipeiWallToEpoch(nowMs: number, hour: number, minute: number, dayOffset = 0): number | null {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  const taipeiNow = new Date(nowMs + TAIPEI_OFFSET_MS)
  const y = taipeiNow.getUTCFullYear()
  const m = taipeiNow.getUTCMonth()
  const d = taipeiNow.getUTCDate() + dayOffset
  return Date.UTC(y, m, d, hour, minute, 0, 0) - TAIPEI_OFFSET_MS
}

const KNOWN_AREAS: [RegExp, string][] = [
  [/暨大(?:管院|管理學院)/, '暨大管院'],
  [/管院(?:一樓|二樓|三樓|大廳)?/, '管院'],
  [/管理學院/, '管理學院'],
  [/科[一二三四1234]館?/, '科技學院'],
  [/科技學院/, '科技學院'],
  [/人院|人文學院/, '人文學院'],
  [/教院|教育學院/, '教育學院'],
  [/圖書館/, '暨大圖書館'],
  [/學餐|學生餐廳/, '暨大學餐'],
  [/女宿|女生宿舍/, '暨大女宿'],
  [/男宿|男生宿舍/, '暨大男宿'],
  [/研宿|研究生宿舍/, '暨大研宿'],
  [/學活|學生活動中心/, '學生活動中心'],
  [/暨大校園|校內|校園/, '暨大校園'],
  [/埔里(?:市區|鎮上|鎮內)/, '埔里市區'],
  [/桃米(?:里|社區)?/, '桃米'],
]

/**
 * Deterministic fallback extractor for Taiwan Chinese lunch-run phrasing.
 * Only fills fields that the LLM missed or when the LLM was unreachable.
 */
export function extractHeuristics(text: string, nowMs = Date.now()): Partial<PostDraft> {
  const out: Partial<PostDraft> = {}
  const dayOffset = /明天|明日/.test(text) ? 1 : 0

  // 1. Time extraction (HH:MM, HH：MM, HH點MM分, HH點半, HH點)
  const timeRe = /(早上|上午|中午|下午|晚上|傍晚)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{2})|點(?:半|(\d{1,2})分?)?)/g
  let cutoffAt: number | null = null
  let runAt: number | null = null
  let pickupAt: number | null = null
  let lastPeriod = ''
  const allTimes: { epoch: number; ctx: string }[] = []

  for (const m of text.matchAll(timeRe)) {
    const rawPeriod = m[1] ?? ''
    if (rawPeriod) lastPeriod = rawPeriod
    const period = rawPeriod || lastPeriod
    let hour = Number(m[2])
    const rawMin = m[3] ?? m[4]
    const minute = m[0].includes('點半') ? 30 : rawMin ? Number(rawMin) : 0
    if (hour > 23 || minute > 59) continue
    if (hour >= 13) {
      lastPeriod = hour >= 18 ? '晚上' : '下午'
    } else if ((period === '下午' || period === '晚上' || period === '傍晚') && hour >= 1 && hour <= 11) {
      hour += 12
    } else if (period === '中午' && hour >= 1 && hour <= 3) {
      hour += 12
    }
    const epoch = taipeiWallToEpoch(nowMs, hour, minute, dayOffset)
    if (!epoch) continue
    const idx = m.index ?? 0
    // Bound before/after context to the current clause (stop at punctuation) so
    // "15:45截止，大概4點半會到學校面交" doesn't leak "截止" across the comma.
    const rawBefore = text.slice(Math.max(0, idx - 12), idx)
    const rawAfter = text.slice(idx + m[0].length, idx + m[0].length + 18)
    const before = rawBefore.split(/[，,。！？!\n；;]/).pop() ?? rawBefore
    const after = rawAfter.split(/[，,。！？!\n；;]/)[0] ?? rawAfter
    const ctx = `${before}|${after}`
    allTimes.push({ epoch, ctx })

    if (/截止|收單|結單|前點|前喊|以前|前\s*[+＋]1|前告知/.test(after) || /截止|收單|結單/.test(before)) {
      cutoffAt ??= epoch
    } else if (
      /取餐|取單|取貨|拿餐|面交|回到|回來|到校|到學校|送達|抵達/.test(after) ||
      /取餐|取單|取貨|面交|回來|到校|送達/.test(before)
    ) {
      pickupAt ??= epoch
    } else if (/要去|會去|去買|出發|過去|下山|買/.test(after) || /預計|大概|約/.test(before)) {
      runAt ??= epoch
    }
  }

  // Relative duration fallback (e.g. "30分鐘後截止", "半小時後出發")
  const relMin = text.match(/(\d{1,3})\s*分鐘(?:後|內)\s*(截止|收單|出發|去買)?/)
  if (relMin) {
    const mins = Number(relMin[1])
    if (mins >= 5 && mins <= 360) {
      const target = Math.round((nowMs + mins * 60_000) / 60_000) * 60_000
      if (relMin[2] && /出發|去買/.test(relMin[2])) runAt ??= target
      else cutoffAt ??= target
    }
  }

  // If cutoffAt was matched and another unmatched time exists, treat it as runAt
  if (cutoffAt && !runAt && allTimes.length > 1) {
    const other = allTimes.find((t) => t.epoch !== cutoffAt)
    if (other) runAt = other.epoch
  }
  // If one unmatched time exists, treat it as runAt (or cutoffAt if no other hint)
  if (!runAt && !cutoffAt && allTimes.length > 0) {
    runAt = allTimes[0].epoch
  }
  // If we have a future runAt (> 20m away) and no explicit cutoffAt, suggest cutoff 15m before runAt
  if (!cutoffAt && runAt && runAt - nowMs > 20 * 60_000) {
    cutoffAt = runAt - 15 * 60_000
  }
  if (cutoffAt && cutoffAt > nowMs - 5 * 60_000) out.cutoffAt = cutoffAt
  if (runAt && runAt > nowMs - 5 * 60_000) out.runAt = runAt
  if (pickupAt && pickupAt > nowMs - 5 * 60_000) out.pickupAt = pickupAt

  // 2. Area / pickup location
  for (const [re, label] of KNOWN_AREAS) {
    const match = text.match(re)
    if (match) {
      // Preserve specific building detail if matched (e.g. 管院一樓)
      out.area = match[0].length >= label.length ? match[0].slice(0, 40) : label
      break
    }
  }
  if (!out.area) {
    const explicitLoc = text.match(/(?:取貨點?|地點|送到|拿到|回)\s*[：:在]?\s*([\u4e00-\u9fffA-Za-z0-9]{2,14})(?:發|拿|取|面交|集合|樓)?/)
    if (explicitLoc && explicitLoc[1]) {
      out.area = explicitLoc[1].trim().slice(0, 40)
    }
  }

  // 3. Errand fee (NTD 0..500)
  const feeMatch = text.match(/(?:跑腿費|代買費|運費|補貼|小費)\s*[：:給]?\s*(?:NT\$|\$|新台幣)?\s*(\d{1,3})\s*元?/)
  if (feeMatch) {
    const val = Number(feeMatch[1])
    if (Number.isFinite(val) && val >= 0 && val <= 500) out.feeOffered = val
  }

  // 4. Seat / cup capacity (1..50)
  const capMatch = text.match(/(?:最多|上限|限收?|只帶|順便帶|最多帶|最多收)\s*(\d{1,2})\s*(?:人|份|杯|碗|個|單|位)/)
  if (capMatch) {
    const val = Number(capMatch[1])
    if (Number.isFinite(val) && val >= 1 && val <= 50) out.capacity = val
  }

  // 5. Suggested kind
  if (/求代買|有沒有人(?:可以|能)?幫我|誰(?:可以|能)幫我|拜託幫我|想委託/.test(text)) {
    out.suggestedKind = 'request'
  } else if (/我要去|準備去|等一下去|順路|開團|揪團|有人要一起|一起點|幫大家帶|收單/.test(text)) {
    out.suggestedKind = 'offer'
  }

  return out
}

export async function extractDraft(env: Env, text: string): Promise<PostDraft> {
  const now = new Date()
  const nowMs = now.getTime()
  const taipeiLocal = new Date(nowMs + TAIPEI_OFFSET_MS).toISOString().replace('Z', '+08:00')
  const prompt =
    `Now: ${nowMs} epoch ms (Asia/Taipei, UTC+8; local time ${taipeiLocal}).\n` +
    `Post:\n"""\n${text}\n"""`
  let draft: PostDraft | null = null

  try {
    const raw = await complete(env, [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ], { jsonMode: true, maxTokens: 2048 })
    const parsed = draftSchema.safeParse(JSON.parse(raw))
    if (parsed.success) draft = parsed.data
  } catch (err) {
    console.warn('[ai] extract failed, using fallback', String(err))
  }

  const h = extractHeuristics(text, nowMs)

  // deterministic fallback: known-store alias matching
  let storeName = draft?.storeName ?? null
  if (!storeName) {
    const known = await findKnownStoreByAlias(env, text)
    if (known) storeName = known.canonical_name
  }

  const rawArea = draft?.area ?? h.area ?? null
  const normalizedArea = sanitizeArea(rawArea, {
    storeNames: storeName ? [storeName] : undefined,
  })

  return {
    storeName,
    items: draft?.items ?? [],
    cutoffAt: draft?.cutoffAt ?? h.cutoffAt ?? null,
    runAt: draft?.runAt ?? h.runAt ?? null,
    pickupAt: draft?.pickupAt ?? h.pickupAt ?? null,
    area: normalizedArea,
    feeOffered: draft?.feeOffered ?? h.feeOffered ?? null,
    capacity: draft?.capacity ?? h.capacity ?? null,
    suggestedKind: draft?.suggestedKind ?? h.suggestedKind ?? null,
  }
}

// ---------- store resolution ----------

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s#()（）]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim()
}

export async function findKnownStoreByAlias(
  env: Env,
  text: string,
): Promise<{ id: string; canonical_name: string; place_id: string | null; enriched_at: number | null } | null> {
  const stores = await env.DB.prepare(
    'SELECT id, canonical_name, aliases, place_id, enriched_at FROM stores LIMIT 500',
  ).all<{
    id: string
    canonical_name: string
    aliases: string | null
    place_id: string | null
    enriched_at: number | null
  }>()
  const haystack = normalize(text)
  for (const s of stores.results ?? []) {
    const names = [s.canonical_name, ...safeAliases(s.aliases)]
    for (const n of names) {
      if (n && haystack.includes(normalize(n))) return s
    }
  }
  return null
}

function safeAliases(json: string | null): string[] {
  try {
    const v = JSON.parse(json ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Resolve a draft storeName to a stores row (find-or-create). */
export async function resolveStore(
  env: Env,
  storeName: string,
): Promise<{
  id: string
  canonical_name: string
  created: boolean
  place_id: string | null
  enriched_at: number | null
}> {
  const known = await findKnownStoreByAlias(env, storeName)
  if (known) return { ...known, created: false }

  const id = `store-${crypto.randomUUID()}`
  await env.DB.prepare(
    'INSERT INTO stores (id, canonical_name, aliases, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id, storeName.trim(), '[]', Date.now())
    .run()
  return { id, canonical_name: storeName.trim(), created: true, place_id: null, enriched_at: null }
}

export { aiModelName }
