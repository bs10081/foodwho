import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { api, type ProfilePatch } from '../lib/api.ts'
import { invalidateCache } from '../lib/cache.ts'
import { rememberLang, type AppLang, SUPPORTED_LANGS } from '../i18n/index.ts'
import { useToast } from '../lib/toast-context.ts'

export function ProfileForm(props: {
  initial: {
    name: string
    bio?: string | null
    lang: string
    notifyEmail: boolean
    defaultArea?: string | null
  }
  suggestedAreas?: string[]
  onSaved?: () => void
}) {
  const { t, i18n } = useTranslation('settings')
  const { toast } = useToast()
  const [name, setName] = useState(props.initial.name)
  const [bio, setBio] = useState(props.initial.bio ?? '')
  const [defaultArea, setDefaultArea] = useState(props.initial.defaultArea ?? '')
  const [lang, setLang] = useState(props.initial.lang)
  const [notifyEmail, setNotifyEmail] = useState(props.initial.notifyEmail)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setStatus('saving')
    try {
      const body: ProfilePatch = {
        name,
        bio: bio.trim() || null,
        lang: (SUPPORTED_LANGS as readonly string[]).includes(lang)
          ? (lang as AppLang)
          : 'zh-TW',
        notifyEmail,
        defaultArea: defaultArea.trim() || null,
      }
      await api('/api/me', { method: 'PATCH', body })
      invalidateCache('/api/me')
      invalidateCache('/api/users/')
      if (body.lang && body.lang !== i18n.language) {
        void i18n.changeLanguage(body.lang)
      }
      rememberLang(body.lang ?? 'zh-TW')
      setStatus('saved')
      toast(t('profile.saved'))
      props.onSaved?.()
    } catch {
      setStatus('error')
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <label className="block">
        <span className="text-xs font-bold text-stone-700">{t('profile.name')}</span>
        <input
          value={name}
          required
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-base sm:text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
        />
      </label>

      <label className="block">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-stone-700">{t('profile.bio')}</span>
          <span className="text-[11px] tabular-nums text-stone-400">{bio.length}/160</span>
        </div>
        <textarea
          value={bio}
          maxLength={160}
          rows={2}
          onChange={(e) => setBio(e.target.value)}
          placeholder={t('profile.bioPlaceholder')}
          className="mt-1.5 w-full resize-none rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-base sm:text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
        />
      </label>

      <label className="block">
        <span className="text-xs font-bold text-stone-700">{t('profile.defaultArea')}</span>
        <input
          value={defaultArea}
          list="profile-areas"
          maxLength={40}
          onChange={(e) => setDefaultArea(e.target.value)}
          placeholder={t('profile.defaultAreaPlaceholder')}
          className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-base sm:text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20"
        />
        <datalist id="profile-areas">
          {(props.suggestedAreas ?? []).map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </label>

      <label className="block">
        <span className="text-xs font-bold text-stone-700">{t('profile.lang')}</span>
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-base sm:text-sm focus:border-orange-500 focus:outline-none"
        >
          {SUPPORTED_LANGS.map((code) => (
            <option key={code} value={code}>
              {code === 'zh-TW' ? '繁體中文' : 'English'}
            </option>
          ))}
        </select>
      </label>

      <label className="flex cursor-pointer items-center gap-2.5 text-sm text-stone-700">
        <input
          type="checkbox"
          checked={notifyEmail}
          onChange={(e) => setNotifyEmail(e.target.checked)}
          className="h-4 w-4 accent-orange-600"
        />
        {t('profile.notifyEmail')}
      </label>

      <button
        type="submit"
        disabled={status === 'saving'}
        className="cursor-pointer rounded-xl bg-orange-600 px-5 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-orange-700 disabled:opacity-50"
      >
        {t('profile.save')}
      </button>

      {status === 'error' && (
        <p className="text-xs font-medium text-red-700">{t('errors:generic', 'Error')}</p>
      )}
    </form>
  )
}
