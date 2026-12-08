import { Fragment } from 'react'

/**
 * Safe site-wide auto-linkifier:
 * Turns plain http(s):// and www.* URLs into clickable external links while
 * cleanly stripping trailing punctuation (Chinese/English periods, parens, etc.)
 * and stopping click propagation so links inside clickable cards never trigger
 * unintended parent navigation.
 */

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi
const TRAILING_PUNCT_RE = /[.,!?;:)\]}、。，！？；：）》」』】'"…]+$/

type Segment =
  | { type: 'text'; value: string }
  | { type: 'link'; label: string; href: string }

function splitUrls(input: string): Segment[] {
  const out: Segment[] = []
  let lastIndex = 0
  URL_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = URL_RE.exec(input)) !== null) {
    const start = m.index
    if (start > lastIndex) {
      out.push({ type: 'text', value: input.slice(lastIndex, start) })
    }
    let raw = m[0]
    let trail = ''
    const punct = raw.match(TRAILING_PUNCT_RE)
    if (punct) {
      trail = punct[0]
      raw = raw.slice(0, raw.length - trail.length)
    }
    const hrefCandidate = /^www\./i.test(raw) ? `https://${raw}` : raw
    let validHref: string | null = null
    try {
      const parsed = new URL(hrefCandidate)
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.hostname.includes('.')
      ) {
        validHref = parsed.toString()
      }
    } catch {
      validHref = null
    }

    if (validHref) {
      out.push({ type: 'link', label: raw, href: validHref })
      if (trail) out.push({ type: 'text', value: trail })
    } else {
      out.push({ type: 'text', value: m[0] })
    }
    lastIndex = start + m[0].length
  }
  if (lastIndex < input.length) {
    out.push({ type: 'text', value: input.slice(lastIndex) })
  }
  return out
}

export function LinkifyText({
  text,
  tone = 'light',
}: {
  text: string
  tone?: 'light' | 'orange'
}) {
  if (!text) return null
  const segments = splitUrls(text)
  const linkClass =
    tone === 'orange'
      ? 'underline decoration-white/75 underline-offset-2 hover:text-orange-100 break-all'
      : 'text-sky-700 underline decoration-sky-400/70 underline-offset-2 transition hover:text-sky-900 hover:decoration-sky-700 break-all'

  return (
    <>
      {segments.map((seg, i) =>
        seg.type === 'link' ? (
          <a
            key={`${i}-${seg.href}`}
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className={linkClass}
          >
            {seg.label}
          </a>
        ) : (
          <Fragment key={i}>{seg.value}</Fragment>
        ),
      )}
    </>
  )
}
