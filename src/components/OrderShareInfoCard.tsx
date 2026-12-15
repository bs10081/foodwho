import { useCallback, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api } from '../lib/api.ts'
import { useCachedQuery } from '../lib/cache.ts'
import { copyToClipboard } from '../lib/share.ts'
import { useRealtime } from '../lib/use-realtime.ts'
import { useToast } from '../lib/toast-context.ts'
import { IconCheck, IconCopy, IconShield, IconSmartphone, IconWallet } from './Icons.tsx'

type PaymentProfile = {
  bankCode?: string
  bankName?: string
  accountNumber?: string
  accountHolder?: string
  payNote?: string
}

type ContactProfile = {
  phone?: string
  lineId?: string
  instagram?: string
  contactNote?: string
}

export type OrderShareInfoPayload = {
  orderStatus: string
  viewerRole: 'buyer' | 'runner'
  shareWindowExpired: boolean
  shareClosed: boolean
  mine: {
    hasPayment: boolean
    hasContact: boolean
    autoSharePayment: boolean
    autoShareContact: boolean
    effectivePayment: boolean
    effectiveContact: boolean
  }
  counterparty: {
    name: string
    payment: PaymentProfile | null
    contact: ContactProfile | null
    tokenbarAddress?: string | null
  }
}

function maskAccount(acc: string): string {
  const digits = acc.replace(/\s+/g, '')
  if (digits.length <= 4) return digits
  return `${'•'.repeat(Math.min(8, digits.length - 4))}${digits.slice(-4)}`
}

/**
 * Clean, opt-in per-order payment & contact sharing widget.
 * Keeps UI uncluttered: shows counterparty info ONLY when shared, and gives
 * 1-tap toggle pills to share or immediately revoke your own info.
 */
export function OrderShareInfoCard({
  orderId,
  compact = false,
}: {
  orderId: string
  compact?: boolean
}) {
  const { t } = useTranslation('settings')
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const [revealAccount, setRevealAccount] = useState(false)
  const [needSetup, setNeedSetup] = useState(false)

  const fetcher = useCallback(
    () => api<OrderShareInfoPayload>(`/api/orders/${orderId}/share-info`),
    [orderId],
  )
  const q = useCachedQuery<OrderShareInfoPayload>(`/api/orders/${orderId}/share-info`, fetcher, {
    ttlMs: 15_000,
  })

  useRealtime((ev) => {
    if (
      (ev.scope === 'order' && (!ev.id || ev.id === orderId)) ||
      ev.reason === 'reconnect'
    ) {
      void q.refresh()
    }
  })

  const data = q.data
  if (!data) return null

  const cpPay = data.counterparty.payment
  const cpContact = data.counterparty.contact
  const cpTokenbar = data.counterparty.tokenbarAddress ?? null
  const hasCounterpartyInfo = Boolean(cpPay || cpContact || cpTokenbar)
  const canToggleShare = !data.shareClosed && !data.shareWindowExpired

  async function toggleShare(kind: 'payment' | 'contact') {
    if (!data || busy || !canToggleShare) return
    if (kind === 'payment' && !data.mine.hasPayment) {
      setNeedSetup(true)
      return
    }
    if (kind === 'contact' && !data.mine.hasContact) {
      setNeedSetup(true)
      return
    }
    setNeedSetup(false)
    setBusy(true)
    const nextVal = kind === 'payment' ? !data.mine.effectivePayment : !data.mine.effectiveContact
    try {
      await api(`/api/orders/${orderId}/share-info`, {
        method: 'PUT',
        body: kind === 'payment' ? { sharePayment: nextVal } : { shareContact: nextVal },
      })
      toast(
        nextVal
          ? t('contactPayment.orderCard.sharedToast')
          : t('contactPayment.orderCard.revokedToast'),
      )
      await q.refresh()
    } catch {
      /* non-fatal */
    } finally {
      setBusy(false)
    }
  }

  async function copyText(val: string) {
    const ok = await copyToClipboard(val)
    if (ok) toast(t('contactPayment.orderCard.copiedToast'))
  }

  return (
    <div className={`space-y-2.5 ${compact ? 'text-xs' : 'text-xs'}`}>
      {/* Counterparty shared card (only rendered if counterparty opted in!) */}
      {hasCounterpartyInfo && (
        <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/55 p-3 dark:border-emerald-500/30 dark:bg-emerald-950/25">
          <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-emerald-900 dark:text-emerald-200">
            <IconShield size={13} className="text-emerald-600 dark:text-emerald-400" />
            <span>
              {t('contactPayment.orderCard.counterpartyTitle', {
                name: data.counterparty.name,
              })}
            </span>
          </div>

          {cpPay && (
            <div className="mt-2 rounded-xl border border-emerald-200/70 bg-white/95 p-2.5 dark:border-emerald-500/25 dark:bg-stone-900/90">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-stone-700 dark:text-stone-200">
                  <IconWallet size={12} className="text-emerald-600 dark:text-emerald-400" />
                  {t('contactPayment.orderCard.paymentBadge')}
                  {(cpPay.bankCode || cpPay.bankName) && (
                    <span className="ml-1 font-extrabold text-stone-900 dark:text-stone-50">
                      {[cpPay.bankCode, cpPay.bankName].filter(Boolean).join(' ')}
                    </span>
                  )}
                </span>
                {cpPay.accountNumber && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRevealAccount((v) => !v)}
                      className="cursor-pointer rounded-lg border border-stone-200 px-2 py-0.5 text-[10.5px] font-semibold text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300"
                    >
                      {revealAccount
                        ? t('contactPayment.orderCard.hideFullAccount')
                        : t('contactPayment.orderCard.showFullAccount')}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          cpPay.bankCode
                            ? `${cpPay.bankCode} ${cpPay.accountNumber}`
                            : cpPay.accountNumber!,
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-2 py-0.5 text-[10.5px] font-bold text-white hover:bg-emerald-700"
                    >
                      <IconCopy size={11} />
                      {t('contactPayment.orderCard.copyAccount')}
                    </button>
                  </div>
                )}
              </div>
              {cpPay.accountNumber && (
                <p className="mt-1.5 font-mono text-sm font-extrabold tracking-wide text-stone-900 tabular-nums dark:text-stone-50">
                  {revealAccount ? cpPay.accountNumber : maskAccount(cpPay.accountNumber)}
                </p>
              )}
              {cpPay.accountHolder && (
                <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-300">
                  {cpPay.accountHolder}
                </p>
              )}
              {cpPay.payNote && (
                <p className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
                  {cpPay.payNote}
                </p>
              )}
            </div>
          )}

          {cpContact && (
            <div className="mt-2 rounded-xl border border-sky-200/70 bg-white/95 p-2.5 dark:border-sky-500/25 dark:bg-stone-900/90">
              <div className="mb-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-stone-700 dark:text-stone-200">
                <IconSmartphone size={12} className="text-sky-600 dark:text-sky-400" />
                {t('contactPayment.orderCard.contactBadge')}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {cpContact.phone && (
                  <button
                    type="button"
                    onClick={() => void copyText(cpContact.phone!)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-[11px] font-semibold text-stone-800 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100"
                  >
                    <span>📞 {cpContact.phone}</span>
                    <IconCopy size={10} className="opacity-60" />
                  </button>
                )}
                {cpContact.lineId && (
                  <button
                    type="button"
                    onClick={() => void copyText(cpContact.lineId!)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200"
                  >
                    <span>LINE: {cpContact.lineId}</span>
                    <IconCopy size={10} className="opacity-60" />
                  </button>
                )}
                {cpContact.instagram && (
                  <button
                    type="button"
                    onClick={() => void copyText(cpContact.instagram!)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-pink-200 bg-pink-50/70 px-2 py-1 text-[11px] font-semibold text-pink-900 hover:bg-pink-100 dark:border-pink-500/30 dark:bg-pink-500/15 dark:text-pink-200"
                  >
                    <span>IG: {cpContact.instagram}</span>
                    <IconCopy size={10} className="opacity-60" />
                  </button>
                )}
              </div>
              {cpContact.contactNote && (
                <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">
                  {cpContact.contactNote}
                </p>
              )}
            </div>
          )}

          {cpTokenbar && (
            <div className="mt-2 rounded-xl border border-indigo-200/70 bg-white/95 p-2.5 dark:border-indigo-500/25 dark:bg-stone-900/90">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-900 dark:text-indigo-200">
                  🤖 {data.counterparty.name} 的 Muse / Tokenbar
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void copyText(cpTokenbar)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200"
                  >
                    <IconCopy size={10} />
                    複製地址
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        `幫我用 Tokenbar 傳招呼訊息給 ${cpTokenbar}（${data.counterparty.name} 的 AI，我們在 Foodwho 同一個順路團），介紹你是我的 Muse 並建立 contact 方便協調取餐進度。不要傳收款帳號、電話或任何秘密。`,
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2 py-0.5 text-[10.5px] font-bold text-white hover:bg-indigo-700"
                  >
                    複製給 Muse 打招呼
                  </button>
                </div>
              </div>
              <p className="mt-1 font-mono text-[11.5px] font-semibold text-stone-700 dark:text-stone-300">
                {cpTokenbar}
              </p>
            </div>
          )}

          <p className="mt-2 text-[10.5px] text-emerald-900/75 dark:text-emerald-300/80">
            {t('contactPayment.orderCard.platformNote')}
          </p>
        </div>
      )}

      {/* 24h auto-hidden privacy notice after settled */}
      {data.shareWindowExpired && (
        <p className="rounded-xl bg-stone-100/80 px-3 py-2 text-[11px] text-stone-500 dark:bg-stone-800/70 dark:text-stone-400">
          {t('contactPayment.orderCard.windowExpiredNote')}
        </p>
      )}

      {/* My 1-tap opt-in / revoke pills (payout account is runner -> buyer only; contact is bidirectional) */}
      {canToggleShare && (
        <div className="flex flex-wrap items-center gap-1.5">
          {data.viewerRole === 'runner' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleShare('payment')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition active:scale-[0.98] disabled:opacity-50 ${
                data.mine.effectivePayment
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300'
                  : 'border-stone-200 bg-white text-stone-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300'
              }`}
            >
              {data.mine.effectivePayment ? <IconCheck size={12} /> : <IconWallet size={12} />}
              {data.mine.effectivePayment
                ? t('contactPayment.orderCard.sharingPaymentBtn')
                : t('contactPayment.orderCard.sharePaymentBtn')}
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void toggleShare('contact')}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold transition active:scale-[0.98] disabled:opacity-50 ${
              data.mine.effectiveContact
                ? 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-300'
                : 'border-stone-200 bg-white text-stone-600 hover:border-sky-300 hover:text-sky-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300'
            }`}
          >
            {data.mine.effectiveContact ? <IconCheck size={12} /> : <IconSmartphone size={12} />}
            {data.mine.effectiveContact
              ? t('contactPayment.orderCard.sharingContactBtn')
              : t('contactPayment.orderCard.shareContactBtn')}
          </button>
        </div>
      )}

      {needSetup && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/75 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/30 dark:text-amber-200">
          <span>{t('contactPayment.orderCard.needSetupHint')}</span>
          <Link
            to="/me#payment-contact"
            className="font-bold text-orange-700 underline hover:text-orange-800 dark:text-orange-300"
          >
            {t('contactPayment.orderCard.goSetupLink')}
          </Link>
        </div>
      )}
    </div>
  )
}
