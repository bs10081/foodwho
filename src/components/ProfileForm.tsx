import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { api, type ProfilePatch } from '../lib/api.ts'
import { rememberLang, type AppLang, SUPPORTED_LANGS } from '../i18n/index.ts'

// The lab-affiliation field was removed (2026-11-02, PM: unnecessary for the
// open marketplace). user.labId stays in the schema untouched - legacy values
// simply stop being edited anywhere; post community tags remain separate.
export function ProfileForm(props: {
  initial: {
    name: string
    lang: string
    notifyEmail: boolean
    defaultArea?: string | null
  }
  suggestedAreas?: string[]
  onSaved?: () => void
}) {
  const { t, i18n } = useTranslation('settings')
  const [name, setName] = useState(props.initial.name)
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
        lang: (SUPPORTED_LANGS as readonly string[]).includes(lang)
          ? (lang as AppLang)
          : 'zh-TW',
        notifyEmail,
        defaultArea: defaultArea.trim() || null,
      }
      await api('/api/me', { method: 'PATCH', body })
      if (body.lang && body.lang !== i18n.language) {
        void i18n.changeLanguage(body.lang)
      }
      rememberLang(body.lang ?? 'zh-TW')
      setStatus('saved')
      props.onSaved?.()
    } catch {
      setStatus('error')
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <label className="block">
        <span className="text-sm font-medium">{t('profile.name')}</span>
        <input
          value={name}
          required
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
        />
      </label>

      <label className="block">
        <span className="text-sm font-medium">{t('profile.defaultArea')}</span>
        <input
          value={defaultArea}
          list="profile-areas"
          maxLength={40}
          onChange={(e) => setDefaultArea(e.target.value)}
          placeholder={t('profile.defaultAreaPlaceholder')}
          className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
        />
        <datalist id="profile-areas">
          {(props.suggestedAreas ?? []).map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </label>

      <label className="block">
        <span className="text-sm font-medium">{t('profile.lang')}</span>
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
        >
          {SUPPORTED_LANGS.map((code) => (
            <option key={code} value={code}>
              {code === 'zh-TW' ? '繁體中文' : 'English'}
            </option>
          ))}
        </select>
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={notifyEmail}
          onChange={(e) => setNotifyEmail(e.target.checked)}
        />
        {t('profile.notifyEmail')}
      </label>

      <button
        type="submit"
        disabled={status === 'saving'}
        className="cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
      >
        {t('profile.save')}
      </button>

      {status === 'saved' && (
        <p className="text-sm text-emerald-700">{t('profile.saved')}</p>
      )}
      {status === 'error' && (
        <p className="text-sm text-red-700">{t('errors:generic', 'Error')}</p>
      )}
    </form>
  )
}
