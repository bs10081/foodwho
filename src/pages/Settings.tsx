import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { ProfileForm } from '../components/ProfileForm.tsx'
import { api, ApiError, type SmtpSettings } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'

export function SettingsPage() {
  const { t } = useTranslation('settings')
  const { data: session } = useSession()
  const [isAdmin, setIsAdmin] = useState(false)
  useEffect(() => {
    if (!session?.user) return
    api<{ isAdmin?: boolean }>('/api/me')
      .then((r) => setIsAdmin(Boolean(r.isAdmin)))
      .catch(() => setIsAdmin(false))
  }, [session?.user])
  if (!session?.user) return null

  return (
    <div className="space-y-8">
      <section>
        <h1 className="text-xl font-bold">{t('title')}</h1>
        {isAdmin && (
          <a
            href="/admin"
            className="mt-2 inline-block text-sm text-orange-700 underline underline-offset-2"
          >
            {t('admin.title')} →
          </a>
        )}
        <div className="mt-4 max-w-sm">
          <ProfileForm
            initial={{
              name: session.user.name ?? '',
              lang: session.user.lang ?? 'zh-TW',
              notifyEmail: session.user.notifyEmail ?? true,
            }}
          />
        </div>
      </section>

      <SmtpPanel />

      <PushPanel />

      <AdminReportsPanel />
    </div>
  )
}

/**
 * R1.5 admin-only, READ-ONLY list of user reports. Hidden for everyone
 * else (the endpoint is requireAdmin; a 403 renders nothing).
 */
type ReportRow = {
  id: string
  kind: 'post' | 'user'
  target_id: string
  reason: string | null
  created_at: number
  reporter_name: string
  target_label: string | null
}

function AdminReportsPanel() {
  const { t } = useTranslation('settings')
  const [rows, setRows] = useState<ReportRow[] | null>(null)

  useEffect(() => {
    api<{ reports: ReportRow[] }>('/api/guardrails/reports')
      .then((r) => setRows(r.reports))
      .catch(() => setRows(null))
  }, [])

  if (rows === null || rows.length === 0) return null
  return (
    <section>
      <h2 className="text-lg font-semibold">{t('adminReports.title')}</h2>
      <ul className="mt-3 space-y-2">
        {rows.map((r) => (
          <li key={r.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
            <span className="font-semibold">
              {t(r.kind === 'post' ? 'adminReports.post' : 'adminReports.user')}
            </span>{' '}
            <span className="text-stone-600">{r.target_label ?? r.target_id}</span>
            <div className="mt-1 text-xs text-stone-500">
              {t('adminReports.by', { name: r.reporter_name })} ·{' '}
              {new Date(r.created_at).toLocaleString()}
            </div>
            {r.reason && <div className="mt-1 text-stone-700">{r.reason}</div>}
          </li>
        ))}
      </ul>
    </section>
  )
}

function SmtpPanel() {
  const { t } = useTranslation('settings')
  const [smtp, setSmtp] = useState<SmtpSettings | null>(null)
  const [forbidden, setForbidden] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const [host, setHost] = useState('')
  const [port, setPort] = useState('465')
  const [secure, setSecure] = useState(true)
  const [username, setUsername] = useState('')
  const [from, setFrom] = useState('')
  const [password, setPassword] = useState('')

  useEffect(() => {
    api<{ smtp: SmtpSettings }>('/api/admin/settings/smtp')
      .then((r) => {
        setSmtp(r.smtp)
        if (r.smtp.configured) {
          setHost(r.smtp.host ?? '')
          setPort(String(r.smtp.port ?? 465))
          setSecure(Boolean(r.smtp.secure))
          setUsername(r.smtp.username ?? '')
          setFrom(r.smtp.from ?? '')
        }
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 403) setForbidden(true)
      })
  }, [])

  async function save(e: FormEvent) {
    e.preventDefault()
    setMsg(null)
    try {
      await api('/api/admin/settings/smtp', {
        method: 'PUT',
        body: {
          host,
          port: Number(port),
          secure,
          username,
          from,
          ...(password ? { password } : {}),
        },
      })
      setMsg({ kind: 'ok', text: t('smtp.saved') })
      setPassword('')
    } catch (err) {
      setMsg({ kind: 'err', text: String(err) })
    }
  }

  async function test() {
    setMsg(null)
    try {
      const r = await api<{ sentTo: string }>('/api/admin/settings/smtp/test', {
        method: 'POST',
      })
      setMsg({ kind: 'ok', text: t('smtp.testOk', { email: r.sentTo }) })
    } catch (err) {
      setMsg({ kind: 'err', text: t('smtp.testFail', { error: String(err) }) })
    }
  }

  if (forbidden) return null

  return (
    <section className="rounded-lg border border-stone-200 bg-white p-5">
      <h2 className="text-base font-semibold">{t('smtp.title')}</h2>
      <p className="mt-1 text-sm text-stone-500">{t('smtp.transportNote')}</p>
      {!smtp?.configured && (
        <p className="mt-1 text-sm text-stone-500">{t('smtp.notConfigured')}</p>
      )}

      <form onSubmit={save} className="mt-4 grid grid-cols-2 gap-3">
        <label className="col-span-2 block">
          <span className="text-sm font-medium">{t('smtp.host')}</span>
          <input
            value={host}
            required
            onChange={(e) => setHost(e.target.value)}
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <label className="block">
          <span className="text-sm font-medium">{t('smtp.port')}</span>
          <input
            value={port}
            required
            onChange={(e) => setPort(e.target.value)}
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <label className="flex items-end gap-2 pb-1 text-sm">
          <input
            type="checkbox"
            checked={secure}
            onChange={(e) => setSecure(e.target.checked)}
          />
          {t('smtp.secure')}
        </label>
        <label className="block">
          <span className="text-sm font-medium">{t('smtp.username')}</span>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <label className="block">
          <span className="text-sm font-medium">{t('smtp.from')}</span>
          <input
            value={from}
            required
            onChange={(e) => setFrom(e.target.value)}
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <label className="col-span-2 block">
          <span className="text-sm font-medium">
            {t('smtp.password')}
            {smtp?.hasPassword ? ` — ${t('smtp.passwordSet')}` : ''}
          </span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>

        <div className="col-span-2 flex gap-3">
          <button
            type="submit"
            className="cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700"
          >
            {t('smtp.save')}
          </button>
          <button
            type="button"
            onClick={test}
            className="cursor-pointer rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium hover:bg-stone-50"
          >
            {t('smtp.test')}
          </button>
        </div>
      </form>

      {msg && (
        <p
          className={
            msg.kind === 'ok'
              ? 'mt-3 text-sm text-emerald-700'
              : 'mt-3 text-sm text-red-700'
          }
        >
          {msg.text}
        </p>
      )}
    </section>
  )
}

/** R3 Phase 4: Web Push opt-in. Best-effort acceleration on top of email. */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i)
  return outputArray
}

function PushPanel() {
  const { t } = useTranslation('settings')
  const [supported, setSupported] = useState(false)
  const [subscribed, setSubscribed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => {
    async function check() {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        setSupported(false)
        return
      }
      setSupported(true)
      try {
        const reg = await navigator.serviceWorker.getRegistration()
        if (reg) {
          const sub = await reg.pushManager.getSubscription()
          setSubscribed(!!sub)
        }
      } catch {
        /* ignore */
      }
    }
    void check()
  }, [])

  async function enable() {
    setBusy(true)
    setMsg(null)
    try {
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        setMsg(t('push.denied'))
        return
      }
      const { publicKey } = await api<{ publicKey: string | null }>('/api/push/key')
      if (!publicKey) {
        setMsg(t('push.notConfigured'))
        return
      }
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      })
      const json = sub.toJSON()
      await api('/api/push/subscribe', {
        method: 'POST',
        body: {
          endpoint: json.endpoint,
          keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
        },
      })
      setSubscribed(true)
      setMsg(t('push.enabled'))
    } catch {
      setMsg(t('push.failed'))
    } finally {
      setBusy(false)
    }
  }

  async function disable() {
    setBusy(true)
    setMsg(null)
    try {
      const reg = await navigator.serviceWorker.getRegistration()
      const sub = await reg?.pushManager.getSubscription()
      if (sub) {
        await api('/api/push/subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } })
        await sub.unsubscribe()
      }
      setSubscribed(false)
      setMsg(t('push.disabled'))
    } catch {
      setMsg(t('push.failed'))
    } finally {
      setBusy(false)
    }
  }

  if (!supported) return null
  return (
    <section className="rounded-lg border border-stone-200 bg-white p-5">
      <h2 className="text-base font-semibold">{t('push.title')}</h2>
      <p className="mt-1 text-sm text-stone-500">{t('push.note')}</p>
      <button
        onClick={() => (subscribed ? disable() : enable())}
        disabled={busy}
        className={
          subscribed
            ? 'mt-3 cursor-pointer rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium hover:bg-stone-50 disabled:opacity-50'
            : 'mt-3 cursor-pointer rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50'
        }
      >
        {subscribed ? t('push.disable') : t('push.enable')}
      </button>
      {msg && <p className="mt-2 text-sm text-stone-600">{msg}</p>}
    </section>
  )
}
