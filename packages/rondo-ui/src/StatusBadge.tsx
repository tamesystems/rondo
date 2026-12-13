import { css, type Handle } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { tone as tones, typeScale, type Tone } from './styles.ts'
import { tokens } from './tokens.ts'

export interface StatusBadgeProps {
  tone: Tone
  icon: IconName
  label: string
}

/** Principle 4: status is icon + label + tint, never color alone. */
export function StatusBadge(handle: Handle<StatusBadgeProps>) {
  return () => {
    const { tone, icon, label } = handle.props
    const colors = tones[tone]
    return (
      <span
        mix={css({
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          height: '24px',
          maxWidth: '100%',
          boxSizing: 'border-box',
          padding: '0 10px 0 8px',
          borderRadius: '0.75rem',
          border: `1px solid ${tokens['core.bg.hover']}`,
          fontSize: typeScale.xs,
          fontWeight: 600,
          whiteSpace: 'nowrap',
        })}
        style={{
          background: colors.bg,
          color: colors.fg,
        }}
        title={label}
      >
        <Icon name={icon} size={14} color={colors.icon} />
        <span mix={badgeLabel}>{label}</span>
      </span>
    )
  }
}

const badgeLabel = css({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
})
