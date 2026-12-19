import { readdirSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  parseRedwoodSvg,
  REDWOOD_EXCLUDED,
  REDWOOD_ICON_DIR,
  REDWOOD_ICON_MODULE,
  REDWOOD_ICON_SOURCES,
  renderRedwoodIconsModule,
} from './redwood-icons.ts'

const OPEN =
  '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">'
const svg = (...paths: string[]) => [OPEN, ...paths, '</svg>'].join('\n')

describe('Redwood icons', () => {
  it('keeps the generated module in step with the source SVGs', () => {
    expect(readFileSync(REDWOOD_ICON_MODULE, 'utf8')).toBe(renderRedwoodIconsModule())
  })

  const vendored = readdirSync(REDWOOD_ICON_DIR, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.svg'))
    .map((file) =>
      relative(REDWOOD_ICON_DIR, resolve(REDWOOD_ICON_DIR, file)).replaceAll('\\', '/'),
    )
    .sort((a, b) => a.localeCompare(b))

  it('vendors every icon the mapping uses, with its attribution', () => {
    const missing = Object.values(REDWOOD_ICON_SOURCES).filter(
      (source) => !vendored.includes(`${source}.svg`),
    )
    expect(missing).toEqual([])
    const attribution = readFileSync(resolve(REDWOOD_ICON_DIR, 'ATTRIBUTION.txt'), 'utf8')
    expect(attribution).toContain('Icon Library by Oracle')
    expect(attribution).toContain('CC BY 4.0')
  })

  it('lists exactly the vendored SVGs in index.csv', () => {
    const [header, ...rows] = readFileSync(resolve(REDWOOD_ICON_DIR, 'index.csv'), 'utf8')
      .trim()
      .split(/\r?\n/)
    expect(header).toBe('Path,Figma category,Figma layer,Node ID')
    const listed = rows.map((row) => row.split(',')[0] ?? '')
    expect(listed.sort((a, b) => a.localeCompare(b))).toEqual(vendored)
  })

  it('vendors no logos or flags', () => {
    const excluded = vendored.filter((file) =>
      REDWOOD_EXCLUDED.some((prefix) => file.startsWith(prefix)),
    )
    expect(excluded).toEqual([])
  })

  it('reads paths in any attribute order and keeps the even-odd rule', () => {
    const parsed = parseRedwoodSvg(
      svg(
        '<path d="M1 1h2" fill-rule="evenodd" clip-rule="evenodd" fill="#161513"/>',
        '<path d="M3 3h4" fill="#161513"/>',
      ),
      'a.svg',
    )
    expect(parsed).toEqual([
      { d: 'M1 1h2', evenOdd: true },
      { d: 'M3 3h4', evenOdd: false },
    ])
  })

  it('rejects anything that would not draw in currentColor at 24px', () => {
    expect(() => parseRedwoodSvg(svg('<path d="M1 1h2" fill="#C74634"/>'), 'a.svg')).toThrow(
      'unexpected fill',
    )
    expect(() =>
      parseRedwoodSvg(svg('<path d="M1 1h2" fill="#161513" opacity="0.5"/>'), 'a.svg'),
    ).toThrow('unsupported attributes opacity')
    expect(() =>
      parseRedwoodSvg(svg('<path d="M1 1h2" fill-rule="evenodd" fill="#161513"/>'), 'a.svg'),
    ).toThrow('fill-rule and clip-rule')
    expect(() => parseRedwoodSvg(svg('<g/>'), 'a.svg')).toThrow('unsupported element')
    expect(() => parseRedwoodSvg(svg(), 'a.svg')).toThrow('no paths')
    expect(() =>
      parseRedwoodSvg(OPEN.replace('0 0 24 24', '0 0 25 24') + '\n</svg>', 'a.svg'),
    ).toThrow('24x24')
  })
})
