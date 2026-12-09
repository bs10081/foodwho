import { Link, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ContactPaymentSettings } from '../components/ContactPaymentSettings.tsx'
import { FavoriteStoresPanel } from '../components/FavoriteStoresPanel.tsx'
import { PickupPointsPanel } from '../components/PickupPointsPanel.tsx'
import { ProfileForm } from '../components/ProfileForm.tsx'
import { MyReputationSection } from '../components/ReputationCard.tsx'
import { StudentVerifyPanel } from '../components/StudentVerify.tsx'
import { signOut, useSession } from '../lib/auth-client.ts'
import { clearUserCache, useAreaList, useMe } from '../lib/cache.ts'
import { APP_STAGE, APP_VERSION_LABEL, useHasUnseenChangelog } from '../lib/changelog.ts'
import { avatarInitial, avatarTone } from '../lib/time.ts'
import {
  IconChevronRight,
  IconHelpCircle,
  IconLogOut,
  IconSchool,
  IconSend,
  IconSettings,
  IconSparkles,
  IconTelegram,
} from '../components/Icons.tsx'

/** R1「我的」: profile + default area + pickup points + verification + settings entry. */
export function ProfilePage() {
  const { t, i18n } = useTranslation(['settings', 'feed', 'requests'])
  const { data: session } = useSession()
  const me = useMe()
  const areas = useAreaList()
  const navigate = useNavigate()
  const hasUnseenChangelog = useHasUnseenChangelog()

  if (!session?.user) return null

  const primarySchool = me.data?.schools?.[0] ?? null
  const name = session.user.name ?? ''

  return (
    <div className="mx-auto max-w-2xl space-y-5 animate-fw-fade-up">
      {/* Identity Header Card */}
      <section className="flex items-center gap-4 rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
        <span
          className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-xl font-extrabold ${avatarTone(name || 'U')}`}
        >
          {avatarInitial(name || 'U')}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-extrabold text-stone-900">{name}</h1>
          {session.user.email.endsWith('@telegram.foodwho.invalid') ? (
            <p className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400">
              <IconTelegram size={12} />
              {me.data?.telegram?.username ? `@${me.data.telegram.username}` : 'Telegram Mini App'}
            </p>
          ) : (
            <p className="truncate text-xs text-stone-500">{session.user.email}</p>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {primarySchool && (
              <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                <IconSchool size={12} className="shrink-0" />
                <span className="truncate">{primarySchool.name}</span>
              </span>
            )}
            {me.data?.telegram?.linked && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-bold text-sky-700">
                <IconTelegram size={11} />
                {me.data.telegram.username ? `@${me.data.telegram.username}` : 'Telegram'}
              </span>
            )}
          </div>
        </div>
      </section>

      <MyReputationSection userId={session.user.id} lang={i18n.language} />

      <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
        <h2 className="mb-4 text-sm font-bold text-stone-900">{t('feed:profile.title')}</h2>
        <div className="max-w-md">
          <ProfileForm
            initial={{
              name,
              lang: session.user.lang ?? 'zh-TW',
              notifyEmail: session.user.notifyEmail ?? true,
              defaultArea: me.data?.prefs?.defaultArea ?? null,
            }}
            suggestedAreas={areas.map((a) => a.area)}
          />
        </div>
      </section>

      <PickupPointsPanel />

      <FavoriteStoresPanel />

      <ContactPaymentSettings />

      <StudentVerifyPanel />

      {/* Quick navigation links */}
      <section className="overflow-hidden rounded-3xl border border-stone-200/80 bg-white shadow-xs divide-y divide-stone-100">
        <Link
          to="/requests"
          className="flex items-center gap-3 px-5 py-3.5 text-sm font-semibold text-stone-800 transition hover:bg-stone-50"
        >
          <IconSend size={17} className="text-orange-600" />
          <span className="flex-1">{t('requests:title')}</span>
          <IconChevronRight size={16} className="text-stone-400" />
        </Link>
        <Link
          to="/settings"
          className="flex items-center gap-3 px-5 py-3.5 text-sm font-semibold text-stone-800 transition hover:bg-stone-50"
        >
          <IconSettings size={17} className="text-stone-500" />
          <span className="flex-1">{t('feed:profile.settingsLink')}</span>
          <IconChevronRight size={16} className="text-stone-400" />
        </Link>
        <Link
          to="/changelog"
          className="flex items-center gap-3 px-5 py-3.5 text-sm font-semibold text-stone-800 transition hover:bg-stone-50"
        >
          <IconSparkles size={17} className="text-amber-500" />
          <span className="flex-1">{t('common:changelog.navLabel')}</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-bold text-stone-600 tabular-nums dark:bg-stone-800 dark:text-stone-300">
              {APP_VERSION_LABEL}
            </span>
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              {APP_STAGE}
            </span>
            {hasUnseenChangelog && (
              <span
                className="h-2 w-2 rounded-full bg-orange-600 dark:bg-orange-400"
                aria-label={t('common:changelog.newDotLabel')}
              />
            )}
          </span>
          <IconChevronRight size={16} className="text-stone-400" />
        </Link>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event('foodwho:open-guide'))}
          className="flex w-full cursor-pointer items-center gap-3 px-5 py-3.5 text-left text-sm font-semibold text-stone-800 transition hover:bg-stone-50"
        >
          <IconHelpCircle size={17} className="text-orange-500" />
          <span className="flex-1">{t('common:onboarding.openGuide')}</span>
          <IconChevronRight size={16} className="text-stone-400" />
        </button>
      </section>

      <p className="px-1 text-xs leading-relaxed text-stone-400">
        {t('feed:profile.privacyNote')}
      </p>

      <button
        type="button"
        onClick={async () => {
          await signOut()
          clearUserCache()
          navigate('/login')
        }}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-bold text-stone-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
      >
        <IconLogOut size={14} />
        {t('feed:profile.signOut')}
      </button>
    </div>
  )
}
