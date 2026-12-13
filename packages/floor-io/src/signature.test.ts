import { describe, expect, it } from 'vite-plus/test'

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
