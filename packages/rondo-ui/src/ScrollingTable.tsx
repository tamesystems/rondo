import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { Icon } from './icons.tsx'
import { requestRender } from './render.ts'
import { button, color, typeScale, zIndex } from './styles.ts'
import { tokens } from './tokens.ts'

export interface ScrollingTableProps {
  /** Accessible name of the scrolling region. */
  label: string
  /** Text before the scroll instructions, e.g. "4 rows · 11 file columns". */
  summary: string
  /** Rows in view; used for the "Rows 1–14 of 100" range. */
  rowCount: number
  /** Grow to full height, for hosts that already scroll (e.g. a modal). */
  disableVerticalScroll?: boolean | undefined
  children?: RemixNode | undefined
}

interface Viewport {
  overflows: boolean
  moreLeft: boolean
  moreRight: boolean
  moreBelow: boolean
  widthPx: number
  /** Fills the window below the table's top edge, so a long file doesn't scroll twice. */
  maxHeightPx: number
  /** Visible rows when the table scrolls vertically. */
  range?: { first: number; last: number } | undefined
}

/** Scroll frame for wide, long tables: hint, pager buttons, edge fades, and row range. */
export function ScrollingTable(handle: Handle<ScrollingTableProps>) {
  let scroller: HTMLDivElement | undefined
  let view: Viewport = {
    overflows: false,
    moreLeft: false,
    moreRight: false,
    moreBelow: false,
    widthPx: 0,
    maxHeightPx: 480,
  }

  function measure() {
    if (!scroller) {
      return
    }
    const next = readViewport(scroller, handle.props.disableVerticalScroll === true)
    if (JSON.stringify(next) === JSON.stringify(view)) {
      return
    }
    view = next
    requestRender(handle)
  }

  function page(direction: 1 | -1) {
    scroller?.scrollBy({ left: direction * scroller.clientWidth * 0.6, behavior: 'smooth' })
  }

  return () => {
    const { label, summary, rowCount, children, disableVerticalScroll } = handle.props
    handle.queueTask(measure)
    return (
      <div mix={frame}>
        {view.overflows ? (
          <div mix={hint}>
            <span mix={css({ flex: 1 })}>{summary} · Scroll to see more</span>
            <PageButton
              label="Scroll table left"
              icon="chevronLeft"
              disabled={!view.moreLeft}
              onPage={() => page(-1)}
            />
            <PageButton
              label="Scroll table right"
              icon="chevronRight"
              disabled={!view.moreRight}
              onPage={() => page(1)}
            />
          </div>
        ) : null}
        <div mix={css({ position: 'relative' })}>
          <div
            role="region"
            aria-label={view.overflows ? `${label} (scrolls sideways; use arrow keys)` : label}
            tabIndex={view.overflows ? 0 : undefined}
            data-scrolled={view.moreLeft ? '' : undefined}
            style={{
              maxHeight: disableVerticalScroll ? undefined : `${view.maxHeightPx}px`,
              overflowY: disableVerticalScroll ? 'visible' : undefined,
              scrollbarGutter: view.range ? 'stable' : undefined,
              '--table-viewport': `${view.widthPx}px`,
            }}
            mix={[
              scrollArea,
              ref((node: HTMLDivElement, signal) => {
                scroller = node
                const observer = new ResizeObserver(measure)
                observer.observe(node)
                signal.addEventListener('abort', () => observer.disconnect())
              }),
              on('scroll', measure),
            ]}
          >
            {children}
          </div>
          {view.moreRight ? <div aria-hidden="true" mix={rightFade} /> : null}
          {view.moreBelow ? <div aria-hidden="true" mix={bottomFade} /> : null}
        </div>
        {view.range ? (
          <p mix={rangeText}>
            Rows {view.range.first.toLocaleString()}–{view.range.last.toLocaleString()} of{' '}
            {rowCount.toLocaleString()}
          </p>
        ) : null}
      </div>
    )
  }
}

interface PageButtonProps {
  label: string
  icon: 'chevronLeft' | 'chevronRight'
  disabled: boolean
  onPage(): void
}

function PageButton(handle: Handle<PageButtonProps>) {
  return () => (
    <button
      type="button"
      aria-label={handle.props.label}
      disabled={handle.props.disabled}
      mix={[button.secondary, pageButton, on('click', () => handle.props.onPage())]}
    >
      <Icon name={handle.props.icon} />
    </button>
  )
}

function computeTableMaxHeightPx(top: number, viewportHeight: number): number {
  const remaining = Math.round(viewportHeight - top - 72)
  // Avoid clamping multi-block pages (KPIs + charts above a table) into a cramped 320px inner scrollbox.
  if (top > viewportHeight * 0.45 || remaining < 420) {
    return Math.max(520, Math.round(viewportHeight * 0.68))
  }
  return remaining
}

function readViewport(node: HTMLElement, noVerticalScroll: boolean): Viewport {
  const { scrollLeft, scrollTop, scrollWidth, scrollHeight, clientWidth, clientHeight } = node
  const top = node.getBoundingClientRect().top + window.scrollY
  return {
    overflows: scrollWidth > clientWidth + 1,
    moreLeft: scrollLeft > 1,
    moreRight: scrollLeft + clientWidth < scrollWidth - 1,
    moreBelow: !noVerticalScroll && scrollTop + clientHeight < scrollHeight - 1,
    widthPx: clientWidth,
    maxHeightPx: computeTableMaxHeightPx(top, window.innerHeight),
    range: noVerticalScroll ? undefined : readRowRange(node),
  }
}

/** First and last visible data rows (marked `data-row`), when the table overflows vertically. */
function readRowRange(node: HTMLElement): Viewport['range'] {
  if (node.scrollHeight <= node.clientHeight + 1) {
    return undefined
  }
  const header = node.querySelector('thead')?.offsetHeight ?? 0
  const top = node.scrollTop + header
  const bottom = node.scrollTop + node.clientHeight
  const rows = [...node.querySelectorAll<HTMLElement>('tbody tr[data-row]')]
  const first = rows.findIndex((row) => row.offsetTop + row.offsetHeight > top)
  const last = rows.findLastIndex((row) => row.offsetTop + row.offsetHeight <= bottom)
  return first === -1 ? undefined : { first: first + 1, last: Math.max(last + 1, first + 1) }
}

const frame = css({ display: 'grid', gap: '6px', gridTemplateColumns: 'minmax(0, 1fr)' })

const hint = css({
  margin: 0,
  fontSize: typeScale.sm,
  color: color.textSecondary,
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
})

const scrollArea = css({
  overflow: 'auto',
  border: `1px solid ${color.border}`,
  borderRadius: '6px',
  background: color.surface,
})

const pageButton = css({
  width: '32px',
  height: '32px',
  padding: 0,
  '&:disabled': {
    background: 'transparent',
    borderColor: color.border,
    color: color.scrim,
  },
})

const fade = {
  position: 'absolute',
  bottom: '1px',
  right: '1px',
  zIndex: zIndex.sticky,
  pointerEvents: 'none',
} as const

const rightFade = css({
  ...fade,
  top: '1px',
  width: '16px',
  borderRadius: '0 6px 6px 0',
  background: `linear-gradient(to left, ${tokens['core.disabled.1']}, transparent)`,
})

const bottomFade = css({
  ...fade,
  left: '1px',
  height: '12px',
  borderRadius: '0 0 6px 6px',
  background: `linear-gradient(to top, ${tokens['core.bg.hover']}, transparent)`,
})

const rangeText = css({ margin: 0, fontSize: typeScale.sm, color: color.textSecondary })
