import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'

import { useSession } from '../lib/auth-client.ts'

export function RequireAuth({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const { data: session, isPending } = useSession()
  const location = useLocation()

  if (isPending) {
    return <p className="text-stone-500">{t('time.loading')}</p>
  }
  if (!session) {
    return (
      <Navigate
        to={`/login?next=${encodeURIComponent(location.pathname)}`}
        replace
      />
    )
  }
  return <>{children}</>
}
