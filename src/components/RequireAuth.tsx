import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'

import { useSession } from '../lib/auth-client.ts'

export function RequireAuth({ children }: { children: ReactNode }) {
  const { data: session, isPending } = useSession()
  const location = useLocation()

  if (isPending) {
    return (
      <div className="space-y-3 py-4" aria-busy="true">
        <div className="h-7 w-36 rounded-xl fw-skeleton" />
        <div className="h-36 rounded-3xl fw-skeleton" />
      </div>
    )
  }
  if (!session) {
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  return <>{children}</>
}
