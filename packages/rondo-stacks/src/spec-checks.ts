// Shared primitive checks for StackSpec and leaf block validators.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const VALID_BANNER_TONES: ReadonlySet<string> = new Set([
  'info',
  'warning',
  'danger',
  'success',
])

export function checkRequiredString(
  obj: Record<string, unknown>,
  field: string,
  path: string,
  errors: string[],
  allowEmpty = false,
): void {
  const val = obj[field]
  if (typeof val !== 'string' || (!allowEmpty && val.trim() === '')) {
    errors.push(`${path}.${field} must be a ${allowEmpty ? 'string' : 'non-empty string'}.`)
  }
}

export function isNonEmptyStringArray(raw: unknown): boolean {
  return (
    Array.isArray(raw) &&
    raw.length > 0 &&
    raw.every((k) => typeof k === 'string' && k.trim() !== '')
  )
}

export function isNonNegativeInt(val: unknown): boolean {
  return typeof val === 'number' && Number.isInteger(val) && val >= 0
}
