import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ProfileForm } from '../components/ProfileForm.tsx'
import { useSession } from '../lib/auth-client.ts'
import { useMe } from '../lib/cache.ts'
import {
  BrandLogo,
  IconCompass,
  IconPlus,
  IconSchool,
  IconSparkles,
} from '../components/Icons.tsx'

type NextIntent = 'explore' | 'publish' | 'sandbox'

export function WelcomePage() {
  const { t, i18n } = useTranslation('settings')
  const isEn = i18n.language === 'en'
  const navigate = useNavigate()
  const { data: session } = useSession()
  const me = useMe()
  const [intent, setIntent] = useState<NextIntent>('explore')

  if (!session?.user) return null
  const schoolName = me.data?.schools?.[0]?.name ?? null

  function handleSaved() {
    if (intent === 'publish') {
      navigate('/publish', { replace: true })
      return
    }
    navigate('/', { replace: true })
    if (intent === 'sandbox') {
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('foodwho:open-guide'))
      }, 200)
    }
  }

  return (
    <div className="mx-auto max-w-md pt-4 animate-fw-fade-up">
      <div className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-sm sm:p-8 dark:border-stone-800 dark:bg-stone-900">
        <div className="flex items-center gap-3">
          <BrandLogo size={36} className="shrink-0" />
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold text-stone-900 dark:text-stone-50">{t('title')}</h1>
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

        {/* Intent picker so newcomers land with a clear goal */}
        <div className="mt-5">
          <p className="text-xs font-bold text-stone-700 dark:text-stone-200">
            {isEn ? 'What would you like to do first?' : '完成設定後，你今天想先做什麼？'}
          </p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {(
              [
                {
                  id: 'explore',
                  icon: IconCompass,
                  label: isEn ? 'Browse runs' : '逛順路團',
                },
                {
                  id: 'publish',
                  icon: IconPlus,
                  label: isEn ? 'Host a run' : '發起一團',
                },
                {
                  id: 'sandbox',
                  icon: IconSparkles,
                  label: isEn ? '30s demo' : '玩模擬單',
                },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon
              const active = intent === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setIntent(opt.id)}
                  className={`flex cursor-pointer flex-col items-center gap-1.5 rounded-2xl border px-2 py-2.5 text-[11.5px] font-bold transition ${
                    active
                      ? 'border-orange-500 bg-orange-50 text-orange-800 ring-1 ring-orange-400/40 dark:bg-orange-500/15 dark:text-orange-200'
                      : 'border-stone-200/90 bg-stone-50/70 text-stone-600 hover:border-stone-300 dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-300'
                  }`}
                >
                  <Icon size={16} className={active ? 'text-orange-600 dark:text-orange-400' : ''} />
                  <span>{opt.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="mt-5">
          <ProfileForm
            initial={{
              name: session.user.name ?? '',
              lang: session.user.lang ?? 'zh-TW',
              notifyEmail: session.user.notifyEmail ?? true,
            }}
            onSaved={handleSaved}
          />
        </div>
      </div>
    </div>
  )
}
