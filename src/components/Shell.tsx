import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import i18next, { type TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { useSession } from '../lib/auth-client.ts'
import { api } from '../lib/api.ts'
import { invalidateCache, mutateCache, prefetchOrders, useCachedQuery, useMe } from '../lib/cache.ts'
import { formatRelative } from '../lib/time.ts'
import { tgHapticSelection } from '../lib/telegram.ts'
import { useTheme, type ThemePreference } from '../lib/theme.ts'
import { useRealtime } from '../lib/use-realtime.ts'
import { TelegramBridge } from './TelegramBridge.tsx'
import { UserAvatar } from './UserAvatar.tsx'
import {
  hydrateAutoTranslate,
  setAutoTranslate,
  useAutoTranslate,
} from '../lib/translate.ts'
import { rememberLang } from '../i18n/index.ts'
import { ToastProvider } from './Toast.tsx'
import { FeedbackModal, openFeedbackModal } from './FeedbackModal.tsx'
import { OnboardingGuide } from './OnboardingGuide.tsx'
import { markOnboardingSeenLocal } from '../lib/onboarding.ts'
import { APP_STAGE, APP_VERSION_LABEL, useHasUnseenChangelog } from '../lib/changelog.ts'
import {
  BrandLogo,
  IconBell,
  IconChevronRight,
  IconCompass,
  IconHand,
  IconHelpCircle,
  IconLanguages,
  IconMessage,
  IconMonitor,
  IconMoon,
  IconPlus,
  IconReceipt,
  IconSend,
  IconShield,
  IconSliders,
  IconSparkles,
  IconStore,
  IconSun,
  IconUser,
} from './Icons.tsx'

/**
 * Modern responsive Shell:
 * - Glassmorphic sticky top bar with clickable notifications + language toggle
 * - Desktop left rail with prominent primary "+ Post" CTA and route prefetching
 * - Mobile bottom tab bar with elevated center "+" FAB and safe-area padding
 * - Persistent <main> (no key={pathname} remounts!) + deduplicated useMe()
 */

const MOBILE_TABS = [
  { to: '/', labelKey: 'nav.tab.explore', icon: IconCompass },
  { to: '/take', labelKey: 'nav.tab.take', icon: IconHand },
  { to: '/publish', labelKey: 'nav.tab.publish', icon: IconPlus, primary: true as const },
  { to: '/orders', labelKey: 'nav.tab.orders', icon: IconReceipt },
  { to: '/me', labelKey: 'nav.tab.me', icon: IconUser },
] as const

const DESKTOP_PRIMARY_NAV = [
  { to: '/', labelKey: 'nav.tab.explore', icon: IconCompass },
  { to: '/take', labelKey: 'nav.tab.take', icon: IconHand },
  { to: '/orders', labelKey: 'nav.tab.orders', icon: IconReceipt },
  { to: '/chat', labelKey: 'nav.chat', icon: IconMessage },
] as const

const DESKTOP_SECONDARY_NAV = [
  { to: '/stores', labelKey: 'nav.stores', icon: IconStore },
  { to: '/requests', labelKey: 'nav.requests', icon: IconSend },
  { to: '/me', labelKey: 'nav.tab.me', icon: IconUser },
] as const

export function Shell({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const { data: session } = useSession()
  const me = useMe()
  const { preference: themePref, setPreference: setThemePref } = useTheme()
  const isAdmin = Boolean(me.data?.isAdmin)
  const hasUnseenChangelog = useHasUnseenChangelog()
  const { pathname } = useLocation()
  const navigate = useNavigate()

  // Apply the user's stored language preference once on initial hydration
  // (never overwrite after the user manually toggles EN / 中文 in this session).
  const userLang = session?.user?.lang as string | undefined
  const userTouchedLang = useRef(false)
  const hydratedLang = useRef(false)
  useEffect(() => {
    if (userTouchedLang.current || hydratedLang.current) return
    if (userLang) {
      hydratedLang.current = true
      if (userLang !== i18next.language) {
        void i18next.changeLanguage(userLang)
      }
    }
  }, [userLang])

  useEffect(() => {
    document.documentElement.lang = i18n.language === 'en' ? 'en' : 'zh-TW'
  }, [i18n.language])

  // Sync persisted auto-translate preference once /api/me resolves.
  const serverAutoTranslate = me.data?.prefs?.autoTranslate
  useEffect(() => {
    if (typeof serverAutoTranslate === 'boolean') {
      hydrateAutoTranslate(serverAutoTranslate)
    }
  }, [serverAutoTranslate])

  // Full-page realistic interactive sandbox lives at /demo (replaces legacy modal).
  const [guideOpen, setGuideOpen] = useState(false)
  const [demoHighlightOrders, setDemoHighlightOrders] = useState(false)
  const serverOnboardingSeen = me.data?.prefs?.onboardingSeenAt
  useEffect(() => {
    if (serverOnboardingSeen) {
      markOnboardingSeenLocal()
    }
  }, [serverOnboardingSeen])

  // Redirect any legacy `foodwho:open-guide` triggers straight to the full-page /demo walkthrough.
  useEffect(() => {
    const onOpen = () => navigate('/demo')
    const onHighlight = (e: Event) => {
      const detail = (e as CustomEvent<{ active?: boolean }>).detail
      setDemoHighlightOrders(Boolean(detail?.active))
    }
    window.addEventListener('foodwho:open-guide', onOpen)
    window.addEventListener('foodwho:demo-highlight-orders', onHighlight)
    return () => {
      window.removeEventListener('foodwho:open-guide', onOpen)
      window.removeEventListener('foodwho:demo-highlight-orders', onHighlight)
    }
  }, [navigate])

  async function toggleLang() {
    userTouchedLang.current = true
    const next = i18n.language === 'en' ? 'zh-TW' : 'en'
    void i18next.changeLanguage(next)
    rememberLang(next)
    if (session?.user) {
      try {
        await api('/api/me', { method: 'PATCH', body: { lang: next } })
        invalidateCache('/api/me')
      } catch {
        /* non-fatal */
      }
    }
  }

  return (
    <ToastProvider>
      <TelegramBridge />
      <div className="min-h-dvh overflow-x-clip bg-[#faf8f5] text-stone-900 transition-colors duration-150 dark:bg-[#11100f] dark:text-stone-100">
        {/* Sticky Apple-style progressive-blur top header (mobile & desktop) */}
        <header className="sticky top-0 z-30 pt-[var(--fw-safe-top)]">
          {/* Multi-layer progressive blur + feathered page-tinted gradient */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 -bottom-4 -z-10"
          >
            <div className="absolute inset-0 backdrop-blur-[2px] [mask-image:linear-gradient(to_bottom,black_0%,black_58%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_58%,transparent_100%)]" />
            <div className="absolute inset-0 backdrop-blur-[6px] [mask-image:linear-gradient(to_bottom,black_0%,black_36%,transparent_84%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_36%,transparent_84%)]" />
            <div className="absolute inset-0 backdrop-blur-[14px] [mask-image:linear-gradient(to_bottom,black_0%,black_20%,transparent_64%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_20%,transparent_64%)]" />
            <div className="absolute inset-0 bg-gradient-to-b from-[#faf8f5]/92 via-[#faf8f5]/68 to-transparent dark:from-[#11100f]/92 dark:via-[#11100f]/68 dark:to-transparent" />
          </div>
          <div className="relative mx-auto flex h-14 max-w-6xl items-center gap-2 px-3 sm:gap-3 sm:px-5">
            <div className="flex shrink-0 items-center gap-2">
              <Link to="/" className="group flex shrink-0 items-center gap-2">
                <BrandLogo
                  size={28}
                  className="shrink-0 shadow-xs transition-transform duration-200 group-hover:scale-105"
                />
                <span className="whitespace-nowrap text-base font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
                  {t('brand')}
                </span>
              </Link>
              <Link
                to="/changelog"
                title={`${APP_VERSION_LABEL} · ${t('changelog.navLabel')}`}
                aria-label={`${APP_VERSION_LABEL} ${t('changelog.navLabel')}`}
                className="relative inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100/90 px-2 py-0.5 text-[10px] font-extrabold text-amber-800 ring-1 ring-amber-300/70 transition hover:bg-amber-200/80 dark:bg-amber-500/20 dark:text-amber-300 dark:ring-amber-500/35 dark:hover:bg-amber-500/30"
              >
                <span>{APP_STAGE}</span>
                {hasUnseenChangelog && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-orange-600 dark:bg-orange-400"
                    aria-label={t('changelog.newDotLabel')}
                  />
                )}
              </Link>
            </div>

            <nav className="ml-auto flex shrink-0 items-center gap-1.5 text-sm">
              {session?.user ? (
                <>
                  <ChatHeaderButton />
                  <NotificationsBell lang={i18n.language} />
                  <QuickPrefsMenu
                    signedIn
                    lang={i18n.language}
                    onToggleLang={toggleLang}
                    themePref={themePref}
                    onSetTheme={setThemePref}
                    onOpenGuide={() => navigate('/demo')}
                    isAdmin={isAdmin}
                    hasUnseenChangelog={hasUnseenChangelog}
                  />
                  <span
                    aria-hidden="true"
                    className="mx-0.5 hidden h-5 w-px bg-stone-200/90 sm:block dark:bg-stone-700/80"
                  />
                  <Link
                    to="/me"
                    className="hidden h-10 shrink-0 items-center gap-2 rounded-full border border-stone-200/90 bg-white pl-1.5 pr-3 text-xs font-semibold text-stone-700 transition hover:border-stone-300 hover:bg-stone-50 sm:inline-flex dark:border-stone-700 dark:bg-stone-800/90 dark:text-stone-200 dark:hover:bg-stone-800"
                  >
                    <UserAvatar
                      name={session.user.name ?? 'U'}
                      avatarUrl={me.data?.user?.avatarUrl}
                      size="xs"
                    />
                    <span className="max-w-28 truncate">{session.user.name}</span>
                  </Link>
                </>
              ) : (
                <>
                  <QuickPrefsMenu
                    signedIn={false}
                    lang={i18n.language}
                    onToggleLang={toggleLang}
                    themePref={themePref}
                    onSetTheme={setThemePref}
                    onOpenGuide={() => navigate('/demo')}
                    isAdmin={false}
                    hasUnseenChangelog={hasUnseenChangelog}
                  />
                  <Link
                    to="/login"
                    className="ml-1 inline-flex min-h-10 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2 text-xs font-bold text-white shadow-xs shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600"
                  >
                    {t('nav.login')}
                  </Link>
                </>
              )}
            </nav>
          </div>
        </header>

        <div className="mx-auto flex max-w-6xl gap-6 px-0 sm:px-5">
          {/* Desktop left navigation rail */}
          <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-52 shrink-0 flex-col justify-between py-6 md:flex">
            <div className="space-y-5">
              <Link
                to="/publish"
                data-tour="publish"
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-2.5 text-sm font-bold text-white shadow-sm shadow-orange-600/25 transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.98]"
              >
                <IconPlus size={18} />
                {t('nav.createCta')}
              </Link>

              <ul className="space-y-1 text-sm">
                {DESKTOP_PRIMARY_NAV.map((item) => {
                  const active = isActive(pathname, item.to)
                  const isDemoOrdersTarget = pathname === '/demo' && item.to === '/orders' && demoHighlightOrders
                  const IconComp = item.icon
                  return (
                    <li key={item.to}>
                      <Link
                        to={item.to}
                        data-tour={item.to === '/orders' ? 'orders' : item.to === '/chat' ? 'chat' : undefined}
                        onClick={(e) => {
                          if (pathname === '/demo' && item.to === '/orders') {
                            e.preventDefault()
                            tgHapticSelection()
                            window.dispatchEvent(new CustomEvent('foodwho:demo-go-orders'))
                          }
                        }}
                        onMouseEnter={() => {
                          if (item.to === '/orders' && session?.user) prefetchOrders()
                        }}
                        className={`flex min-h-10 items-center gap-3 rounded-xl px-3.5 py-2 font-semibold transition ${
                          isDemoOrdersTarget
                            ? 'animate-pulse bg-orange-600 text-white shadow-md shadow-orange-600/30 ring-2 ring-orange-400'
                            : active
                              ? 'bg-orange-50 text-orange-700 ring-1 ring-orange-200/70 dark:bg-orange-500/15 dark:text-orange-300 dark:ring-orange-500/30'
                              : 'text-stone-600 hover:bg-stone-200/50 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800/70 dark:hover:text-stone-50'
                        }`}
                      >
                        <IconComp
                          size={18}
                          className={
                            isDemoOrdersTarget
                              ? 'text-white'
                              : active
                                ? 'text-orange-600 dark:text-orange-400'
                                : 'text-stone-400'
                          }
                        />
                        <span className="flex-1">{t(item.labelKey)}</span>
                        {isDemoOrdersTarget && (
                          <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                            點我
                          </span>
                        )}
                      </Link>
                    </li>
                  )
                })}
              </ul>

              <div className="border-t border-stone-200/80 pt-3 dark:border-stone-800/80">
                <ul className="space-y-1 text-sm">
                  {DESKTOP_SECONDARY_NAV.map((item) => {
                    const active = isActive(pathname, item.to)
                    const IconComp = item.icon
                    return (
                      <li key={item.to}>
                        <Link
                          to={item.to}
                          className={`flex min-h-10 items-center gap-3 rounded-xl px-3.5 py-2 font-semibold transition ${
                            active
                              ? 'bg-orange-50 text-orange-700 ring-1 ring-orange-200/70 dark:bg-orange-500/15 dark:text-orange-300 dark:ring-orange-500/30'
                              : 'text-stone-600 hover:bg-stone-200/50 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800/70 dark:hover:text-stone-50'
                          }`}
                        >
                          <IconComp
                            size={18}
                            className={active ? 'text-orange-600 dark:text-orange-400' : 'text-stone-400'}
                          />
                          {t(item.labelKey)}
                        </Link>
                      </li>
                    )
                  })}
                  {isAdmin && (
                    <li>
                      <Link
                        to="/admin"
                        className={`flex min-h-10 items-center gap-3 rounded-xl px-3.5 py-2 font-semibold transition ${
                          isActive(pathname, '/admin')
                            ? 'bg-stone-900 text-white shadow-xs dark:bg-stone-100 dark:text-stone-900'
                            : 'text-stone-600 hover:bg-stone-200/50 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800/70'
                        }`}
                      >
                        <IconShield
                          size={18}
                          className={isActive(pathname, '/admin') ? 'text-orange-400' : 'text-stone-400'}
                        />
                        {t('nav.admin')}
                      </Link>
                    </li>
                  )}
                </ul>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 px-3 text-xs text-stone-400">
              <Link
                to="/changelog"
                className="inline-flex items-center gap-1.5 font-semibold text-stone-500 transition hover:text-orange-600 dark:text-stone-400 dark:hover:text-orange-400"
              >
                <span className="tabular-nums">{APP_VERSION_LABEL}</span>
                {hasUnseenChangelog && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-orange-600 dark:bg-orange-400"
                    aria-label={t('changelog.newDotLabel')}
                  />
                )}
              </Link>
              <div className="flex items-center gap-2.5">
                <Link
                  to="/about"
                  className="font-medium text-stone-400 transition hover:text-stone-700 hover:underline dark:hover:text-stone-200"
                >
                  {i18n.language === 'en' ? 'About' : '介紹'}
                </Link>
                <Link
                  to="/terms"
                  className="font-medium text-stone-400 transition hover:text-stone-700 hover:underline dark:hover:text-stone-200"
                >
                  {t('termsLink')}
                </Link>
              </div>
            </div>
          </aside>

          <main className="min-w-0 flex-1 px-3.5 py-4 pb-[calc(5.25rem+var(--fw-safe-bottom))] sm:px-0 md:py-6 md:pb-10">
            {session?.user && <TermsGate />}
            {children}
          </main>
        </div>

        {/* Mobile bottom tab bar */}
        <FeedbackModal signedIn={Boolean(session?.user)} />
        <OnboardingGuide
          open={guideOpen}
          signedIn={Boolean(session?.user)}
          onClose={() => setGuideOpen(false)}
        />
        <nav
          aria-label="Primary"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-stone-200/80 bg-white/95 pb-[var(--fw-safe-bottom)] backdrop-blur-md dark:border-stone-800/90 dark:bg-stone-900/95 md:hidden"
        >
          <ul className="mx-auto flex max-w-md items-stretch justify-around px-1">
            {MOBILE_TABS.map((tab) => {
              const active = isActive(pathname, tab.to)
              const IconComp = tab.icon
              if ('primary' in tab && tab.primary) {
                return (
                  <li key={tab.to} className="flex flex-1 items-center justify-center">
                    <Link
                      to={tab.to}
                      data-tour="publish"
                      onClick={() => tgHapticSelection()}
                      className="mx-auto -mt-3.5 flex h-12 w-12 cursor-pointer items-center justify-center rounded-2xl bg-gradient-to-br from-orange-600 to-orange-500 text-white shadow-md shadow-orange-600/30 ring-4 ring-white transition active:scale-95 dark:ring-stone-900"
                      aria-label={t(tab.labelKey)}
                    >
                      <IconPlus size={22} />
                    </Link>
                  </li>
                )
              }
              const isDemoOrdersTab = pathname === '/demo' && tab.to === '/orders' && demoHighlightOrders
              return (
                <li key={tab.to} className="flex-1">
                  <Link
                    to={tab.to}
                    data-tour={tab.to === '/orders' ? 'orders' : undefined}
                    onClick={(e) => {
                      tgHapticSelection()
                      if (pathname === '/demo' && tab.to === '/orders') {
                        e.preventDefault()
                        window.dispatchEvent(new CustomEvent('foodwho:demo-go-orders'))
                      }
                    }}
                    onTouchStart={() => {
                      if (tab.to === '/orders' && session?.user) prefetchOrders()
                    }}
                    className={`flex min-h-12 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-semibold transition active:scale-95 ${
                      isDemoOrdersTab
                        ? 'animate-pulse text-orange-600 dark:text-orange-400'
                        : active
                          ? 'text-orange-600 dark:text-orange-400'
                          : 'text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
                    }`}
                  >
                    <span
                      className={`relative flex h-6 w-9 items-center justify-center rounded-full transition ${
                        isDemoOrdersTab
                          ? 'bg-orange-600 text-white ring-2 ring-orange-400'
                          : active
                            ? 'bg-orange-50 dark:bg-orange-500/15'
                            : ''
                      }`}
                    >
                      <IconComp size={20} />
                    </span>
                    <span>{t(tab.labelKey)}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>
      </div>
    </ToastProvider>
  )
}

function isActive(pathname: string, to: string): boolean {
  return to === '/' ? pathname === '/' : pathname.startsWith(to)
}

/**
 * P0-4 terms-consent gate backed by the shared deduplicated useMe() cache.
 */
function TermsGate() {
  const { t } = useTranslation('common')
  const me = useMe()
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [acceptedLocal, setAcceptedLocal] = useState(false)

  const needed =
    !acceptedLocal && me.data != null && me.data.prefs.termsAccepted === false
  if (!needed) return null

  async function accept() {
    setBusy(true)
    setFailed(false)
    try {
      await api('/api/me/accept-terms', { method: 'POST', body: {} })
      setAcceptedLocal(true)
      invalidateCache('/api/me')
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="region"
      aria-label={t('termsGate.title')}
      className="mb-5 rounded-2xl border border-amber-300/80 bg-amber-50/90 p-4 shadow-xs"
    >
      <h2 className="text-sm font-bold text-amber-950">{t('termsGate.title')}</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-amber-900">{t('termsGate.body')}</p>
      <Link
        to="/terms"
        className="mt-2 inline-block text-xs font-bold text-orange-700 underline underline-offset-2"
      >
        {t('termsGate.view')}
      </Link>
      <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm text-stone-800">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          className="mt-1 h-4 w-4 accent-orange-600"
        />
        <span>{t('termsGate.adult')}</span>
      </label>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          disabled={!checked || busy}
          onClick={() => void accept()}
          className="cursor-pointer rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-orange-700 disabled:opacity-50"
        >
          {t('termsGate.accept')}
        </button>
        {failed && (
          <span role="alert" className="text-xs font-medium text-red-700">
            {t('termsGate.failed')}
          </span>
        )}
      </div>
    </div>
  )
}

type NotifRow = {
  id: string
  kind: string
  post_id: string | null
  payload: string
  read_at: number | null
  created_at: number
}

const fetchNotifications = () =>
  api<{ notifications: NotifRow[]; unread: number }>('/api/notifications')

const fetchChatUnread = () => api<{ totalUnread: number }>('/api/chat/inbox')

function ChatHeaderButton() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const q = useCachedQuery('/api/chat/inbox', fetchChatUnread, {
    ttlMs: 15_000,
    pollMs: 45_000,
  })
  useRealtime((ev) => {
    if (ev.scope === 'message' || ev.scope === 'order' || ev.reason === 'reconnect') {
      void q.refresh()
    }
  })
  const unread = q.data?.totalUnread ?? 0
  const active = pathname === '/chat' || pathname.startsWith('/chat/')

  return (
    <Link
      to="/chat"
      data-tour="chat"
      onClick={() => tgHapticSelection()}
      aria-label={t('nav.chat')}
      title={t('nav.chat')}
      className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 ${
        active
          ? 'bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300'
          : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50'
      }`}
    >
      <IconMessage size={19} />
      {unread > 0 && (
        <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-bold text-white ring-2 ring-white tabular-nums dark:ring-stone-900">
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </Link>
  )
}

function formatNotifText(n: NotifRow, t: TFunction): string {
  try {
    const p = n.payload ? (JSON.parse(n.payload) as Record<string, unknown>) : null
    if (n.kind === 'help_offer' && p?.actorName) {
      return t('notify.help_offer_detail', {
        actor: String(p.actorName),
        preview: String(p.preview ?? ''),
      })
    }
    if (n.kind === 'post_comment' && p?.actorName) {
      return t('notify.post_comment_detail', {
        actor: String(p.actorName),
        preview: String(p.preview ?? ''),
      })
    }
    if (n.kind === 'comment_reply' && p?.actorName) {
      return t('notify.comment_reply_detail', {
        actor: String(p.actorName),
        preview: String(p.preview ?? ''),
      })
    }
    if (n.kind === 'mod_notice' && p?.reason) {
      return t('notify.mod_notice_detail', { reason: String(p.reason) })
    }
    if (n.kind === 'order_update') {
      const preview =
        typeof p?.detail === 'string' && p.detail.trim()
          ? p.detail.trim()
          : typeof p?.preview === 'string' && p.preview.trim()
            ? p.preview.trim()
            : ''
      if (preview) {
        return t('notify.order_update_detail', { preview })
      }
    }
    if (n.kind === 'chat_message') {
      const actor = p?.actorName ? String(p.actorName) : ''
      const preview = typeof p?.preview === 'string' ? p.preview.trim() : ''
      if (actor && preview) {
        return t('notify.chat_message_detail', { actor, preview })
      }
      if (preview) {
        return t('notify.chat_message_preview', { preview })
      }
    }
    if (n.kind === 'new_review' && p?.actorName && p?.score) {
      const preview = typeof p.preview === 'string' ? p.preview.trim() : ''
      return preview
        ? t('notify.new_review_detail', {
            actor: String(p.actorName),
            score: String(p.score),
            preview,
          })
        : t('notify.new_review_stars', {
            actor: String(p.actorName),
            score: String(p.score),
          })
    }
  } catch {
    /* fallback to default translation */
  }
  return t(`notify.${n.kind}`, { defaultValue: n.kind })
}

function NotificationsBell({ lang }: { lang: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [openedAt, setOpenedAt] = useState(() => Date.now())
  const boxRef = useRef<HTMLDivElement>(null)
  const q = useCachedQuery('/api/notifications', fetchNotifications, {
    ttlMs: 15_000,
    pollMs: 45_000,
  })
  const items = q.data?.notifications ?? []
  const unread = q.data?.unread ?? 0

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onEsc)
    }
  }, [open])

  const targetFor = useCallback((n: NotifRow): string => {
    let p: Record<string, unknown> | null = null
    try {
      p = n.payload ? (JSON.parse(n.payload) as Record<string, unknown>) : null
    } catch {
      p = null
    }
    const orderId =
      (typeof p?.orderId === 'string' && p.orderId) ||
      (typeof p?.order === 'string' && p.order) ||
      ''
    const requestId = typeof p?.requestId === 'string' ? p.requestId : ''
    const postId = n.post_id || (typeof p?.postId === 'string' && p.postId) || ''
    const notifQ = `&n=${encodeURIComponent(n.id)}`

    if (n.kind === 'chat_message') {
      return orderId ? `/chat/${encodeURIComponent(orderId)}` : '/chat'
    }
    if (n.kind === 'order_update' || n.kind === 'new_review') {
      return orderId ? `/orders?order=${encodeURIComponent(orderId)}${notifQ}` : '/orders'
    }
    if (n.kind === 'private_request_accepted') {
      if (orderId) return `/orders?order=${encodeURIComponent(orderId)}${notifQ}`
      return requestId
        ? `/requests?req=${encodeURIComponent(requestId)}&tab=sent${notifQ}`
        : '/requests'
    }
    if (n.kind === 'private_request') {
      return requestId
        ? `/requests?req=${encodeURIComponent(requestId)}&tab=inbox${notifQ}`
        : '/requests'
    }
    if (n.kind === 'private_request_declined') {
      return requestId
        ? `/requests?req=${encodeURIComponent(requestId)}&tab=sent${notifQ}`
        : '/requests'
    }
    if (n.kind.startsWith('private_request')) return '/requests'
    if (postId) {
      if (n.kind === 'post_comment' || n.kind === 'comment_reply') {
        return `/p/${postId}?focus=comments${notifQ}`
      }
      if (n.kind === 'join_notify' || n.kind === 'help_offer') {
        return `/p/${postId}?focus=activity${notifQ}`
      }
      return `/p/${postId}`
    }
    return '/'
  }, [])

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={async () => {
          const nextOpen = !open
          setOpen(nextOpen)
          if (nextOpen) setOpenedAt(Date.now())
          if (nextOpen && unread > 0) {
            // Optimistic 0ms badge clear so user never sees stale red dot
            mutateCache<{ notifications: NotifRow[]; unread: number }>(
              '/api/notifications',
              (prev) => ({
                unread: 0,
                notifications: prev.notifications.map((n) => ({
                  ...n,
                  read_at: n.read_at ?? Date.now(),
                })),
              }),
            )
            try {
              await api('/api/notifications/read-all', { method: 'POST' })
              await q.refresh()
            } catch {
              /* ignore */
            }
          }
        }}
        className={`relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition active:scale-95 ${
          open
            ? 'bg-stone-100 text-stone-900 dark:bg-stone-800 dark:text-stone-50'
            : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50'
        }`}
        aria-label={t('nav.notifications')}
        title={t('nav.notifications')}
      >
        <IconBell size={19} />
        {unread > 0 && (
          <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-bold text-white ring-2 ring-white tabular-nums dark:ring-stone-900">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="animate-fw-pop fixed inset-x-3 top-14 z-40 overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-80">
          <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2.5">
            <span className="text-xs font-bold text-stone-900">{t('nav.notifications')}</span>
            {items.length > 0 && (
              <span className="text-[11px] text-stone-400">{items.length}</span>
            )}
          </div>
          {items.length === 0 ? (
            <p className="p-6 text-center text-xs text-stone-400">{t('nav.noNotifications')}</p>
          ) : (
            <ul className="max-h-80 divide-y divide-stone-100 overflow-auto">
              {items.map((n) => (
                <li key={n.id}>
                  <Link
                    to={targetFor(n)}
                    onClick={() => setOpen(false)}
                    className={`block px-4 py-3 text-xs transition hover:bg-stone-50 ${
                      n.read_at ? 'text-stone-500' : 'bg-orange-50/60 font-medium text-stone-900'
                    }`}
                  >
                    <p className="break-words leading-snug">{formatNotifText(n, t)}</p>
                    <span className="mt-1 block text-[11px] text-stone-400">
                      {formatRelative(n.created_at, openedAt, lang)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

function QuickPrefsMenu({
  signedIn,
  lang,
  onToggleLang,
  themePref,
  onSetTheme,
  onOpenGuide,
  isAdmin,
  hasUnseenChangelog,
}: {
  signedIn: boolean
  lang: string
  onToggleLang: () => void
  themePref: ThemePreference
  onSetTheme: (pref: ThemePreference) => void
  onOpenGuide: () => void
  isAdmin: boolean
  hasUnseenChangelog: boolean
}) {
  const { t } = useTranslation('common')
  const autoOn = useAutoTranslate()
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onEsc)
    }
  }, [open])

  const isEn = lang === 'en'

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => {
          tgHapticSelection()
          setOpen((v) => !v)
        }}
        aria-expanded={open}
        aria-label={t('nav.quickMenu')}
        title={t('nav.quickMenu')}
        className={`relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition active:scale-95 ${
          open
            ? 'bg-stone-100 text-stone-900 dark:bg-stone-800 dark:text-stone-50'
            : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50'
        }`}
      >
        <IconSliders size={18} />
        {(hasUnseenChangelog || autoOn) && (
          <span
            className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ring-white dark:ring-stone-900 ${
              hasUnseenChangelog ? 'bg-orange-500' : 'bg-sky-500'
            }`}
          />
        )}
      </button>

      {open && (
        <div className="animate-fw-pop fixed inset-x-3 top-14 z-40 overflow-hidden rounded-2xl border border-stone-200/90 bg-white p-3.5 shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-72 dark:border-stone-700/90 dark:bg-stone-900">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="text-xs font-extrabold tracking-wide text-stone-700 dark:text-stone-200">
              {t('nav.quickMenu')}
            </span>
            <span className="rounded-full bg-amber-100/90 px-2 py-0.5 text-[10px] font-bold text-amber-800 tabular-nums dark:bg-amber-500/20 dark:text-amber-300">
              {APP_VERSION_LABEL} · {APP_STAGE}
            </span>
          </div>

          <div className="space-y-2">
            {/* Language segmented toggle */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200/80 bg-stone-50/70 px-3 py-2 dark:border-stone-800 dark:bg-stone-800/60">
              <div className="flex items-center gap-2 text-xs font-semibold text-stone-700 dark:text-stone-200">
                <IconLanguages size={15} className="text-stone-500 dark:text-stone-400" />
                <span>{t('nav.language')}</span>
              </div>
              <div className="inline-flex rounded-lg bg-stone-200/80 p-0.5 text-[11px] font-bold dark:bg-stone-900">
                <button
                  type="button"
                  onClick={() => {
                    if (isEn) {
                      tgHapticSelection()
                      onToggleLang()
                    }
                  }}
                  className={`cursor-pointer rounded-md px-2 py-1 transition ${
                    !isEn
                      ? 'bg-white text-stone-900 shadow-2xs dark:bg-stone-700 dark:text-stone-50'
                      : 'text-stone-500 dark:text-stone-400'
                  }`}
                >
                  繁體中文
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isEn) {
                      tgHapticSelection()
                      onToggleLang()
                    }
                  }}
                  className={`cursor-pointer rounded-md px-2 py-1 transition ${
                    isEn
                      ? 'bg-white text-stone-900 shadow-2xs dark:bg-stone-700 dark:text-stone-50'
                      : 'text-stone-500 dark:text-stone-400'
                  }`}
                >
                  EN
                </button>
              </div>
            </div>

            {/* Auto-translate switch */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-stone-200/80 bg-stone-50/70 px-3 py-2 dark:border-stone-800 dark:bg-stone-800/60">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-700 dark:text-stone-200">
                  <IconSparkles size={14} className="text-sky-600 dark:text-sky-400" />
                  <span>{t('translate.autoToggleLabel')}</span>
                </div>
                <p className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
                  {autoOn ? t('translate.autoOnShort') : t('translate.manualShort')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoOn}
                onClick={() => {
                  tgHapticSelection()
                  void setAutoTranslate(!autoOn, signedIn)
                }}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                  autoOn ? 'bg-sky-600' : 'bg-stone-300 dark:bg-stone-600'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                    autoOn ? 'translate-x-4.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            {/* Theme 3-way segmented toggle (Light / System / Dark) */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200/80 bg-stone-50/70 px-3 py-2 dark:border-stone-800 dark:bg-stone-800/60">
              <div className="flex items-center gap-2 text-xs font-semibold text-stone-700 dark:text-stone-200">
                {themePref === 'dark' ? (
                  <IconMoon size={15} className="text-amber-400" />
                ) : themePref === 'light' ? (
                  <IconSun size={15} className="text-amber-500" />
                ) : (
                  <IconMonitor size={15} className="text-stone-500 dark:text-stone-400" />
                )}
                <span>{t('nav.appearance')}</span>
              </div>
              <div className="inline-flex rounded-lg bg-stone-200/80 p-0.5 text-[11px] font-bold dark:bg-stone-900">
                {(
                  [
                    { value: 'light' as const, label: t('nav.lightMode') },
                    { value: 'system' as const, label: t('nav.systemMode') },
                    { value: 'dark' as const, label: t('nav.darkMode') },
                  ]
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      if (themePref !== opt.value) {
                        tgHapticSelection()
                        onSetTheme(opt.value)
                      }
                    }}
                    className={`cursor-pointer rounded-md px-2 py-1 transition ${
                      themePref === opt.value
                        ? 'bg-white text-stone-900 shadow-2xs dark:bg-stone-700 dark:text-stone-50'
                        : 'text-stone-500 hover:text-stone-700 dark:text-stone-400 dark:hover:text-stone-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-2.5 divide-y divide-stone-100 border-t border-stone-100 pt-1.5 dark:divide-stone-800 dark:border-stone-800">
            <button
              type="button"
              onClick={() => {
                tgHapticSelection()
                setOpen(false)
                onOpenGuide()
              }}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800/70"
            >
              <span className="flex items-center gap-2">
                <IconHelpCircle size={15} className="text-stone-500 dark:text-stone-400" />
                <span>{t('onboarding.openGuide')}</span>
              </span>
              <IconChevronRight size={14} className="text-stone-400" />
            </button>

            <Link
              to="/stores"
              onClick={() => setOpen(false)}
              className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800/70"
            >
              <span className="flex items-center gap-2">
                <IconStore size={15} className="text-orange-500" />
                <span>{t('nav.stores')}</span>
              </span>
              <IconChevronRight size={14} className="text-stone-400" />
            </Link>

            <button
              type="button"
              onClick={() => {
                tgHapticSelection()
                setOpen(false)
                openFeedbackModal({ category: 'feature' })
              }}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800/70"
            >
              <span className="flex items-center gap-2">
                <IconMessage size={15} className="text-sky-500" />
                <span>{isEn ? 'Feedback & Wishlist' : '意見回饋／許願'}</span>
              </span>
              <IconChevronRight size={14} className="text-stone-400" />
            </button>

            <Link
              to="/changelog"
              onClick={() => setOpen(false)}
              className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800/70"
            >
              <span className="flex items-center gap-2">
                <IconSparkles size={15} className="text-amber-500" />
                <span>{t('changelog.navLabel')}</span>
                {hasUnseenChangelog && (
                  <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                )}
              </span>
              <IconChevronRight size={14} className="text-stone-400" />
            </Link>

            {isAdmin && (
              <Link
                to="/admin"
                onClick={() => setOpen(false)}
                className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800/70"
              >
                <span className="flex items-center gap-2">
                  <IconShield size={15} className="text-stone-500 dark:text-stone-400" />
                  <span>{t('nav.admin')}</span>
                </span>
                <IconChevronRight size={14} className="text-stone-400" />
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
