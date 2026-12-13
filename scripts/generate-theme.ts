import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

import {
  buildProject,
  checkProject,
  lintProject,
  resolveProject,
  testProject,
  type ResolvedToken,
} from '@tamesystems/kento/node'

const UI_DIR = new URL('../packages/rondo-ui/', import.meta.url)
const TOKENS_DIR = new URL('tokens/', UI_DIR)
const MANIFEST_URL = new URL('kento.toml', TOKENS_DIR)
const CSS_OUTPUT_URL = new URL('redwood-tokens.css', UI_DIR)
const TS_OUTPUT_URL = new URL('src/tokens.ts', UI_DIR)
const NATIVE_TS_OUTPUT_URL = new URL('src/native-tokens.ts', UI_DIR)

const REM_TO_DP = 16

const TOKEN_FILES = [
  'oracle-redwood.resolver.json',
  'primitives.tokens.json',
  'light.tokens.json',
  'dark.tokens.json',
  'high-contrast.tokens.json',
] as const

const checkOnly = process.argv.includes('--check')

function loadProjectFiles(): { manifest: string; files: Record<string, string> } {
  const manifest = readFileSync(MANIFEST_URL, 'utf8')
  const files: Record<string, string> = {}
  for (const relPath of TOKEN_FILES) {
    files[relPath] = readFileSync(new URL(relPath, TOKENS_DIR), 'utf8')
  }
  return { manifest, files }
}

interface DtcgColorValue {
  readonly colorSpace?: string
  readonly components?: readonly [number, number, number]
  readonly hex?: string
  readonly alpha?: number
}

interface DtcgDimensionValue {
  readonly value: number
  readonly unit: string
}

interface DtcgShadowValue {
  readonly color: DtcgColorValue
  readonly offsetX: DtcgDimensionValue
  readonly offsetY: DtcgDimensionValue
  readonly blur: DtcgDimensionValue
  readonly spread: DtcgDimensionValue
}

interface NativeShadowValue {
  readonly shadowColor: string
  readonly shadowOffset: { readonly width: number; readonly height: number }
  readonly shadowOpacity: number
  readonly shadowRadius: number
  readonly elevation: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatColor(val: DtcgColorValue): string {
  const hex = typeof val.hex === 'string' ? val.hex.toLowerCase() : undefined
  if (val.alpha !== undefined && val.alpha < 1) {
    if (Array.isArray(val.components)) {
      const [r, g, b] = val.components.map((c) => Math.round(Number(c) * 255))
      return `rgb(${r} ${g} ${b} / ${val.alpha})`
    }
    return hex ?? ''
  }
  if (hex) {
    return hex
  }
  if (Array.isArray(val.components)) {
    const [r, g, b] = val.components.map((c) => Math.round(Number(c) * 255))
    return `rgb(${r} ${g} ${b})`
  }
  return ''
}

/** Formats a DTCG color into React Native-compatible `#rrggbb` or `rgba(r, g, b, a)`. */
function formatNativeColor(val: DtcgColorValue): string {
  const hex = typeof val.hex === 'string' ? val.hex.toLowerCase() : undefined
  if (val.alpha !== undefined && val.alpha < 1 && Array.isArray(val.components)) {
    const [r, g, b] = val.components.map((c) => Math.round(Number(c) * 255))
    return `rgba(${r}, ${g}, ${b}, ${val.alpha})`
  }
  if (hex) {
    return hex
  }
  if (Array.isArray(val.components)) {
    const [r, g, b] = val.components.map((c) => Math.round(Number(c) * 255))
    return `rgb(${r}, ${g}, ${b})`
  }
  return ''
}

function toDp(val: DtcgDimensionValue): number {
  const num = Number(val.value)
  if (!Number.isFinite(num)) {
    return 0
  }
  return val.unit === 'rem' ? Math.round(num * REM_TO_DP * 100) / 100 : num
}

function formatDimension(val: DtcgDimensionValue): string {
  return `${val.value}${val.unit}`
}

function formatFontFamily(families: readonly unknown[]): string {
  return families
    .map((entry) => {
      const str = String(entry)
      return str.includes(' ') ? `"${str}"` : str
    })
    .join(', ')
}

function formatObjectTokenValue(val: Record<string, unknown>): string | undefined {
  if ('colorSpace' in val || 'hex' in val) {
    return formatColor(val as DtcgColorValue)
  }
  if ('value' in val && 'unit' in val) {
    return formatDimension(val as unknown as DtcgDimensionValue)
  }
  if ('offsetX' in val && 'blur' in val && 'color' in val) {
    const sh = val as unknown as DtcgShadowValue
    return `${formatDimension(sh.offsetX)} ${formatDimension(sh.offsetY)} ${formatDimension(sh.blur)} ${formatDimension(sh.spread)} ${formatColor(sh.color)}`
  }
  return undefined
}

function formatTokenValue(token: ResolvedToken): string | undefined {
  const val = token.value
  if (typeof val === 'string' || typeof val === 'number') {
    return String(val)
  }
  if (Array.isArray(val)) {
    return token.token_type === 'cubicBezier' && val.length === 4
      ? `cubic-bezier(${val.join(', ')})`
      : formatFontFamily(val)
  }
  return isRecord(val) ? formatObjectTokenValue(val) : undefined
}

function resolveTokens(
  manifest: string,
  files: Record<string, string>,
  theme: 'light' | 'dark' | 'high-contrast',
): [string, ResolvedToken][] {
  const resolved = resolveProject(manifest, files, { theme })
  if (!resolved.ok) {
    throw new Error(
      `Kento failed to resolve theme=${theme}: ${resolved.diagnostics.map((d) => d.message).join('; ')}`,
    )
  }
  return Object.entries(resolved.tokens).sort(([a], [b]) => a.localeCompare(b))
}

function resolveMap(sorted: readonly [string, ResolvedToken][]): Record<string, string> {
  const entries: [string, string][] = []
  for (const [path, token] of sorted) {
    const formatted = formatTokenValue(token)
    if (formatted !== undefined && formatted !== '') {
      entries.push([path, formatted])
    }
  }
  return Object.fromEntries(entries)
}

function extractNativeColors(sorted: readonly [string, ResolvedToken][]): Record<string, string> {
  const colors: [string, string][] = []
  for (const [path, token] of sorted) {
    if (isRecord(token.value) && ('colorSpace' in token.value || 'hex' in token.value)) {
      const formatted = formatNativeColor(token.value as DtcgColorValue)
      if (formatted !== '') {
        colors.push([path, formatted])
      }
    }
  }
  return Object.fromEntries(colors)
}

function extractNativeShadow(sh: DtcgShadowValue): NativeShadowValue {
  const blur = toDp(sh.blur)
  const height = toDp(sh.offsetY)
  const width = toDp(sh.offsetX)
  const alpha = sh.color.alpha ?? 1
  const opaqueColor = formatNativeColor({ ...sh.color, alpha: 1 }) || '#000000'
  return {
    shadowColor: opaqueColor,
    shadowOffset: { width, height },
    shadowOpacity: alpha,
    shadowRadius: Math.max(1, Math.round((blur / 2) * 100) / 100),
    elevation: Math.max(1, Math.round(height)),
  }
}

function parseDurationMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string') {
    const match = /^(\d+(?:\.\d+)?)ms$/.exec(value.trim())
    return match ? Number(match[1]) : undefined
  }
  return undefined
}

interface NativeScaleBuckets {
  readonly dimensions: [string, number][]
  readonly durations: [string, number][]
  readonly zIndex: [string, number][]
  readonly shadows: [string, NativeShadowValue][]
}

function isDimensionObj(val: unknown): val is DtcgDimensionValue {
  return isRecord(val) && 'value' in val && 'unit' in val
}

function isShadowObj(val: unknown): val is DtcgShadowValue {
  return isRecord(val) && 'offsetX' in val && 'blur' in val && 'color' in val
}

function recordScaleToken(path: string, val: unknown, buckets: NativeScaleBuckets): void {
  if (isDimensionObj(val)) {
    if (val.unit === 'px' || val.unit === 'rem') {
      buckets.dimensions.push([path, toDp(val)])
    } else if (val.unit === 'ms') {
      buckets.durations.push([path, Number(val.value)])
    }
    return
  }
  if (isShadowObj(val)) {
    buckets.shadows.push([path, extractNativeShadow(val)])
    return
  }
  if (path.startsWith('zIndex.') && Number.isFinite(Number(val))) {
    buckets.zIndex.push([path, Number(val)])
    return
  }
  const ms = parseDurationMs(val)
  if (ms !== undefined) {
    buckets.durations.push([path, ms])
  }
}

function extractNativeScales(sorted: readonly [string, ResolvedToken][]) {
  const buckets: NativeScaleBuckets = {
    dimensions: [],
    durations: [],
    zIndex: [],
    shadows: [],
  }
  for (const [path, token] of sorted) {
    recordScaleToken(path, token.value, buckets)
  }
  return {
    dimensions: Object.fromEntries(buckets.dimensions),
    durations: Object.fromEntries(buckets.durations),
    zIndex: Object.fromEntries(buckets.zIndex),
    shadows: Object.fromEntries(buckets.shadows),
  }
}

function formatObject(entries: Record<string, string>): string {
  return Object.entries(entries)
    .map(([key, value]) => {
      const escaped = value.replaceAll("'", "\\'")
      const line = `  '${key}': '${escaped}',`
      return line.length > 100 ? `  '${key}':\n    '${escaped}',` : line
    })
    .join('\n')
}

function formatNumericObject(entries: Record<string, number>): string {
  return Object.entries(entries)
    .map(([key, value]) => `  '${key}': ${value},`)
    .join('\n')
}

function formatShadowsObject(entries: Record<string, NativeShadowValue>): string {
  return Object.entries(entries)
    .map(
      ([key, sh]) =>
        `  '${key}': {\n    shadowColor: '${sh.shadowColor}',\n    shadowOffset: { width: ${sh.shadowOffset.width}, height: ${sh.shadowOffset.height} },\n    shadowOpacity: ${sh.shadowOpacity},\n    shadowRadius: ${sh.shadowRadius},\n    elevation: ${sh.elevation},\n  },`,
    )
    .join('\n')
}

function buildNativeTokensTs(
  lightSorted: readonly [string, ResolvedToken][],
  darkSorted: readonly [string, ResolvedToken][],
  highContrastSorted: readonly [string, ResolvedToken][],
): string {
  const lightColors = extractNativeColors(lightSorted)
  const darkColors = extractNativeColors(darkSorted)
  const highContrastColors = extractNativeColors(highContrastSorted)
  const scales = extractNativeScales(lightSorted)
  return [
    '/* Generated by Kento from packages/rondo-ui/tokens/kento.toml (Oracle JET Redwood DTCG 2025.10). Run pnpm theme:generate. */',
    '',
    'export interface NativeShadowStyle {',
    '  readonly shadowColor: string',
    '  readonly shadowOffset: { readonly width: number; readonly height: number }',
    '  readonly shadowOpacity: number',
    '  readonly shadowRadius: number',
    '  readonly elevation: number',
    '}',
    '',
    '/** React Native-compatible Oracle JET Redwood light colors (`#rrggbb` / `rgba(r, g, b, a)`). */',
    'export const nativeLightColors = {',
    formatObject(lightColors),
    '} as const',
    '',
    '/** React Native-compatible Oracle JET Redwood dark colors (`#rrggbb` / `rgba(r, g, b, a)`). */',
    'export const nativeDarkColors = {',
    formatObject(darkColors),
    '} as const',
    '',
    '/** React Native-compatible Oracle JET Redwood WCAG AAA high-contrast colors (`#rrggbb` / `rgba(r, g, b, a)`). */',
    'export const nativeHighContrastColors = {',
    formatObject(highContrastColors),
    '} as const',
    '',
    '/** React Native numeric dp dimensions (`rem` converted at 16dp, `px` at 1dp). */',
    'export const nativeDimensions = {',
    formatNumericObject(scales.dimensions),
    '} as const',
    '',
    '/** React Native numeric animation durations in milliseconds. */',
    'export const nativeDurations = {',
    formatNumericObject(scales.durations),
    '} as const',
    '',
    '/** React Native numeric z-index layers. */',
    'export const nativeZIndex = {',
    formatNumericObject(scales.zIndex),
    '} as const',
    '',
    '/** React Native shadow & Android elevation styles compiled from Redwood DTCG shadows. */',
    'export const nativeShadows = {',
    formatShadowsObject(scales.shadows),
    '} as const satisfies Readonly<Record<string, NativeShadowStyle>>',
    '',
    'export type NativeColorName = keyof typeof nativeLightColors',
    'export type NativeDimensionName = keyof typeof nativeDimensions',
    'export type NativeDurationName = keyof typeof nativeDurations',
    'export type NativeZIndexName = keyof typeof nativeZIndex',
    'export type NativeShadowName = keyof typeof nativeShadows',
    '',
  ].join('\n')
}

function readExisting(url: URL): string {
  try {
    return readFileSync(url, 'utf8')
  } catch {
    return ''
  }
}

function normalizeNewlines(text: string): string {
  return text.replaceAll('\r\n', '\n').trimEnd() + '\n'
}

const { manifest, files } = loadProjectFiles()

const checkRes = checkProject(manifest, files)
if (!checkRes.ok) {
  for (const diag of checkRes.diagnostics) {
    process.stderr.write(`kento check [${diag.severity}] ${diag.code}: ${diag.message}\n`)
  }
  process.exit(1)
}

const lintRes = lintProject(manifest, files)
if (!lintRes.ok || lintRes.errors > 0) {
  for (const diag of lintRes.diagnostics) {
    process.stderr.write(`kento lint [${diag.severity}] ${diag.code}: ${diag.message}\n`)
  }
  process.exit(1)
}

const testRes = testProject(manifest, files)
if (!testRes.ok) {
  const failed = testRes.report?.cases.filter((c) => !c.passed) ?? []
  for (const item of failed) {
    process.stderr.write(`kento test FAIL (${item.context}): ${item.name} — ${item.message}\n`)
  }
  if (testRes.error) {
    process.stderr.write(`kento test error: ${testRes.error}\n`)
  }
  process.exit(1)
}

const buildRes = buildProject(manifest, files)
if (!buildRes.ok) {
  for (const diag of buildRes.diagnostics) {
    process.stderr.write(`kento build [${diag.severity}] ${diag.code}: ${diag.message}\n`)
  }
  process.exit(1)
}
const cssFile = buildRes.files.find((f) => f.path.endsWith('redwood-tokens.css'))
if (!cssFile) {
  throw new Error('Kento build did not emit redwood-tokens.css.')
}
const generatedCss = normalizeNewlines(cssFile.contents)

const lightSorted = resolveTokens(manifest, files, 'light')
const darkSorted = resolveTokens(manifest, files, 'dark')
const highContrastSorted = resolveTokens(manifest, files, 'high-contrast')
const light = resolveMap(lightSorted)
const dark = resolveMap(darkSorted)
const highContrast = resolveMap(highContrastSorted)

const generatedTs = [
  '/* Generated by Kento from packages/rondo-ui/kento.toml (Oracle JET Redwood DTCG 2025.10). Run pnpm theme:generate. */',
  '/** Resolved Oracle JET Redwood light theme tokens compiled by Kento. */',
  'export const tokens = {',
  formatObject(light),
  '} as const',
  '',
  '/** Resolved Oracle JET Redwood inverted dark theme (.oj-color-invert) tokens compiled by Kento. */',
  'export const darkTokens = {',
  formatObject(dark),
  '} as const',
  '',
  '/** Resolved Oracle JET Redwood WCAG AAA high-contrast theme tokens compiled by Kento. */',
  'export const highContrastTokens = {',
  formatObject(highContrast),
  '} as const',
  '',
  'export type TokenName = keyof typeof tokens',
  '',
].join('\n')

const generatedNativeTs = buildNativeTokensTs(lightSorted, darkSorted, highContrastSorted)

if (checkOnly) {
  const upToDate =
    readExisting(TS_OUTPUT_URL) === generatedTs &&
    readExisting(CSS_OUTPUT_URL) === generatedCss &&
    readExisting(NATIVE_TS_OUTPUT_URL) === generatedNativeTs
  if (!upToDate) {
    process.stderr.write(
      'Oracle JET Redwood tokens are out of date with packages/rondo-ui/tokens/. Run pnpm theme:generate.\n',
    )
    process.exit(1)
  }
  const passed = testRes.report?.passed ?? 0
  process.stdout.write(
    `Kento Oracle JET Redwood tokens are up to date (${checkRes.token_count} tokens, ${passed} WCAG contrast checks passed).\n`,
  )
} else {
  writeFileSync(CSS_OUTPUT_URL, generatedCss, 'utf8')
  writeFileSync(TS_OUTPUT_URL, generatedTs, 'utf8')
  writeFileSync(NATIVE_TS_OUTPUT_URL, generatedNativeTs, 'utf8')
  const passed = testRes.report?.passed ?? 0
  process.stdout.write(
    `Compiled Oracle JET Redwood tokens with Kento (${checkRes.token_count} tokens, web CSS/TS + React Native TS, ${passed} contrast checks passed).\n`,
  )
}
