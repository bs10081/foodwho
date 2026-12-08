import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { useMe } from '../lib/cache.ts'
import type { FeedPost } from '../lib/feed-types.ts'
import { encodeQrMatrix } from '../lib/qr.ts'
import {
  buildShareInviteText,
  copyToClipboard,
  exportShareCardPng,
  postShareUrl,
} from '../lib/share.ts'
import {
  isTelegramMiniApp,
  tgHapticImpact,
  tgHapticNotify,
  tgSharePreparedMessage,
} from '../lib/telegram.ts'
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconLink,
  IconQrCode,
  IconShare,
  IconShield,
  IconTelegram,
  IconX,
  IconZap,
} from './Icons.tsx'
import { useToast } from '../lib/toast-context.ts'

export function QrCodeSvg({ value, size = 184 }: { value: string; size?: number }) {
  const matrix = useMemo(() => encodeQrMatrix(value), [value])
  if (!matrix) return null
  const n = matrix.length
  return (
    <svg
      width={size}
      height={size}
      viewBox={`-2 -2 ${n + 4} ${n + 4}`}
      role="img"
      aria-label="QR Code"
      className="fw-keep-light rounded-xl bg-white p-2 shadow-sm ring-1 ring-stone-200"
    >
      <rect x={-2} y={-2} width={n + 4} height={n + 4} fill="#ffffff" />
      {matrix.map((row, r) =>
        row.map((dark, c) =>
          dark ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#1c1917" /> : null,
        ),
      )}
    </svg>
  )
}

export function ShareSheet({
  post,
  lang,
  items,
  open,
  onClose,
}: {
  post: FeedPost
  lang: string
  items?: { name: string; qty?: number }[] | null
  open: boolean
  onClose: () => void
}) {
  const { t } = useTranslation('feed')
  const { toast } = useToast()
  const { data: session } = useSession()
  const me = useMe()
  const [tab, setTab] = useState<'invite' | 'qr'>('invite')
  const [copiedMode, setCopiedMode] = useState<'invite' | 'link' | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [tgSharing, setTgSharing] = useState(false)
  const [claimModeOverride, setClaimModeOverride] = useState<'quick' | 'confirm' | null>(null)

  const claimMode: 'quick' | 'confirm' =
    claimModeOverride ?? me.data?.telegram?.groupClaimMode ?? 'confirm'
  const setClaimMode = setClaimModeOverride

  const inTelegram = isTelegramMiniApp()
  const isOwnOpenRequest =
    post.kind === 'request' &&
    post.status === 'open' &&
    Boolean(session?.user && post.author_id === session.user.id)

  const shareUrl = useMemo(() => postShareUrl(post.id), [post.id])
  const inviteText = useMemo(() => buildShareInviteText(post, lang, items), [post, lang, items])
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  async function handleCopyInvite() {
    const ok = await copyToClipboard(inviteText)
    if (ok) {
      setCopiedMode('invite')
      toast(t('share.copiedInvite'))
      setTimeout(() => setCopiedMode(null), 2000)
    }
  }

  async function handleCopyLink() {
    const ok = await copyToClipboard(shareUrl)
    if (ok) {
      setCopiedMode('link')
      toast(t('share.copiedLink'))
      setTimeout(() => setCopiedMode(null), 2000)
    }
  }

  async function handleNativeShare() {
    try {
      await navigator.share({
        title: post.store_name ? `Foodwho｜${post.store_name}` : 'Foodwho',
        text: inviteText,
        url: shareUrl,
      })
    } catch {
      /* user cancelled share dialog */
    }
  }

  async function handleDownloadCard() {
    setDownloading(true)
    try {
      const blob = await exportShareCardPng(post, lang, items)
      if (!blob) return
      const blobUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = `foodwho-${post.id.slice(0, 8)}.png`
      a.click()
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000)
      toast(t('share.downloadedCard'))
    } finally {
      setDownloading(false)
    }
  }

  async function handleTelegramShare() {
    if (tgSharing) return
    setTgSharing(true)
    tgHapticImpact('medium')
    try {
      const res = await api<{ preparedMessageId: string }>('/api/telegram/prepared-share', {
        method: 'POST',
        body: {
          postId: post.id,
          ...(isOwnOpenRequest ? { claimMode } : {}),
        },
      })
      const sent = await tgSharePreparedMessage(res.preparedMessageId)
      if (sent) {
        tgHapticNotify('success')
        toast(t('share.tgShared'))
      }
    } catch {
      tgHapticNotify('error')
      toast(t('share.tgShareFailed'))
    } finally {
      setTgSharing(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-stone-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('share.title')}
    >
      <div
        className="animate-fw-pop flex max-h-[88dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl ring-1 ring-stone-200/80 sm:max-h-[90dvh] sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-5 pt-3 pb-3 sm:pt-5">
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-stone-200 sm:hidden" />

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-bold text-stone-900">{t('share.title')}</h2>
              <p className="mt-0.5 text-xs text-stone-500">{t('share.subtitle')}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="shrink-0 cursor-pointer rounded-full p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
              aria-label={t('share.close')}
            >
              <IconX size={18} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5">
          {/* Mode switch */}
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setTab('invite')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 transition ${
              tab === 'invite'
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <IconShare size={14} />
            {t('share.tabInvite')}
          </button>
          <button
            type="button"
            onClick={() => setTab('qr')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 transition ${
              tab === 'qr'
                ? 'bg-white text-stone-900 shadow-xs'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <IconQrCode size={14} />
            {t('share.tabQr')}
          </button>
        </div>

        {tab === 'invite' ? (
          <div className="mt-4 space-y-3">
            {/* Live chat preview bubble */}
            <div className="rounded-2xl border border-stone-200/90 bg-stone-50/90 p-3.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-stone-400">
                <span>{t('share.previewLabel')}</span>
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                  {t('share.ogReady')}
                </span>
              </div>
              <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-stone-700">
                {inviteText}
              </pre>
            </div>

            {/* Direct URL bar */}
            <div className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2">
              <IconLink size={15} className="text-stone-400" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-stone-600">
                {shareUrl}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                className="cursor-pointer rounded-lg bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-700 transition hover:bg-stone-200"
              >
                {copiedMode === 'link' ? t('actions.copied') : t('share.copyLink')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-col items-center rounded-2xl border border-stone-200/80 bg-stone-50/70 p-5 text-center">
            <QrCodeSvg value={shareUrl} size={188} />
            <p className="mt-3 text-xs font-medium text-stone-700">{t('share.qrHint')}</p>
            <button
              type="button"
              onClick={() => void handleDownloadCard()}
              disabled={downloading}
              className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 shadow-xs transition hover:bg-stone-50 disabled:opacity-50"
            >
              <IconDownload size={14} />
              {downloading ? t('share.downloading') : t('share.downloadCard')}
            </button>
          </div>
        )}

        {/* Primary CTA actions */}
        <div className="mt-4 flex flex-col gap-2">
          {inTelegram && session?.user && (
            <div className="space-y-2 rounded-2xl border border-sky-200/80 bg-sky-50/70 p-3 dark:border-sky-500/30 dark:bg-sky-500/10">
              {isOwnOpenRequest && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-stone-700 dark:text-stone-200">
                    {t('share.tgClaimModeLabel')}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setClaimMode('quick')}
                      className={`flex cursor-pointer items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                        claimMode === 'quick'
                          ? 'bg-orange-600 text-white shadow-xs'
                          : 'bg-white text-stone-600 dark:bg-stone-800 dark:text-stone-300'
                      }`}
                    >
                      <IconZap size={13} />
                      {t('share.tgClaimQuick')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setClaimMode('confirm')}
                      className={`flex cursor-pointer items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                        claimMode === 'confirm'
                          ? 'bg-sky-600 text-white shadow-xs'
                          : 'bg-white text-stone-600 dark:bg-stone-800 dark:text-stone-300'
                      }`}
                    >
                      <IconShield size={13} />
                      {t('share.tgClaimConfirm')}
                    </button>
                  </div>
                </div>
              )}
              <button
                type="button"
                disabled={tgSharing}
                onClick={() => void handleTelegramShare()}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-bold text-white shadow-xs transition hover:bg-sky-700 active:scale-[0.99] disabled:opacity-50"
              >
                <IconTelegram size={16} />
                {tgSharing ? t('share.tgSharing') : t('share.tgShareBtn')}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleCopyInvite()}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-orange-600 to-orange-500 px-4 py-3 text-sm font-semibold text-white shadow-sm shadow-orange-600/20 transition hover:from-orange-700 hover:to-orange-600 active:scale-[0.99]"
          >
            {copiedMode === 'invite' ? <IconCheck size={16} /> : <IconCopy size={16} />}
            {copiedMode === 'invite' ? t('share.copiedInvite') : t('share.copyInviteBtn')}
          </button>

          <div className="grid grid-cols-2 gap-2">
            {canNativeShare ? (
              <button
                type="button"
                onClick={() => void handleNativeShare()}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
              >
                <IconShare size={14} />
                {t('share.nativeShare')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
              >
                <IconLink size={14} />
                {t('share.copyLink')}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDownloadCard()}
              disabled={downloading}
              className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 disabled:opacity-50"
            >
              <IconDownload size={14} />
              {downloading ? t('share.downloading') : t('share.downloadCard')}
            </button>
          </div>
        </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
