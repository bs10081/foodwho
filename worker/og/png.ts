/**
 * Zero-dependency, pure-TypeScript 1200×630 PNG generator for Open Graph
 * link preview cards (LINE, Discord, Slack, Telegram, iMessage, X).
 *
 * Uses SDF anti-aliased rounded rectangles, smooth gradients, a clean
 * geometric 5×7/7×9 pixel-rounded typeface for ASCII & large tabular digits,
 * and native Web Streams `CompressionStream('deflate')` for fast zlib output.
 *
 * Traditional Chinese store names, body text, and items live in og:title and
 * og:description (rendered natively by every messenger with system CJK fonts),
 * while this PNG supplies an instant-glance visual telemetry card (status,
 * cutoff clock, join progress bar, errand fee, Foodwho brand).
 */

export type OgCardInput = {
  kind: 'offer' | 'request'
  status: string
  cutoffText: string | null // e.g. "12:00"
  meetText: string | null // e.g. "12:15"
  joinCount: number
  helpCount: number
  capacity: number | null
  feeOffered: number | null
  hasStore: boolean
  itemCount: number
}

const W = 1200
const H = 630

type RGB = [number, number, number]

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function blendPixel(buf: Uint8Array, x: number, y: number, r: number, g: number, b: number, a: number) {
  if (x < 0 || x >= W || y < 0 || y >= H || a <= 0) return
  const i = (y * W + x) * 4
  if (a >= 1) {
    buf[i] = r
    buf[i + 1] = g
    buf[i + 2] = b
    buf[i + 3] = 255
    return
  }
  const inv = 1 - a
  buf[i] = Math.round(r * a + buf[i] * inv)
  buf[i + 1] = Math.round(g * a + buf[i + 1] * inv)
  buf[i + 2] = Math.round(b * a + buf[i + 2] * inv)
  buf[i + 3] = 255
}

/** Anti-aliased rounded rectangle using signed distance field. */
function fillRoundRect(
  buf: Uint8Array,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  color: RGB,
  alpha = 1,
  color2?: RGB,
) {
  const r = Math.min(radius, w / 2, h / 2)
  const x0 = Math.max(0, Math.floor(x - 1))
  const y0 = Math.max(0, Math.floor(y - 1))
  const x1 = Math.min(W - 1, Math.ceil(x + w + 1))
  const y1 = Math.min(H - 1, Math.ceil(y + h + 1))
  const cx = x + w / 2
  const cy = y + h / 2
  const bx = w / 2 - r
  const by = h / 2 - r

  for (let py = y0; py <= y1; py++) {
    const dy = Math.abs(py + 0.5 - cy) - by
    for (let px = x0; px <= x1; px++) {
      const dx = Math.abs(px + 0.5 - cx) - bx
      const ox = Math.max(dx, 0)
      const oy = Math.max(dy, 0)
      const dist = Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r
      if (dist > 0.75) continue
      const cov = clamp(0.5 - dist, 0, 1) * alpha
      if (cov <= 0) continue
      if (color2) {
        const t = clamp((px - x) / Math.max(1, w), 0, 1)
        blendPixel(
          buf,
          px,
          py,
          Math.round(lerp(color[0], color2[0], t)),
          Math.round(lerp(color[1], color2[1], t)),
          Math.round(lerp(color[2], color2[2], t)),
          cov,
        )
      } else {
        blendPixel(buf, px, py, color[0], color[1], color[2], cov)
      }
    }
  }
}

function strokeRoundRect(
  buf: Uint8Array,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  thickness: number,
  color: RGB,
  alpha = 1,
) {
  const r = Math.min(radius, w / 2, h / 2)
  const x0 = Math.max(0, Math.floor(x - thickness - 1))
  const y0 = Math.max(0, Math.floor(y - thickness - 1))
  const x1 = Math.min(W - 1, Math.ceil(x + w + thickness + 1))
  const y1 = Math.min(H - 1, Math.ceil(y + h + thickness + 1))
  const cx = x + w / 2
  const cy = y + h / 2
  const bx = w / 2 - r
  const by = h / 2 - r
  const halfT = thickness / 2

  for (let py = y0; py <= y1; py++) {
    const dy = Math.abs(py + 0.5 - cy) - by
    for (let px = x0; px <= x1; px++) {
      const dx = Math.abs(px + 0.5 - cx) - bx
      const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r
      const edge = Math.abs(dist) - halfT
      if (edge > 0.75) continue
      const cov = clamp(0.5 - edge, 0, 1) * alpha
      if (cov > 0) blendPixel(buf, px, py, color[0], color[1], color[2], cov)
    }
  }
}

function fillCircle(buf: Uint8Array, cx: number, cy: number, r: number, color: RGB, alpha = 1) {
  const x0 = Math.max(0, Math.floor(cx - r - 1))
  const y0 = Math.max(0, Math.floor(cy - r - 1))
  const x1 = Math.min(W - 1, Math.ceil(cx + r + 1))
  const y1 = Math.min(H - 1, Math.ceil(cy + r + 1))
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const dist = Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - r
      if (dist > 0.75) continue
      const cov = clamp(0.5 - dist, 0, 1) * alpha
      if (cov > 0) blendPixel(buf, px, py, color[0], color[1], color[2], cov)
    }
  }
}

// Clean 5x7 uppercase + digit + symbol bitmap font (rendered with rounded strokes).
const FONT_5X7: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '$': ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '>': ['10000', '01000', '00100', '00010', '00100', '01000', '10000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
}

function measureText(text: string, scale: number, tracking = 1.6): number {
  const s = text.toUpperCase()
  if (!s.length) return 0
  return Math.round(s.length * (5 + tracking) * scale - tracking * scale)
}

function drawText(
  buf: Uint8Array,
  text: string,
  x: number,
  y: number,
  scale: number,
  color: RGB,
  alpha = 1,
  tracking = 1.6,
) {
  const s = text.toUpperCase()
  let cx = x
  const step = Math.round((5 + tracking) * scale)
  const rad = Math.max(1, scale * 0.35)
  for (const ch of s) {
    const glyph = FONT_5X7[ch] ?? FONT_5X7[' ']
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === '1') {
          fillRoundRect(buf, cx + col * scale, y + row * scale, scale * 1.04, scale * 1.04, rad, color, alpha)
        }
      }
    }
    cx += step
  }
}

// ---------- PNG encoding ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function writeU32(out: Uint8Array, offset: number, val: number) {
  out[offset] = (val >>> 24) & 0xff
  out[offset + 1] = (val >>> 16) & 0xff
  out[offset + 2] = (val >>> 8) & 0xff
  out[offset + 3] = val & 0xff
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  writeU32(chunk, 0, data.length)
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i)
  chunk.set(data, 8)
  const crc = crc32(chunk.subarray(4, 8 + data.length))
  writeU32(chunk, 8 + data.length, crc)
  return chunk
}

async function deflateZlib(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate')
  const writer = cs.writable.getWriter()
  void writer.write(raw as unknown as BufferSource)
  void writer.close()
  const chunks: Uint8Array[] = []
  const reader = cs.readable.getReader()
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const ch of chunks) {
    out.set(ch, off)
    off += ch.length
  }
  return out
}

async function encodePng(rgba: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  // Filter type 1 (Sub) compresses smooth gradients and flat cards ~3x better than None.
  const stride = width * 4
  const filtered = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1)
    const srcOff = y * stride
    filtered[rowOff] = 1 // Sub filter
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? rgba[srcOff + i - 4] : 0
      filtered[rowOff + 1 + i] = (rgba[srcOff + i] - left) & 0xff
    }
  }

  const ihdr = new Uint8Array(13)
  writeU32(ihdr, 0, width)
  writeU32(ihdr, 4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const idat = await deflateZlib(filtered)
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = makeChunk('IHDR', ihdr)
  const c2 = makeChunk('IDAT', idat)
  const c3 = makeChunk('IEND', new Uint8Array(0))

  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let off = 0
  out.set(sig, off)
  off += sig.length
  out.set(c1, off)
  off += c1.length
  out.set(c2, off)
  off += c2.length
  out.set(c3, off)
  return out
}

/** Render a sleek 1200×630 Foodwho Open Graph preview PNG. */
export async function renderPostOgPng(input: OgCardInput): Promise<Uint8Array> {
  const buf = new Uint8Array(W * H * 4)

  const isOffer = input.kind === 'offer'
  const isOpen = input.status === 'open'

  // Palette per state
  const bgTop: RGB = !isOpen ? [245, 245, 244] : isOffer ? [255, 247, 237] : [240, 249, 255]
  const bgBot: RGB = !isOpen ? [231, 229, 228] : isOffer ? [255, 237, 213] : [224, 242, 254]
  const accent1: RGB = !isOpen ? [87, 83, 78] : isOffer ? [234, 88, 12] : [2, 132, 199]
  const accent2: RGB = !isOpen ? [120, 113, 108] : isOffer ? [249, 115, 22] : [14, 165, 233]
  const softPill: RGB = !isOpen ? [231, 229, 228] : isOffer ? [255, 237, 213] : [224, 242, 254]
  const ink: RGB = [28, 25, 23]
  const muted: RGB = [120, 113, 108]
  const white: RGB = [255, 255, 255]
  const emerald: RGB = [5, 150, 105]
  const emeraldSoft: RGB = [209, 250, 229]

  // 1. Background vertical gradient
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1)
    const r = Math.round(lerp(bgTop[0], bgBot[0], t))
    const g = Math.round(lerp(bgTop[1], bgBot[1], t))
    const b = Math.round(lerp(bgTop[2], bgBot[2], t))
    const rowOff = y * W * 4
    for (let x = 0; x < W; x++) {
      const i = rowOff + x * 4
      buf[i] = r
      buf[i + 1] = g
      buf[i + 2] = b
      buf[i + 3] = 255
    }
  }

  // Soft decorative orbs
  fillCircle(buf, 1110, 90, 210, accent2, 0.14)
  fillCircle(buf, 100, 560, 180, accent1, 0.1)

  // 2. Main elevated white card with subtle shadow
  fillRoundRect(buf, 62, 56, 1080, 526, 38, [28, 25, 23], 0.08)
  fillRoundRect(buf, 56, 48, 1088, 534, 36, white, 1)
  strokeRoundRect(buf, 56, 48, 1088, 534, 36, 2, [231, 229, 228], 1)

  // Top accent ribbon inside card
  fillRoundRect(buf, 56, 48, 1088, 18, 10, accent1, 1, accent2)

  // 3. Brand mark (Foodwho bento tile) + Brand Title
  fillRoundRect(buf, 104, 104, 72, 72, 20, accent1, 1, accent2)
  // Bento compartments icon inside tile
  fillRoundRect(buf, 118, 118, 20, 22, 5, white, 0.96)
  fillRoundRect(buf, 142, 118, 20, 22, 5, white, 0.96)
  fillRoundRect(buf, 118, 144, 44, 18, 5, white, 0.96)

  drawText(buf, 'FOODWHO', 198, 114, 5.2, ink)
  const kindLabel = isOffer ? 'GROUP ORDER RUN' : 'MEAL ERRAND REQUEST'
  drawText(buf, kindLabel, 198, 158, 2.5, muted)

  // Status badge pill on top right
  const statusUpper =
    input.status === 'open'
      ? 'OPEN NOW'
      : input.status === 'claimed'
        ? 'CLAIMED'
        : input.status === 'closed'
          ? 'CLOSED'
          : input.status === 'cancelled'
            ? 'CANCELLED'
            : 'EXPIRED'
  const badgeColor = input.status === 'open' ? emerald : accent1
  const badgeBg = input.status === 'open' ? emeraldSoft : softPill
  const badgeTextW = measureText(statusUpper, 3.2)
  const badgeW = badgeTextW + 64
  const badgeX = 1096 - badgeW
  fillRoundRect(buf, badgeX, 108, badgeW, 56, 28, badgeBg, 1)
  fillCircle(buf, badgeX + 28, 136, 8, badgeColor, 1)
  drawText(buf, statusUpper, badgeX + 46, 125, 3.2, badgeColor)

  // 4. Three high-contrast telemetry metric tiles
  const tileY = 224
  const tileH = 216
  const tileW = 312
  const gap = 28

  // Tile 1: Cutoff / Meet Time
  const t1x = 104
  fillRoundRect(buf, t1x, tileY, tileW, tileH, 24, [250, 250, 249], 1)
  strokeRoundRect(buf, t1x, tileY, tileW, tileH, 24, 2, [231, 229, 228], 1)
  drawText(buf, 'CUTOFF TIME', t1x + 28, tileY + 28, 2.4, muted)
  const mainTime = input.cutoffText ?? input.meetText ?? 'LIVE'
  drawText(buf, mainTime, t1x + 28, tileY + 78, 8.2, isOpen ? accent1 : ink, 1, 1.3)
  const subTime = input.meetText && input.cutoffText ? `BUY AT ${input.meetText}` : 'ASIA/TAIPEI'
  drawText(buf, subTime, t1x + 28, tileY + 166, 2.4, muted)

  // Tile 2: Participants / Capacity
  const t2x = t1x + tileW + gap
  fillRoundRect(buf, t2x, tileY, tileW, tileH, 24, [250, 250, 249], 1)
  strokeRoundRect(buf, t2x, tileY, tileW, tileH, 24, 2, [231, 229, 228], 1)
  if (isOffer) {
    drawText(buf, 'PARTICIPANTS', t2x + 28, tileY + 28, 2.4, muted)
    const countStr = input.capacity != null ? `${input.joinCount}/${input.capacity}` : `+${input.joinCount}`
    drawText(buf, countStr, t2x + 28, tileY + 78, 8.2, ink, 1, 1.3)
    if (input.capacity != null && input.capacity > 0) {
      const ratio = clamp(input.joinCount / input.capacity, 0, 1)
      fillRoundRect(buf, t2x + 28, tileY + 162, tileW - 56, 18, 9, [231, 229, 228], 1)
      if (ratio > 0) {
        fillRoundRect(
          buf,
          t2x + 28,
          tileY + 162,
          Math.max(18, Math.round((tileW - 56) * ratio)),
          18,
          9,
          accent1,
          1,
          accent2,
        )
      }
    } else {
      drawText(buf, 'OPEN SEATS', t2x + 28, tileY + 166, 2.4, emerald)
    }
  } else {
    drawText(buf, 'HELPERS', t2x + 28, tileY + 28, 2.4, muted)
    drawText(buf, `${input.helpCount}`, t2x + 28, tileY + 78, 8.2, ink, 1, 1.3)
    drawText(buf, input.status === 'claimed' ? 'MATCHED' : 'WAITING', t2x + 28, tileY + 166, 2.4, accent1)
  }

  // Tile 3: Fee or Menu Items
  const t3x = t2x + tileW + gap
  fillRoundRect(buf, t3x, tileY, tileW, tileH, 24, [250, 250, 249], 1)
  strokeRoundRect(buf, t3x, tileY, tileW, tileH, 24, 2, [231, 229, 228], 1)
  if (input.feeOffered != null) {
    drawText(buf, 'ERRAND FEE', t3x + 28, tileY + 28, 2.4, muted)
    drawText(buf, `$${input.feeOffered}`, t3x + 28, tileY + 78, 8.2, emerald, 1, 1.3)
    drawText(buf, 'DIRECT PAY', t3x + 28, tileY + 166, 2.4, muted)
  } else if (input.itemCount > 0) {
    drawText(buf, 'MENU ITEMS', t3x + 28, tileY + 28, 2.4, muted)
    drawText(buf, `${input.itemCount}`, t3x + 28, tileY + 78, 8.2, accent1, 1, 1.3)
    drawText(buf, 'QUICK PICK', t3x + 28, tileY + 166, 2.4, muted)
  } else {
    drawText(buf, 'ORDER TYPE', t3x + 28, tileY + 28, 2.4, muted)
    drawText(buf, isOffer ? '+1' : 'RUN', t3x + 28, tileY + 78, 8.2, accent1, 1, 1.3)
    drawText(buf, input.hasStore ? 'STORE LINKED' : 'LIVE ORDER', t3x + 28, tileY + 166, 2.4, muted)
  }

  // 5. Bottom action CTA strip
  const ctaY = 478
  fillRoundRect(buf, 104, ctaY, 992, 68, 20, isOpen ? accent1 : [87, 83, 78], 1, isOpen ? accent2 : [120, 113, 108])
  const ctaText = !isOpen
    ? 'VIEW ORDER DETAILS ON FOODWHO'
    : isOffer
      ? 'TAP LINK TO +1 AND JOIN THIS ORDER'
      : 'TAP LINK TO HELP WITH THIS ERRAND'
  drawText(buf, ctaText, 140, ctaY + 22, 3.3, white)
  drawText(buf, '>', 1044, ctaY + 20, 3.8, white)

  return encodePng(buf, W, H)
}
