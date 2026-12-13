import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { readZipEntries, writeZip, type ZipEntry } from './zip.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const sampleEntries: readonly ZipEntry[] = [
  { path: 'home.html', data: encoder.encode('<!doctype html><title>E1</title>') },
  { path: 'assets/index.js', data: encoder.encode('console.error("x")'.repeat(500)) },
  { path: 'assets/empty.css', data: new Uint8Array(0) },
  { path: 'assets/caf\u00e9.txt', data: encoder.encode('hello caf\u00e9') },
]

describe('writeZip and readZipEntries', () => {
  afterEach(() => vi.useRealTimers())

  it('round-trips entries with paths, empty files, and UTF-8 names preserved', () => {
    const archive = writeZip(sampleEntries)
    expect(archive).toBeInstanceOf(Uint8Array)
    // Local file header magic PK\x03\x04
    expect(Array.from(archive.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04])

    const decoded = readZipEntries(archive)
    expect(decoded.map((entry) => entry.path)).toEqual(sampleEntries.map((entry) => entry.path))
    for (let i = 0; i < sampleEntries.length; i += 1) {
      expect(decoder.decode(decoded[i]!.data)).toBe(decoder.decode(sampleEntries[i]!.data))
    }
  })

  it('produces identical bytes across different wall-clock times', () => {
    vi.useFakeTimers({ now: new Date('2001-02-03T04:05:06Z') })
    const earlier = writeZip(sampleEntries)
    vi.setSystemTime(new Date('2031-07-08T09:10:11Z'))
    const later = writeZip(sampleEntries)
    expect(Buffer.compare(earlier, later)).toBe(0)
  })

  it('refuses invalid entry paths', () => {
    expect(() => writeZip([{ path: '../escape.js', data: new Uint8Array() }])).toThrow(/traversal/)
    expect(() => writeZip([{ path: '/abs.js', data: new Uint8Array() }])).toThrow(/forward slashes/)
  })

  it('refuses more entries than the 32-bit zip format can count', () => {
    const tooMany = Array.from({ length: 0x10000 }, () => sampleEntries[0]!)
    expect(() => writeZip(tooMany)).toThrow(/Too many files/)
  })

  it('detects CRC32 corruption when reading an archive', () => {
    const archive = writeZip([sampleEntries[0]!])
    const corrupted = new Uint8Array(archive)
    // Flip a byte in the central directory CRC32 field near the end of the archive.
    const eocdOffset = corrupted.length - 22
    const cdOffset = new DataView(corrupted.buffer).getUint32(eocdOffset + 16, true)
    corrupted[cdOffset + 16] = (corrupted[cdOffset + 16]! ^ 0xff) & 0xff
    expect(() => readZipEntries(corrupted)).toThrow(/CRC32/)
  })

  it('rejects non-zip input', () => {
    expect(() => readZipEntries(encoder.encode('not a zip file'))).toThrow(
      /End of Central Directory/,
    )
  })
})
