import { buildBinaryDataUri } from '@tamesystems/rondo-host'

// Pure TypeScript freehand signature rasterizer & valid PNG (`image/png`) encoder.
// Works identically in Web, Node, and Hermes React Native (Android/iOS) with zero native canvas deps,
// producing compact binary PNG payloads ready for JD Edwards `F00165` Media Object upload.

export interface SignaturePoint {
  readonly x: number
  readonly y: number
}

export type SignatureStroke = readonly SignaturePoint[]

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

const CRC_TABLE = (() => {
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

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + (bytes[i] ?? 0)) % 65521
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

function drawSegment(
  pixels: Uint8Array,
  width: number,
  height: number,
  a: SignaturePoint,
  b: SignaturePoint,
): void {
  const x0 = Math.round(a.x)
  const y0 = Math.round(a.y)
  const x1 = Math.round(b.x)
  const y1 = Math.round(b.y)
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

/** Rasterizes freehand inkstrokes into a valid grayscale PNG (`image/png`) suitable for `F00165`. */
export function encodeSignatureRasterPng(
  strokes: readonly SignatureStroke[],
  options?: {
    readonly width?: number | undefined
    readonly height?: number | undefined
    readonly fileName?: string | undefined
  },
): EncodedSignaturePng {
  const width = Math.max(32, Math.min(options?.width ?? DEFAULT_WIDTH, 640))
  const height = Math.max(32, Math.min(options?.height ?? DEFAULT_HEIGHT, 320))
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
    dataUri: buildBinaryDataUri(bytes, 'image/png'),
    strokeCount: strokes.length,
  }
}
