import { z } from 'zod'
import { complete } from './complete.ts'

/**
 * Coarse area normalization & AI semantic clustering:
 * - Prevents messy duplicates like "南投埔里暨大管理學院 MOLi（237）",
 *   "埔里暨大管理學院", and "管理學院104" from fragmenting the area filter rail.
 * - Deterministic fast rules run synchronously (<1ms) for instant write/extract cleanup.
 * - Optional AI semantic clustering merges remaining synonymous/overlapping areas,
 *   cached in KV for 10 minutes (zero D1 writes).
 */

const AREA_CLUSTER_CACHE_PREFIX = 'areas:cluster:v1:'
const AREA_CLUSTER_TTL_SEC = 600

const CAMPUS_CANONICAL_PATTERNS: [RegExp, string][] = [
  [/管理學院|管院|moli/i, '管理學院'],
  [/科技學院|科一|科二|科三|科四|科院/i, '科技學院'],
  [/人文學院|人院/i, '人文學院'],
  [/教育學院|教院/i, '教育學院'],
  [/護理.*學院|健康福祉學院/i, '護理暨健康福祉學院'],
  [/水沙連學院/i, '水沙連學院'],
  [/圖書館|圖資/i, '圖書館'],
  [/學生餐廳|學餐|餐廳/i, '學餐'],
  [/男宿|女宿|研究生宿舍|學生宿舍|宿舍區|宿舍/i, '學生宿舍'],
  [/學生活動中心|活動中心|學活/i, '學生活動中心'],
  [/行政大樓|行政/i, '行政大樓'],
  [/體育館|健身房|運動場/i, '體育館'],
  [/埔里市區|埔里鎮區|鎮上/i, '埔里市區'],
]

/**
 * Fast, deterministic coarse-area normalizer.
 * Keeps clean city/district names (e.g. "公館", "埔里市區") untouched while
 * collapsing redundant campus prefixes, room numbers, and floor suffixes.
 */
export function normalizeAreaDeterministic(raw: string): string {
  let s = raw.trim().replace(/\s+/g, ' ')
  if (!s) return ''

  // Direct campus landmark canonicalization
  for (const [re, canonical] of CAMPUS_CANONICAL_PATTERNS) {
    if (re.test(s)) return canonical
  }

  // Strip parenthetical annotations like (237), （測試）, (一樓)
  s = s.replace(/[（(][^）)]{1,24}[）)]/g, '').trim()

  // Strip redundant county/township/university prefixes ONLY if something specific remains
  const strippedPrefix = s
    .replace(/^(?:南投縣?|埔里鎮?)+/g, '')
    .replace(/^(?:國立暨南國際大學|暨南大學|暨大)/g, '')
    .trim()
  if (strippedPrefix.length >= 2) {
    s = strippedPrefix
  }

  // Strip trailing room numbers, floor suffixes, and micro-spot words
  const strippedSuffix = s
    .replace(/(?:[A-Za-z]?\d{2,4}[室號]?|[一二三四五六七八九十\d]+[樓Ff]|門口|大廳|後門|前門|停車場|外|旁)+$/g, '')
    .trim()
  if (strippedSuffix.length >= 2) {
    s = strippedSuffix
  }

  return s.slice(0, 20)
}

const aiClusterSchema = z.object({
  map: z.record(z.string(), z.string().trim().min(1).max(20)),
})

const CLUSTER_PROMPT = `You clean and merge overlapping Taiwan campus/city pickup area labels for a filter bar.
Input: a JSON array of short area strings.
Task: map EVERY input string to a clean, concise canonical coarse area (2–6 Traditional Chinese chars or short English name, e.g. "管理學院", "圖書館", "埔里市區", "學生宿舍", "公館").
Rules:
- Merge synonymous, overlapping, or overly specific labels (room numbers, floor numbers, gates, redundant city/school prefixes) into the SAME canonical label.
- Do NOT merge genuinely distinct buildings, campuses, or city districts.
- Never invent labels unrelated to the input.
Return JSON ONLY: {"map": {"<input>": "<canonical>", ...}}`

function hashKey(inputs: string[]): string {
  const joined = inputs.join('|')
  let h = 2166136261
  for (let i = 0; i < joined.length; i++) {
    h ^= joined.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

export type ClusteredArea = {
  area: string
  posts: number
  members: string[]
}

export type AreaClusterResult = {
  areas: ClusteredArea[]
  /** canonical area -> all raw DB area strings that belong to it */
  canonicalToRaw: Record<string, string[]>
}

/**
 * Merge raw DB area rows into clean, non-redundant canonical areas.
 * Uses deterministic rules first, then AI semantic clustering (cached in KV)
 * when >= 2 distinct normalized labels remain.
 */
export async function clusterAreas(
  env: Env,
  rawRows: { area: string; posts: number }[],
): Promise<AreaClusterResult> {
  // Step 1: Deterministic grouping (raw -> det)
  const rawCounts = new Map<string, number>()
  const detByRaw = new Map<string, string>()
  const detSet = new Set<string>()

  for (const r of rawRows) {
    const raw = r.area.trim()
    if (!raw) continue
    rawCounts.set(raw, (rawCounts.get(raw) ?? 0) + Number(r.posts ?? 0))
    const det = normalizeAreaDeterministic(raw) || raw
    detByRaw.set(raw, det)
    detSet.add(det)
  }

  const uniqueDet = [...detSet].sort()
  let detToCanonical: Record<string, string> = {}
  for (const d of uniqueDet) detToCanonical[d] = d

  // Step 2: Optional AI semantic merge when >= 2 distinct labels exist
  if (uniqueDet.length >= 2) {
    const cacheKey = `${AREA_CLUSTER_CACHE_PREFIX}${hashKey(uniqueDet)}`
    let cachedMap: Record<string, string> | null = null
    try {
      const hit = await env.CACHE.get(cacheKey)
      if (hit) {
        const parsed = aiClusterSchema.safeParse(JSON.parse(hit))
        if (parsed.success) cachedMap = parsed.data.map
      }
    } catch {
      /* ignore cache miss */
    }

    if (cachedMap) {
      for (const d of uniqueDet) {
        if (cachedMap[d]) detToCanonical[d] = cachedMap[d]
      }
    } else {
      try {
        const aiText = await complete(env, [
          { role: 'system', content: CLUSTER_PROMPT },
          { role: 'user', content: JSON.stringify(uniqueDet.slice(0, 40)) },
        ])
        if (aiText) {
          const jsonMatch = aiText.match(/\{[\s\S]*\}/)
          if (jsonMatch) {
            const parsed = aiClusterSchema.safeParse(JSON.parse(jsonMatch[0]))
            if (parsed.success) {
              const cleanMap: Record<string, string> = {}
              for (const d of uniqueDet) {
                const target = parsed.data.map[d]?.trim()
                cleanMap[d] = target && target.length <= 20 ? target : d
              }
              detToCanonical = cleanMap
              await env.CACHE.put(cacheKey, JSON.stringify({ map: cleanMap }), {
                expirationTtl: AREA_CLUSTER_TTL_SEC,
              }).catch(() => {})
            }
          }
        }
      } catch {
        /* deterministic grouping already succeeded; fail open */
      }
    }
  }

  // Step 3: Aggregate counts and collect raw member strings per canonical label
  const grouped = new Map<string, { posts: number; members: Set<string> }>()
  for (const [raw, cnt] of rawCounts.entries()) {
    const det = detByRaw.get(raw) ?? raw
    const canonical = detToCanonical[det] ?? det
    const entry = grouped.get(canonical) ?? { posts: 0, members: new Set<string>() }
    entry.posts += cnt
    entry.members.add(raw)
    entry.members.add(canonical)
    grouped.set(canonical, entry)
  }

  const areas: ClusteredArea[] = [...grouped.entries()]
    .map(([area, v]) => ({
      area,
      posts: v.posts,
      members: [...v.members],
    }))
    .sort((a, b) => b.posts - a.posts || a.area.localeCompare(b.area, 'zh-Hant'))

  const canonicalToRaw: Record<string, string[]> = {}
  for (const a of areas) {
    canonicalToRaw[a.area] = a.members
  }

  return { areas, canonicalToRaw }
}
