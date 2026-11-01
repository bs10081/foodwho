import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import i18next from 'i18next'
import { useTranslation } from 'react-i18next'

import { useSession } from '../lib/auth-client.ts'
import { api } from '../lib/api.ts'
import { rememberLang } from '../i18n/index.ts'

/**
 * R1 shell: mobile bottom tab bar (探索／接單／＋發布／訂單／我的) and a
 * desktop left sidebar. Anonymous users browse 探索／接單 read-only; the
 * act tabs bounce to /login via RequireAuth.
 */
const TABS = [
  { to: '/', icon: '🧭', labelKey: 'nav.tab.explore' },
  { to: '/take', icon: '🙋', labelKey: 'nav.tab.take' },
  { to: '/publish', icon: '＋', labelKey: 'nav.tab.publish', primary: true },
  { to: '/orders', icon: '🧾', labelKey: 'nav.tab.orders' },
  { to: '/me', icon: '🙂', labelKey: 'nav.tab.me' },
] as const

export function Shell({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const { data: session } = useSession()
  const location = useLocation()

  // Apply the user's stored language preference once known.
  const userLang = session?.user?.lang as string | undefined
  // Use the stable i18next singleton: the `i18n` from useTranslation() is
  // re-wrapped whenever the language changes, which would re-run this effect
  // and revert a manual switch back to the not-yet-refetched session value.
  useEffect(() => {
    if (userLang && userLang !== i18next.language) {
      void i18next.changeLanguage(userLang)
    }
  }, [userLang])

  async function toggleLang() {
    const next = i18n.language === 'en' ? 'zh-TW' : 'en'
    void i18n.changeLanguage(next)
    rememberLang(next)
    if (session?.user) {
      try {
        await api('/api/me', { method: 'PATCH', body: { lang: next } })
      } catch {
        /* non-fatal */
      }
    }
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-4 px-4 py-3">
          <Link to="/" className="font-bold tracking-tight">
            🍱 {t('brand')}
          </Link>
          <nav className="ml-auto flex items-center gap-4 text-sm">
            {session?.user ? (
              <>
                <NotificationsBell />
                <button
                  onClick={toggleLang}
                  className="cursor-pointer text-stone-600 hover:text-stone-900"
                >
                  {i18n.language === 'en' ? '中文' : 'English'}
                </button>
              </>
            ) : (
              <Link
                to="/login"
                className="cursor-pointer rounded-md bg-orange-600 px-3 py-1.5 font-semibold text-white hover:bg-orange-700"
              >
                {t('nav.login')}
              </Link>
            )}
          </nav>
        </div>
      </header>

      <div className="mx-auto flex max-w-4xl gap-6 px-0 sm:px-4">
        {/* Desktop sidebar */}
        <aside className="sticky top-6 hidden h-fit w-44 py-6 md:block">
          <ul className="space-y-1 text-sm">
            {TABS.map((tab) => (
              <li key={tab.to}>
                <SidebarLink to={tab.to} icon={tab.icon} label={t(tab.labelKey)} />
              </li>
            ))}
          </ul>
        </aside>

        <main
          key={location.pathname}
          className="min-w-0 flex-1 px-4 py-6 pb-24 md:pb-6"
        >
          {session?.user && <TermsGate />}
          {children}
        </main>
      </div>

      <footer className="mx-auto max-w-4xl px-4 pb-24 pt-4 text-center text-xs text-stone-400 md:pb-6">
        <Link to="/terms" className="hover:text-stone-600 hover:underline">
          {t('termsLink')}
        </Link>
      </footer>

      {/* Mobile bottom tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-stone-200 bg-white/95 backdrop-blur md:hidden">
        <ul className="mx-auto flex max-w-md items-stretch justify-around">
          {TABS.map((tab) => (
            <li key={tab.to} className="flex-1">
              <TabLink to={tab.to} icon={tab.icon} label={t(tab.labelKey)} primary={'primary' in tab} />
            </li>
          ))}
        </ul>
      </nav>
    </div>
  )
}

function isActive(pathname: string, to: string): boolean {
  return to === '/' ? pathname === '/' : pathname.startsWith(to)
}

function SidebarLink({ to, icon, label }: { to: string; icon: string; label: string }) {
  const { pathname } = useLocation()
  const active = isActive(pathname, to)
  return (
    <Link
      to={to}
      className={
        active
          ? 'flex items-center gap-2 rounded-md bg-stone-200 px-3 py-2 font-semibold text-stone-900'
          : 'flex items-center gap-2 rounded-md px-3 py-2 text-stone-600 hover:bg-stone-100'
      }
    >
      <span aria-hidden>{icon}</span>
      {label}
    </Link>
  )
}

function TabLink({
  to,
  icon,
  label,
  primary,
}: {
  to: string
  icon: string
  label: string
  primary: boolean
}) {
  const { pathname } = useLocation()
  const active = isActive(pathname, to)
  if (primary) {
    return (
      <Link
        to={to}
        className="mx-auto -mt-3 flex h-12 w-12 cursor-pointer items-center justify-center rounded-full bg-orange-600 text-xl font-bold text-white shadow-md hover:bg-orange-700"
        aria-label={label}
      >
        {icon}
      </Link>
    )
  }
  return (
    <Link
      to={to}
      className={
        active
          ? 'flex flex-col items-center gap-0.5 py-2 text-xs font-semibold text-orange-700'
          : 'flex flex-col items-center gap-0.5 py-2 text-xs text-stone-500 hover:text-stone-800'
      }
    >
      <span aria-hidden>{icon}</span>
      {label}
    </Link>
  )
}

/**
 * P0-4 terms-consent gate. Shown to every signed-in user whose
 * user_prefs.terms_accepted_at is NULL: new accounts right after
 * registration (the /welcome page) and existing accounts at their next
 * login. Accepting records the consent timestamp server-side
 * (POST /api/me/accept-terms) including the adult declaration.
 */
function TermsGate() {
  const { t } = useTranslation('common')
  const [needed, setNeeded] = useState<boolean | null>(null)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    void api<{ prefs: { termsAccepted: boolean } }>('/api/me')
      .then((r) => alive && setNeeded(!r.prefs.termsAccepted))
      .catch(() => alive && setNeeded(false))
    return () => {
      alive = false
    }
  }, [])

  if (!needed) return null

  async function accept() {
    setBusy(true)
    setFailed(false)
    try {
      await api('/api/me/accept-terms', { method: 'POST', body: {} })
      setNeeded(false)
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
      className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4"
    >
      <h2 className="text-sm font-bold text-amber-900">{t('termsGate.title')}</h2>
      <p className="mt-2 text-sm text-amber-900">{t('termsGate.body')}</p>
      <Link
        to="/terms"
        className="mt-2 inline-block text-sm font-semibold text-orange-700 underline"
      >
        {t('termsGate.view')}
      </Link>
      <label className="mt-3 flex items-start gap-2 text-sm text-stone-800">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          className="mt-0.5"
        />
        <span>{t('termsGate.adult')}</span>
      </label>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          disabled={!checked || busy}
          onClick={() => void accept()}
          className="cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          {t('termsGate.accept')}
        </button>
        {failed && (
          <span role="alert" className="text-sm text-red-700">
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

function NotificationsBell() {
  const { t } = useTranslation()
  const [items, setItems] = useState<NotifRow[]>([])
  const [unread, setUnread] = useState(0)
  const [open, setOpen] = useState(false)

  async function load() {
    try {
      const r = await api<{ notifications: NotifRow[]; unread: number }>(
        '/api/notifications',
      )
      setItems(r.notifications)
      setUnread(r.unread)
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), 45_000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="relative">
      <button
        onClick={async () => {
          const nextOpen = !open
          setOpen(nextOpen)
          if (nextOpen && unread > 0) {
            await api('/api/notifications/read-all', { method: 'POST' })
            await load()
          }
        }}
        className="relative cursor-pointer text-stone-600 hover:text-stone-900"
        aria-label={t('nav.notifications')}
      >
        🔔
        {unread > 0 && (
          <span className="absolute -right-2 -top-2 rounded-full bg-orange-600 px-1 text-[10px] font-bold text-white">
            {unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-8 z-20 w-80 rounded-lg border border-stone-200 bg-white p-2 shadow-lg">
          {items.length === 0 ? (
            <p className="p-2 text-sm text-stone-400">{t('nav.noNotifications')}</p>
          ) : (
            <ul className="max-h-80 space-y-1 overflow-auto">
              {items.map((n) => (
                <li
                  key={n.id}
                  className={`rounded p-2 text-sm ${n.read_at ? 'text-stone-500' : 'bg-orange-50 text-stone-800'}`}
                >
                  {t(`notify.${n.kind}`, n.kind)}
                  <span className="ml-1 text-xs text-stone-400">
                    {new Date(n.created_at).toLocaleTimeString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
