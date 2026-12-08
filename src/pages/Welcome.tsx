import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ProfileForm } from '../components/ProfileForm.tsx'
import { useSession } from '../lib/auth-client.ts'
import { useMe } from '../lib/cache.ts'
import { BrandLogo, IconSchool } from '../components/Icons.tsx'

export function WelcomePage() {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const { data: session } = useSession()
  const me = useMe()

  if (!session?.user) return null
  const schoolName = me.data?.schools?.[0]?.name ?? null

  return (
    <div className="mx-auto max-w-md pt-4 animate-fw-fade-up">
      <div className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex items-center gap-3">
          <BrandLogo size={36} className="shrink-0" />
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold text-stone-900">{t('title')}</h1>
            <p className="truncate text-xs text-stone-500">{session.user.email}</p>
          </div>
        </div>

        <div
          className={`mt-4 flex items-start gap-2.5 rounded-2xl p-3.5 text-xs leading-relaxed ${
            schoolName
              ? 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200/70'
              : 'bg-stone-50 text-stone-600 ring-1 ring-stone-200/70'
          }`}
        >
          <IconSchool
            size={16}
            className={schoolName ? 'mt-0.5 shrink-0 text-emerald-600' : 'mt-0.5 shrink-0 text-stone-400'}
          />
          <span>
            {schoolName ? t('schoolVerified', { school: schoolName }) : t('schoolVisitor')}
          </span>
        </div>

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
    </div>
  )
}
