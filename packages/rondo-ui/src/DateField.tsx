import { formatJdeDateOrder, parseJdeDateIso, type JdeDateOrder } from '@tamesystems/rondo-host'
import { on, type Handle } from 'remix/component'

import { Field, describedBy } from './Field.tsx'
import { input } from './styles.ts'

export interface DateFieldProps {
  id?: string | undefined
  label: string
  /** Stored as `MM/DD/YYYY` (JDE standard), `YYYY-MM-DD`, `YYYYMMDD`, or `CYYDDD` Julian. */
  value: string
  /** Optional JDE user date order (`MDY`, `DMY`, or `YMD`); defaults to `MDY`. */
  dateFormat?: JdeDateOrder | undefined
  hint?: string | undefined
  error?: string | undefined
  disabled?: boolean | undefined
  onChange?: ((jdeDate: string) => void) | undefined
}

/** Converts JDE/ISO dates (`MM/DD/YYYY`, `YYYY-MM-DD`, `YYYYMMDD`, `CYYDDD`) into `<input type="date">` `YYYY-MM-DD`. */
export function toIsoDateValue(value: string, dateFormat: JdeDateOrder = 'MDY'): string {
  return parseJdeDateIso(value, dateFormat) ?? ''
}

/** Converts HTML `YYYY-MM-DD` (or any JDE date string) into the requested JDE date order (default `MM/DD/YYYY`). */
export function toJdeDateValue(value: string, dateFormat: JdeDateOrder = 'MDY'): string {
  const trimmed = value.trim()
  if (trimmed === '') {
    return ''
  }
  const iso = parseJdeDateIso(trimmed, dateFormat)
  return iso !== undefined ? formatJdeDateOrder(iso, dateFormat) : trimmed
}

/** Desktop JDE date picker: native browser calendar UI emitting four-digit-year JDE dates. */
export function DateField(handle: Handle<DateFieldProps>) {
  return () => {
    const {
      id = `${handle.id}-date`,
      label,
      value,
      dateFormat = 'MDY',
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
          value={toIsoDateValue(value, dateFormat)}
          disabled={disabled}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(id, hint, error)}
          mix={[
            input,
            on('change', (event) =>
              onChange?.(toJdeDateValue(event.currentTarget.value, dateFormat)),
            ),
          ]}
        />
      </Field>
    )
  }
}
