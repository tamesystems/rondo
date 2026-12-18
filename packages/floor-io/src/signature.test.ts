import { inflateSync } from 'node:zlib'

import { describe, expect, it, vi } from 'vite-plus/test'

import { encodeSignatureRasterPng } from './signature.ts'

function readU32Be(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  )
}

describe('Freehand signature raster PNG encoder', () => {
  it('emits a valid 8-bit grayscale PNG magic header, IHDR, IEND, and matching base64 data URI', () => {
    const encoded = encodeSignatureRasterPng(
      [
        [
          { x: 10, y: 20 },
          { x: 60, y: 40 },
          { x: 90, y: 15 },
        ],
      ],
      { width: 160, height: 80, fileName: '  pod-sign.png  ' },
    )

    expect(encoded.mimeType).toBe('image/png')
    expect(encoded.fileName).toBe('pod-sign.png')
    expect(encoded.strokeCount).toBe(1)

    // PNG 8-byte magic header
    expect(Array.from(encoded.bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    // IHDR chunk header and dimensions
    expect(String.fromCharCode(...encoded.bytes.subarray(12, 16))).toBe('IHDR')
    expect(readU32Be(encoded.bytes, 16)).toBe(160)
    expect(readU32Be(encoded.bytes, 20)).toBe(80)
    expect(encoded.bytes[24]).toBe(8)
    expect(encoded.bytes[25]).toBe(0)
    // IEND chunk at end
    expect(
      String.fromCharCode(
        ...encoded.bytes.subarray(encoded.bytes.length - 8, encoded.bytes.length - 4),
      ),
    ).toBe('IEND')

    // Verify pure ES2022 base64 encoder matches Node Buffer base64 byte-for-byte
    expect(encoded.dataUri).toBe(
      `data:image/png;base64,${Buffer.from(encoded.bytes).toString('base64')}`,
    )
  })

  it('clamps dimensions, defaults filename, and renders different bytes for inked vs blank pads', () => {
    const blank = encodeSignatureRasterPng([], { width: 10, height: 1000, fileName: '   ' })
    expect(blank.fileName).toBe('signature.png')
    expect(readU32Be(blank.bytes, 16)).toBe(32)
    expect(readU32Be(blank.bytes, 20)).toBe(320)

    const inked = encodeSignatureRasterPng(
      [
        [
          { x: 16, y: 16 },
          { x: 24, y: 24 },
        ],
      ],
      {
        width: 32,
        height: 32,
      },
    )
    const blankSmall = encodeSignatureRasterPng([], { width: 32, height: 32 })
    expect(inked.bytes).not.toEqual(blankSmall.bytes)
  })
})

// Decode the encoder's 8-bit grayscale, filter-0 PNG subset independently of its zlib writer.
function decodeRows(bytes: Uint8Array): Buffer[] {
  const png = Buffer.from(bytes)
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  expect(width).toBeGreaterThan(0)
  expect(height).toBeGreaterThan(0)
  const idat = []
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset)
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      idat.push(png.subarray(offset + 8, offset + 8 + length))
    }
    offset += 12 + length
  }
  const raw = inflateSync(Buffer.concat(idat))
  expect(raw.length).toBe((width + 1) * height)
  return Array.from({ length: height }, (_, y) => {
    const start = y * (width + 1)
    expect(raw[start]).toBe(0)
    return raw.subarray(start + 1, start + 1 + width)
  })
}

it.each([
  [32.5, 32, 32, 32],
  [NaN, 32, 320, 32],
  [640, 320.5, 640, 320],
])('decodes scanlines for dimensions %s by %s', (width, height, expectedWidth, expectedHeight) => {
  const stroke = [{ x: expectedWidth - 1, y: expectedHeight - 1 }]
  const rows = decodeRows(encodeSignatureRasterPng([stroke], { width, height }).bytes)
  expect(rows).toHaveLength(expectedHeight)
  expect(rows[0]).toHaveLength(expectedWidth)
  expect(rows[0]?.[0]).toBe(255)
  expect(rows.at(-1)?.at(-1)).toBe(22)
})

// Interrupt the legacy unbounded pixel walk deterministically, including on infinite input.
function withPixelBudget(run: () => void): void {
  const round = Math.round
  let calls = 0
  const spy = vi.spyOn(Math, 'round').mockImplementation((value) => {
    if (++calls > 4096) {
      throw new Error('Pixel budget exceeded')
    }
    return round(value)
  })
  try {
    run()
  } finally {
    spy.mockRestore()
  }
}

it('rejects non-finite stroke coordinates', () => {
  withPixelBudget(() => {
    for (const point of [
      { x: Infinity, y: 0 },
      { x: 0, y: NaN },
    ]) {
      expect(() => encodeSignatureRasterPng([[{ x: 0, y: 0 }, point]])).toThrow(RangeError)
    }
  })
})

it('clips distant crossing strokes and discards strokes that miss the pad', () => {
  const far = Number.MAX_VALUE
  const strokes = [
    [
      { x: -far, y: -far },
      { x: far, y: far },
    ],
    [
      { x: 10, y: -far },
      { x: 10, y: far },
    ],
    [
      { x: -far, y: -10 },
      { x: far, y: -10 },
    ],
  ]
  withPixelBudget(() => {
    const rows = decodeRows(encodeSignatureRasterPng(strokes, { width: 32, height: 32 }).bytes)
    for (const [y, row] of rows.entries()) {
      for (const [x, pixel] of row.entries()) {
        expect(pixel).toBe(Math.abs(x - y) <= 2 || Math.abs(x - 10) <= 1 ? 22 : 255)
      }
    }
  })
})
