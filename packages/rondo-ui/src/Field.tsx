import { css, on, type Handle, type RemixNode } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { color, input, label as labelStyle, muted, select, typeScale } from './styles.ts'

declare global {
  namespace JSX {
    interface IntrinsicHTMLElements {
      selectedcontent: JSX.IntrinsicHTMLElements['span']
    }
  }
}

export interface FieldProps {
  id: string
  label: string
  hint?: string | undefined
  error?: string | undefined
  children: RemixNode
}

/** Accessible field wrapper: label, control slot, hint, and error alert with stable IDs. */
export function Field(handle: Handle<FieldProps>) {
  return () => {
    const { id, label, hint, error, children } = handle.props
    return (
      <div mix={fieldWrapper}>
        <label for={id} mix={labelStyle}>
          {label}
        </label>
        {children}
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
    )
  }
}

export function describedBy(id: string, hint?: string, error?: string): string | undefined {
  const ids = [hint ? `${id}-hint` : undefined, error ? `${id}-error` : undefined].filter(
    (entry): entry is string => entry !== undefined,
  )
  return ids.length > 0 ? ids.join(' ') : undefined
}

export interface TextFieldProps {
  id?: string | undefined
  label: string
  value: string
  type?: 'text' | 'number' | 'password' | undefined
  placeholder?: string | undefined
  hint?: string | undefined
  error?: string | undefined
  disabled?: boolean | undefined
  readOnly?: boolean | undefined
  maxLength?: number | undefined
  min?: number | undefined
  max?: number | undefined
  step?: number | 'any' | undefined
  onChange?: ((value: string) => void) | undefined
}

function renderTextControl(options: {
  readonly id: string
  readonly type: 'text' | 'number' | 'password'
  readonly value: string
  readonly placeholder: string | undefined
  readonly disabled: boolean
  readonly readOnly: boolean
  readonly maxLength: number | undefined
  readonly min: number | undefined
  readonly max: number | undefined
  readonly step: number | 'any' | undefined
  readonly invalid: 'true' | undefined
  readonly desc: string | undefined
  readonly handleInput: ReturnType<typeof on<HTMLInputElement, 'input'>>
}) {
  const {
    id,
    type,
    value,
    placeholder,
    disabled,
    readOnly,
    maxLength,
    min,
    max,
    step,
    invalid,
    desc,
    handleInput,
  } = options
  if (type === 'number') {
    return (
      <input
        id={id}
        type="number"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        min={min}
        max={max}
        step={step}
        aria-invalid={invalid}
        aria-describedby={desc}
        mix={[input, handleInput]}
      />
    )
  }
  if (type === 'password') {
    return (
      <input
        id={id}
        type="password"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        maxLength={maxLength}
        aria-invalid={invalid}
        aria-describedby={desc}
        mix={[input, handleInput]}
      />
    )
  }
  return (
    <input
      id={id}
      type="text"
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      readOnly={readOnly}
      maxLength={maxLength}
      aria-invalid={invalid}
      aria-describedby={desc}
      mix={[input, handleInput]}
    />
  )
}

/** Standard text, password, or number input with Oracle JET Redwood border, focus ring, and error semantics. */
export function TextField(handle: Handle<TextFieldProps>) {
  return () => {
    const {
      id = `${handle.id}-input`,
      label,
      value,
      type = 'text',
      placeholder,
      hint,
      error,
      disabled = false,
      readOnly = false,
      maxLength,
      min,
      max,
      step,
      onChange,
    } = handle.props
    const handleInput = on('input', (event: InputEvent & { currentTarget: HTMLInputElement }) =>
      onChange?.(event.currentTarget.value),
    )
    const invalid = error ? ('true' as const) : undefined
    const desc = describedBy(id, hint, error)
    return (
      <Field id={id} label={label} hint={hint} error={error}>
        {renderTextControl({
          id,
          type,
          value,
          placeholder,
          disabled,
          readOnly,
          maxLength,
          min,
          max,
          step,
          invalid,
          desc,
          handleInput,
        })}
      </Field>
    )
  }
}

export interface TextAreaFieldProps {
  id?: string | undefined
  label: string
  value: string
  rows?: number | undefined
  placeholder?: string | undefined
  hint?: string | undefined
  error?: string | undefined
  disabled?: boolean | undefined
  readOnly?: boolean | undefined
  maxLength?: number | undefined
  onChange?: ((value: string) => void) | undefined
}

/** Multi-line text input with Oracle JET Redwood border, focus ring, and accessible error semantics. */
export function TextAreaField(handle: Handle<TextAreaFieldProps>) {
  return () => {
    const {
      id = `${handle.id}-textarea`,
      label,
      value,
      rows = 3,
      placeholder,
      hint,
      error,
      disabled = false,
      readOnly = false,
      maxLength,
      onChange,
    } = handle.props
    return (
      <Field id={id} label={label} hint={hint} error={error}>
        <textarea
          id={id}
          rows={rows}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={readOnly}
          maxLength={maxLength}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(id, hint, error)}
          mix={[
            input,
            textareaControl,
            on('input', (event) => onChange?.(event.currentTarget.value)),
          ]}
        />
      </Field>
    )
  }
}

export interface SelectOption {
  readonly value: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly disabled?: boolean | undefined
}

export interface SelectOptionGroup {
  readonly label: string
  readonly options: readonly SelectOption[]
}

export type SelectSize = 'xs' | 'sm' | 'md'

export interface SelectProps {
  id?: string | undefined
  ariaLabel?: string | undefined
  title?: string | undefined
  dataGridCell?: string | undefined
  value: string
  options?: readonly SelectOption[] | undefined
  groups?: readonly SelectOptionGroup[] | undefined
  placeholder?: string | undefined
  disabled?: boolean | undefined
  invalid?: boolean | undefined
  describedBy?: string | undefined
  size?: SelectSize | undefined
  width?: 'full' | 'auto' | undefined
  resetAfterChange?: boolean | undefined
  onChange?: ((value: string) => void) | undefined
  onKeyDown?: ((event: KeyboardEvent) => void) | undefined
}

function renderSelectOption(option: SelectOption): RemixNode {
  return (
    <option key={option.value} value={option.value} disabled={option.disabled}>
      {option.icon !== undefined ? <Icon name={option.icon} size={14} /> : null}
      <span>{option.label}</span>
    </option>
  )
}

function selectSizeStyle(size: SelectSize) {
  if (size === 'sm') {
    return selectSizeSm
  }
  return size === 'xs' ? selectSizeXs : undefined
}

/**
 * Compact labelless Oracle JET Redwood select control with Chrome `appearance: base-select`
 * popover styling, ellipsis truncation, icon/group support, and accessible keyboard semantics.
 */
export function Select(handle: Handle<SelectProps>) {
  return () => {
    const props = handle.props
    const sizeMix = selectSizeStyle(props.size ?? 'md')
    const widthMix = props.width === 'auto' ? selectWidthAuto : undefined
    const placeholderDisabled = !props.resetAfterChange && props.value !== ''
    return (
      <select
        id={props.id}
        aria-label={props.ariaLabel}
        title={props.title}
        data-grid-cell={props.dataGridCell}
        value={props.value}
        disabled={props.disabled ?? false}
        aria-invalid={props.invalid ? 'true' : undefined}
        aria-describedby={props.describedBy}
        mix={[
          select,
          sizeMix,
          widthMix,
          on('keydown', (event) => props.onKeyDown?.(event)),
          on('change', (event) => {
            props.onChange?.(event.currentTarget.value)
            if (props.resetAfterChange) {
              event.currentTarget.value = ''
            }
          }),
        ]}
      >
        <button type="button">
          <selectedcontent />
        </button>
        {props.placeholder !== undefined ? (
          <option value="" disabled={placeholderDisabled}>
            <span>{props.placeholder}</span>
          </option>
        ) : null}
        {(props.options ?? []).map(renderSelectOption)}
        {props.groups?.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.options.map(renderSelectOption)}
          </optgroup>
        ))}
      </select>
    )
  }
}

export interface SelectFieldProps {
  id?: string | undefined
  label: string
  value: string
  options: readonly SelectOption[]
  placeholder?: string | undefined
  hint?: string | undefined
  error?: string | undefined
  disabled?: boolean | undefined
  onChange?: ((value: string) => void) | undefined
}

/** Standard native select control with Oracle JET Redwood styling and accessible error wiring. */
export function SelectField(handle: Handle<SelectFieldProps>) {
  return () => {
    const {
      id = `${handle.id}-select`,
      label,
      value,
      options,
      placeholder,
      hint,
      error,
      disabled = false,
      onChange,
    } = handle.props
    return (
      <Field id={id} label={label} hint={hint} error={error}>
        <Select
          id={id}
          value={value}
          options={options}
          placeholder={placeholder}
          disabled={disabled}
          invalid={Boolean(error)}
          describedBy={describedBy(id, hint, error)}
          onChange={onChange}
        />
      </Field>
    )
  }
}

const selectSizeSm = css({
  height: '32px',
  fontSize: typeScale.sm,
  fontWeight: 500,
})

const selectSizeXs = css({
  height: '26px',
  fontSize: typeScale.xs,
  fontWeight: 500,
})

const selectWidthAuto = css({
  width: 'auto',
})

const fieldWrapper = css({
  display: 'grid',
  gap: '4px',
  minWidth: 0,
})

const hintText = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})

const errorText = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
  color: color.dangerText,
  fontWeight: 600,
})

const textareaControl = css({
  height: 'auto',
  minHeight: '68px',
  padding: '8px 10px',
  lineHeight: 1.45,
  resize: 'vertical',
})
