/**
 * Full-text Traditional Chinese SVG share card (`GET /api/og/post/:id.svg`).
 * Safe public fields only (no private pickup point, no email, no buyer notes).
 */

export type SvgCardInput = {
  kind: 'offer' | 'request'
  status: string
  statusLabel: string
  kindLabel: string
  title: string
  bodySnippet: string
  authorName: string
  schoolName: string | null
  area: string | null
  pickupPointName: string | null // public only!
  cutoffText: string | null
  meetText: string | null
  joinCount: number
  helpCount: number
  capacity: number | null
  feeOffered: number | null
  items: string[]
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function renderPostOgSvg(d: SvgCardInput): string {
  const isOffer = d.kind === 'offer'
  const isOpen = d.status === 'open'
  const accent1 = !isOpen ? '#57534e' : isOffer ? '#ea580c' : '#0284c7'
  const accent2 = !isOpen ? '#78716c' : isOffer ? '#f97316' : '#0ea5e9'
  const bg1 = !isOpen ? '#f5f5f4' : isOffer ? '#fff7ed' : '#f0f9ff'
  const bg2 = !isOpen ? '#e7e5e4' : isOffer ? '#ffedd5' : '#e0f2fe'
  const statusBg = isOpen ? '#d1fae5' : '#e7e5e4'
  const statusInk = isOpen ? '#047857' : '#57534e'

  const metaParts: string[] = [`發起人：${d.authorName}`]
  if (d.cutoffText) metaParts.push(`截止 ${d.cutoffText}`)
  if (d.meetText) metaParts.push(`預計 ${d.meetText}`)
  if (d.pickupPointName) metaParts.push(d.pickupPointName)
  else if (d.area) metaParts.push(d.area)
  if (d.schoolName) metaParts.push(d.schoolName)
  if (isOffer && d.feeOffered != null && d.feeOffered > 0) {
    metaParts.push(`跑腿費 NT$${d.feeOffered}`)
  }

  const countLabel = isOffer
    ? d.capacity != null
      ? `已點 ${d.joinCount} / ${d.capacity}`
      : `已有 ${d.joinCount} 人 +1`
    : d.feeOffered != null
      ? `跑腿費 NT$${d.feeOffered}`
      : `${d.helpCount} 人可幫忙`

  const itemChips = d.items
    .slice(0, 5)
    .map((name, i) => {
      const x = 96 + i * 192
      const label = name.length > 8 ? `${name.slice(0, 7)}…` : name
      return `<g transform="translate(${x}, 402)">
        <rect width="180" height="44" rx="22" fill="#fafaf9" stroke="#e7e5e4" stroke-width="1.5"/>
        <text x="90" y="28" text-anchor="middle" font-size="20" font-weight="600" fill="#44403c">${esc(label)}</text>
      </g>`
    })
    .join('')

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${bg1}"/>
      <stop offset="100%" stop-color="${bg2}"/>
    </linearGradient>
    <linearGradient id="brand" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${accent1}"/>
      <stop offset="100%" stop-color="${accent2}"/>
    </linearGradient>
    <filter id="shadow" x="-5%" y="-5%" width="110%" height="115%">
      <feDropShadow dx="0" dy="14" stdDeviation="20" flood-color="#1c1917" flood-opacity="0.09"/>
    </filter>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <circle cx="1120" cy="80" r="190" fill="${accent2}" fill-opacity="0.12"/>
  <circle cx="80" cy="570" r="160" fill="${accent1}" fill-opacity="0.08"/>

  <g filter="url(#shadow)">
    <rect x="52" y="44" width="1096" height="542" rx="32" fill="#ffffff"/>
    <rect x="52" y="44" width="1096" height="16" rx="8" fill="url(#brand)"/>
  </g>

  <g transform="translate(96, 94)">
    <rect width="58" height="58" rx="16" fill="url(#brand)"/>
    <path d="M21 18c0-2.2 1.8-3 1.8-5.2M29 16c0-2.4 1.8-3.4 1.8-5.8M37 18c0-2.2 1.8-3 1.8-5.2" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" fill="none" opacity="0.92"/>
    <path d="M13 33c0-8 7.2-14.5 16-14.5S45 25 45 33H13Z" fill="#ffffff" fill-opacity="0.96"/>
    <path d="M12 37h34a2.2 2.2 0 0 1 2.1 2.9C46.5 45 38.8 48 29 48S11.5 45 9.9 39.9A2.2 2.2 0 0 1 12 37Z" fill="#ffffff" fill-opacity="0.96"/>
    <path d="M30 22.5 25 28.5h3.8l-1 4 5-6h-3.8l1-4Z" fill="${accent1}"/>
    <text x="76" y="29" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="28" font-weight="800" fill="#1c1917">Foodwho</text>
    <text x="76" y="54" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="18" font-weight="600" fill="${accent1}">${esc(d.kindLabel)}</text>
  </g>

  <g transform="translate(904, 98)">
    <rect width="200" height="48" rx="24" fill="${statusBg}"/>
    <circle cx="28" cy="24" r="6" fill="${statusInk}"/>
    <text x="112" y="31" text-anchor="middle" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="22" font-weight="700" fill="${statusInk}">${esc(d.statusLabel)}</text>
  </g>

  <text x="96" y="232" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="48" font-weight="800" fill="#1c1917">${esc(d.title)}</text>
  <text x="96" y="286" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="26" fill="#57534e">${esc(d.bodySnippet)}</text>
  <text x="96" y="346" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="22" font-weight="600" fill="#78716c">${esc(metaParts.join(' · '))}</text>

  ${itemChips}

  <rect x="96" y="484" width="1008" height="66" rx="18" fill="url(#brand)"/>
  <text x="132" y="526" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="26" font-weight="700" fill="#ffffff">${esc(countLabel)}</text>
  <text x="1068" y="526" text-anchor="end" font-family="system-ui,-apple-system,'Noto Sans TC',sans-serif" font-size="24" font-weight="700" fill="#ffffff">${isOpen ? (isOffer ? '點連結立即 +1 →' : '點連結幫忙代買 →') : '查看訂單明細 →'}</text>
</svg>`
}
