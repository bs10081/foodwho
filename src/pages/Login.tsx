import { useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { authClient } from '../lib/auth-client.ts'

export function LoginPage() {
  const { t } = useTranslation('auth')
  const [params] = useSearchParams()
  const [email, setEmail] = useState('')
  const [state, setState] = useState<
    'idle' | 'sending' | 'sent' | 'error' | 'notConfigured' | 'network'
  >('idle')

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (state === 'sending') return
    setState('sending')
    const next = params.get('next') ?? '/'
    try {
      const { error } = await authClient.signIn.magicLink({
        email,
        callbackURL: next,
        newUserCallbackURL: '/welcome',
        errorCallbackURL: '/login?error=1',
      })
      if (!error) setState('sent')
      else if (error.status === 503 && error.code === 'EMAIL_NOT_CONFIGURED')
        setState('notConfigured')
      else setState('error')
    } catch {
      setState('network')
    }
  }

  return (
    <div className="mx-auto max-w-sm pt-10">
      <h1 className="text-xl font-bold">{t('title')}</h1>
      <p className="mt-2 text-sm text-stone-600">{t('subtitle')}</p>
      {/* R3: encourage school-email registration (more assurance + marked as
          NCNU student / member). */}
      <p className="mt-3 rounded-md bg-indigo-50 p-3 text-xs leading-relaxed text-indigo-900">
        🏫 {t('schoolRegisterNote')}
      </p>

      <form onSubmit={onSubmit} className="mt-6 space-y-4">
        <label className="block">
          <span className="text-sm font-medium">{t('emailLabel')}</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={state === 'sending' || state === 'sent'}
          className="w-full cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          {t('submit')}
        </button>
      </form>

      {params.get('error') && state === 'idle' && (
        <p className="mt-4 text-sm text-red-700">{t('error')}</p>
      )}
      {state === 'sent' && (
        <p
          role="status"
          className="mt-4 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {t('sent')}
        </p>
      )}
      {state === 'error' && (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {t('error')}
        </p>
      )}
      {state === 'network' && (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {t('networkError')}
        </p>
      )}
      {state === 'notConfigured' && (
        <p
          role="alert"
          className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900"
        >
          {t('notConfigured')}
        </p>
      )}
    </div>
  )
}
