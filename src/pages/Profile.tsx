import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ContactPaymentSettings } from '../components/ContactPaymentSettings.tsx'
import { FavoriteStoresPanel } from '../components/FavoriteStoresPanel.tsx'
import { PickupPointsPanel } from '../components/PickupPointsPanel.tsx'
import { ProfileForm } from '../components/ProfileForm.tsx'
import { MyReputationSection } from '../components/ReputationCard.tsx'
import { StudentVerifyPanel } from '../components/StudentVerify.tsx'
import { UserAvatar } from '../components/UserAvatar.tsx'
import { signOut, useSession } from '../lib/auth-client.ts'
import { clearUserCache, invalidateCache, useAreaList, useMe } from '../lib/cache.ts'
import { APP_STAGE, APP_VERSION_LABEL, useHasUnseenChangelog } from '../lib/changelog.ts'
import {
  deleteAvatarPhoto,
  MENU_IMAGE_ACCEPT,
  uploadAvatarPhoto,
} from '../lib/image-upload.ts'
import { tgHapticImpact } from '../lib/telegram.ts'
import { useToast } from '../lib/toast-context.ts'
import {
  IconCamera,
  IconChevronRight,
  IconHelpCircle,
  IconLoader,
  IconLogOut,
  IconSchool,
  IconSend,
  IconSettings,
  IconSparkles,
  IconTelegram,
  IconTrash,
} from '../components/Icons.tsx'

/** R1「我的」: profile + default area + pickup points + verification + settings entry. */
export function ProfilePage() {
  const { t, i18n } = useTranslation(['settings', 'feed', 'requests'])
  const { data: session } = useSession()
  const me = useMe()
  const areas = useAreaList()
  const navigate = useNavigate()
  const hasUnseenChangelog = useHasUnseenChangelog()
  const { toast } = useToast()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [avatarBusy, setAvatarBusy] = useState(false)

  if (!session?.user) return null

  const primarySchool = me.data?.schools?.[0] ?? null
  const name = session.user.name ?? ''
  const avatarUrl = me.data?.user?.avatarUrl ?? null
  const bio = me.data?.user?.bio ?? null

  function refreshAvatarCaches() {
    invalidateCache('/api/me')
    invalidateCache('/api/posts/feed')
    invalidateCache('/api/orders/mine')
    invalidateCache('/api/chat/inbox')
    invalidateCache('/api/users/')
  }

  async function handleAvatarSelect(file: File | undefined) {
    if (!file || avatarBusy) return
    setAvatarBusy(true)
    tgHapticImpact('light')
    try {
      await uploadAvatarPhoto(file)
      refreshAvatarCaches()
      toast(t('settings:profile.avatarUpdated'))
    } catch {
      toast(t('settings:profile.avatarError'))
    } finally {
      setAvatarBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleAvatarRemove() {
    if (!avatarUrl || avatarBusy) return
    setAvatarBusy(true)
    tgHapticImpact('light')
    try {
      await deleteAvatarPhoto()
      refreshAvatarCaches()
      toast(t('settings:profile.avatarRemoved'))
    } catch {
      toast(t('settings:profile.avatarError'))
    } finally {
      setAvatarBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5 animate-fw-fade-up">
      {/* Identity Header Card */}
      <section className="flex items-start gap-4 rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
        <div className="relative shrink-0">
          <button
            type="button"
            disabled={avatarBusy}
            onClick={() => fileInputRef.current?.click()}
            aria-label={t('settings:profile.avatarUpload')}
            className="group relative block cursor-pointer rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 disabled:cursor-wait"
          >
            <UserAvatar
              name={name || 'U'}
              avatarUrl={avatarUrl}
              size="xl"
              shape="squircle"
            />
            <span
              className={`absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-stone-900 text-white shadow-xs transition group-hover:bg-orange-600 dark:border-stone-900 ${
                avatarBusy ? 'opacity-100' : ''
              }`}
            >
              {avatarBusy ? (
                <IconLoader size={12} className="animate-spin" />
              ) : (
                <IconCamera size={12} />
              )}
            </span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept={MENU_IMAGE_ACCEPT}
            className="hidden"
            onChange={(e) => void handleAvatarSelect(e.target.files?.[0])}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="truncate text-lg font-extrabold text-stone-900">{name}</h1>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={avatarBusy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-bold text-stone-700 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 disabled:opacity-50"
              >
                <IconCamera size={12} />
                {avatarBusy
                  ? t('settings:profile.avatarUploading')
                  : t('settings:profile.avatarUpload')}
              </button>
              {avatarUrl && (
                <button
                  type="button"
                  disabled={avatarBusy}
                  onClick={() => void handleAvatarRemove()}
                  aria-label={t('settings:profile.avatarRemove')}
                  className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-500 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                >
                  <IconTrash size={11} />
                  {t('settings:profile.avatarRemove')}
                </button>
              )}
            </div>
          </div>
          {session.user.email.endsWith('@telegram.foodwho.invalid') ? (
            <p className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400">
              <IconTelegram size={12} />
              {me.data?.telegram?.username ? `@${me.data.telegram.username}` : 'Telegram Mini App'}
            </p>
          ) : (
            <p className="truncate text-xs text-stone-500">{session.user.email}</p>
          )}
          {bio && (
            <p className="mt-1.5 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
              {bio}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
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
            key={me.data ? `loaded:${me.data.user.bio ?? ''}:${me.data.prefs.defaultArea ?? ''}` : 'loading'}
            initial={{
              name,
              bio,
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
