import { parseDecimal } from './values.ts'

// Canonical value validator shared across form fields, editable grid cells, and handheld row editors.
// Contextual visibility/disabled skipping lives above this module so every UI surface applies
// identical required, numeric, range, length, and pattern validation with explicit `block | warn` severity.

export type ValidationSeverity = 'block' | 'warn'

export interface ValueValidationRule {
  readonly label: string
  readonly kind?: 'text' | 'number' | 'select' | 'switch' | undefined
  readonly required?: boolean | undefined
  readonly requiredMessage?: string | undefined
  readonly invalidNumberMessage?: string | undefined
  readonly minMessage?: ((min: number) => string) | undefined
  readonly maxMessage?: ((max: number) => string) | undefined
  readonly maxLengthMessage?: ((maxLength: number) => string) | undefined
  readonly patternMessage?: string | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly maxLength?: number | undefined
  readonly pattern?: string | undefined
  readonly severity?: ValidationSeverity | undefined
  /** When true, whitespace-only values are accepted as non-blank (e.g. JDE UDC explicit space option). */
  readonly explicitBlankAllowed?: boolean | undefined
  /** When true, maxLength checks the raw un-trimmed string length (form fields). */
  readonly checkRawLength?: boolean | undefined
}

export interface ValueValidationIssue {
  readonly severity: ValidationSeverity
  readonly message: string
}

function formatRawText(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw)
  }
  return ''
}

function validateNumericRule(
  rule: ValueValidationRule,
  rawValue: unknown,
  severity: ValidationSeverity,
): ValueValidationIssue | undefined {
  const parsed = parseDecimal(rawValue)
  if (parsed.kind !== 'number') {
    return {
      severity,
      message: rule.invalidNumberMessage ?? `${rule.label} must be a valid number.`,
    }
  }
  if (rule.min !== undefined && parsed.value < rule.min) {
    return {
      severity,
      message: rule.minMessage
        ? rule.minMessage(rule.min)
        : `${rule.label} must be at least ${rule.min}.`,
    }
  }
  if (rule.max !== undefined && parsed.value > rule.max) {
    return {
      severity,
      message: rule.maxMessage
        ? rule.maxMessage(rule.max)
        : `${rule.label} must be at most ${rule.max}.`,
    }
  }
  return undefined
}

function validatePatternRule(
  rule: ValueValidationRule,
  trimmed: string,
  severity: ValidationSeverity,
): ValueValidationIssue | undefined {
  if (rule.pattern === undefined || rule.pattern.trim() === '') {
    return undefined
  }
  try {
    const regex = new RegExp(rule.pattern)
    if (!regex.test(trimmed)) {
      return {
        severity,
        message: rule.patternMessage ?? `${rule.label} does not match the required format.`,
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

function validateMaxLengthRule(
  rule: ValueValidationRule,
  rawText: string,
  trimmed: string,
  severity: ValidationSeverity,
): ValueValidationIssue | undefined {
  if (rule.maxLength === undefined || rule.maxLength <= 0) {
    return undefined
  }
  const measured = rule.checkRawLength === true ? rawText.length : trimmed.length
  if (measured <= rule.maxLength) {
    return undefined
  }
  return {
    severity,
    message: rule.maxLengthMessage
      ? rule.maxLengthMessage(rule.maxLength)
      : `${rule.label} must be ${rule.maxLength} characters or fewer.`,
  }
}

/** Validates a single value against a declarative `ValueValidationRule`. */
export function validateValue(
  rule: ValueValidationRule,
  rawValue: unknown,
): ValueValidationIssue | undefined {
  const severity: ValidationSeverity = rule.severity ?? 'block'
  const rawText = formatRawText(rawValue)
  const trimmed = rawText.trim()
  const isEmpty =
    rule.kind === 'switch' ? !rawValue : trimmed === '' && rule.explicitBlankAllowed !== true

  if (isEmpty) {
    return rule.required === true
      ? { severity, message: rule.requiredMessage ?? `${rule.label} is required.` }
      : undefined
  }
  if (rule.kind === 'number') {
    const numIssue = validateNumericRule(rule, rawValue, severity)
    if (numIssue !== undefined) {
      return numIssue
    }
  }
  const maxLenIssue = validateMaxLengthRule(rule, rawText, trimmed, severity)
  if (maxLenIssue !== undefined) {
    return maxLenIssue
  }
  return validatePatternRule(rule, trimmed, severity)
}
