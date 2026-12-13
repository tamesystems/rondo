import { css, on, type Handle } from 'remix/component'

import { color, typeScale } from './styles.ts'

export interface FilterOption {
  readonly value: string
  readonly label: string
  readonly count?: number | undefined
}

export interface FilterBarProps {
  label: string
  value: string
  options: readonly FilterOption[]
  onChange: (value: string) => void
}

/** Compact pill filter strip for tables and workbenches. */
export function FilterBar(handle: Handle<FilterBarProps>) {
  return () => {
    const { label, value, options, onChange } = handle.props
    return (
      <div role="group" aria-label={label} mix={bar}>
        {options.map((option) => {
          const active = option.value === value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              mix={[
                pill,
                active ? pillActive : pillIdle,
                on('click', () => onChange(option.value)),
              ]}
            >
              <span>{option.label}</span>
              {option.count !== undefined ? (
                <span mix={active ? countActive : countIdle}>{option.count.toLocaleString()}</span>
              ) : null}
            </button>
          )
        })}
      </div>
    )
  }
}

const bar = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
  alignItems: 'center',
})

const pill = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  height: '28px',
  padding: '0 10px',
  borderRadius: '999px',
  border: '1px solid transparent',
  font: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  fontVariantNumeric: 'tabular-nums',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})

const pillActive = css({
  background: color.brandTint,
  color: color.brandHover,
  borderColor: color.brand,
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    borderColor: 'Highlight',
    color: 'Highlight',
  },
})

const pillIdle = css({
  background: color.surface,
  color: color.text,
  borderColor: color.border,
  '&:hover': { background: color.surfaceSubtle, borderColor: color.borderStrong },
})

const countActive = css({ opacity: 0.85 })
const countIdle = css({ color: color.textSecondary })
