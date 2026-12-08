import { useSyncExternalStore } from 'react'
import { getTelegramWebApp, isTelegramMiniApp, tgSyncChromeColors } from './telegram.ts'

/**
 * Warm Charcoal Dark Mode + Light Mode engine for BOTH Web/PWA & Telegram Mini App.
 *
 * Resolution order:
 * - 'light' / 'dark' user preference stored in localStorage ('foodwho.theme')
 * - 'system' (default): follows Telegram.WebApp.colorScheme inside Telegram
 *   (reacting live to `themeChanged`), or prefers-color-scheme on regular Web/PWA.
 */

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'foodwho.theme'
const listeners = new Set<() => void>()

let currentPref: ThemePreference = readStoredPref()
let currentResolved: ResolvedTheme = computeResolved(currentPref)
let initialized = false

function readStoredPref(): ThemePreference {
  if (typeof window === 'undefined') return 'system'
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    /* ignore storage failures */
  }
  return 'system'
}

function computeResolved(pref: ThemePreference): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') return pref
  if (typeof window === 'undefined') return 'light'
  const wa = getTelegramWebApp()
  if (isTelegramMiniApp() && (wa?.colorScheme === 'dark' || wa?.colorScheme === 'light')) {
    return wa.colorScheme
  }
  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

function applyThemeToDom(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? '#1c1917' : '#ea580c')
  }
  tgSyncChromeColors(resolved)
}

function emit(): void {
  for (const fn of listeners) fn()
}

function syncResolved(): void {
  const next = computeResolved(currentPref)
  if (next !== currentResolved) {
    currentResolved = next
    applyThemeToDom(next)
    emit()
  } else {
    applyThemeToDom(next)
  }
}

export function initTheme(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  currentPref = readStoredPref()
  currentResolved = computeResolved(currentPref)
  applyThemeToDom(currentResolved)

  // Live OS / browser theme changes
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
  if (mq?.addEventListener) {
    mq.addEventListener('change', syncResolved)
  }

  // Cross-tab sync
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      currentPref = readStoredPref()
      syncResolved()
      emit()
    }
  })
}

/** Called once Telegram SDK is ready so `themeChanged` updates live. */
export function bindTelegramThemeSync(): () => void {
  syncResolved()
  const wa = getTelegramWebApp()
  if (!wa?.onEvent) return () => {}
  const onTgTheme = () => syncResolved()
  wa.onEvent('themeChanged', onTgTheme)
  return () => {
    wa.offEvent?.('themeChanged', onTgTheme)
  }
}

export function setThemePreference(pref: ThemePreference): void {
  currentPref = pref
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, pref)
    } catch {
      /* ignore */
    }
  }
  currentResolved = computeResolved(pref)
  applyThemeToDom(currentResolved)
  emit()
}

export function toggleThemeQuick(): ResolvedTheme {
  const next: ResolvedTheme = currentResolved === 'dark' ? 'light' : 'dark'
  setThemePreference(next)
  return next
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useTheme(): {
  preference: ThemePreference
  resolved: ResolvedTheme
  setPreference: (p: ThemePreference) => void
  toggleQuick: () => ResolvedTheme
} {
  const pref = useSyncExternalStore(subscribe, () => currentPref, () => 'system' as ThemePreference)
  const resolved = useSyncExternalStore(subscribe, () => currentResolved, () => 'light' as ResolvedTheme)
  return {
    preference: pref,
    resolved,
    setPreference: setThemePreference,
    toggleQuick: toggleThemeQuick,
  }
}
