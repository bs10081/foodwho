import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ProfileForm } from '../components/ProfileForm.tsx'
import { useSession } from '../lib/auth-client.ts'
import { api } from '../lib/api.ts'

export function WelcomePage() {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const { data: session } = useSession()
  // R3: school membership status (auto-verified by email domain at
  // sign-up). Empty = visitor.
  const [schoolName, setSchoolName] = useState<string | null>(null)

  useEffect(() => {
    if (!session?.user) return
    api<{ schools?: { id: string; name: string }[] }>('/api/me')
      .then((r) => setSchoolName(r.schools?.[0]?.name ?? null))
      .catch(() => setSchoolName(null))
  }, [session?.user])

  if (!session?.user) return null

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="text-xl font-bold">{t('title')}</h1>
      <p className="mt-2 text-sm text-stone-600">Welcome {session.user.email} 🎉</p>
      <p className="mt-2 rounded-md bg-stone-50 p-3 text-xs text-stone-600">
        {schoolName
          ? t('schoolVerified', { school: schoolName })
          : t('schoolVisitor')}
      </p>
      <div className="mt-6">
        <ProfileForm
          initial={{
            name: session.user.name ?? '',
            lang: session.user.lang ?? 'zh-TW',
            notifyEmail: session.user.notifyEmail ?? true,
          }}
          onSaved={() => navigate('/', { replace: true })}
        />
      </div>
    </div>
  )
}
