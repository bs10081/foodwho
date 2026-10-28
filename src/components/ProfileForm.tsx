import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { api, ApiError, type Lab, type ProfilePatch } from '../lib/api.ts'
import { rememberLang, type AppLang, SUPPORTED_LANGS } from '../i18n/index.ts'

const NEW_LAB = '__new'

export function ProfileForm(props: {
  initial: {
    name: string
    labId: string | null
    lang: string
    notifyEmail: boolean
    defaultArea?: string | null
  }
  suggestedAreas?: string[]
  onSaved?: () => void
}) {
  const { t, i18n } = useTranslation('settings')
  const [labs, setLabs] = useState<Lab[]>([])
  const [isAdmin, setIsAdmin] = useState(false)
  const [name, setName] = useState(props.initial.name)
  const [labId, setLabId] = useState(props.initial.labId ?? '')
  const [defaultArea, setDefaultArea] = useState(props.initial.defaultArea ?? '')
  const [newLabName, setNewLabName] = useState('')
  const [lang, setLang] = useState(props.initial.lang)
  const [notifyEmail, setNotifyEmail] = useState(props.initial.notifyEmail)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [labError, setLabError] = useState<string | null>(null)

  useEffect(() => {
    api<{ labs: Lab[] }>('/api/labs')
      .then((r) => setLabs(r.labs))
      .catch(() => setLabs([]))
    api<{ isAdmin: boolean }>('/api/me')
      .then((r) => setIsAdmin(r.isAdmin))
      .catch(() => setIsAdmin(false))
  }, [])

  async function createLab(labName: string): Promise<Lab | null> {
    try {
      const lab = await api<Lab & { existed: boolean }>('/api/labs', {
        method: 'POST',
        body: { name: labName },
      })
      setLabs((prev) => (prev.some((l) => l.id === lab.id) ? prev : [...prev, lab]))
      setLabId(lab.id)
      setNewLabName('')
      setLabError(null)
      return lab
    } catch (err) {
      // Non-admins get 403 from POST /api/labs; say so instead of failing silently.
      setLabError(
        err instanceof ApiError && err.status === 403
          ? t('profile.labForbidden')
          : t('profile.labCreateFailed'),
      )
      return null
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setStatus('saving')
    try {
      let finalLabId = labId
      if (finalLabId === NEW_LAB) {
        if (!isAdmin) {
          setLabError(t('profile.labForbidden'))
          setStatus('error')
          return
        }
        finalLabId = newLabName.trim() ? ((await createLab(newLabName.trim()))?.id ?? '') : ''
        if (!finalLabId && newLabName.trim()) {
          setStatus('error')
          return
        }
      }
      const body: ProfilePatch = {
        name,
        labId: finalLabId || null,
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
          {/* Lab creation is admin-only server-side; hide the option unless
              the server reports this user as admin (403 otherwise). */}
          {isAdmin && <option value={NEW_LAB}>{t('profile.labCreate')}</option>}
        </select>
      </label>

      {labError && (
        <p role="alert" className="text-sm text-red-700">
          {labError}
        </p>
      )}

      {labId === NEW_LAB && (
        <div className="flex items-end gap-2">
          <label className="block flex-1">
            <span className="text-sm font-medium">{t('profile.labNewName')}</span>
            <input
              value={newLabName}
              maxLength={40}
              placeholder={t('profile.labNewPlaceholder')}
              onChange={(e) => setNewLabName(e.target.value)}
              className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
            />
          </label>
          <button
            type="button"
            disabled={!newLabName.trim()}
            onClick={() => void createLab(newLabName.trim())}
            className="cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium hover:bg-stone-50 disabled:opacity-50"
          >
            {t('profile.labCreateBtn')}
          </button>
        </div>
      )}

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
