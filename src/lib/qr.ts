/**
 * Tiny, zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M,
 * Versions 1–10, up to 213 UTF-8 bytes — plenty for /p/<uuid> share URLs).
 */

type VersionSpec = {
  version: number
  totalCodewords: number
  ecPerBlock: number
  blocks: [number, number][] // [count, dataCodewords]
  alignment: number[]
}

// Level M specifications for QR versions 1..10 (ISO/IEC 18004 Table 9)
const SPECS: VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, blocks: [[1, 16]], alignment: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, blocks: [[1, 28]], alignment: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, blocks: [[1, 44]], alignment: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, blocks: [[2, 32]], alignment: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, blocks: [[2, 43]], alignment: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, blocks: [[4, 27]], alignment: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, blocks: [[4, 31]], alignment: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], alignment: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], alignment: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], alignment: [6, 28, 50] },
]

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGenerator(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const factor = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen)
  const rem = new Uint8Array(ecLen)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor)
      }
    }
  }
  return rem
}

function bchFormatBits(format5: number): number {
  let d = format5 << 10
  for (let i = 4; i >= 0; i--) {
    if (d & (1 << (i + 10))) d ^= 0x537 << i
  }
  return ((format5 << 10) | d) ^ 0x5412
}

function bchVersionBits(version: number): number {
  let d = version << 12
  for (let i = 5; i >= 0; i--) {
    if (d & (1 << (i + 12))) d ^= 0x1f25 << i
  }
  return (version << 12) | d
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalData = spec.blocks.reduce((acc, [c, n]) => acc + c * n, 0)
  const bits: number[] = []
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  // Byte mode indicator (0100)
  push(0b0100, 4)
  // Character count indicator (8 bits for V1-9, 16 bits for V10)
  push(bytes.length, spec.version >= 10 ? 16 : 8)
  for (const b of bytes) push(b, 8)
  // Terminator (up to 4 zeros)
  const capBits = totalData * 8
  const term = Math.min(4, capBits - bits.length)
  for (let i = 0; i < term; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(totalData)
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]
    out[i] = byte
  }
  const pads = [0xec, 0x11]
  for (let i = bits.length / 8, p = 0; i < totalData; i++, p++) {
    out[i] = pads[p % 2]
  }
  return out
}

function interleave(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (const [count, len] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + len)
      dataBlocks.push(slice)
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock))
      offset += len
    }
  }
  const out = new Uint8Array(spec.totalCodewords)
  let idx = 0
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length))
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out[idx++] = blk[i]
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) out[idx++] = blk[i]
  }
  return out
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function buildMatrix(spec: VersionSpec, codewords: Uint8Array, mask: number): boolean[][] {
  const size = spec.version * 4 + 17
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const set = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = dark
      reserved[r][c] = true
    }
  }

  // Finder patterns + separators
  const drawFinder = (tr: number, tc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr
        const c = tc + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        set(r, c, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Alignment patterns
  const pos = spec.alignment
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) {
        continue
      }
      const cr = pos[i]
      const cc = pos[j]
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          set(cr + dr, cc + dc, dark)
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) set(6, i, i % 2 === 0)
    if (!reserved[i][6]) set(i, 6, i % 2 === 0)
  }

  // Dark module
  set(size - 8, 8, true)

  // Reserve format info slots
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = true
      reserved[i][8] = true
    }
  }
  for (let i = size - 8; i < size; i++) {
    reserved[8][i] = true
    reserved[i][8] = true
  }

  // Version info (V7+)
  if (spec.version >= 7) {
    const vbits = bchVersionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = ((vbits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = (i % 3) + size - 11
      set(a, b, dark)
      set(b, a, dark)
    }
  }

  // Place data bits in upward/downward 2-column zig-zag
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc
        if (reserved[r][c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1
          bitIdx++
        }
        grid[r][c] = maskBit(mask, r, c) ? !dark : dark
      }
    }
    upward = !upward
  }

  // Write format info (ECC Level M = 00)
  const fmt = bchFormatBits((0b00 << 3) | mask)
  for (let i = 0; i < 15; i++) {
    const dark = ((fmt >>> i) & 1) === 1
    // Copy 1 (around top-left)
    if (i < 6) grid[i][8] = dark
    else if (i === 6) grid[7][8] = dark
    else if (i === 7) grid[8][8] = dark
    else if (i === 8) grid[8][7] = dark
    else grid[8][14 - i] = dark

    // Copy 2 (top-right & bottom-left)
    if (i < 8) grid[8][size - 1 - i] = dark
    else grid[size - 15 + i][8] = dark
  }

  return grid
}

function penalty(grid: boolean[][]): number {
  const n = grid.length
  let score = 0
  // Horizontal & vertical runs
  for (let r = 0; r < n; r++) {
    let runH = 1
    let runV = 1
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        runH++
        if (runH === 5) score += 3
        else if (runH > 5) score += 1
      } else runH = 1

      if (grid[c][r] === grid[c - 1][r]) {
        runV++
        if (runV === 5) score += 3
        else if (runV > 5) score += 1
      } else runV = 1
    }
  }
  // 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c]
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3
    }
  }
  return score
}

/** Encode a UTF-8 string into a QR boolean matrix (null if too long). */
export function encodeQrMatrix(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text)
  const spec = SPECS.find((s) => {
    const cap = s.blocks.reduce((acc, [c, n]) => acc + c * n, 0)
    const overhead = s.version >= 10 ? 3 : 2
    return bytes.length + overhead <= cap
  })
  if (!spec) return null

  const data = encodeDataCodewords(bytes, spec)
  const codewords = interleave(data, spec)

  let bestGrid: boolean[][] | null = null
  let bestScore = Number.POSITIVE_INFINITY
  for (let m = 0; m < 8; m++) {
    const g = buildMatrix(spec, codewords, m)
    const s = penalty(g)
    if (s < bestScore) {
      bestScore = s
      bestGrid = g
    }
  }
  return bestGrid
}
