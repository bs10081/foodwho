import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import {
  detectTextLang,
  normalizeTargetLang,
  requestTranslation,
  useAutoTranslate,
  useAutoTranslateVersion,
  useCachedTranslation,
  type TargetLang,
  type TranslateApiResponse,
} from '../lib/translate.ts'
import { LinkifyText } from './LinkifyText.tsx'
import { IconLanguages } from './Icons.tsx'

export type TranslateVariant = 'post' | 'comment' | 'chat' | 'request' | 'note' | 'review'

/**
 * X (Twitter)-style translation component backed by our local AI model:
 * - Reacts immediately to language switches and global Auto-Translate toggles
 *   with ZERO page reload required.
 * - Renders clickable hyperlinks via LinkifyText in both original & translated text.
 * - Exposes optional `onDisplayChange` so parent cards/pages can synchronize
 *   batch translation of structured items (dishes, menus, notes, activity rows).
 */
export function TranslateText({
  text,
  cacheKey,
  targetLang,
  fetcher,
  prefetchedTranslation,
  variant = 'post',
  mode = 'replace',
  textClassName = '',
  className = '',
  bubbleTone = 'light',
  allowAuto = true,
  deferAutoFetch = false,
  onDisplayChange,
  renderText,
}: {
  text: string
  cacheKey: string
  targetLang: string
  fetcher: (lang: TargetLang, opts?: { force?: boolean }) => Promise<TranslateApiResponse>
  prefetchedTranslation?: string | null
  variant?: TranslateVariant
  mode?: 'replace' | 'append'
  textClassName?: string
  className?: string
  bubbleTone?: 'light' | 'orange'
  allowAuto?: boolean
  deferAutoFetch?: boolean
  onDisplayChange?: (showingTranslated: boolean) => void
  renderText?: (displayText: string, linkifiedNode: ReactNode) => ReactNode
}) {
  const { t } = useTranslation('common')
  const target = normalizeTargetLang(targetLang)
  const detected = detectTextLang(text)
  const needsTranslate = detected !== 'neutral' && detected !== target
  const autoTranslate = useAutoTranslate() && allowAuto
  const autoVersion = useAutoTranslateVersion()

  const cached = useCachedTranslation(cacheKey, target)
  const translated = cached?.translated ?? (needsTranslate ? (prefetchedTranslation ?? null) : null)

  // Scope includes autoVersion so toggling global Auto-Translate resets stale per-item overrides!
  const scopeKey = `${target}:${autoVersion}:${cacheKey}`
  const [override, setOverride] = useState<{
    scope: string
    pref: 'translated' | 'original'
  } | null>(null)
  const [busyState, setBusyState] = useState<{ scope: string; loading: boolean; error: boolean }>({
    scope: '',
    loading: false,
    error: false,
  })

  const userPref = override?.scope === scopeKey ? override.pref : null
  const loading = busyState.scope === scopeKey && busyState.loading
  const failed = busyState.scope === scopeKey && busyState.error

  const wantsTranslated =
    needsTranslate &&
    (userPref === 'translated' || (userPref === null && autoTranslate))

  const fetcherRef = useRef(fetcher)
  const onDisplayChangeRef = useRef(onDisplayChange)
  useEffect(() => {
    fetcherRef.current = fetcher
    onDisplayChangeRef.current = onDisplayChange
  })

  const showingTranslated = wantsTranslated && Boolean(translated)

  useEffect(() => {
    onDisplayChangeRef.current?.(wantsTranslated)
  }, [wantsTranslated])

  useEffect(() => {
    if (!wantsTranslated || translated || failed || deferAutoFetch) return
    let alive = true
    requestTranslation(cacheKey, target, (l) => fetcherRef.current(l))
      .then(() => {
        if (alive) setBusyState({ scope: scopeKey, loading: false, error: false })
      })
      .catch(() => {
        if (alive) setBusyState({ scope: scopeKey, loading: false, error: true })
      })
    return () => {
      alive = false
    }
  }, [wantsTranslated, translated, failed, deferAutoFetch, cacheKey, target, scopeKey])

  async function onTranslateClick(forceRetry = false) {
    setOverride({ scope: scopeKey, pref: 'translated' })
    if (translated && !forceRetry) return
    setBusyState({ scope: scopeKey, loading: true, error: false })
    try {
      await requestTranslation(
        cacheKey,
        target,
        (l) => fetcherRef.current(l, { force: forceRetry }),
        { force: forceRetry },
      )
      setBusyState({ scope: scopeKey, loading: false, error: false })
    } catch {
      setBusyState({ scope: scopeKey, loading: false, error: true })
    }
  }

  function onShowOriginal() {
    setOverride({ scope: scopeKey, pref: 'original' })
  }

  const displayBody = (content: string) => {
    const node = <LinkifyText text={content} tone={bubbleTone} />
    return renderText ? renderText(content, node) : <p className={textClassName}>{node}</p>
  }

  if (!needsTranslate) {
    return <div className={className}>{displayBody(text)}</div>
  }

  const isBusy = loading || (wantsTranslated && !translated && !failed && !deferAutoFetch)
  const ctaLabel =
    variant === 'post'
      ? t('translate.translatePost')
      : variant === 'comment'
        ? t('translate.translateComment')
        : t('translate.translateShort')

  // Bilingual bubble mode (for order chat conversations)
  if (mode === 'append') {
    const isOrange = bubbleTone === 'orange'
    return (
      <div className={className}>
        <p className={textClassName}>
          <LinkifyText text={text} tone={bubbleTone} />
        </p>
        {showingTranslated && translated && (
          <div
            className={`mt-1.5 border-t pt-1.5 text-[11.5px] leading-relaxed ${
              isOrange
                ? 'border-white/25 text-orange-50'
                : 'border-stone-200/80 text-stone-600'
            }`}
          >
            <p className="whitespace-pre-wrap break-words">
              <LinkifyText text={translated} tone={bubbleTone} />
            </p>
            <div
              className={`mt-0.5 flex items-center gap-1.5 text-[10px] ${
                isOrange ? 'text-orange-100/80' : 'text-stone-400'
              }`}
            >
              <IconLanguages size={10} />
              <span>{t('translate.byLocalAi')}</span>
              <span>·</span>
              <button
                type="button"
                onClick={onShowOriginal}
                className="cursor-pointer font-semibold underline-offset-2 hover:underline"
              >
                {t('translate.hideTranslation')}
              </button>
            </div>
          </div>
        )}
        {!showingTranslated && (
          <div className="mt-1 flex items-center">
            <button
              type="button"
              onClick={() => void onTranslateClick(failed)}
              disabled={isBusy}
              className={`inline-flex cursor-pointer items-center gap-1 text-[10.5px] font-semibold transition disabled:opacity-60 ${
                isOrange
                  ? 'text-orange-100/90 hover:text-white'
                  : 'text-sky-600 hover:text-sky-700'
              }`}
            >
              <IconLanguages size={11} />
              {isBusy
                ? t('translate.translating')
                : failed
                  ? t('translate.retry')
                  : translated
                    ? t('translate.showTranslated')
                    : ctaLabel}
            </button>
          </div>
        )}
      </div>
    )
  }

  // Classic X-style replace mode (posts, comments, private requests, notes, reviews)
  const compactSize = variant !== 'post'
  return (
    <div className={className}>
      {displayBody(showingTranslated && translated ? translated : text)}

      <div
        className={`mt-1 flex flex-wrap items-center gap-1.5 ${
          compactSize ? 'text-[11px]' : 'text-xs'
        }`}
      >
        {showingTranslated ? (
          <>
            <span className="inline-flex items-center gap-1 text-stone-400">
              <IconLanguages size={compactSize ? 11 : 12} className="text-sky-600/80" />
              {autoTranslate && userPref === null
                ? t('translate.autoTranslatedBy')
                : t('translate.translatedBy')}
            </span>
            <span className="text-stone-300">·</span>
            <button
              type="button"
              onClick={onShowOriginal}
              className="cursor-pointer font-semibold text-sky-600 transition hover:text-sky-700 hover:underline"
            >
              {t('translate.showOriginal')}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => void onTranslateClick(failed)}
            disabled={isBusy}
            className="inline-flex cursor-pointer items-center gap-1 font-semibold text-sky-600 transition hover:text-sky-700 hover:underline disabled:cursor-wait disabled:opacity-60"
          >
            <IconLanguages size={compactSize ? 11 : 12} />
            {isBusy
              ? t('translate.translating')
              : failed
                ? t('translate.retry')
                : translated
                  ? t('translate.showTranslated')
                  : ctaLabel}
          </button>
        )}
      </div>
    </div>
  )
}
