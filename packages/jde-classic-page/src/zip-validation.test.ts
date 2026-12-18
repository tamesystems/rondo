import { readFileSync } from 'node:fs'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import * as XLSX from 'xlsx'

import { readZipEntries, writeZip } from './index.ts'

vi.mock('node:zlib', async (load) => {
  const zlib = await load<typeof import('node:zlib')>()
  return {
    ...zlib,
    deflateRawSync: vi.fn(zlib.deflateRawSync),
    inflateRawSync: vi.fn(zlib.inflateRawSync),
  }
})

afterEach(() => vi.resetAllMocks())

const file = { path: 'home.html', data: Buffer.from('test') }

function sample(files = [file]) {
  const bytes = Buffer.from(writeZip(files))
  const end = bytes.length - 22
  const central = bytes.readUInt32LE(end + 16)
  return { bytes, end, central }
}

describe('ZIP32 verification', () => {
  it.each([
    ['disk number', 4],
    ['directory disk', 6],
    ['disk count', 8],
    ['total count', 10],
    ['directory size', 12],
    ['directory offset', 16],
  ] as const)('checks the end record %s', (_, offset) => {
    const { bytes, end } = sample()
    bytes.writeUInt8(bytes.readUInt8(end + offset) ^ 1, end + offset)
    expect(() => readZipEntries(bytes)).toThrow()
  })

  it('consumes the full declared directory', () => {
    const { bytes, end } = sample()
    bytes.writeUInt32LE(0, end + 8)
    expect(() => readZipEntries(bytes)).toThrow()
  })

  it.each([
    ['extra', 30],
    ['comment', 32],
    ['starting disk', 34],
  ] as const)('checks the central %s field', (_, offset) => {
    const { bytes, central } = sample()
    bytes.writeUInt16LE(1, central + offset)
    expect(() => readZipEntries(bytes)).toThrow()
  })

  it.each([
    ['name', 30],
    ['method', 8],
    ['flags', 6],
    ['size', 22],
    ['CRC32', 14],
  ] as const)('checks the local %s against the central record', (_, offset) => {
    const { bytes } = sample()
    bytes.writeUInt8(bytes.readUInt8(offset) ^ 1, offset)
    expect(() => readZipEntries(bytes)).toThrow()
  })

  it.each([false, true])('verifies a data descriptor with signature %s', (signed) => {
    const { bytes, central, end } = sample()
    const descriptor = Buffer.alloc(signed ? 16 : 12)
    if (signed) {
      descriptor.writeUInt32LE(0x08074b50)
    }
    bytes.copy(descriptor, signed ? 4 : 0, 14, 26)
    bytes.fill(0, 14, 26)
    bytes.writeUInt16LE(0x0808, 6)
    bytes.writeUInt16LE(0x0808, central + 8)
    bytes.writeUInt32LE(central + descriptor.length, end + 16)
    const archive = Buffer.concat([bytes.subarray(0, central), descriptor, bytes.subarray(central)])
    expect(Buffer.from(readZipEntries(archive)[0]!.data)).toEqual(file.data)
    archive.writeUInt32LE(99, central + descriptor.length - 4)
    expect(() => readZipEntries(archive)).toThrow(/data descriptor/)
  })

  it('bounds inflate to the declared byte count', () => {
    const { bytes, central } = sample()
    bytes.writeUInt32LE(1, 22)
    bytes.writeUInt32LE(1, central + 24)
    expect(() => readZipEntries(bytes)).toThrow()
    expect(inflateRawSync).toHaveBeenCalledWith(expect.any(Uint8Array), { maxOutputLength: 1 })
  })

  it('checks the cumulative decoded budget before inflating the next entry', () => {
    const { bytes, central } = sample([file, file])
    const second = central + 46 + file.path.length
    const local = bytes.readUInt32LE(second + 42)
    bytes.writeUInt32LE(64 * 1024 * 1024, local + 22)
    bytes.writeUInt32LE(64 * 1024 * 1024, second + 24)
    expect(() => readZipEntries(bytes)).toThrow(/decoded size limit/)
    expect(inflateRawSync).toHaveBeenCalledTimes(1)
  })

  it('checks every UTF-8 name length before compressing', () => {
    expect(() => writeZip([file, { ...file, path: 'é'.repeat(32768) }])).toThrow(/name.*65535/)
    expect(deflateRawSync).not.toHaveBeenCalled()
  })

  it('preflights the archive size before compressing the first entry', () => {
    const longName = { path: 'a'.repeat(65535), data: new Uint8Array() }
    vi.mocked(deflateRawSync).mockImplementationOnce(() => {
      throw new Error('compression started')
    })
    expect(() => writeZip(Array(32768).fill(longName))).toThrow(/Too large for a zip archive/)
    expect(deflateRawSync).not.toHaveBeenCalled()
  })

  it.each(['C:/assets/app.js', 'C:local.js', '../app.js', '/abs.js', 'a\\b'])(
    'rejects the reader path %s',
    (path) => {
      const { bytes, central } = sample([{ ...file, path: 'a'.repeat(path.length) }])
      bytes.write(path, 30)
      bytes.write(path, central + 46)
      expect(() => readZipEntries(bytes)).toThrow(/Invalid zip entry path/)
    },
  )

  it('rejects drive-qualified writer paths', () => {
    expect(() => writeZip([{ ...file, path: 'C:/assets/app.js' }])).toThrow(
      /Invalid zip entry path/,
    )
  })

  it('declares the Node floor required for zlib.crc32', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(manifest.engines.node).toBe('>=22.2.0')
  })

  it.each([false, true])('round-trips a SheetJS ZIP with compression %s', (compression) => {
    const container = XLSX.CFB.utils.cfb_new()
    XLSX.CFB.utils.cfb_add(container, file.path, file.data)
    const archive = XLSX.CFB.write(container, { fileType: 'zip', type: 'buffer', compression })
    expect(archive.readUInt16LE(8)).toBe(compression ? 8 : 0)
    const entries = readZipEntries(archive)
    expect(entries.map(({ path, data }) => ({ path, data: Buffer.from(data) }))).toEqual([file])
    const independent = XLSX.CFB.read(Buffer.from(writeZip(entries)), { type: 'buffer' })
    expect(Buffer.from(XLSX.CFB.find(independent, file.path).content)).toEqual(file.data)
  })
})
