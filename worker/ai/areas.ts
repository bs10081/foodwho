import { z } from 'zod'
import { complete } from './complete.ts'

/**
 * Coarse area taxonomy, deterministic normalization, store/noise rejection &
 * scope-aware AI semantic clustering.
 *
 * Prevents:
 * - Store/restaurant names (e.g. "磚心雞肉飯") leaking into area filters
 * - Bare school names (e.g. "暨大") duplicating the top School / Open Market tabs
 * - Campus-internal landmarks (e.g. "圖書館") appearing out of context in Open Market
 * - Messy room/floor duplicates (e.g. "管理學院 237", "埔里暨大管理學院") fragmenting the rail
 */

const AREA_CLUSTER_CACHE_PREFIX = 'areas:cluster:v2:'
const AREA_CLUSTER_TTL_SEC = 600

export type AreaScope = 'school' | 'open' | 'all'

export const CAMPUS_ZONES = [
  '管理學院',
  '科技學院',
  '人文學院',
  '教育學院',
  '護理暨健康福祉學院',
  '水沙連學院',
  '圖書館',
  '學生宿舍',
  '學餐',
  '學生活動中心',
  '行政大樓',
  '體育館',
] as const

const CAMPUS_ZONE_SET = new Set<string>(CAMPUS_ZONES)

export const OPEN_MARKET_AREAS = [
  '埔里市區',
  '暨大周邊',
  '桃米',
  '公館',
  '大安區',
  '信義區',
  '西屯區',
  '逢甲',
] as const

const OPEN_MARKET_AREA_SET = new Set<string>(OPEN_MARKET_AREAS)

const CAMPUS_CANONICAL_PATTERNS: [RegExp, string][] = [
  [/管理學院|管院|moli/i, '管理學院'],
  [/科技學院|科[一二三四1234]館?|科院/i, '科技學院'],
  [/人文學院|人院/i, '人文學院'],
  [/教育學院|教院/i, '教育學院'],
  [/護理.*學院|健康福祉學院/i, '護理暨健康福祉學院'],
  [/水沙連學院/i, '水沙連學院'],
  [/圖書館|圖資/i, '圖書館'],
  [/學生餐廳|學餐/i, '學餐'],
  [/男宿|女宿|研究生宿舍|研宿|學生宿舍|宿舍區|宿舍/i, '學生宿舍'],
  [/學生活動中心|活動中心|學活/i, '學生活動中心'],
  [/行政大樓|行政/i, '行政大樓'],
  [/體育館|健身房|運動場/i, '體育館'],
  [/埔里市區|埔里鎮區|鎮上/i, '埔里市區'],
  [/桃米(?:里|社區)?/i, '桃米'],
  [/暨大周邊|暨大山下|山下/i, '暨大周邊'],
]

/** Bare school/campus labels that duplicate the top School/Open tabs. */
const SCHOOL_ONLY_RE =
  /^(?:國立暨南國際大學|暨南國際大學|暨南大學|暨大校園|暨大|ncnu|校內|校園|學校|本校)$/i

/**
 * Obvious food/restaurant/drink-shop suffixes that should NEVER be treated as
 * a geographic area. Checked AFTER CAMPUS_CANONICAL_PATTERNS so valid campus
 * landmarks like "學生餐廳" ("學餐") or "圖書館" are preserved.
 */
const STORE_NOISE_RE =
  /(?:雞肉飯|滷肉飯|魯肉飯|爌肉飯|控肉飯|排骨飯|雞腿飯|炒飯|蓋飯|丼飯|便當|雞排|鹽酥雞|鹹酥雞|拉麵|牛肉麵|乾麵|意麵|陽春麵|涼麵|麵線|鍋貼|水餃|小籠包|火鍋|小火鍋|涮涮鍋|燒肉|牛排|炸雞|漢堡|披薩|麵包|烘焙|甜點|豆花|仙草|剉冰|刨冰|冰店|飲料|手搖|茶飲|紅茶|綠茶|奶茶|咖啡廳?|咖啡店|星巴克|麥當勞|肯德基|摩斯|必勝客|八方雲集|五十嵐|50嵐|迷客夏|麻古|可不可|清心|得正|鶴茶樓|一沐日|龜記|茶湯會|早餐店|早午餐|宵夜|食堂|餐館|小吃店?|餐廳|飯店|鐵板燒|壽司|居酒屋|滷味|關東煮|臭豆腐|肉圓|飯糰|蛋餅|吐司|小吃|茶行|冰果室)$/i

/** Geographic/district suffixes considered plausible for open-market areas. */
const GEO_HINT_RE =
  /(?:市|縣|區|鄉|鎮|里|村|路|街|段|站|商圈|夜市|園區|老街|周邊|附近|市區|鎮區|校區|大學|高中|醫院|火車站|捷運|公館|桃米|逢甲|一中|草悟道|勤美|西門|東區|信義|大安|中壢|埔里|草屯|日月潭|竹北|左營|巨蛋)$/i

function normCompare(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s()（）\-_·•'".,，。!！?？]/g, '')
}

function matchesStoreName(candidate: string, storeNames?: Iterable<string>): boolean {
  if (!storeNames) return false
  const cand = normCompare(candidate)
  if (!cand || cand.length < 2) return false
  for (const rawStore of storeNames) {
    const st = normCompare(rawStore)
    if (!st || st.length < 2) continue
    if (cand === st) return true
    // If candidate is a substantial substring of a known store name or vice versa
    if (cand.length >= 3 && (cand.includes(st) || st.includes(cand))) {
      // Guard against short generic geo prefixes inside store names (e.g. "埔里" in "埔里鹹油條")
      if (OPEN_MARKET_AREA_SET.has(candidate) || CAMPUS_ZONE_SET.has(candidate)) continue
      return true
    }
  }
  return false
}

export function isCampusZone(label: string): boolean {
  return CAMPUS_ZONE_SET.has(label)
}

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

  // Re-check canonical campus patterns after stripping prefixes
  for (const [re, canonical] of CAMPUS_CANONICAL_PATTERNS) {
    if (re.test(s)) return canonical
  }

  // Strip trailing room numbers, floor suffixes, and micro-spot words
  const strippedSuffix = s
    .replace(
      /(?:[A-Za-z]?\d{2,4}[室號]?|[一二三四五六七八九十\d]+[樓Ff]|門口|大廳|後門|前門|停車場|外|旁)+$/g,
      '',
    )
    .trim()
  if (strippedSuffix.length >= 2) {
    s = strippedSuffix
  }

  return s.slice(0, 20)
}

/**
 * Sanitize an area label for storage or display.
 * Returns null if the input is a restaurant/store name, bare school name
 * (in campus/all scope), or noise; maps campus buildings to "暨大周邊" when
 * viewed/stored in open-market scope.
 */
export function sanitizeArea(
  raw: string | null | undefined,
  opts?: {
    storeNames?: Iterable<string>
    scope?: AreaScope | null
  },
): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  // Reject if raw text itself matches a known/attached store name
  if (matchesStoreName(trimmed, opts?.storeNames)) return null

  const det = normalizeAreaDeterministic(trimmed)
  if (!det || det.length < 2) return null

  const scope = opts?.scope ?? 'all'

  // Campus zones
  if (CAMPUS_ZONE_SET.has(det)) {
    return scope === 'open' ? '暨大周邊' : det
  }

  // Bare school name duplicates top tabs
  if (SCHOOL_ONLY_RE.test(trimmed) || SCHOOL_ONLY_RE.test(det)) {
    return scope === 'open' ? '暨大周邊' : null
  }

  // Reject store/restaurant names
  if (matchesStoreName(det, opts?.storeNames) || STORE_NOISE_RE.test(det)) {
    return null
  }

  return det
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

function isAllowedFilterLabel(label: string, posts: number, scope: AreaScope): boolean {
  if (CAMPUS_ZONE_SET.has(label)) return scope !== 'open'
  if (OPEN_MARKET_AREA_SET.has(label)) return true
  if (STORE_NOISE_RE.test(label) || SCHOOL_ONLY_RE.test(label)) return false
  // In campus scope, keep only campus zones or recognized living areas / geo hints
  if (scope === 'school') {
    return GEO_HINT_RE.test(label) && posts >= 1
  }
  // In open / all scope, allow recognized geo hints or labels with >= 1 posts
  // (preserves legitimate city districts like "公館" or "中壢" while noise/stores are already filtered)
  return posts >= 1 || GEO_HINT_RE.test(label)
}

/**
 * Merge raw DB area rows into clean, non-redundant canonical areas.
 * Applies deterministic taxonomy + store/noise rejection first, then optional
 * AI semantic clustering (cached in KV) when >= 2 distinct non-preset labels remain.
 */
export async function clusterAreas(
  env: Env,
  rawRows: { area: string; posts: number }[],
  opts?: {
    scope?: AreaScope | null
    knownStoreNames?: Iterable<string>
  },
): Promise<AreaClusterResult> {
  const scope: AreaScope = opts?.scope ?? 'all'

  // Step 1: Deterministic sanitization & grouping (raw -> det)
  const rawCounts = new Map<string, number>()
  const detByRaw = new Map<string, string>()
  const detSet = new Set<string>()

  for (const r of rawRows) {
    const raw = r.area.trim()
    if (!raw) continue
    const det = sanitizeArea(raw, {
      storeNames: opts?.knownStoreNames,
      scope,
    })
    if (!det) continue
    rawCounts.set(raw, (rawCounts.get(raw) ?? 0) + Number(r.posts ?? 0))
    detByRaw.set(raw, det)
    detSet.add(det)
  }

  const uniqueDet = [...detSet].sort()
  let detToCanonical: Record<string, string> = {}
  for (const d of uniqueDet) detToCanonical[d] = d

  // Step 2: Optional AI semantic merge ONLY when >= 2 labels include non-preset free-text entries
  const hasNonPreset = uniqueDet.some((d) => !CAMPUS_ZONE_SET.has(d) && !OPEN_MARKET_AREA_SET.has(d))
  if (uniqueDet.length >= 2 && hasNonPreset) {
    const cacheKey = `${AREA_CLUSTER_CACHE_PREFIX}${scope}:${hashKey(uniqueDet)}`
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
                const safeTarget = target
                  ? sanitizeArea(target, { storeNames: opts?.knownStoreNames, scope })
                  : null
                cleanMap[d] = safeTarget && safeTarget.length <= 20 ? safeTarget : d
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
    .filter(([area, v]) => isAllowedFilterLabel(area, v.posts, scope))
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
