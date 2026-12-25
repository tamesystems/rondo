import { css, type Handle, type RemixNode } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { color, density, tone as tones, typeScale, type Tone } from './styles.ts'

export interface BannerProps {
  tone: Tone
  headline: string
  guidance?: string | undefined
  /** Secondary detail on the headline's line. */
  note?: string | undefined
  /** One or more buttons, shown at the right of the banner or wrapped below the message as a group. */
  action?: RemixNode | undefined
  /** Keeps one short action, such as Dismiss, on the headline's row with the guidance under both, so a touch banner needs no button row. */
  inlineAction?: boolean | undefined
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
    const { tone, headline, guidance, note, action, inlineAction = false } = handle.props
    const colors = tones[tone]
    return (
      <div
        role={tone === 'danger' ? 'alert' : 'status'}
        mix={[banner, inlineAction ? bannerInline : undefined]}
        style={{
          background: colors.bg,
          color: colors.fg,
          border: `1px solid color-mix(in srgb, ${colors.icon} 28%, transparent)`,
        }}
      >
        <span mix={iconWrap} aria-hidden="true">
          <Icon name={TONE_ICONS[tone]} size={16} color={colors.icon} />
        </span>
        <div mix={inlineAction ? bannerBodyInline : bannerBody}>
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
            <div mix={[bannerGuidance, inlineAction ? bannerGuidanceInline : undefined]}>
              {guidance}
            </div>
          ) : null}
        </div>
        {action ? (
          <div mix={inlineAction ? bannerActionInline : bannerActions}>{action}</div>
        ) : null}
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
  // A phone banner gives its padding to the message, which wraps less.
  '@media (max-width: 599px)': { padding: '8px 12px' },
})

const iconWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  marginTop: '2px',
})

/**
 * The message keeps 360px beside its actions, or the rest of the icon's row in a narrower banner;
 * actions that leave it less move to a second row. It takes all spare width while they share one.
 */
const bannerBody = css({
  flex: '999999 1 min(360px, calc(100% - 26px))',
  minWidth: 0,
})

const bannerGuidance = css({ color: color.text, overflowWrap: 'anywhere' })

// Inline action: icon, headline and action share the first row, and the guidance spans the headline and action columns.
const bannerInline = css({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: '2px 10px',
  padding: '8px 12px',
})
const bannerBodyInline = css({ display: 'contents' })
const bannerGuidanceInline = css({ gridColumn: '2 / -1', gridRow: 2 })
const bannerActionInline = css({ gridColumn: 3, gridRow: 1 })

const bannerHeadline = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  gap: '0 16px',
})

const bannerActions = css({
  display: 'flex',
  // On a row of their own the actions span the banner. Touch always gives them that row.
  flex: `1 1 ${density.actionBasis}`,
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  maxWidth: '100%',
  // A label wider than a handheld banner wraps inside its button instead of overflowing the page.
  // Each css() class has its own cascade layer, so only `!important` overrides what the button sets.
  '& > button, & > a': {
    flexBasis: density.actionBasis,
    maxWidth: '100%',
    minHeight: density.controlHeightSmall,
    height: 'auto !important',
    paddingBlock: '4px !important',
    whiteSpace: 'normal !important',
  },
  // Touch: one button a row, each 44px or taller.
  '@media (max-width: 599px)': {
    flexBasis: '100%',
    '& > button, & > a': { flexBasis: '100%', minHeight: '44px' },
  },
})

const bannerNote = css({
  fontSize: typeScale.sm,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
