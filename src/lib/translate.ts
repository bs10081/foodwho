import { useSyncExternalStore } from 'react'
import { api } from './api.ts'
import { invalidateCache } from './cache.ts'

export type TargetLang = 'zh-TW' | 'en'
export type DetectedLang = 'zh-TW' | 'en' | 'other' | 'neutral'
export type TranslateContext =
  | 'post'
  | 'comment'
  | 'chat'
  | 'request'
  | 'note'
  | 'review'
  | 'item'
  | 'place'

export type TranslateApiResponse = {
  translated: string
  sourceLang?: DetectedLang
  targetLang?: TargetLang
  model?: string
  cached?: boolean
}

const STORAGE_KEY = 'foodwho.autoTranslate'

/**
 * Script-based language detection matching worker/ai/translate.ts so the UI
 * knows in 0ms whether any post, comment, item, or chat message is in a foreign
 * language compared to the viewer's current UI language.
 */
export function detectTextLang(raw: string): DetectedLang {
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[@#][\w-]+/g, ' ')
    .trim()
  if (!cleaned) return 'neutral'

  let han = 0
  let latin = 0
  let otherLetters = 0
  for (const ch of cleaned) {
    const cp = ch.codePointAt(0) ?? 0
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x3100 && cp <= 0x312f)
    ) {
      han += 1
    } else if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
      latin += 1
    } else if (
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0x0e00 && cp <= 0x0e7f) ||
      (cp >= 0x0400 && cp <= 0x04ff) ||
      (cp >= 0x0600 && cp <= 0x06ff) ||
      (cp >= 0x00c0 && cp <= 0x024f) ||
      (cp >= 0x1e00 && cp <= 0x1eff)
    ) {
      otherLetters += 1
    }
  }

  if (otherLetters >= 2 && otherLetters >= han) return 'other'
  if (han >= 2 || (han >= 1 && latin < 4)) return 'zh-TW'
  if (latin >= 3) return 'en'
  if (otherLetters >= 1) return 'other'
  return 'neutral'
}

export function normalizeTargetLang(lang: string): TargetLang {
  return lang === 'en' ? 'en' : 'zh-TW'
}

export function needsTranslationFor(text: string, uiLang: string): boolean {
  const target = normalizeTargetLang(uiLang)
  const detected = detectTextLang(text)
  return detected !== 'neutral' && detected !== target
}

// ---------- Global Auto-Translate preference store ----------

let autoTranslateState: boolean = readInitialPref()
let autoTranslateVersion = 0
let userTouchedPref = false
const prefListeners = new Set<() => void>()

function readInitialPref(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function emitPref() {
  for (const fn of prefListeners) fn()
}

function subscribePref(listener: () => void) {
  prefListeners.add(listener)
  return () => {
    prefListeners.delete(listener)
  }
}

export function getAutoTranslate(): boolean {
  return autoTranslateState
}

export function getAutoTranslateVersion(): number {
  return autoTranslateVersion
}

/** Hydrate from server GET /api/me once unless the user already toggled this session. */
export function hydrateAutoTranslate(serverValue: boolean) {
  if (userTouchedPref) return
  if (autoTranslateState === serverValue) return
  autoTranslateState = serverValue
  try {
    localStorage.setItem(STORAGE_KEY, serverValue ? '1' : '0')
  } catch {
    /* ignore */
  }
  emitPref()
}

/** Toggle Auto-Translate immediately (0ms UI update) and persist to server if signed in. */
export async function setAutoTranslate(next: boolean, signedIn: boolean): Promise<void> {
  userTouchedPref = true
  autoTranslateState = next
  autoTranslateVersion += 1
  try {
    localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
  } catch {
    /* ignore */
  }
  emitPref()
  if (signedIn) {
    try {
      await api('/api/me', { method: 'PATCH', body: { autoTranslate: next } })
      invalidateCache('/api/me')
    } catch {
      /* local preference still works cleanly */
    }
  }
}

export function useAutoTranslate(): boolean {
  return useSyncExternalStore(subscribePref, getAutoTranslate, () => false)
}

export function useAutoTranslateVersion(): number {
  return useSyncExternalStore(subscribePref, getAutoTranslateVersion, () => 0)
}

// ---------- Client-side Translation Result Cache (0ms re-reads + dedupe) ----------

const trCache = new Map<string, TranslateApiResponse>()
const trInFlight = new Map<string, Promise<TranslateApiResponse>>()
const trListeners = new Map<string, Set<() => void>>()
const batchPostInFlight = new Map<string, Promise<Record<string, string>>>()

function trKey(cacheKey: string, target: TargetLang): string {
  return `${target}:${cacheKey}`
}

export function textCacheKey(raw: string): string {
  return `txt:${raw.trim()}`
}

function emitTr(fullKey: string) {
  const set = trListeners.get(fullKey)
  if (!set) return
  for (const fn of set) fn()
}

export function getCachedTranslation(
  cacheKey: string,
  target: TargetLang,
): TranslateApiResponse | undefined {
  return trCache.get(trKey(cacheKey, target))
}

export function seedTranslation(
  cacheKey: string,
  target: TargetLang,
  translated: string,
  sourceLang?: DetectedLang,
) {
  const fullKey = trKey(cacheKey, target)
  const prev = trCache.get(fullKey)
  if (prev?.translated === translated) return
  trCache.set(fullKey, { translated, sourceLang, targetLang: target, cached: true })
  emitTr(fullKey)
}

export function seedTextTranslations(map: Record<string, string>, target: TargetLang) {
  for (const [src, translated] of Object.entries(map)) {
    if (!src || !translated) continue
    seedTranslation(textCacheKey(src), target, translated)
  }
}

export function requestTranslation(
  cacheKey: string,
  target: TargetLang,
  fetcher: (lang: TargetLang) => Promise<TranslateApiResponse>,
  opts?: { force?: boolean },
): Promise<TranslateApiResponse> {
  const fullKey = trKey(cacheKey, target)
  if (!opts?.force) {
    const hit = trCache.get(fullKey)
    if (hit) return Promise.resolve(hit)
    const pending = trInFlight.get(fullKey)
    if (pending) return pending
  }

  const p = fetcher(target)
    .then((res) => {
      if (res.translated) {
        trCache.set(fullKey, res)
        emitTr(fullKey)
      }
      return res
    })
    .finally(() => {
      trInFlight.delete(fullKey)
    })

  trInFlight.set(fullKey, p)
  return p
}

/**
 * Batch-translate all visible structured fields on a post (store, area, menu,
 * shopping list, activity rows, notes, comment previews) in ONE request and
 * seed every result into the shared text cache.
 */
export function requestPostFieldsTranslation(
  postId: string,
  target: TargetLang,
  opts?: { force?: boolean },
): Promise<Record<string, string>> {
  const key = `${target}:${postId}`
  if (!opts?.force) {
    const pending = batchPostInFlight.get(key)
    if (pending) return pending
  }
  const p = api<{ translations: Record<string, string> }>(`/api/posts/${postId}/translate-fields`, {
    method: 'POST',
    body: { lang: target },
  })
    .then((res) => {
      const map = res.translations ?? {}
      seedTextTranslations(map, target)
      return map
    })
    .finally(() => {
      batchPostInFlight.delete(key)
    })
  batchPostInFlight.set(key, p)
  return p
}

/**
 * Batch-translate arbitrary authenticated short strings (used on /orders for
 * item_text, notes, store names, pickup points). Skips already-cached strings.
 */
export async function requestBatchTextTranslations(
  items: { text: string; context?: TranslateContext }[],
  target: TargetLang,
): Promise<Record<string, string>> {
  const missing: { text: string; context?: TranslateContext }[] = []
  const seen = new Set<string>()
  for (const it of items) {
    const trimmed = it.text.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    if (!needsTranslationFor(trimmed, target)) continue
    if (getCachedTranslation(textCacheKey(trimmed), target)) continue
    missing.push({ text: trimmed, context: it.context })
    if (missing.length >= 200) break
  }
  if (missing.length === 0) return {}
  const res = await api<{ translations: Record<string, string> }>('/api/ai/translate-batch', {
    method: 'POST',
    body: { lang: target, items: missing },
  })
  const map = res.translations ?? {}
  seedTextTranslations(map, target)
  return map
}

export function useCachedTranslation(
  cacheKey: string,
  target: TargetLang,
): TranslateApiResponse | undefined {
  const fullKey = trKey(cacheKey, target)
  return useSyncExternalStore(
    (cb) => {
      let set = trListeners.get(fullKey)
      if (!set) {
        set = new Set()
        trListeners.set(fullKey, set)
      }
      set.add(cb)
      return () => {
        set?.delete(cb)
        if (set?.size === 0) trListeners.delete(fullKey)
      }
    },
    () => trCache.get(fullKey),
    () => undefined,
  )
}
