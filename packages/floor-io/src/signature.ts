// Pure ES2022 freehand signature rasterizer and valid PNG (`image/png`) encoder.
// Works identically in browsers, Node.js, and Hermes React Native with zero native canvas or DOM deps.

/**
 * 2D point coordinate on a freehand signature pad.
 * @public
 */
export interface SignaturePoint {
  readonly x: number
  readonly y: number
}

/**
 * Ordered list of points forming a single continuous pen stroke.
 * @public
 */
export type SignatureStroke = readonly SignaturePoint[]

/**
 * Optional raster dimensions and file name for `encodeSignatureRasterPng`.
 * @public
 */
export interface SignaturePngOptions {
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly fileName?: string | undefined
}

/**
 * Rasterized grayscale PNG signature payload with raw bytes and base64 data URI.
 * @public
 */
export interface EncodedSignaturePng {
  readonly bytes: Uint8Array
  readonly mimeType: 'image/png'
  readonly fileName: string
  readonly dataUri: string
  readonly strokeCount: number
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const DEFAULT_WIDTH = 320
const DEFAULT_HEIGHT = 120
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? 0
}

function encodeBase64(bytes: Uint8Array): string {
  const out: string[] = []
  let i = 0
  while (i + 2 < bytes.length) {
    const triplet = (byteAt(bytes, i) << 16) | (byteAt(bytes, i + 1) << 8) | byteAt(bytes, i + 2)
    out.push(
      BASE64_ALPHABET.charAt((triplet >>> 18) & 0x3f),
      BASE64_ALPHABET.charAt((triplet >>> 12) & 0x3f),
      BASE64_ALPHABET.charAt((triplet >>> 6) & 0x3f),
      BASE64_ALPHABET.charAt(triplet & 0x3f),
    )
    i += 3
  }
  const remaining = bytes.length - i
  if (remaining === 1) {
    const b0 = byteAt(bytes, i)
    out.push(
      BASE64_ALPHABET.charAt((b0 >>> 2) & 0x3f),
      BASE64_ALPHABET.charAt((b0 << 4) & 0x3f),
      '==',
    )
  } else if (remaining === 2) {
    const pair = (byteAt(bytes, i) << 8) | byteAt(bytes, i + 1)
    out.push(
      BASE64_ALPHABET.charAt((pair >>> 10) & 0x3f),
      BASE64_ALPHABET.charAt((pair >>> 4) & 0x3f),
      BASE64_ALPHABET.charAt((pair << 2) & 0x3f),
      '=',
    )
  }
  return out.join('')
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC_TABLE[(c ^ byteAt(bytes, i)) & 0xff] ?? 0) ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + byteAt(bytes, i)) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function writeU32Be(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff
  buf[offset + 1] = (val >>> 16) & 0xff
  buf[offset + 2] = (val >>> 8) & 0xff
  buf[offset + 3] = val & 0xff
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  writeU32Be(out, 0, data.length)
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i)
  }
  out.set(data, 8)
  writeU32Be(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535
  const blocks = Math.max(1, Math.ceil(raw.length / maxBlock))
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4)
  out[0] = 0x78
  out[1] = 0x01
  let outPos = 2
  let inPos = 0
  for (let b = 0; b < blocks; b += 1) {
    const len = Math.min(maxBlock, raw.length - inPos)
    const isLast = b === blocks - 1
    out[outPos++] = isLast ? 0x01 : 0x00
    out[outPos++] = len & 0xff
    out[outPos++] = (len >>> 8) & 0xff
    const nlen = ~len & 0xffff
    out[outPos++] = nlen & 0xff
    out[outPos++] = (nlen >>> 8) & 0xff
    out.set(raw.subarray(inPos, inPos + len), outPos)
    outPos += len
    inPos += len
  }
  writeU32Be(out, outPos, adler32(raw))
  return out
}

function paintDot(pixels: Uint8Array, width: number, height: number, cx: number, cy: number): void {
  for (let dy = -1; dy <= 1; dy += 1) {
    const py = cy + dy
    if (py < 0 || py >= height) {
      continue
    }
    for (let dx = -1; dx <= 1; dx += 1) {
      const px = cx + dx
      if (px < 0 || px >= width) {
        continue
      }
      pixels[py * (width + 1) + 1 + px] = 0x16
    }
  }
}

// Clip rounded pixel coordinates with exact ratios. For opposite large finite endpoints,
// even their difference can overflow a Number, and distinct pad edges can round to the same t.
function clipSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  height: number,
): readonly [number, number, number, number] | undefined {
  // The 3-by-3 brush can reach the pad from one pixel beyond its edges.
  function withinBrushRange(start: number, end: number, size: number): boolean {
    return Math.min(start, end) >= -1 && Math.max(start, end) <= size
  }
  if (withinBrushRange(x0, x1, width) && withinBrushRange(y0, y1, height)) {
    return [x0, y0, x1, y1]
  }

  const x = BigInt(x0)
  const y = BigInt(y0)
  const dx = BigInt(x1) - x
  const dy = BigInt(y1) - y
  type Ratio = readonly [bigint, bigint]
  let enter: Ratio = [0n, 1n]
  let exit: Ratio = [1n, 1n]

  // Each pad edge restricts the interval of t satisfying direction * t <= limit.
  const edges = [
    [-dx, x + 1n],
    [dx, BigInt(width) - x],
    [-dy, y + 1n],
    [dy, BigInt(height) - y],
  ] as const
  for (const [direction, limit] of edges) {
    if (direction === 0n && limit < 0n) {
      return undefined
    }
    if (direction < 0n && -limit * enter[1] > enter[0] * -direction) {
      enter = [-limit, -direction]
    }
    if (direction > 0n && limit * exit[1] < exit[0] * direction) {
      exit = [limit, direction]
    }
  }
  if (enter[0] * exit[1] > exit[0] * enter[1]) {
    return undefined
  }

  function pixel(origin: bigint, delta: bigint, [n, d]: Ratio): number {
    // Shift by one so integer division rounds ties toward +Infinity even at the lower edge.
    const shifted = (origin + 1n) * d + delta * n
    return Number((2n * shifted + d) / (2n * d)) - 1
  }
  return [pixel(x, dx, enter), pixel(y, dy, enter), pixel(x, dx, exit), pixel(y, dy, exit)]
}

function drawSegment(
  pixels: Uint8Array,
  width: number,
  height: number,
  a: SignaturePoint,
  b: SignaturePoint,
): void {
  if (
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(b.x) ||
    !Number.isFinite(b.y)
  ) {
    throw new RangeError('Signature coordinates must be finite')
  }
  const clipped = clipSegment(
    Math.round(a.x),
    Math.round(a.y),
    Math.round(b.x),
    Math.round(b.y),
    width,
    height,
  )
  if (!clipped) {
    return
  }
  const [x0, y0, x1, y1] = clipped
  const steps = Math.max(1, Math.abs(x1 - x0), Math.abs(y1 - y0))
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps
    paintDot(pixels, width, height, Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t))
  }
}

function rasterizeStrokes(
  raw: Uint8Array,
  width: number,
  height: number,
  strokes: readonly SignatureStroke[],
): void {
  for (const stroke of strokes) {
    for (let i = 0; i < stroke.length; i += 1) {
      const pt = stroke[i]
      const prev = i > 0 ? stroke[i - 1] : pt
      if (pt !== undefined && prev !== undefined) {
        drawSegment(raw, width, height, prev, pt)
      }
    }
  }
}

function rasterDimension(value: number | undefined, fallback: number, maximum: number): number {
  const dimension = value === undefined || Number.isNaN(value) ? fallback : Math.trunc(value)
  return Math.max(32, Math.min(dimension, maximum))
}

/**
 * Rasterizes freehand ink strokes into a valid 8-bit grayscale PNG (`image/png`) with raw bytes
 * and an RFC 2397 base64 data URI.
 * @public
 */
export function encodeSignatureRasterPng(
  strokes: readonly SignatureStroke[],
  options?: SignaturePngOptions,
): EncodedSignaturePng {
  const width = rasterDimension(options?.width, DEFAULT_WIDTH, 640)
  const height = rasterDimension(options?.height, DEFAULT_HEIGHT, 320)
  const stride = width + 1
  const raw = new Uint8Array(stride * height)
  raw.fill(0xff)
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0x00 // PNG filter type 0 (None)
  }
  rasterizeStrokes(raw, width, height, strokes)
  const ihdr = new Uint8Array(13)
  writeU32Be(ihdr, 0, width)
  writeU32Be(ihdr, 4, height)
  ihdr[8] = 8 // 8-bit depth
  ihdr[9] = 0 // Grayscale color type
  const ihdrChunk = makePngChunk('IHDR', ihdr)
  const idatChunk = makePngChunk('IDAT', zlibStore(raw))
  const iendChunk = makePngChunk('IEND', new Uint8Array(0))
  const bytes = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  )
  let pos = 0
  bytes.set(PNG_SIGNATURE, pos)
  pos += PNG_SIGNATURE.length
  bytes.set(ihdrChunk, pos)
  pos += ihdrChunk.length
  bytes.set(idatChunk, pos)
  pos += idatChunk.length
  bytes.set(iendChunk, pos)

  const fileName = options?.fileName?.trim() || 'signature.png'
  return {
    bytes,
    mimeType: 'image/png',
    fileName,
    dataUri: `data:image/png;base64,${encodeBase64(bytes)}`,
    strokeCount: strokes.length,
  }
}
