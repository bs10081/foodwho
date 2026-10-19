import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { api, type Lab, type ProfilePatch } from '../lib/api.ts'
import { rememberLang, type AppLang, SUPPORTED_LANGS } from '../i18n/index.ts'

export function ProfileForm(props: {
  initial: {
    name: string
    labId: string | null
    lang: string
    notifyEmail: boolean
  }
  onSaved?: () => void
}) {
  const { t, i18n } = useTranslation('settings')
  const [labs, setLabs] = useState<Lab[]>([])
  const [name, setName] = useState(props.initial.name)
  const [labId, setLabId] = useState(props.initial.labId ?? '')
  const [lang, setLang] = useState(props.initial.lang)
  const [notifyEmail, setNotifyEmail] = useState(props.initial.notifyEmail)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  useEffect(() => {
    api<{ labs: Lab[] }>('/api/labs')
      .then((r) => setLabs(r.labs))
      .catch(() => setLabs([]))
  }, [])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setStatus('saving')
    try {
      const body: ProfilePatch = {
        name,
        labId: labId || null,
        lang: (SUPPORTED_LANGS as readonly string[]).includes(lang)
          ? (lang as AppLang)
          : 'zh-TW',
        notifyEmail,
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
        <span className="text-sm font-medium">{t('profile.lab')}</span>
        <select
          value={labId}
          onChange={(e) => setLabId(e.target.value)}
          className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">{t('profile.labNone')}</option>
          {labs.map((lab) => (
            <option key={lab.id} value={lab.id}>
              {lab.name}
            </option>
          ))}
        </select>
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
