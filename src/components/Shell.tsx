import { useEffect, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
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
  useEffect(() => {
    if (userLang && userLang !== i18n.language) {
      void i18n.changeLanguage(userLang)
    }
  }, [userLang, i18n])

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
