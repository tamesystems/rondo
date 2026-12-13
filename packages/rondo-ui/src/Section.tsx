import { css, type Handle, type RemixNode } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { card, color, sectionTitle, tone, typeScale, visuallyHidden, type Tone } from './styles.ts'

/** How a finished step went. */
export type Severity = keyof typeof OUTCOME_TONES

export type StepState = 'upcoming' | 'current' | 'complete' | Severity

export interface SectionProps {
  /** Optional workflow step badge number; omit for a plain titled section card. */
  step?: number | undefined
  title: string
  state: StepState
  /** Short line under the title. */
  description?: RemixNode | undefined
  /** Id for the heading, so focus can be moved to it. */
  headingId?: string | undefined
  /** Right-aligned header content. */
  aside?: RemixNode | undefined
  children?: RemixNode | undefined
}

/** A numbered workflow card. Together the cards act as a compact single-page stepper. */
export function Section(handle: Handle<SectionProps>) {
  return () => {
    const { step, title, state, description, aside, children } = handle.props
    const marker = STEP_MARKERS[state]
    const titleId = handle.props.headingId ?? `${handle.id}-title`
    return (
      <section
        aria-labelledby={titleId}
        data-state={state}
        style={{ gridTemplateRows: children ? 'auto 1fr' : undefined }}
        mix={[
          card,
          css({
            padding: '16px 20px',
            display: 'grid',
            gap: '12px',
            gridTemplateColumns: 'minmax(0, 1fr)',
            minWidth: 0,
          }),
        ]}
      >
        <header
          mix={css({ display: 'flex', gap: '10px', minHeight: '28px' })}
          style={{ alignItems: description ? 'flex-start' : 'center' }}
        >
          {step !== undefined || marker.icon !== undefined ? (
            <span
              aria-hidden="true"
              mix={css({
                flex: 'none',
                display: 'grid',
                placeItems: 'center',
                width: '24px',
                height: '24px',
                borderRadius: '999px',
                fontSize: typeScale.sm,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
              })}
              style={{ background: marker.bg, color: marker.fg }}
            >
              {marker.icon ? <Icon name={marker.icon} size={14} /> : step}
            </span>
          ) : null}
          <div mix={css({ flex: 1, minWidth: 0, display: 'grid', gap: '2px' })}>
            <h2 id={titleId} tabIndex={-1} mix={[sectionTitle, css({ outline: 'none' })]}>
              {title}
              {step !== undefined || marker.icon !== undefined ? (
                <span mix={visuallyHidden}>{marker.label}</span>
              ) : null}
            </h2>
            {description ? (
              <p mix={css({ margin: 0, fontSize: typeScale.sm, color: color.textSecondary })}>
                {description}
              </p>
            ) : null}
          </div>
          {aside}
        </header>
        {children}
      </section>
    )
  }
}

/** The tone a finished run reads as; banners use it too. */
export const OUTCOME_TONES = {
  success: 'success',
  stopped: 'neutral',
  warning: 'warning',
  danger: 'danger',
} as const satisfies Record<string, Tone>

function outcomeMarker(state: Severity, icon: IconName, label: string) {
  const { bg, icon: fg } = tone[OUTCOME_TONES[state]]
  return { bg, fg, icon, label }
}

const STEP_MARKERS: Record<StepState, { bg: string; fg: string; icon?: IconName; label: string }> =
  {
    upcoming: { bg: color.neutralTint, fg: color.textSecondary, label: ' (not started)' },
    current: { bg: color.action, fg: color.actionText, label: ' (current step)' },
    complete: { bg: color.success, fg: color.actionText, icon: 'check', label: ' (complete)' },
    success: outcomeMarker('success', 'check', ' (all succeeded)'),
    stopped: outcomeMarker('stopped', 'minusCircle', ' (stopped)'),
    warning: outcomeMarker('warning', 'alert', ' (needs attention)'),
    danger: outcomeMarker('danger', 'x', ' (failed)'),
  }
