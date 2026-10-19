import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ProfileForm } from '../components/ProfileForm.tsx'
import { useSession } from '../lib/auth-client.ts'

export function WelcomePage() {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const { data: session } = useSession()
  if (!session?.user) return null

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="text-xl font-bold">{t('title')}</h1>
      <p className="mt-2 text-sm text-stone-600">Welcome {session.user.email} 🎉</p>
      <div className="mt-6">
        <ProfileForm
          initial={{
            name: session.user.name ?? '',
            labId: session.user.labId ?? null,
            lang: session.user.lang ?? 'zh-TW',
            notifyEmail: session.user.notifyEmail ?? true,
          }}
          onSaved={() => navigate('/', { replace: true })}
        />
      </div>
    </div>
  )
}
