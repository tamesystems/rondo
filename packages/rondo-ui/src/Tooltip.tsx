import { css, on, type Handle, type RemixNode } from 'remix/component'

import { requestRender } from './render.ts'
import { color, elevation, font, typeScale, zIndex } from './styles.ts'

export type TooltipAlign = 'center' | 'start' | 'end'
export type TooltipPlacement = 'bottom' | 'top'

export interface TooltipProps {
  /** Short plain-English tooltip label shown on hover and keyboard focus. */
  readonly label: string
  /** Optional keyboard shortcut keycap(s), e.g. `⌘Z` or `Ctrl+Z`. */
  readonly shortcut?: string | undefined
  /** Vertical placement relative to the trigger (use `'top'` near bottom panel edges). */
  readonly placement?: TooltipPlacement | undefined
  /** Horizontal alignment relative to the trigger (use `'end'` near right panel edges). */
  readonly align?: TooltipAlign | undefined
  readonly children: RemixNode
}

const HOVER_DELAY_MS = 160

/** Compact downward tooltip popover with optional keyboard shortcut keycap. */
export function Tooltip(handle: Handle<TooltipProps>) {
  let open = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function clearTimer() {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  function showSoon() {
    clearTimer()
    timer = setTimeout(() => {
      timer = undefined
      open = true
      requestRender(handle)
    }, HOVER_DELAY_MS)
  }

  function showNow() {
    clearTimer()
    if (!open) {
      open = true
      requestRender(handle)
    }
  }

  function hide() {
    clearTimer()
    if (open) {
      open = false
      requestRender(handle)
    }
  }

  handle.signal.addEventListener('abort', clearTimer)

  return () => {
    const { label, shortcut, placement = 'bottom', align = 'center', children } = handle.props
    const placementStyle = placementStyles[placement]
    const alignStyle = alignStyles[align]
    return (
      <span
        mix={[
          tooltipWrap,
          on('mouseenter', showSoon),
          on('mouseleave', hide),
          on('focusin', showNow),
          on('focusout', hide),
          on('keydown', (event) => {
            if (event.key === 'Escape') {
              hide()
            }
          }),
        ]}
      >
        {children}
        {open ? (
          <span role="tooltip" mix={[tooltipBubble, placementStyle, alignStyle]}>
            <span>{label}</span>
            {shortcut ? <kbd mix={kbdChip}>{shortcut}</kbd> : null}
          </span>
        ) : null}
      </span>
    )
  }
}

const tooltipWrap = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
})

const tooltipBubble = css({
  position: 'absolute',
  zIndex: zIndex.tooltip,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '4px 8px',
  borderRadius: '6px',
  background: color.action,
  color: color.actionText,
  fontSize: typeScale.xs,
  fontWeight: 500,
  lineHeight: 1.3,
  whiteSpace: 'nowrap',
  boxShadow: elevation.sm,
  '&::before': {
    content: '""',
    position: 'absolute',
    left: 0,
    right: 0,
    height: '8px',
  },
})

const tooltipBottom = css({
  top: 'calc(100% + 6px)',
  '&::before': {
    top: '-8px',
  },
})

const tooltipTop = css({
  bottom: 'calc(100% + 6px)',
  '&::before': {
    bottom: '-8px',
  },
})

const placementStyles = {
  bottom: tooltipBottom,
  top: tooltipTop,
} as const

const tooltipCenter = css({
  left: '50%',
  transform: 'translateX(-50%)',
})

const tooltipStart = css({
  left: 0,
})

const tooltipEnd = css({
  right: 0,
})

const alignStyles = {
  center: tooltipCenter,
  start: tooltipStart,
  end: tooltipEnd,
} as const

const kbdChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '1px 5px',
  borderRadius: '4px',
  background: 'color-mix(in srgb, currentColor 14%, transparent)',
  color: color.actionText,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  fontWeight: 600,
  lineHeight: 1.3,
})
