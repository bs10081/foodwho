import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { exchangeTelegramInitData, useSession } from '../lib/auth-client.ts'
import { invalidateCache } from '../lib/cache.ts'
import {
  getTelegramInitData,
  getTelegramStartParam,
  getTelegramWebApp,
  isTelegramMiniApp,
  resolveTelegramStartRoute,
  tgHapticImpact,
  tgSyncChromeColors,
  waitForTelegramSdk,
} from '../lib/telegram.ts'
import { bindTelegramThemeSync, useTheme } from '../lib/theme.ts'

/**
 * Invisible native bridge mounted inside Shell.
 * No-op outside Telegram; inside Telegram Mini App it handles:
 * - SDK ready / expand / disableVerticalSwipes / header & bottom-bar theme sync
 * - Deep-link start_param routing (p_<id>, o_<id>, c_<id>, r_<id>, take, publish)
 * - Silent 0-click sign-in for already-linked users (anonymous-first for unlinked users!)
 * - Native BackButton synchronized with React Router location
 */
export function TelegramBridge() {
  const location = useLocation()
  const navigate = useNavigate()
  const { data: session, isPending } = useSession()
  const { resolved } = useTheme()

  const didInit = useRef(false)
  const didSilentAuth = useRef(false)

  // 1) Initialize Telegram WebApp chrome + theme listener + deep link once
  useEffect(() => {
    if (!isTelegramMiniApp() || didInit.current) return
    didInit.current = true

    let cleanupTheme: (() => void) | undefined
    void (async () => {
      const wa = await waitForTelegramSdk()
      if (wa) {
        try {
          wa.ready()
          wa.expand()
          wa.disableVerticalSwipes?.()
        } catch {
          /* ignore older clients */
        }
        cleanupTheme = bindTelegramThemeSync()
      }

      // Deep-link routing from startapp param (only redirect when landing on root '/')
      const startParam = getTelegramStartParam()
      const target = resolveTelegramStartRoute(startParam)
      if (target && window.location.pathname === '/') {
        navigate(target, { replace: true })
      }
    })()

    return () => {
      cleanupTheme?.()
    }
  }, [navigate])

  // 2) Keep native Telegram Header & BottomBar colors synced whenever resolved theme changes
  useEffect(() => {
    tgSyncChromeColors(resolved)
  }, [resolved])

  // 3) Silent 0-click login ONLY if this Telegram account is already linked (anonymous-first!)
  useEffect(() => {
    if (!isTelegramMiniApp() || isPending || session?.user || didSilentAuth.current) return
    didSilentAuth.current = true
    void (async () => {
      await waitForTelegramSdk()
      const initData = getTelegramInitData()
      if (!initData) return
      const res = await exchangeTelegramInitData(initData, 'login')
      if (res.status === 'authenticated') {
        invalidateCache('/api/me')
        invalidateCache('/api/orders')
        invalidateCache('/api/notifications')
        invalidateCache('/api/posts')
      }
    })()
  }, [isPending, session?.user])

  // 4) Sync native BackButton on nested routes
  useEffect(() => {
    if (!isTelegramMiniApp()) return
    const wa = getTelegramWebApp()
    const bb = wa?.BackButton
    if (!bb) return

    const isRoot = location.pathname === '/'
    if (isRoot) {
      bb.hide()
      return
    }
    const onBack = () => {
      tgHapticImpact('light')
      if (window.history.length > 1) {
        navigate(-1)
      } else {
        navigate('/', { replace: true })
      }
    }
    bb.show()
    bb.onClick(onBack)
    return () => {
      bb.offClick(onBack)
    }
  }, [location.pathname, navigate])

  return null
}
