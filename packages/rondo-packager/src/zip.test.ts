import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import * as XLSX from 'xlsx'

import { createZip } from './zip.ts'

const entries = [
  { path: 'home.html', data: Buffer.from('<!doctype html>') },
  { path: 'assets/index.js', data: Buffer.from('console.error("x")'.repeat(1000)) },
]

function contents(archive: Buffer) {
  // SheetJS reads xlsx files, which are zips, so it's an independent check of what was written.
  const container = XLSX.CFB.read(archive, { type: 'buffer' })
  const files: Record<string, string> = {}
  container.FullPaths.forEach((path: string, index: number) => {
    const content = container.FileIndex[index]?.content
    // SheetJS adds a marker entry of its own to what it reads.
    if (content && content.length > 0 && !path.includes('Sh33tJ5')) {
      files[path.replace(/^[^/]*\//, '')] = Buffer.from(content as Uint8Array).toString()
    }
  })
  return files
}

describe('createZip', () => {
  afterEach(() => vi.useRealTimers())

  it('writes an archive another reader can open, with paths kept at the root', () => {
    expect(contents(createZip(entries))).toEqual({
      'home.html': '<!doctype html>',
      'assets/index.js': 'console.error("x")'.repeat(1000),
    })
  })

  it('produces the same bytes for the same files, whenever it runs', () => {
    vi.useFakeTimers({ now: new Date('2001-02-03T04:05:06Z') })
    const earlier = createZip(entries)
    vi.setSystemTime(new Date('2031-07-08T09:10:11Z'))
    const later = createZip(entries)
    expect(earlier.equals(later)).toBe(true)
  })

  it('refuses more entries than the format can count', () => {
    const tooMany = Array.from({ length: 0x10000 }, () => entries[0]!)
    expect(() => createZip(tooMany)).toThrow(/Too many files/)
  })
})
