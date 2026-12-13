import { on, type Handle } from 'remix/component'

import { Field, describedBy } from './Field.tsx'
import { input } from './styles.ts'

export interface DateFieldProps {
  id?: string | undefined
  label: string
  /** Stored as `MM/DD/YYYY` (JDE standard) or `YYYY-MM-DD` (ISO). */
  value: string
  hint?: string | undefined
  error?: string | undefined
  disabled?: boolean | undefined
  onChange?: ((jdeDate: string) => void) | undefined
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const JDE_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/

/** Converts `MM/DD/YYYY` or `YYYY-MM-DD` into HTML `<input type="date">` `YYYY-MM-DD` format. */
export function toIsoDateValue(value: string): string {
  const trimmed = value.trim()
  if (ISO_DATE.test(trimmed)) {
    return trimmed
  }
  const match = JDE_DATE.exec(trimmed)
  if (match === null) {
    return ''
  }
  const [, month, day, year] = match
  return `${year}-${(month ?? '').padStart(2, '0')}-${(day ?? '').padStart(2, '0')}`
}

/** Converts HTML `YYYY-MM-DD` (or already-formatted `MM/DD/YYYY`) to JDE `MM/DD/YYYY`. */
export function toJdeDateValue(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '') {
    return ''
  }
  const iso = ISO_DATE.exec(trimmed)
  if (iso !== null) {
    const [, year, month, day] = iso
    return `${month}/${day}/${year}`
  }
  const jde = JDE_DATE.exec(trimmed)
  if (jde !== null) {
    const [, month, day, year] = jde
    return `${(month ?? '').padStart(2, '0')}/${(day ?? '').padStart(2, '0')}/${year}`
  }
  return trimmed
}

/** Desktop JDE date picker: native browser calendar UI emitting four-digit-year `MM/DD/YYYY`. */
export function DateField(handle: Handle<DateFieldProps>) {
  return () => {
    const {
      id = `${handle.id}-date`,
      label,
      value,
      hint,
      error,
      disabled = false,
      onChange,
    } = handle.props
    return (
      <Field id={id} label={label} hint={hint} error={error}>
        <input
          id={id}
          type="date"
          value={toIsoDateValue(value)}
          disabled={disabled}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(id, hint, error)}
          mix={[
            input,
            on('change', (event) => onChange?.(toJdeDateValue(event.currentTarget.value))),
          ]}
        />
      </Field>
    )
  }
}
