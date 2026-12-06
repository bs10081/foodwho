import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { PickupPointsPanel } from '../components/PickupPointsPanel.tsx'
import { ProfileForm } from '../components/ProfileForm.tsx'
import { StudentVerifyPanel } from '../components/StudentVerify.tsx'
import { api } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { useAreaList } from '../lib/use-feed.ts'

/** R1「我的」: profile + default area + pickup points + settings entry. */
export function ProfilePage() {
  const { t } = useTranslation(['settings', 'feed', 'requests'])
  const { data: session } = useSession()
  const [prefs, setPrefs] = useState<{ defaultArea: string | null } | null>(null)
  const areas = useAreaList()
  const navigate = useNavigate()

  useEffect(() => {
    api<{ prefs: { defaultArea: string | null } }>('/api/me')
      .then((r) => setPrefs(r.prefs))
      .catch(() => setPrefs(null))
  }, [])

  if (!session?.user) return null

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">{t('feed:profile.title')}</h1>

      <section className="max-w-sm space-y-2">
        <ProfileForm
          initial={{
            name: session.user.name ?? '',
            lang: session.user.lang ?? 'zh-TW',
            notifyEmail: session.user.notifyEmail ?? true,
            defaultArea: prefs?.defaultArea ?? null,
          }}
          suggestedAreas={areas.map((a) => a.area)}
        />
      </section>

      <section>
        <PickupPointsPanel />
      </section>

      <section>
        <StudentVerifyPanel />
      </section>

      <section className="text-sm">
        <Link to="/requests" className="text-orange-700 underline underline-offset-2">
          {t('requests:title')}
        </Link>
        <span className="mx-2 text-stone-300">·</span>
        <Link to="/settings" className="text-orange-700 underline underline-offset-2">
          {t('feed:profile.settingsLink')}
        </Link>
        <p className="mt-2 text-xs text-stone-500">{t('feed:profile.privacyNote')}</p>
      </section>

      <button
        onClick={async () => {
          const { authClient } = await import('../lib/auth-client.ts')
          await authClient.signOut()
          navigate('/login')
        }}
        className="cursor-pointer text-sm text-stone-600 underline underline-offset-2 hover:text-stone-900"
      >
        {t('feed:profile.signOut')}
      </button>
    </div>
  )
}
