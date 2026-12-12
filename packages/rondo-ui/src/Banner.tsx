import { css, type Handle, type RemixNode } from 'remix/component'

import { color, tone as tones, type Tone } from './styles.ts'

export interface BannerProps {
  tone: Tone
  headline: string
  guidance?: string | undefined
  /** Secondary detail on the headline's line. */
  note?: string | undefined
  /** Shown at the right of the banner. */
  action?: RemixNode | undefined
}

/** A tinted message at the top of a section. */
export function Banner(handle: Handle<BannerProps>) {
  return () => {
    const { tone, headline, guidance, note, action } = handle.props
    const colors = tones[tone]
    return (
      <div
        role="status"
        mix={banner}
        style={{
          background: colors.bg,
          color: colors.fg,
        }}
      >
        <div mix={css({ flex: 1, minWidth: 0 })}>
          <div mix={bannerHeadline}>
            <span
              mix={css({ fontWeight: 600 })}
              style={{ color: tone === 'neutral' ? color.text : undefined }}
            >
              {headline}
            </span>
            {note ? <span mix={bannerNote}>{note}</span> : null}
          </div>
          {guidance ? <div mix={css({ color: color.text })}>{guidance}</div> : null}
        </div>
        {action}
      </div>
    )
  }
}

const banner = css({
  display: 'flex',
  gap: '12px',
  alignItems: 'center',
  flexWrap: 'wrap',
  padding: '11px 16px',
  borderRadius: '6px',
  fontSize: '14px',
  lineHeight: 1.45,
})

const bannerHeadline = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  gap: '0 16px',
})

const bannerNote = css({
  fontSize: '13px',
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
