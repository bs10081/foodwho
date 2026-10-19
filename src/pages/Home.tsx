import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api, type Lab } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'

export function HomePage() {
  const { t } = useTranslation('home')
  const { data: session } = useSession()
  const [labs, setLabs] = useState<Lab[]>([])

  useEffect(() => {
    api<{ labs: Lab[] }>('/api/labs')
      .then((r) => setLabs(r.labs))
      .catch(() => setLabs([]))
  }, [])

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-stone-200 bg-white p-5">
        <h1 className="text-lg font-bold">
          {session?.user?.name
            ? `👋 ${session.user.name}`
            : session?.user?.email}
        </h1>
        <p className="mt-1 text-sm text-stone-600">{t('title')}</p>
        <ul className="mt-3 space-y-1 text-sm">
          <li className="text-emerald-700">✅ {t('milestones.done1')}</li>
          <li className="text-stone-500">⏳ {t('milestones.next2')}</li>
        </ul>
      </section>

      <section>
        <h2 className="text-sm font-semibold text-stone-700">
          {t('labsHeading')}
        </h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {labs.map((lab) => (
            <span
              key={lab.id}
              className="rounded-full border border-stone-300 bg-white px-3 py-1 text-sm"
            >
              {lab.name}
            </span>
          ))}
        </div>
      </section>
    </div>
  )
}
