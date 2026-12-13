import { css, on, type Handle } from 'remix/component'

import { describedBy } from './Field.tsx'
import { color, muted, typeScale } from './styles.ts'

export interface SwitchFieldProps {
  id?: string | undefined
  label: string
  checked: boolean
  hint?: string | undefined
  error?: string | undefined
  disabled?: boolean | undefined
  onChange?: ((checked: boolean) => void) | undefined
}

/** Accessible Oracle JET Redwood toggle switch (`role="switch"`) for compact ERP forms. */
export function SwitchField(handle: Handle<SwitchFieldProps>) {
  return () => {
    const {
      id = `${handle.id}-switch`,
      label,
      checked,
      hint,
      error,
      disabled = false,
      onChange,
    } = handle.props
    return (
      <div mix={row}>
        <button
          id={id}
          type="button"
          role="switch"
          aria-checked={checked}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(id, hint, error)}
          disabled={disabled}
          mix={[
            track,
            checked ? trackOn : trackOff,
            on('click', () => {
              if (!disabled) {
                onChange?.(!checked)
              }
            }),
          ]}
        >
          <span aria-hidden="true" mix={[thumb, checked ? thumbOn : thumbOff]} />
        </button>
        <div mix={textCol}>
          <label for={id} mix={labelText}>
            {label}
          </label>
          {hint ? (
            <p id={`${id}-hint`} mix={[muted, hintText]}>
              {hint}
            </p>
          ) : null}
          {error ? (
            <p id={`${id}-error`} role="alert" mix={errorText}>
              {error}
            </p>
          ) : null}
        </div>
      </div>
    )
  }
}

const row = css({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '10px',
  paddingTop: '4px',
})

const track = css({
  position: 'relative',
  flex: 'none',
  width: '44px',
  height: '24px',
  padding: 0,
  borderRadius: '999px',
  border: '1px solid transparent',
  cursor: 'pointer',
  transition: 'background-color 120ms ease',
  '&:disabled': { opacity: 0.5, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})

const trackOn = css({ background: color.brand })
const trackOff = css({ background: color.borderStrong })

const thumb = css({
  position: 'absolute',
  top: '2px',
  width: '18px',
  height: '18px',
  borderRadius: '999px',
  background: color.surface,
  transition: 'transform 120ms ease',
})

const thumbOff = css({ left: '2px', transform: 'translateX(0)' })
const thumbOn = css({ left: '2px', transform: 'translateX(20px)' })

const textCol = css({ display: 'grid', gap: '2px', minWidth: 0 })
const labelText = css({
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
  cursor: 'pointer',
})
const hintText = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
const errorText = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
  color: color.dangerText,
  fontWeight: 600,
})
