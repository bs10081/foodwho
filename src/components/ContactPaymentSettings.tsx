import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { useToast } from '../lib/toast-context.ts'
import { IconChevronDown, IconShield, IconWallet } from './Icons.tsx'

export type ContactPaymentPayload = {
  payment: {
    bankCode?: string
    bankName?: string
    accountNumber?: string
    accountHolder?: string
    payNote?: string
  }
  contact: {
    phone?: string
    lineId?: string
    instagram?: string
    contactNote?: string
  }
  autoSharePayment: boolean
  autoShareContact: boolean
  hasPayment: boolean
  hasContact: boolean
  updatedAt: number | null
}

const TAIWAN_BANKS: { code: string; name: string }[] = [
  { code: '700', name: '中華郵政' },
  { code: '822', name: '中國信託' },
  { code: '013', name: '國泰世華' },
  { code: '808', name: '玉山銀行' },
  { code: '012', name: '台北富邦' },
  { code: '812', name: '台新銀行' },
  { code: '004', name: '臺灣銀行' },
  { code: '007', name: '第一銀行' },
  { code: '008', name: '華南銀行' },
  { code: '009', name: '彰化銀行' },
  { code: '006', name: '合作金庫' },
  { code: '005', name: '土地銀行' },
  { code: '017', name: '兆豐銀行' },
  { code: '824', name: '連線銀行（LINE Bank）' },
]

export function ContactPaymentSettings({
  defaultExpanded = false,
}: {
  defaultExpanded?: boolean
}) {
  const { t } = useTranslation('settings')
  const { toast } = useToast()

  const [expanded, setExpanded] = useState(
    () =>
      defaultExpanded ||
      (typeof window !== 'undefined' && window.location.hash === '#payment-contact'),
  )
  const [loaded, setLoaded] = useState(false)
  const [hasPayment, setHasPayment] = useState(false)
  const [hasContact, setHasContact] = useState(false)

  const [bankCode, setBankCode] = useState('')
  const [bankName, setBankName] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [accountHolder, setAccountHolder] = useState('')
  const [payNote, setPayNote] = useState('')

  const [phone, setPhone] = useState('')
  const [lineId, setLineId] = useState('')
  const [instagram, setInstagram] = useState('')
  const [contactNote, setContactNote] = useState('')

  const [autoSharePayment, setAutoSharePayment] = useState(false)
  const [autoShareContact, setAutoShareContact] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void api<ContactPaymentPayload>('/api/me/contact-payment')
      .then((d) => {
        if (!active) return
        setBankCode(d.payment?.bankCode ?? '')
        setBankName(d.payment?.bankName ?? '')
        setAccountNumber(d.payment?.accountNumber ?? '')
        setAccountHolder(d.payment?.accountHolder ?? '')
        setPayNote(d.payment?.payNote ?? '')
        setPhone(d.contact?.phone ?? '')
        setLineId(d.contact?.lineId ?? '')
        setInstagram(d.contact?.instagram ?? '')
        setContactNote(d.contact?.contactNote ?? '')
        setAutoSharePayment(Boolean(d.autoSharePayment))
        setAutoShareContact(Boolean(d.autoShareContact))
        setHasPayment(Boolean(d.hasPayment))
        setHasContact(Boolean(d.hasContact))
        setLoaded(true)
      })
      .catch(() => {
        if (active) setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [])

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await api<ContactPaymentPayload>('/api/me/contact-payment', {
        method: 'PUT',
        body: {
          payment: {
            bankCode: bankCode.trim(),
            bankName: bankName.trim(),
            accountNumber: accountNumber.trim(),
            accountHolder: accountHolder.trim(),
            payNote: payNote.trim(),
          },
          contact: {
            phone: phone.trim(),
            lineId: lineId.trim(),
            instagram: instagram.trim(),
            contactNote: contactNote.trim(),
          },
          autoSharePayment,
          autoShareContact,
        },
      })
      setHasPayment(Boolean(res.hasPayment))
      setHasContact(Boolean(res.hasContact))
      toast(t('contactPayment.savedToast'))
    } catch {
      setError(t('contactPayment.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  const matchedBankCode = TAIWAN_BANKS.some((b) => b.code === bankCode) ? bankCode : ''

  return (
    <section
      id="payment-contact"
      className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300">
            <IconWallet size={18} />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-stone-900">{t('contactPayment.title')}</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-stone-500">
              {t('contactPayment.subtitle')}
            </p>
            {loaded && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {hasPayment && (
                  <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                    ✓ {t('contactPayment.configuredPayment')}
                  </span>
                )}
                {hasContact && (
                  <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                    ✓ {t('contactPayment.configuredContact')}
                  </span>
                )}
                {!hasPayment && !hasContact && (
                  <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-medium text-stone-500">
                    {t('contactPayment.notConfiguredYet')}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
        >
          {expanded ? t('contactPayment.collapseBtn') : t('contactPayment.expandBtn')}
          <IconChevronDown
            size={13}
            className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {expanded && (
        <form onSubmit={(e) => void save(e)} className="mt-4 space-y-4 border-t border-stone-100 pt-4">
          <div className="flex items-start gap-2 rounded-2xl border border-emerald-200/70 bg-emerald-50/55 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-emerald-950 dark:border-emerald-500/30 dark:bg-emerald-950/25 dark:text-emerald-200">
            <IconShield size={14} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>{t('contactPayment.privacyNote')}</span>
          </div>

          {/* Bank payout section */}
          <div className="space-y-3 rounded-2xl border border-stone-200/80 bg-stone-50/50 p-3.5">
            <h3 className="text-xs font-extrabold text-stone-800">
              {t('contactPayment.paymentHeading')}
            </h3>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="block sm:col-span-2">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.bankSelectLabel')}
                </span>
                <select
                  value={matchedBankCode}
                  onChange={(e) => {
                    const code = e.target.value
                    const found = TAIWAN_BANKS.find((b) => b.code === code)
                    if (found) {
                      setBankCode(found.code)
                      setBankName(found.name)
                    }
                  }}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                >
                  <option value="">{t('contactPayment.bankCustomOption')}</option>
                  {TAIWAN_BANKS.map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.code} {b.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.bankCodeLabel')}
                </span>
                <input
                  value={bankCode}
                  onChange={(e) => setBankCode(e.target.value)}
                  maxLength={10}
                  placeholder={t('contactPayment.bankCodePlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 tabular-nums focus:border-orange-500 focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.bankNameLabel')}
                </span>
                <input
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  maxLength={30}
                  placeholder={t('contactPayment.bankNamePlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.accountNumberLabel')}
                </span>
                <input
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  maxLength={32}
                  inputMode="numeric"
                  placeholder={t('contactPayment.accountNumberPlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 tabular-nums focus:border-orange-500 focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.accountHolderLabel')}
                </span>
                <input
                  value={accountHolder}
                  onChange={(e) => setAccountHolder(e.target.value)}
                  maxLength={40}
                  placeholder={t('contactPayment.accountHolderPlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                />
              </label>

              <label className="block sm:col-span-2">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.payNoteLabel')}
                </span>
                <input
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  maxLength={120}
                  placeholder={t('contactPayment.payNotePlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                />
              </label>
            </div>
          </div>

          {/* Contact handles section */}
          <div className="space-y-3 rounded-2xl border border-stone-200/80 bg-stone-50/50 p-3.5">
            <h3 className="text-xs font-extrabold text-stone-800">
              {t('contactPayment.contactHeading')}
            </h3>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.phoneLabel')}
                </span>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  maxLength={30}
                  type="tel"
                  placeholder={t('contactPayment.phonePlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.lineIdLabel')}
                </span>
                <input
                  value={lineId}
                  onChange={(e) => setLineId(e.target.value)}
                  maxLength={60}
                  placeholder={t('contactPayment.lineIdPlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.instagramLabel')}
                </span>
                <input
                  value={instagram}
                  onChange={(e) => setInstagram(e.target.value)}
                  maxLength={60}
                  placeholder={t('contactPayment.instagramPlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                />
              </label>
              <label className="block sm:col-span-3">
                <span className="text-[11px] font-bold text-stone-600">
                  {t('contactPayment.contactNoteLabel')}
                </span>
                <input
                  value={contactNote}
                  onChange={(e) => setContactNote(e.target.value)}
                  maxLength={120}
                  placeholder={t('contactPayment.contactNotePlaceholder')}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
                />
              </label>
            </div>
          </div>

          {/* Opt-in default switches (default OFF) */}
          <div className="space-y-2.5 text-xs">
            <label className="flex cursor-pointer items-center gap-2.5 text-stone-700">
              <input
                type="checkbox"
                checked={autoSharePayment}
                onChange={(e) => setAutoSharePayment(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-600"
              />
              <span className="font-medium">{t('contactPayment.autoSharePayment')}</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 text-stone-700">
              <input
                type="checkbox"
                checked={autoShareContact}
                onChange={(e) => setAutoShareContact(e.target.checked)}
                className="h-4 w-4 rounded accent-sky-600"
              />
              <span className="font-medium">{t('contactPayment.autoShareContact')}</span>
            </label>
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-red-700">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="cursor-pointer rounded-xl bg-stone-900 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-stone-800 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white"
          >
            {busy ? t('contactPayment.savingBtn') : t('contactPayment.saveBtn')}
          </button>
        </form>
      )}
    </section>
  )
}
