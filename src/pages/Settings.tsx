import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { AgentConnectCard } from '../components/AgentConnectCard.tsx'
import { ContactPaymentSettings } from '../components/ContactPaymentSettings.tsx'
import { ProfileForm } from '../components/ProfileForm.tsx'
import { api, ApiError, type SmtpSettings } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { invalidateCache, useMe } from '../lib/cache.ts'
import { setAutoTranslate, useAutoTranslate } from '../lib/translate.ts'
import {
  isTelegramMiniApp,
  tgHapticSelection,
  tgOpenExternalLink,
} from '../lib/telegram.ts'
import { useTheme, type ThemePreference } from '../lib/theme.ts'
import { APP_STAGE, APP_VERSION_LABEL, useHasUnseenChangelog } from '../lib/changelog.ts'
import {
  IconBell,
  IconCheckCircle,
  IconChevronRight,
  IconExternalLink,
  IconLanguages,
  IconMonitor,
  IconMoon,
  IconSettings,
  IconShield,
  IconSparkles,
  IconSun,
  IconTelegram,
  IconUnlink,
  IconZap,
} from '../components/Icons.tsx'

export function SettingsPage() {
  const { t } = useTranslation('settings')
  const { data: session } = useSession()
  const me = useMe()
  const isAdmin = Boolean(me.data?.isAdmin)

  if (!session?.user) return null

  return (
    <div className="mx-auto max-w-2xl space-y-5 animate-fw-fade-up">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400">
            <IconSettings size={18} />
          </span>
          <h1 className="text-xl font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
            {t('title')}
          </h1>
        </div>
        {isAdmin && (
          <Link
            to="/admin"
            className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white"
          >
            <IconShield size={14} />
            {t('admin.title')}
            <IconChevronRight size={14} />
          </Link>
        )}
      </div>

      <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
        <div className="max-w-md">
          <ProfileForm
            initial={{
              name: session.user.name ?? '',
              lang: session.user.lang ?? 'zh-TW',
              notifyEmail: session.user.notifyEmail ?? true,
            }}
          />
        </div>
      </section>

      <AppearancePanel />

      <ContactPaymentSettings />

      <TelegramPanel />

      <AgentConnectCard mode="full" />

      <TranslationPanel />

      {!isTelegramMiniApp() && <PushPanel />}

      <SmtpPanel />

      <AdminReportsPanel />

      <AboutVersionPanel />
    </div>
  )
}

function AboutVersionPanel() {
  const { t } = useTranslation('common')
  const hasUnseen = useHasUnseenChangelog()

  return (
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300">
          <IconSparkles size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-stone-900">{t('changelog.aboutTitle')}</h2>
            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-bold text-stone-700 tabular-nums dark:bg-stone-800 dark:text-stone-200">
              {APP_VERSION_LABEL}
            </span>
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-extrabold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              {APP_STAGE}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-stone-500">
            {t('changelog.aboutVersion', { version: APP_VERSION_LABEL })}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('changelog.betaNotice')}</p>
          <Link
            to="/changelog"
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2 text-xs font-bold text-amber-900 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25"
          >
            {t('changelog.viewChangelog')}
            {hasUnseen && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-orange-600 dark:bg-orange-400"
                aria-label={t('changelog.newDotLabel')}
              />
            )}
            <IconChevronRight size={13} />
          </Link>
        </div>
      </div>
    </section>
  )
}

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
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-stone-900">{t('adminReports.title')}</h2>
        <Link
          to="/admin"
          className="inline-flex items-center gap-1 text-xs font-bold text-orange-600 hover:text-orange-700"
        >
          {t('admin.openConsole')}
          <IconChevronRight size={13} />
        </Link>
      </div>
      <ul className="mt-3 space-y-2">
        {rows.slice(0, 5).map((r) => (
          <li key={r.id} className="rounded-2xl border border-stone-100 bg-stone-50/70 p-3 text-sm">
            <span className="font-bold text-stone-800">
              {t(r.kind === 'post' ? 'adminReports.post' : 'adminReports.user')}
            </span>{' '}
            <span className="text-stone-600">{r.target_label ?? r.target_id}</span>
            <div className="mt-1 text-xs text-stone-500">
              {t('adminReports.by', { name: r.reporter_name })} ·{' '}
              {new Date(r.created_at).toLocaleString()}
            </div>
            {r.reason && <div className="mt-1 text-xs text-stone-700">{r.reason}</div>}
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
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <h2 className="text-sm font-bold text-stone-900">{t('smtp.title')}</h2>
      <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('smtp.transportNote')}</p>
      {!smtp?.configured && (
        <p className="mt-1 text-xs font-medium text-amber-700">{t('smtp.notConfigured')}</p>
      )}

      <form onSubmit={save} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block min-w-0 sm:col-span-2">
          <span className="text-xs font-bold text-stone-700">{t('smtp.host')}</span>
          <input
            value={host}
            required
            onChange={(e) => setHost(e.target.value)}
            className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
          />
        </label>
        <label className="block min-w-0">
          <span className="text-xs font-bold text-stone-700">{t('smtp.port')}</span>
          <input
            value={port}
            required
            onChange={(e) => setPort(e.target.value)}
            className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <label className="flex items-end gap-2 pb-1.5 text-xs text-stone-700">
          <input
            type="checkbox"
            checked={secure}
            onChange={(e) => setSecure(e.target.checked)}
            className="accent-orange-600"
          />
          {t('smtp.secure')}
        </label>
        <label className="block min-w-0">
          <span className="text-xs font-bold text-stone-700">{t('smtp.username')}</span>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <label className="block min-w-0">
          <span className="text-xs font-bold text-stone-700">{t('smtp.from')}</span>
          <input
            value={from}
            required
            onChange={(e) => setFrom(e.target.value)}
            className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>
        <label className="block min-w-0 sm:col-span-2">
          <span className="text-xs font-bold text-stone-700">
            {t('smtp.password')}
            {smtp?.hasPassword ? ` — ${t('smtp.passwordSet')}` : ''}
          </span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
          />
        </label>

        <div className="flex flex-wrap gap-2.5 pt-1 sm:col-span-2">
          <button
            type="submit"
            className="cursor-pointer rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700"
          >
            {t('smtp.save')}
          </button>
          <button
            type="button"
            onClick={test}
            className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            {t('smtp.test')}
          </button>
        </div>
      </form>

      {msg && (
        <p
          className={
            msg.kind === 'ok'
              ? 'mt-3 text-xs font-semibold text-emerald-700'
              : 'mt-3 text-xs font-semibold text-red-700'
          }
        >
          {msg.text}
        </p>
      )}
    </section>
  )
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i)
  return outputArray
}

function AppearancePanel() {
  const { t } = useTranslation('settings')
  const { preference, setPreference } = useTheme()

  const options: { value: ThemePreference; labelKey: string; icon: typeof IconSun }[] = [
    { value: 'system', labelKey: 'appearance.system', icon: IconMonitor },
    { value: 'light', labelKey: 'appearance.light', icon: IconSun },
    { value: 'dark', labelKey: 'appearance.dark', icon: IconMoon },
  ]

  return (
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs dark:border-stone-800 dark:bg-stone-900">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300">
          <IconMoon size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-stone-900 dark:text-stone-100">
            {t('appearance.title')}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
            {t('appearance.note')}
          </p>
          <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-2xl bg-stone-100 p-1 dark:bg-stone-800">
            {options.map((opt) => {
              const IconComp = opt.icon
              const active = preference === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    tgHapticSelection()
                    setPreference(opt.value)
                  }}
                  className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold transition active:scale-[0.98] ${
                    active
                      ? 'bg-white text-stone-900 shadow-xs dark:bg-stone-700 dark:text-white'
                      : 'text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
                  }`}
                >
                  <IconComp size={14} />
                  <span>{t(opt.labelKey)}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}

type TelegramStatusRes = {
  configured: boolean
  botUsername: string
  linked: boolean
  username: string | null
  firstName: string | null
  hasBotChat: boolean
  notifyEnabled: boolean
  groupClaimMode: 'quick' | 'confirm'
  isSyntheticAccount: boolean
}

function TelegramPanel() {
  const { t } = useTranslation('settings')
  const [status, setStatus] = useState<TelegramStatusRes | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => {
    api<TelegramStatusRes>('/api/telegram/status')
      .then((r) => setStatus(r))
      .catch(() => setStatus(null))
  }, [])

  async function startLink() {
    setBusy(true)
    setMsg(null)
    try {
      const r = await api<{ deepLink: string }>('/api/telegram/link/start', { method: 'POST' })
      tgOpenExternalLink(r.deepLink)
    } catch {
      setMsg(t('telegram.failed'))
    } finally {
      setBusy(false)
    }
  }

  async function updatePrefs(patch: {
    notifyEnabled?: boolean
    groupClaimMode?: 'quick' | 'confirm'
  }) {
    if (!status) return
    const prev = status
    // Optimistic 0ms update
    setStatus({ ...status, ...patch })
    setMsg(null)
    tgHapticSelection()
    try {
      await api('/api/telegram/prefs', { method: 'PATCH', body: patch })
      invalidateCache('/api/me')
      setMsg(t('telegram.saved'))
    } catch {
      setStatus(prev)
      setMsg(t('telegram.failed'))
    }
  }

  async function unlink() {
    setBusy(true)
    setMsg(null)
    try {
      await api('/api/telegram/link', { method: 'DELETE' })
      setStatus((s) => (s ? { ...s, linked: false, username: null, firstName: null } : s))
      invalidateCache('/api/me')
      setMsg(t('telegram.unlinked'))
    } catch (err) {
      if (err instanceof ApiError && err.code === 'synthetic_account_cannot_unlink') {
        setMsg(t('telegram.cannotUnlinkSynthetic'))
      } else {
        setMsg(t('telegram.failed'))
      }
    } finally {
      setBusy(false)
    }
  }

  if (!status) return null
  const bot = status.botUsername || 'foodwho_bot'
  const tgLabel = status.username
    ? `@${status.username}`
    : status.firstName || 'Telegram'

  return (
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs dark:border-stone-800 dark:bg-stone-900">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300">
          <IconTelegram size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-stone-900 dark:text-stone-100">
              {t('telegram.title')}
            </h2>
            {status.linked && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                <IconCheckCircle size={12} />
                {tgLabel}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
            {t('telegram.note', { bot })}
          </p>

          {!status.configured ? (
            <p className="mt-2.5 text-xs font-medium text-amber-700 dark:text-amber-300">
              {t('telegram.notConfigured')}
            </p>
          ) : !status.linked ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void startLink()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-sky-700 active:scale-[0.98] disabled:opacity-50"
              >
                <IconTelegram size={14} />
                {busy ? t('telegram.connecting') : t('telegram.connectBtn')}
              </button>
            </div>
          ) : (
            <div className="mt-3.5 space-y-3">
              {/* Notification switch */}
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5 dark:border-stone-800 dark:bg-stone-800/60">
                <span className="text-xs font-bold text-stone-800 dark:text-stone-200">
                  {t('telegram.notifyLabel')}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={status.notifyEnabled}
                  onClick={() => void updatePrefs({ notifyEnabled: !status.notifyEnabled })}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                    status.notifyEnabled ? 'bg-sky-600' : 'bg-stone-300 dark:bg-stone-600'
                  }`}
                >
                  <span
                    className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
                      status.notifyEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              {/* User-selectable Group Errand Claim Mode (A vs B) */}
              <div className="rounded-2xl border border-stone-200/80 bg-stone-50/60 p-3.5 dark:border-stone-800 dark:bg-stone-800/50">
                <div className="text-xs font-bold text-stone-900 dark:text-stone-100">
                  {t('telegram.claimModeTitle')}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-stone-500 dark:text-stone-400">
                  {t('telegram.claimModeHint')}
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => void updatePrefs({ groupClaimMode: 'quick' })}
                    className={`cursor-pointer rounded-xl border p-3 text-left transition active:scale-[0.99] ${
                      status.groupClaimMode === 'quick'
                        ? 'border-orange-500 bg-orange-50/80 ring-1 ring-orange-500/30 dark:border-orange-400 dark:bg-orange-500/15'
                        : 'border-stone-200 bg-white hover:border-stone-300 dark:border-stone-700 dark:bg-stone-900'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-stone-900 dark:text-stone-100">
                      <IconZap size={14} className="text-orange-600 dark:text-orange-400" />
                      {t('telegram.claimQuick')}
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-stone-500 dark:text-stone-400">
                      {t('telegram.claimQuickDesc')}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => void updatePrefs({ groupClaimMode: 'confirm' })}
                    className={`cursor-pointer rounded-xl border p-3 text-left transition active:scale-[0.99] ${
                      status.groupClaimMode === 'confirm'
                        ? 'border-sky-500 bg-sky-50/80 ring-1 ring-sky-500/30 dark:border-sky-400 dark:bg-sky-500/15'
                        : 'border-stone-200 bg-white hover:border-stone-300 dark:border-stone-700 dark:bg-stone-900'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-stone-900 dark:text-stone-100">
                      <IconShield size={14} className="text-sky-600 dark:text-sky-400" />
                      {t('telegram.claimConfirm')}
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-stone-500 dark:text-stone-400">
                      {t('telegram.claimConfirmDesc')}
                    </p>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => tgOpenExternalLink(`https://t.me/${bot}`)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                >
                  <IconExternalLink size={13} />
                  {t('telegram.openBotBtn', { bot })}
                </button>
                {!status.isSyntheticAccount && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void unlink()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-500/30 dark:bg-stone-900 dark:text-red-400"
                  >
                    <IconUnlink size={13} />
                    {t('telegram.unlinkBtn')}
                  </button>
                )}
              </div>
            </div>
          )}

          {msg && <p className="mt-2.5 text-xs font-medium text-stone-600 dark:text-stone-300">{msg}</p>}
        </div>
      </div>
    </section>
  )
}

function TranslationPanel() {
  const { t } = useTranslation('settings')
  const autoOn = useAutoTranslate()

  return (
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-600">
          <IconLanguages size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-stone-900">{t('translation.title')}</h2>
            <button
              type="button"
              role="switch"
              aria-checked={autoOn}
              onClick={() => void setAutoTranslate(!autoOn, true)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                autoOn ? 'bg-sky-600' : 'bg-stone-300'
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
                  autoOn ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('translation.note')}</p>
          <p className="mt-2 text-xs font-semibold text-sky-700">
            {autoOn ? t('translation.statusAuto') : t('translation.statusManual')}
          </p>
        </div>
      </div>
    </section>
  )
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
    <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-orange-50 text-orange-600">
          <IconBell size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-stone-900">{t('push.title')}</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('push.note')}</p>
          <button
            type="button"
            onClick={() => (subscribed ? disable() : enable())}
            disabled={busy}
            className={
              subscribed
                ? 'mt-3 cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50'
                : 'mt-3 cursor-pointer rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-orange-700 disabled:opacity-50'
            }
          >
            {subscribed ? t('push.disable') : t('push.enable')}
          </button>
          {msg && <p className="mt-2 text-xs font-medium text-stone-600">{msg}</p>}
        </div>
      </div>
    </section>
  )
}
