import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { Icon } from './icons.tsx'
import { color, typeScale } from './styles.ts'

export interface CheckboxProps {
  readonly id?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly label?: string | undefined
  readonly checked: boolean
  readonly indeterminate?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly stopPropagation?: boolean | undefined
  readonly onChange?: ((checked: boolean) => void) | undefined
}

function renderCheckboxMark(checked: boolean, indeterminate: boolean): RemixNode {
  if (indeterminate) {
    return (
      <span aria-hidden="true" mix={checkboxMark}>
        <span mix={indeterminateBar} />
      </span>
    )
  }
  if (checked) {
    return (
      <span aria-hidden="true" mix={checkboxMark}>
        <Icon name="check" size={12} color={color.actionText} />
      </span>
    )
  }
  return null
}

/**
 * Accessible Oracle JET Redwood checkbox primitive built on a native `<input type="checkbox">`
 * with Kento light/dark/high-contrast tokens and indeterminate support.
 */
export function Checkbox(handle: Handle<CheckboxProps>) {
  return () => {
    const {
      id,
      ariaLabel,
      label,
      checked,
      indeterminate = false,
      disabled = false,
      stopPropagation = false,
      onChange,
    } = handle.props
    const isFilled = checked || indeterminate
    return (
      <label
        mix={[
          checkboxWrap,
          disabled ? checkboxDisabled : undefined,
          on('click', (event) => {
            if (stopPropagation) {
              event.stopPropagation()
            }
          }),
        ]}
      >
        <span mix={checkboxBoxWrap}>
          <input
            id={id}
            type="checkbox"
            aria-label={ariaLabel}
            checked={checked}
            disabled={disabled}
            mix={[
              checkboxInput,
              isFilled ? checkboxChecked : checkboxUnchecked,
              ref((el) => {
                el.indeterminate = indeterminate
              }),
              on('change', (event) => onChange?.(event.currentTarget.checked)),
            ]}
          />
          {renderCheckboxMark(checked, indeterminate)}
        </span>
        {label !== undefined ? <span mix={checkboxLabel}>{label}</span> : null}
      </label>
    )
  }
}

const checkboxWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  cursor: 'pointer',
  userSelect: 'none',
})

const checkboxDisabled = css({
  opacity: 0.55,
  cursor: 'not-allowed',
})

const checkboxBoxWrap = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '18px',
  height: '18px',
  flexShrink: 0,
})

const checkboxInput = css({
  appearance: 'none',
  margin: 0,
  width: '18px',
  height: '18px',
  borderRadius: '4px',
  border: `1.5px solid ${color.borderStrong}`,
  backgroundColor: color.surface,
  cursor: 'inherit',
  transition: 'background-color 120ms ease, border-color 120ms ease, box-shadow 120ms ease',
  '&:hover:not(:disabled)': { borderColor: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})

const checkboxUnchecked = css({
  backgroundColor: color.surface,
  borderColor: color.borderStrong,
})

const checkboxChecked = css({
  backgroundColor: color.brand,
  borderColor: color.brand,
})

const checkboxMark = css({
  position: 'absolute',
  inset: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  pointerEvents: 'none',
})

const indeterminateBar = css({
  width: '10px',
  height: '2px',
  borderRadius: '1px',
  backgroundColor: color.actionText,
})

const checkboxLabel = css({
  fontSize: typeScale.sm,
  color: color.text,
  lineHeight: 1.35,
})
