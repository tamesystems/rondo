import type { EnterpriseUser } from '@tamesystems/rondo-host'

import type { StackSpec } from './spec.ts'

// Global JD Edwards EnterpriseOne localization utilities.
// Respects JDE `userInfo` date format (`MDY`/`DMY`/`YMD`/`DME`), decimal separator (`.` / `,`),
// timezone, and per-Stack `meta.translations` keyed by JDE `LNGP` or BCP-47 locale.

export type JdeCanonicalDateFormat = 'MDY' | 'DMY' | 'YMD'

export interface JdeLocalePreferences {
  readonly locale: string
  readonly dateFormat: JdeCanonicalDateFormat
  readonly decimalSeparator: '.' | ','
  readonly thousandsSeparator: ',' | '.'
  readonly timeZone?: string | undefined
}

const BCP47_TO_JDE_LNGP: Readonly<Record<string, string>> = {
  es: 'S',
  fr: 'F',
  de: 'D',
  it: 'I',
  pt: 'P',
  ja: 'J',
  zh: 'C',
  nl: 'N',
  ko: 'K',
}

function normalizeDateFormat(raw: string | undefined): JdeCanonicalDateFormat {
  const upper = raw?.trim().toUpperCase() ?? ''
  if (upper.startsWith('DM') || upper === 'EDM' || upper === 'DME') {
    return 'DMY'
  }
  if (upper.startsWith('YM') || upper === 'YMD' || upper === 'ISO') {
    return 'YMD'
  }
  return 'MDY'
}

/** Resolves normalized number/date/locale preferences from a JDE `EnterpriseUser`. */
export function resolveJdeLocalePreferences(
  user: Pick<EnterpriseUser, 'locale' | 'dateFormat' | 'decimalFormat' | 'timeZone'> | undefined,
): JdeLocalePreferences {
  const rawDecimal = user?.decimalFormat?.trim()
  const decimalSeparator: '.' | ',' = rawDecimal === ',' ? ',' : '.'
  const thousandsSeparator: ',' | '.' = decimalSeparator === ',' ? '.' : ','
  const locale = user?.locale?.trim() || 'en-US'
  const tz = user?.timeZone?.trim()
  return {
    locale,
    dateFormat: normalizeDateFormat(user?.dateFormat),
    decimalSeparator,
    thousandsSeparator,
    ...(tz ? { timeZone: tz } : {}),
  }
}

/** Formats a numeric quantity/amount honoring the JDE user's decimal & thousands separators. */
export function formatLocalizedJdeNumber(
  value: number,
  prefs: Pick<JdeLocalePreferences, 'decimalSeparator' | 'thousandsSeparator'>,
  decimals?: number,
): string {
  if (!Number.isFinite(value)) {
    return ''
  }
  const fixed = decimals !== undefined ? value.toFixed(decimals) : String(value)
  const negative = fixed.startsWith('-')
  const unsigned = negative ? fixed.slice(1) : fixed
  const [intPart = '0', fracPart] = unsigned.split('.')
  const grouped = intPart.replaceAll(/\B(?=(\d{3})+(?!\d))/g, prefs.thousandsSeparator)
  const sign = negative ? '-' : ''
  return fracPart !== undefined
    ? `${sign}${grouped}${prefs.decimalSeparator}${fracPart}`
    : `${sign}${grouped}`
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** Formats an ISO `YYYY-MM-DD` date string or `Date` according to JDE user `MDY`/`DMY`/`YMD`. */
export function formatLocalizedJdeDate(
  input: string | Date,
  prefs: Pick<JdeLocalePreferences, 'dateFormat'>,
): string {
  let year: number
  let month: number
  let day: number
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      return ''
    }
    year = input.getFullYear()
    month = input.getMonth() + 1
    day = input.getDate()
  } else {
    const trimmed = input.trim()
    const match =
      /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed) ??
      /^((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.exec(trimmed)
    if (match === null) {
      return input
    }
    year = Number(match[1])
    month = Number(match[2])
    day = Number(match[3])
  }
  const mm = pad2(month)
  const dd = pad2(day)
  if (prefs.dateFormat === 'DMY') {
    return `${dd}/${mm}/${year}`
  }
  if (prefs.dateFormat === 'YMD') {
    return `${year}-${mm}-${dd}`
  }
  return `${mm}/${dd}/${year}`
}

function candidateLocaleKeys(rawLocale: string | undefined): readonly string[] {
  const clean = rawLocale?.trim()
  if (!clean) {
    return []
  }
  const lower = clean.toLowerCase()
  const base = lower.split(/[-_]/)[0] ?? ''
  const jdeCode = BCP47_TO_JDE_LNGP[base]
  return [clean, lower, base, ...(jdeCode ? [jdeCode] : [])]
}

/**
 * Resolves a localized string from `spec.meta.translations` by exact locale (`es-MX`),
 * base language (`es`), or JDE `LNGP` code (`S`), falling back to `fallback`.
 */
export function resolveStackTranslation(
  spec: Pick<StackSpec, 'meta'>,
  key: string,
  userLocale: string | undefined,
  fallback: string,
): string {
  const table = spec.meta.translations
  if (table === undefined) {
    return fallback
  }
  for (const candidate of candidateLocaleKeys(userLocale)) {
    const bucket = table[candidate]
    const hit = bucket?.[key]
    if (typeof hit === 'string' && hit.trim() !== '') {
      return hit
    }
  }
  return fallback
}

export type StackTranslator = (key: string, fallback: string) => string

/** Creates a fast per-render translator bound to `spec.meta.translations` and the JDE user locale. */
export function createStackTranslator(
  spec: Pick<StackSpec, 'meta'>,
  userLocale: string | undefined,
): StackTranslator {
  if (spec.meta.translations === undefined) {
    return (_key, fallback) => fallback
  }
  return (key, fallback) => resolveStackTranslation(spec, key, userLocale, fallback)
}
