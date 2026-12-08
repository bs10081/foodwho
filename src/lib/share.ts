import type { FeedPost } from './feed-types.ts'
import { encodeQrMatrix } from './qr.ts'
import { formatClock } from './time.ts'

export function postShareUrl(postId: string): string {
  if (typeof window === 'undefined') return `/p/${postId}`
  return `${window.location.origin}/p/${postId}`
}

/**
 * Build a crisp, structured invitation message ready to paste into LINE,
 * Discord, Messenger, Slack, or Telegram — members can read every order
 * detail right inside the chat bubble before even clicking the link!
 */
export function buildShareInviteText(
  post: FeedPost,
  lang: string,
  items?: { name: string; qty?: number }[] | null,
): string {
  const isEn = lang === 'en'
  const isOffer = post.kind === 'offer'
  const url = postShareUrl(post.id)

  const statusZh: Record<string, string> = {
    open: '開放中',
    claimed: '已認領',
    closed: '已結單',
    cancelled: '已取消',
    expired: '已截止',
  }
  const statusEn: Record<string, string> = {
    open: 'Open',
    claimed: 'Claimed',
    closed: 'Closed',
    cancelled: 'Cancelled',
    expired: 'Cutoff passed',
  }
  const statusText = (isEn ? statusEn : statusZh)[post.status] ?? post.status
  const kindText = isOffer
    ? isEn
      ? 'Foodwho Group Run'
      : 'Foodwho 順路團'
    : isEn
      ? 'Foodwho Errand Request'
      : 'Foodwho 求代買'

  const headerStore = post.store_name ? ` ${post.store_name}` : ''
  const lines: string[] = [
    `🍱【${kindText}・${statusText}】${headerStore}`,
    isEn
      ? `👤 ${isOffer ? 'Host' : 'By'}: ${post.author_name}`
      : `👤 ${isOffer ? '開團' : '發起'}：${post.author_name}`,
  ]

  const cutoffClock = formatClock(post.cutoff_at, lang)
  const meetClock = formatClock(post.meet_at, lang)
  const pickupClock = formatClock(post.pickup_at ?? null, lang)
  if (cutoffClock || meetClock || pickupClock) {
    const parts: string[] = []
    if (cutoffClock) parts.push(isEn ? `Cutoff ${cutoffClock}` : `截止 ${cutoffClock}`)
    if (meetClock) parts.push(isEn ? `Buy ~${meetClock}` : `預計購買 ${meetClock}`)
    if (pickupClock) parts.push(isEn ? `Pickup ~${pickupClock}` : `預計取單 ${pickupClock}`)
    lines.push(`⏰ ${parts.join(' · ')}`)
  }

  const locParts = [post.pickup_point_name, post.area, post.school_name].filter(Boolean)
  if (locParts.length > 0) {
    lines.push(`📍 ${locParts.join(' · ')}`)
  }

  if (isOffer) {
    const capPart =
      post.capacity != null
        ? isEn
          ? `${post.join_count}/${post.capacity} seats`
          : `已點 ${post.join_count}/${post.capacity}`
        : isEn
          ? `${post.join_count} joined`
          : `已有 ${post.join_count} 人 +1`
    lines.push(`👥 ${capPart}`)
  }
  if (post.fee_offered != null) {
    lines.push(isEn ? `💰 Errand fee: NT$${post.fee_offered}` : `💰 跑腿費：NT$${post.fee_offered}`)
  }

  if (items && items.length > 0) {
    const preview = items
      .slice(0, 6)
      .map((i) => i.name)
      .join(isEn ? ', ' : '、')
    lines.push(isEn ? `🧋 Menu: ${preview}` : `🧋 品項：${preview}${items.length > 6 ? ' 等' : ''}`)
  }

  const cleanBody = post.body.replace(/\s+/g, ' ').trim()
  lines.push(`📝 ${cleanBody.length > 120 ? `${cleanBody.slice(0, 119)}…` : cleanBody}`)
  lines.push(
    isEn
      ? `👉 ${isOffer ? 'Join / +1 here' : 'Help out here'}: ${url}`
      : `👉 ${isOffer ? '點連結直接 +1 點餐' : '點連結幫忙代買'}：${url}`,
  )

  return lines.join('\n')
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fallback below */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim())
  const lines: string[] = []
  let cur = ''
  for (const ch of chars) {
    const next = cur + ch
    if (ctx.measureText(next).width > maxWidth && cur.length > 0) {
      lines.push(cur)
      cur = ch
      if (lines.length >= maxLines) break
    } else {
      cur = next
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur)
  if (lines.length === maxLines && chars.join('').length > lines.join('').length) {
    const last = lines[maxLines - 1]
    lines[maxLines - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`
  }
  return lines
}

/**
 * Render a crisp 1200×630 high-DPI PNG share card with native CJK typography
 * and an embedded scannable QR code, then trigger download (or return Blob).
 */
export async function exportShareCardPng(
  post: FeedPost,
  lang: string,
  items?: { name: string; qty?: number }[] | null,
): Promise<Blob | null> {
  const W = 1200
  const H = 630
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const isEn = lang === 'en'
  const isOffer = post.kind === 'offer'
  const isOpen = post.status === 'open'
  const accent1 = !isOpen ? '#57534e' : isOffer ? '#ea580c' : '#0284c7'
  const accent2 = !isOpen ? '#78716c' : isOffer ? '#f97316' : '#0ea5e9'
  const bg1 = !isOpen ? '#f5f5f4' : isOffer ? '#fff7ed' : '#f0f9ff'
  const bg2 = !isOpen ? '#e7e5e4' : isOffer ? '#ffedd5' : '#e0f2fe'

  const bgGrad = ctx.createLinearGradient(0, 0, 0, H)
  bgGrad.addColorStop(0, bg1)
  bgGrad.addColorStop(1, bg2)
  ctx.fillStyle = bgGrad
  ctx.fillRect(0, 0, W, H)

  // Floating white card
  ctx.save()
  ctx.shadowColor = 'rgba(28, 25, 23, 0.10)'
  ctx.shadowBlur = 32
  ctx.shadowOffsetY = 12
  drawRoundedRect(ctx, 48, 44, 1104, 542, 32)
  ctx.fillStyle = '#ffffff'
  ctx.fill()
  ctx.restore()

  // Top gradient bar
  const brandGrad = ctx.createLinearGradient(48, 44, 1152, 44)
  brandGrad.addColorStop(0, accent1)
  brandGrad.addColorStop(1, accent2)
  drawRoundedRect(ctx, 48, 44, 1104, 16, 8)
  ctx.fillStyle = brandGrad
  ctx.fill()

  const sans = "'Inter', -apple-system, 'PingFang TC', 'Noto Sans TC', system-ui, sans-serif"

  // Brand emblem (matches redesigned steaming cloche + speed bolt mark)
  drawRoundedRect(ctx, 92, 92, 56, 56, 15)
  ctx.fillStyle = brandGrad
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.92)'
  ctx.lineWidth = 2.4
  ctx.lineCap = 'round'
  for (const sx of [112, 120, 128]) {
    ctx.beginPath()
    ctx.moveTo(sx, 110)
    ctx.quadraticCurveTo(sx + 2, 106, sx + 1, 102)
    ctx.stroke()
  }
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.arc(120, 124, 14, Math.PI, 0, false)
  ctx.closePath()
  ctx.fill()
  drawRoundedRect(ctx, 104, 127, 32, 10, 5)
  ctx.fill()
  ctx.fillStyle = accent1
  ctx.beginPath()
  ctx.moveTo(121, 113)
  ctx.lineTo(116, 119.5)
  ctx.lineTo(119.8, 119.5)
  ctx.lineTo(118.8, 123.5)
  ctx.lineTo(123.8, 117)
  ctx.lineTo(120, 117)
  ctx.closePath()
  ctx.fill()

  ctx.fillStyle = '#1c1917'
  ctx.font = `800 28px ${sans}`
  ctx.fillText('Foodwho', 164, 119)
  ctx.fillStyle = accent1
  ctx.font = `700 18px ${sans}`
  ctx.fillText(
    isOffer ? (isEn ? 'Group Run' : '順路團・我要去買') : isEn ? 'Errand Request' : '求代買・委託',
    164,
    144,
  )

  // Status badge
  const statusLabel = isOpen
    ? isEn
      ? 'Open now'
      : '開放中'
    : post.status === 'claimed'
      ? isEn
        ? 'Claimed'
        : '已認領'
      : post.status === 'closed'
        ? isEn
          ? 'Closed'
          : '已結單'
        : isEn
          ? 'Ended'
          : '已截止'
  drawRoundedRect(ctx, 690, 96, 154, 44, 22)
  ctx.fillStyle = isOpen ? '#d1fae5' : '#e7e5e4'
  ctx.fill()
  ctx.fillStyle = isOpen ? '#047857' : '#57534e'
  ctx.font = `700 20px ${sans}`
  ctx.textAlign = 'center'
  ctx.fillText(statusLabel, 767, 125)
  ctx.textAlign = 'left'

  // Headline & body
  const headline = post.store_name ?? wrapLines(ctx, post.body, 740, 1)[0] ?? 'Foodwho'
  ctx.fillStyle = '#1c1917'
  ctx.font = `800 44px ${sans}`
  const headLines = wrapLines(ctx, headline, 740, 1)
  ctx.fillText(headLines[0] ?? headline, 92, 224)

  ctx.fillStyle = '#57534e'
  ctx.font = `500 24px ${sans}`
  const bodyLines = wrapLines(ctx, post.body, 740, 2)
  bodyLines.forEach((line, idx) => ctx.fillText(line, 92, 274 + idx * 36))

  // Metadata pills row
  const pills: string[] = [`👤 ${post.author_name}`]
  const cutoffClock = formatClock(post.cutoff_at, lang)
  if (cutoffClock) pills.push(`⏰ ${isEn ? 'Cutoff' : '截止'} ${cutoffClock}`)
  if (post.pickup_point_name) pills.push(`📍 ${post.pickup_point_name}`)
  else if (post.area) pills.push(`📍 ${post.area}`)
  if (post.fee_offered != null) pills.push(`💰 NT$${post.fee_offered}`)

  let px = 92
  ctx.font = `600 19px ${sans}`
  for (const label of pills) {
    const tw = ctx.measureText(label).width
    const pw = tw + 30
    if (px + pw > 850) break
    drawRoundedRect(ctx, px, 356, pw, 40, 20)
    ctx.fillStyle = '#f5f5f4'
    ctx.fill()
    ctx.fillStyle = '#44403c'
    ctx.fillText(label, px + 15, 383)
    px += pw + 12
  }

  // Items preview row
  if (items && items.length > 0) {
    let ix = 92
    ctx.font = `600 18px ${sans}`
    for (const it of items.slice(0, 5)) {
      const lbl = it.name.length > 10 ? `${it.name.slice(0, 9)}…` : it.name
      const pw = ctx.measureText(lbl).width + 26
      if (ix + pw > 850) break
      drawRoundedRect(ctx, ix, 414, pw, 36, 18)
      ctx.fillStyle = '#fff7ed'
      ctx.fill()
      ctx.strokeStyle = '#fed7aa'
      ctx.lineWidth = 1.5
      ctx.stroke()
      ctx.fillStyle = '#9a3412'
      ctx.fillText(lbl, ix + 13, 438)
      ix += pw + 10
    }
  }

  // Bottom CTA bar (left side)
  drawRoundedRect(ctx, 92, 480, 748, 66, 18)
  ctx.fillStyle = brandGrad
  ctx.fill()
  ctx.fillStyle = '#ffffff'
  ctx.font = `700 24px ${sans}`
  const countTxt = isOffer
    ? post.capacity != null
      ? isEn
        ? `${post.join_count}/${post.capacity} joined`
        : `已點 ${post.join_count} / ${post.capacity} 份`
      : isEn
        ? `${post.join_count} joined`
        : `已有 ${post.join_count} 人 +1`
    : isEn
      ? `${post.help_count} can help`
      : `${post.help_count} 人可幫忙`
  ctx.fillText(countTxt, 124, 521)
  ctx.textAlign = 'right'
  ctx.fillText(
    isOpen
      ? isOffer
        ? isEn
          ? 'Scan to +1 →'
          : '掃碼立即 +1 →'
        : isEn
          ? 'Scan to help →'
          : '掃碼幫忙代買 →'
      : isEn
        ? 'View order →'
        : '查看明細 →',
    812,
    521,
  )
  ctx.textAlign = 'left'

  // Right side: QR code card
  const url = postShareUrl(post.id)
  const matrix = encodeQrMatrix(url)
  drawRoundedRect(ctx, 882, 92, 232, 454, 24)
  ctx.fillStyle = '#fafaf9'
  ctx.fill()
  ctx.strokeStyle = '#e7e5e4'
  ctx.lineWidth = 2
  ctx.stroke()

  if (matrix) {
    const qrBox = 188
    const n = matrix.length
    const cell = Math.floor(qrBox / n)
    const realSize = cell * n
    const qx = 882 + Math.floor((232 - realSize) / 2)
    const qy = 136 + Math.floor((qrBox - realSize) / 2)
    drawRoundedRect(ctx, qx - 10, qy - 10, realSize + 20, realSize + 20, 14)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.fillStyle = '#1c1917'
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c]) ctx.fillRect(qx + c * cell, qy + r * cell, cell, cell)
      }
    }
  }

  ctx.textAlign = 'center'
  ctx.fillStyle = '#1c1917'
  ctx.font = `700 20px ${sans}`
  ctx.fillText(isEn ? 'Scan QR Code' : '掃描 QR Code', 998, 382)
  ctx.fillStyle = '#78716c'
  ctx.font = `500 16px ${sans}`
  ctx.fillText(isEn ? 'Open live order page' : '免開首頁直接點餐', 998, 412)
  ctx.fillStyle = accent1
  ctx.font = `700 16px ${sans}`
  ctx.fillText('foodwho', 998, 514)

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'))
}
