// Generates packages/rondo-ui/src/redwood-icons.ts from the Redwood SVGs in
// packages/rondo-ui/icons/redwood (Oracle, CC BY 4.0; see THIRD_PARTY_NOTICES.md).
// `node scripts/redwood-icons.ts` writes the module; `--check` exits 1 if it is stale.

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
export const REDWOOD_ICON_DIR = resolve(ROOT, 'packages/rondo-ui/icons/redwood')
export const REDWOOD_ICON_MODULE = resolve(ROOT, 'packages/rondo-ui/src/redwood-icons.ts')

/**
 * Parts of the Figma export that are not vendored: logos and flags are other companies' (or
 * Oracle's) marks, which CC BY 4.0 does not license. The full export lives in tamesystems/rondo-qa.
 * Entries ending in `/` are folders; others match file paths by prefix.
 */
export const REDWOOD_EXCLUDED = [
  'Companies/',
  'Oracle/',
  'Browsers/',
  'Operating-Systems/',
  'Flags/',
  'Credit-Card/cc-amex',
  'Credit-Card/cc-diners-club',
  'Credit-Card/cc-discover',
  'Credit-Card/cc-jcb',
  'Credit-Card/cc-mastercard',
  'Credit-Card/cc-unionpay',
  'Credit-Card/cc-visa',
  'Applications/kubernetes',
  'Applications/docker.svg',
  'Applications/codepen.svg',
  'Applications/twitter-follow.svg',
  'Applications/oci-kafka.svg',
  'Alphanumeric/javascript.svg',
] as const

/** Rondo icon name → Redwood source file (category/name, as exported from Figma). */
export const REDWOOD_ICON_SOURCES = {
  check: 'Actions/check',
  checkCircle: 'Actions/check-circle',
  xCircle: 'Alerts/error',
  clock: 'Clock/clock',
  minusCircle: 'Alerts/minus-circle',
  alert: 'Alerts/warning',
  info: 'Alerts/information',
  upload: 'Actions/upload',
  download: 'Actions/download',
  external: 'Actions/external-link',
  chevronRight: 'Directional/chevron-right',
  chevronLeft: 'Directional/chevron-left',
  chevronDown: 'Directional/chevron-down',
  rotate: 'Editor/rotate-ccw',
  copy: 'Editor/copy',
  x: 'Navigation/close',
  send: 'Email/send',
  loader: 'Charts/circular-progress-6',
  dot: 'Markers/small-dot',
  play: 'AV/play',
  layout: 'Layout/layout-1-row-2-col',
  code: 'Applications/code',
  panelLeft: 'Layout/panel-left',
  undo: 'Editor/undo',
  redo: 'Editor/redo',
  plus: 'Actions/plus',
  arrowUp: 'Directional/arrow-up',
  arrowDown: 'Directional/arrow-down',
  arrowLeft: 'Directional/arrow-left',
  arrowRight: 'Directional/arrow-right',
  trash: 'Actions/trash',
  type: 'Editor/text',
  list: 'Editor/list-bulleted',
  calendar: 'Calendar/calendar',
  toggleRight: 'Controls/switch-on',
  rows: 'Layout/rows',
  columns: 'Layout/columns',
  search: 'Actions/search',
  alignLeft: 'Editor/align-left',
  hash: 'Applications/hashtag',
  printer: 'Editor/print',
  mail: 'Email/email',
  history: 'Clock/clock-history',
  sparkles: 'Controls/gen-ai-button',
  sliders: 'Controls/sliders',
  panelRight: 'Layout/panel-right',
  pencil: 'Actions/edit',
  cloudUpload: 'Documents-and-Files/cloud-upload',
  star: 'Markers/star',
  link: 'Email/link',
  activity: 'Medical/heartbeat',
  flow: 'Applications/code-fork',
  file: 'Documents-and-Files/file',
  database: 'Hardware/database',
  sun: 'Weather/weather-sun',
  moon: 'Weather/weather-moon',
  contrast: 'Markers/circle-half',
  lock: 'Actions/lock',
  maximize: 'AV/maximize',
  minimize: 'AV/minimize',
} as const

const INK = '#161513'
const SVG_OPEN =
  /^<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http:\/\/www\.w3\.org\/2000\/svg">$/
const PATH = /^<path((?: [a-z-]+="[^"]*")+)\/>$/
const ATTRIBUTE = / ([a-z-]+)="([^"]*)"/g
const EVEN_ODD = { 'fill-rule': 'evenodd', 'clip-rule': 'evenodd' } as const

export interface RedwoodPath {
  d: string
  evenOdd: boolean
}

/** Parses one Figma-exported Redwood SVG; anything but single-colour 24px paths is rejected. */
export function parseRedwoodSvg(source: string, file: string): RedwoodPath[] {
  const lines = source
    .trim()
    .split('\n')
    .map((line) => line.trim())
  if (!SVG_OPEN.test(lines[0] ?? '') || lines.at(-1) !== '</svg>') {
    throw new Error(`${file}: expected a 24x24 Figma SVG export`)
  }
  const paths = lines.slice(1, -1).map((line) => {
    const match = PATH.exec(line)
    if (match === null) {
      throw new Error(`${file}: unsupported element: ${line}`)
    }
    const attrs = new Map([...(match[1] ?? '').matchAll(ATTRIBUTE)].map((m) => [m[1], m[2]]))
    const d = attrs.get('d')
    if (d === undefined || d === '') {
      throw new Error(`${file}: path without d`)
    }
    if (attrs.get('fill') !== INK) {
      throw new Error(`${file}: unexpected fill ${attrs.get('fill')}`)
    }
    const ruled = Object.keys(EVEN_ODD).filter((name) => attrs.has(name))
    if (ruled.length === 1 || ruled.some((name) => attrs.get(name) !== 'evenodd')) {
      throw new Error(`${file}: fill-rule and clip-rule must both be evenodd or absent`)
    }
    const known = new Set(['d', 'fill', ...ruled])
    const extra = [...attrs.keys()].filter((name) => name !== undefined && !known.has(name))
    if (extra.length > 0) {
      throw new Error(`${file}: unsupported attributes ${extra.join(', ')}`)
    }
    return { d, evenOdd: ruled.length === 2 }
  })
  if (paths.length === 0) {
    throw new Error(`${file}: no paths`)
  }
  return paths
}

export function renderRedwoodIconsModule(): string {
  const entries = Object.entries(REDWOOD_ICON_SOURCES).map(([name, source]) => {
    const file = `${source}.svg`
    const paths = parseRedwoodSvg(readFileSync(resolve(REDWOOD_ICON_DIR, file), 'utf8'), file)
    const rendered = paths
      .map((p) => `      { d: '${p.d}', evenOdd: ${String(p.evenOdd)} },`)
      .join('\n')
    return `  ${name}: {\n    source: '${source}',\n    paths: [\n${rendered}\n    ],\n  },`
  })
  return [
    '// Generated by scripts/redwood-icons.ts from packages/rondo-ui/icons/redwood. Do not edit.',
    '// Redwood Design System - Icon Library by Oracle, licensed under CC BY 4.0',
    '// (https://creativecommons.org/licenses/by/4.0/). See THIRD_PARTY_NOTICES.md.',
    '',
    'export const redwoodIcons = {',
    ...entries,
    '} as const',
    '',
  ].join('\n')
}

if (import.meta.main) {
  const next = renderRedwoodIconsModule()
  if (process.argv.includes('--check')) {
    if (readFileSync(REDWOOD_ICON_MODULE, 'utf8') !== next) {
      console.error('packages/rondo-ui/src/redwood-icons.ts is stale. Run: pnpm run icons:redwood')
      process.exit(1)
    }
  } else {
    writeFileSync(REDWOOD_ICON_MODULE, next)
  }
}
