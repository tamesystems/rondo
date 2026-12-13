import { css, type Handle, type RemixNode } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { card, color, density, tone as tones, typeScale, type Tone } from './styles.ts'

export interface StateScreenProps {
  icon: IconName
  tone?: Tone | undefined
  title: string
  message: string
  /** Optional expandable raw technical error shown beneath the primary actions. */
  technicalDetails?: string | undefined
  actions?: RemixNode | undefined
}

/**
 * Centered full-state card for unavailable host, failed catalog load, or empty-permission screens.
 */
export function StateScreen(handle: Handle<StateScreenProps>) {
  return () => {
    const { icon, tone = 'info', title, message, technicalDetails, actions } = handle.props
    const role = tone === 'warning' || tone === 'danger' ? 'alert' : 'status'
    return (
      <div role={role} mix={[card, screenCard]}>
        <span
          mix={screenIcon}
          style={{
            background: tones[tone].bg,
            color: tones[tone].icon,
          }}
        >
          <Icon name={icon} size={22} />
        </span>
        <h2 mix={css({ margin: 0, fontSize: typeScale.lg, fontWeight: 600 })}>{title}</h2>
        <p mix={screenMessage}>{message}</p>
        {actions || technicalDetails ? (
          <div mix={screenActions}>
            {actions}
            {technicalDetails ? (
              <details mix={technicalDetailsBox}>
                <summary mix={detailsSummary}>
                  <Icon name="chevronRight" size={14} />
                  Technical details
                </summary>
                <p mix={css({ margin: '8px 0 0' })}>{technicalDetails}</p>
              </details>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }
}

const screenCard = css({
  padding: '32px 28px',
  maxWidth: '520px',
  margin: '32px auto',
  display: 'grid',
  gap: '12px',
  justifyItems: 'start',
})

const screenIcon = css({
  width: '40px',
  height: '40px',
  borderRadius: '999px',
  display: 'grid',
  placeItems: 'center',
})

const screenMessage = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  lineHeight: 1.5,
  color: color.textSecondary,
})

const screenActions = css({
  marginTop: '4px',
  width: '100%',
  display: 'grid',
  gap: '12px',
  justifyItems: 'start',
})

const technicalDetailsBox = css({
  fontSize: typeScale.sm,
  color: color.textSecondary,
  width: '100%',
  '&[open] summary svg': { transform: 'rotate(90deg)' },
})

const detailsSummary = css({
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  listStyle: 'none',
  fontWeight: 600,
  '&::-webkit-details-marker': { display: 'none' },
  '& svg': { transition: 'transform 120ms ease' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
