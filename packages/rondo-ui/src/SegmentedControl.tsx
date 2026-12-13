import { css, on, type Handle, type RemixNode } from 'remix/component'

import { color, elevation, font, typeScale } from './styles.ts'

export interface SegmentedOption<T extends string> {
  readonly value: T
  readonly label: string
  readonly disabled?: boolean | undefined
}

export interface SegmentedControlProps<T extends string> {
  readonly ariaLabel: string
  readonly value: T
  readonly options: readonly SegmentedOption<T>[]
  readonly onChange: (value: T) => void
  readonly role?: 'group' | 'tablist' | undefined
  readonly size?: 'xs' | 'sm' | undefined
  readonly mono?: boolean | undefined
  readonly fullWidth?: boolean | undefined
}

function buttonStyleFor(size: 'xs' | 'sm', active: boolean) {
  if (size === 'xs') {
    return active ? btnXsActive : btnXs
  }
  return active ? btnSmActive : btnSm
}

/**
 * Shared Oracle JET Redwood segmented switcher primitive.
 * Uses mutually exclusive active/inactive classes to avoid CSS shorthand cascade conflicts.
 */
export function SegmentedControl<T extends string>(handle: Handle<SegmentedControlProps<T>>) {
  return (): RemixNode => {
    const props = handle.props
    const role = props.role ?? 'group'
    const itemRole = role === 'tablist' ? 'tab' : undefined
    const size = props.size ?? 'sm'
    return (
      <div
        role={role}
        aria-label={props.ariaLabel}
        mix={[wrapBase, ...(props.fullWidth ? [wrapFull] : [])]}
      >
        {props.options.map((opt) => {
          const active = opt.value === props.value
          const baseCls = buttonStyleFor(size, active)
          return (
            <button
              key={opt.value}
              type="button"
              role={itemRole}
              disabled={opt.disabled === true}
              aria-selected={role === 'tablist' ? active : undefined}
              aria-pressed={role === 'group' ? active : undefined}
              mix={[
                baseCls,
                ...(props.mono ? [monoText] : []),
                on('click', () => {
                  if (!active && !opt.disabled) {
                    props.onChange(opt.value)
                  }
                }),
              ]}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
    )
  }
}

const wrapBase = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  padding: '2px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const wrapFull = css({
  display: 'grid',
  gridAutoFlow: 'column',
  gridAutoColumns: '1fr',
  width: '100%',
  boxSizing: 'border-box',
})
const monoText = css({ fontFamily: font.mono })
const btnSm = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  fontSize: typeScale.xs,
  fontWeight: 600,
  padding: '4px 9px',
  borderRadius: '4px',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const btnSmActive = css({
  appearance: 'none',
  border: 'none',
  background: color.surface,
  color: color.brand,
  fontSize: typeScale.xs,
  fontWeight: 700,
  padding: '4px 9px',
  borderRadius: '4px',
  boxShadow: elevation.xs,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-2px',
  },
})
const btnXs = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '2px 6px',
  borderRadius: '4px',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const btnXsActive = css({
  appearance: 'none',
  border: 'none',
  background: color.surface,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  padding: '2px 6px',
  borderRadius: '4px',
  boxShadow: elevation.xs,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-2px',
  },
})
