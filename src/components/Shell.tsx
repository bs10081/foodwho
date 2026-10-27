import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import i18next from 'i18next'
import { useTranslation } from 'react-i18next'

import { authClient, useSession } from '../lib/auth-client.ts'
import { api } from '../lib/api.ts'
import { rememberLang } from '../i18n/index.ts'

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
                <NavLink to="/settings">{t('nav.settings')}</NavLink>
                <button
                  onClick={toggleLang}
                  className="cursor-pointer text-stone-600 hover:text-stone-900"
                >
                  {i18n.language === 'en' ? '中文' : 'English'}
                </button>
                <button
                  onClick={async () => {
                    await authClient.signOut()
                    window.location.href = '/login'
                  }}
                  className="cursor-pointer text-stone-600 hover:text-stone-900"
                >
                  {t('nav.logout')}
                </button>
              </>
            ) : (
              <NavLink to="/login">{t('nav.login')}</NavLink>
            )}
          </nav>
        </div>
      </header>
      <main
        key={location.pathname}
        className="mx-auto max-w-3xl px-4 py-6"
      >
        {children}
      </main>
    </div>
  )
}

function NavLink({ to, children }: { to: string; children: string }) {
  const { pathname } = useLocation()
  const active = pathname === to
  return (
    <Link
      to={to}
      className={
        active
          ? 'font-semibold text-stone-900 underline underline-offset-4'
          : 'text-stone-600 hover:text-stone-900'
      }
    >
      {children}
    </Link>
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
