import {
  needsTranslationFor,
  normalizeTargetLang,
  textCacheKey,
  useAutoTranslate,
  useCachedTranslation,
} from '../lib/translate.ts'
import { LinkifyText } from './LinkifyText.tsx'

/**
 * Compact inline translation renderer for structured short fields (ordered
 * dish names, reference menu items, shopping list rows, buyer notes, store
 * names, pickup points, and comment previews).
 *
 * Reads from the shared text translation cache seeded by batch endpoints
 * (`/api/posts/:id/translate-fields` and `/api/ai/translate-batch`) with 0ms
 * overhead. When `showOriginalSubtle` is set (dishes / stores / locations),
 * displays the translated text alongside a subtle original tag so international
 * students can still match the Taiwanese name when picking up or paying.
 */
export function InlineTranslate({
  text,
  targetLang,
  active,
  showOriginalSubtle = false,
  linkify = true,
  className = '',
  originalClassName = 'ml-1 text-[11px] font-normal text-stone-400',
}: {
  text: string | null | undefined
  targetLang: string
  /** Override whether translated text should display (defaults to global autoTranslate). */
  active?: boolean
  showOriginalSubtle?: boolean
  linkify?: boolean
  className?: string
  originalClassName?: string
}) {
  const autoTranslate = useAutoTranslate()
  const raw = (text ?? '').trim()
  const target = normalizeTargetLang(targetLang)
  const cached = useCachedTranslation(raw ? textCacheKey(raw) : '', target)

  if (!raw) return null

  const wants = active !== undefined ? active : autoTranslate
  const needs = needsTranslationFor(raw, target)
  const translated = wants && needs && cached?.translated ? cached.translated : null
  const isDifferent =
    translated != null && translated.trim().toLowerCase() !== raw.trim().toLowerCase()

  const renderContent = (s: string) => (linkify ? <LinkifyText text={s} /> : s)

  if (!isDifferent || !translated) {
    return <span className={className}>{renderContent(raw)}</span>
  }

  return (
    <span className={className}>
      {renderContent(translated)}
      {showOriginalSubtle && <span className={originalClassName}>({raw})</span>}
    </span>
  )
}
