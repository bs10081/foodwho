/**
 * Lightweight, zero-dependency typed bridge for Telegram Mini App (WebApp SDK).
 *
 * Design highlights:
 * - Zero overhead for regular Web / LINE / PWA visitors.
 * - Captures launch hash before React Router touches URL history.
 * - In-memory Bearer token bridge solves 3rd-party cookie blocking in
 *   web.telegram.org iframe and WKWebView without storing tokens in localStorage.
 * - Deep-link start_param codec maps compact [A-Za-z0-9_-] payloads to SPA routes.
 */

export type TelegramThemeParams = {
  bg_color?: string
  text_color?: string
  hint_color?: string
  link_color?: string
  button_color?: string
  button_text_color?: string
  secondary_bg_color?: string
  header_bg_color?: string
  bottom_bar_bg_color?: string
}

export type TelegramWebApp = {
  initData: string
  initDataUnsafe?: {
    start_param?: string
    user?: {
      id: number
      first_name: string
      last_name?: string
      username?: string
      language_code?: string
    }
    chat_type?: string
    chat_instance?: string
  }
  version?: string
  platform?: string
  colorScheme?: 'light' | 'dark'
  themeParams?: TelegramThemeParams
  isExpanded?: boolean
  viewportHeight?: number
  viewportStableHeight?: number
  ready: () => void
  expand: () => void
  close: () => void
  disableVerticalSwipes?: () => void
  enableClosingConfirmation?: () => void
  disableClosingConfirmation?: () => void
  setHeaderColor?: (color: string) => void
  setBackgroundColor?: (color: string) => void
  setBottomBarColor?: (color: string) => void
  openLink?: (url: string, options?: { try_instant_view?: boolean }) => void
  openTelegramLink?: (url: string) => void
  shareMessage?: (msgId: string, callback?: (sent: boolean) => void) => void
  switchInlineQuery?: (query: string, chooseChatTypes?: string[]) => void
  onEvent?: (eventType: string, cb: () => void) => void
  offEvent?: (eventType: string, cb: () => void) => void
  BackButton?: {
    isVisible?: boolean
    show: () => void
    hide: () => void
    onClick: (cb: () => void) => void
    offClick: (cb: () => void) => void
  }
  HapticFeedback?: {
    impactOccurred: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void
    notificationOccurred: (type: 'error' | 'success' | 'warning') => void
    selectionChanged: () => void
  }
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp }
    TelegramWebviewProxy?: unknown
    __TG_LAUNCH_HASH__?: string
    __TG_SDK_PROMISE__?: Promise<void>
  }
}

let inMemoryBearerToken: string | null = null

export function setTelegramSessionToken(token: string | null): void {
  inMemoryBearerToken = token && token.trim().length > 0 ? token.trim() : null
}

export function getTelegramSessionToken(): string | null {
  return inMemoryBearerToken
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window === 'undefined') return null
  return window.Telegram?.WebApp ?? null
}

export function isTelegramLaunchHint(): boolean {
  if (typeof window === 'undefined') return false
  const hash = window.__TG_LAUNCH_HASH__ ?? window.location.hash ?? ''
  const search = window.location.search ?? ''
  return (
    hash.includes('tgWebAppData=') ||
    hash.includes('tgWebAppVersion=') ||
    search.includes('tgWebAppStartParam=') ||
    'TelegramWebviewProxy' in window ||
    Boolean(window.Telegram?.WebApp?.initData)
  )
}

export function isTelegramMiniApp(): boolean {
  const wa = getTelegramWebApp()
  if (wa && (wa.initData?.length > 0 || (wa.platform && wa.platform !== 'unknown'))) {
    return true
  }
  return isTelegramLaunchHint()
}

export async function waitForTelegramSdk(): Promise<TelegramWebApp | null> {
  if (typeof window === 'undefined') return null
  if (window.Telegram?.WebApp) return window.Telegram.WebApp
  if (window.__TG_SDK_PROMISE__) {
    await window.__TG_SDK_PROMISE__.catch(() => {})
  }
  return window.Telegram?.WebApp ?? null
}

export function getTelegramInitData(): string {
  const wa = getTelegramWebApp()
  if (wa?.initData) return wa.initData
  if (typeof window === 'undefined') return ''
  const rawHash = (window.__TG_LAUNCH_HASH__ ?? window.location.hash ?? '').replace(/^#/, '')
  const params = new URLSearchParams(rawHash)
  return params.get('tgWebAppData') ?? ''
}

export function getTelegramStartParam(): string | null {
  const wa = getTelegramWebApp()
  const fromUnsafe = wa?.initDataUnsafe?.start_param
  if (fromUnsafe) return fromUnsafe
  if (typeof window === 'undefined') return null
  const search = new URLSearchParams(window.location.search)
  const fromQuery = search.get('tgWebAppStartParam')
  if (fromQuery) return fromQuery
  const rawHash = (window.__TG_LAUNCH_HASH__ ?? window.location.hash ?? '').replace(/^#/, '')
  const hashParams = new URLSearchParams(rawHash)
  const fromHash = hashParams.get('tgWebAppStartParam')
  if (fromHash) return fromHash
  // Also inspect nested tgWebAppData query string if present
  const initRaw = hashParams.get('tgWebAppData')
  if (initRaw) {
    const inner = new URLSearchParams(initRaw)
    const p = inner.get('start_param')
    if (p) return p
  }
  return null
}

/**
 * Decode compact Telegram `startapp` deep-link payload to an internal SPA path.
 *   p_<postId>    -> /p/<postId>
 *   o_<orderId>   -> /orders?order=<orderId>
 *   c_<orderId>   -> /orders?chat=<orderId>
 *   r_<reqId>     -> /requests?req=<reqId>
 *   take          -> /take
 *   publish       -> /publish
 *   orders        -> /orders
 */
export function resolveTelegramStartRoute(startParam: string | null): string | null {
  if (!startParam) return null
  const clean = startParam.trim()
  if (!clean) return null
  if (clean.startsWith('p_') && clean.length > 2) {
    return `/p/${encodeURIComponent(clean.slice(2))}`
  }
  if (clean.startsWith('o_') && clean.length > 2) {
    return `/orders?order=${encodeURIComponent(clean.slice(2))}`
  }
  if (clean.startsWith('c_') && clean.length > 2) {
    return `/orders?chat=${encodeURIComponent(clean.slice(2))}`
  }
  if (clean.startsWith('r_') && clean.length > 2) {
    return `/requests?req=${encodeURIComponent(clean.slice(2))}`
  }
  if (clean === 'take') return '/take'
  if (clean === 'publish') return '/publish'
  if (clean === 'orders') return '/orders'
  if (clean === 'requests') return '/requests'
  if (clean === 'settings') return '/settings'
  return null
}

export function tgHapticImpact(style: 'light' | 'medium' | 'heavy' = 'light'): void {
  try {
    getTelegramWebApp()?.HapticFeedback?.impactOccurred(style)
  } catch {
    /* noop outside Telegram */
  }
}

export function tgHapticSelection(): void {
  try {
    getTelegramWebApp()?.HapticFeedback?.selectionChanged()
  } catch {
    /* noop */
  }
}

export function tgHapticNotify(type: 'success' | 'error' | 'warning'): void {
  try {
    getTelegramWebApp()?.HapticFeedback?.notificationOccurred(type)
  } catch {
    /* noop */
  }
}

export function tgOpenExternalLink(url: string): void {
  const wa = getTelegramWebApp()
  if (wa?.openLink && isTelegramMiniApp()) {
    try {
      if (url.startsWith('https://t.me/') && wa.openTelegramLink) {
        wa.openTelegramLink(url)
        return
      }
      wa.openLink(url)
      return
    } catch {
      /* fallback below */
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function tgSharePreparedMessage(msgId: string): Promise<boolean> {
  return new Promise((resolve) => {
    const wa = getTelegramWebApp()
    if (!wa?.shareMessage) {
      resolve(false)
      return
    }
    try {
      wa.shareMessage(msgId, (sent) => resolve(Boolean(sent)))
    } catch {
      resolve(false)
    }
  })
}

export function tgSyncChromeColors(resolvedTheme: 'light' | 'dark'): void {
  const wa = getTelegramWebApp()
  if (!wa || !isTelegramMiniApp()) return
  const header = resolvedTheme === 'dark' ? '#1c1917' : '#ffffff'
  const bg = resolvedTheme === 'dark' ? '#11100f' : '#faf8f5'
  const bottom = resolvedTheme === 'dark' ? '#1c1917' : '#ffffff'
  try {
    wa.setHeaderColor?.(header)
    wa.setBackgroundColor?.(bg)
    wa.setBottomBarColor?.(bottom)
  } catch {
    /* older Telegram versions ignore unsupported setters */
  }
}
