import { css, type Handle, type RemixNode } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { color, density, tone as tones, typeScale, type Tone } from './styles.ts'

export interface BannerProps {
  tone: Tone
  headline: string
  guidance?: string | undefined
  /** Secondary detail on the headline's line. */
  note?: string | undefined
  /** Shown at the right of the banner. */
  action?: RemixNode | undefined
}

const TONE_ICONS: Record<Tone, IconName> = {
  success: 'checkCircle',
  danger: 'xCircle',
  warning: 'alert',
  info: 'info',
  neutral: 'info',
}

/** A tinted message at the top of a section. */
export function Banner(handle: Handle<BannerProps>) {
  return () => {
    const { tone, headline, guidance, note, action } = handle.props
    const colors = tones[tone]
    return (
      <div
        role={tone === 'danger' ? 'alert' : 'status'}
        mix={banner}
        style={{
          background: colors.bg,
          color: colors.fg,
          border: `1px solid color-mix(in srgb, ${colors.icon} 28%, transparent)`,
        }}
      >
        <span mix={iconWrap} aria-hidden="true">
          <Icon name={TONE_ICONS[tone]} size={16} color={colors.icon} />
        </span>
        <div mix={css({ flex: '1 1 200px', minWidth: 0 })}>
          <div mix={bannerHeadline}>
            <span
              mix={css({ fontWeight: 600 })}
              style={{ color: tone === 'neutral' ? color.text : undefined }}
            >
              {headline}
            </span>
            {note ? <span mix={bannerNote}>{note}</span> : null}
          </div>
          {guidance ? (
            <div mix={css({ color: color.text, overflowWrap: 'anywhere' })}>{guidance}</div>
          ) : null}
        </div>
        {action}
      </div>
    )
  }
}

const banner = css({
  display: 'flex',
  gap: '10px',
  alignItems: 'flex-start',
  flexWrap: 'wrap',
  padding: '11px 16px',
  borderRadius: '6px',
  fontSize: density.bodyFontSize,
  lineHeight: 1.45,
})

const iconWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  marginTop: '2px',
})

const bannerHeadline = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  gap: '0 16px',
})

const bannerNote = css({
  fontSize: typeScale.sm,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
