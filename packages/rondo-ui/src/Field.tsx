import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { color, font, input, label as labelStyle, muted, select, typeScale } from './styles.ts'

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

export type TextInputType = 'text' | 'search' | 'number' | 'password'
export type TextInputSize = 'xs' | 'sm' | 'md'

export interface TextInputProps {
  readonly id?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly title?: string | undefined
  readonly dataGridCell?: string | undefined
  readonly dataTableSearch?: boolean | undefined
  readonly dataQbeCol?: string | undefined
  readonly value: string
  readonly type?: TextInputType | undefined
  readonly size?: TextInputSize | undefined
  readonly monospace?: boolean | undefined
  readonly numeric?: boolean | undefined
  readonly width?: 'full' | 'auto' | undefined
  readonly placeholder?: string | undefined
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly invalid?: boolean | undefined
  readonly describedBy?: string | undefined
  readonly autoFocus?: boolean | undefined
  readonly maxLength?: number | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | 'any' | undefined
  readonly onChange?: ((value: string) => void) | undefined
  readonly onKeyDown?: ((event: KeyboardEvent) => void) | undefined
  readonly onPaste?: ((event: ClipboardEvent) => void) | undefined
  readonly onFocus?: ((event: FocusEvent) => void) | undefined
  readonly onBlur?: ((event: FocusEvent) => void) | undefined
  readonly onInputRef?: ((el: HTMLInputElement) => void) | undefined
  readonly leadingIcon?: IconName | undefined
  readonly role?: 'combobox' | undefined
  readonly ariaAutocomplete?: 'list' | 'both' | 'inline' | 'none' | undefined
  readonly ariaExpanded?: boolean | undefined
  readonly ariaControls?: string | undefined
  readonly ariaActiveDescendant?: string | undefined
}

function textInputSizeStyle(size: TextInputSize) {
  if (size === 'sm') {
    return textInputSizeSm
  }
  return size === 'xs' ? textInputSizeXs : undefined
}

function textInputStyleMix(p: TextInputProps) {
  const isXs = p.size === 'xs'
  return [
    input,
    textInputSizeStyle(p.size ?? 'md'),
    isXs && !p.leadingIcon ? textInputPadXs : undefined,
    p.monospace ? textInputMono : undefined,
    p.numeric ? textInputNumeric : undefined,
    p.width === 'auto' ? textInputAutoWidth : undefined,
    p.leadingIcon ? textInputWithIcon : undefined,
  ]
}

function renderTypedInput(p: TextInputProps): RemixNode {
  const type = p.type ?? 'text'
  const styles = textInputStyleMix(p)
  const common = {
    id: p.id,
    'aria-label': p.ariaLabel,
    title: p.title,
    'data-grid-cell': p.dataGridCell,
    'data-table-search': p.dataTableSearch ? 'true' : undefined,
    'data-qbe-col': p.dataQbeCol,
    value: p.value,
    placeholder: p.placeholder,
    disabled: p.disabled ?? false,
    readOnly: p.readOnly ?? false,
    autoFocus: p.autoFocus,
    'aria-invalid': p.invalid ? ('true' as const) : undefined,
    'aria-describedby': p.describedBy,
  }
  const comboboxAria = {
    'aria-autocomplete': p.ariaAutocomplete,
    'aria-expanded': p.ariaExpanded,
    'aria-controls': p.ariaControls,
    'aria-activedescendant': p.ariaActiveDescendant,
  }
  const refMix = p.onInputRef ? ref((el: HTMLInputElement) => p.onInputRef?.(el)) : undefined
  const onInput = on<HTMLInputElement, 'input'>('input', (event) =>
    p.onChange?.(event.currentTarget.value),
  )
  const onKeyDown = on<HTMLInputElement, 'keydown'>('keydown', (event) => p.onKeyDown?.(event))
  const onPaste = on<HTMLInputElement, 'paste'>('paste', (event) => p.onPaste?.(event))
  const onFocus = on<HTMLInputElement, 'focus'>('focus', (event) => p.onFocus?.(event))
  const onBlur = on<HTMLInputElement, 'blur'>('blur', (event) => p.onBlur?.(event))
  const mixList = [...styles, refMix, onInput, onKeyDown, onPaste, onFocus, onBlur]

  if (type === 'number') {
    return <input {...common} type="number" min={p.min} max={p.max} step={p.step} mix={mixList} />
  }
  if (type === 'search') {
    return (
      <input {...common} {...comboboxAria} type="search" maxLength={p.maxLength} mix={mixList} />
    )
  }
  if (type === 'password') {
    return <input {...common} type="password" maxLength={p.maxLength} mix={mixList} />
  }
  return (
    <input
      {...common}
      {...comboboxAria}
      role={p.role}
      type="text"
      maxLength={p.maxLength}
      mix={mixList}
    />
  )
}

/**
 * Compact labelless Oracle JET Redwood text, search, number, or password input with
 * unified focus ring, error state, density sizing, and monospace/tabular numeric modes.
 */
export function TextInput(handle: Handle<TextInputProps>) {
  return () => {
    const p = handle.props
    const el = renderTypedInput(p)
    if (p.leadingIcon === undefined) {
      return el
    }
    return (
      <span mix={textInputIconWrap}>
        <span aria-hidden="true" mix={textInputIconSlot}>
          <Icon name={p.leadingIcon} size={14} color={color.textSecondary} />
        </span>
        {el}
      </span>
    )
  }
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
    return (
      <Field id={id} label={label} hint={hint} error={error}>
        <TextInput
          id={id}
          type={type}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={readOnly}
          maxLength={maxLength}
          min={min}
          max={max}
          step={step}
          invalid={Boolean(error)}
          describedBy={describedBy(id, hint, error)}
          onChange={onChange}
        />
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
  onKeyDown?: ((event: KeyboardEvent) => void) | undefined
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
      onKeyDown,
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
            onKeyDown ? on('keydown', (event) => onKeyDown(event)) : undefined,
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

const textInputSizeSm = css({
  height: '32px',
  fontSize: typeScale.sm,
})

const textInputSizeXs = css({
  height: '26px',
  fontSize: typeScale.xs,
})

const textInputPadXs = css({
  paddingTop: 0,
  paddingBottom: 0,
  paddingLeft: '8px',
  paddingRight: '8px',
})

const textInputMono = css({
  fontFamily: font.mono,
})

const textInputNumeric = css({
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
})

const textInputAutoWidth = css({
  width: 'auto',
})

const textInputIconWrap = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  flex: 1,
  minWidth: 0,
  width: '100%',
})

const textInputIconSlot = css({
  position: 'absolute',
  left: '9px',
  display: 'inline-flex',
  alignItems: 'center',
  pointerEvents: 'none',
})

const textInputWithIcon = css({
  paddingTop: 0,
  paddingBottom: 0,
  paddingRight: '8px',
  paddingLeft: '28px',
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
