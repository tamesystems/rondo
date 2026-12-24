import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { Icon } from './icons.tsx'
import { isTopOverlayLayer, registerOverlayLayer } from './overlay-stack.ts'
import { requestRender } from './render.ts'
import { color, density, elevation, typeScale, zIndex } from './styles.ts'

export interface DetailDrawerProps {
  title: string
  subtitle?: string | undefined
  onClose: () => void
  children?: RemixNode
  footer?: RemixNode
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
}

function trapTabKey(event: KeyboardEvent, container: HTMLElement): void {
  const items = focusableElements(container)
  if (items.length === 0) {
    event.preventDefault()
    container.focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  if (first === undefined || last === undefined) {
    return
  }
  const active = document.activeElement
  if (event.shiftKey && (active === first || !container.contains(active))) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (active === last || !container.contains(active))) {
    event.preventDefault()
    first.focus()
  }
}

/** Bottom edge of the page's global header in the viewport; 0 without one or once it scrolls away. */
function readPageHeaderBottomPx(node: HTMLElement): number {
  const header = node.closest('[data-theme]')?.querySelector(':scope > header')
  return header ? Math.max(0, Math.round(header.getBoundingClientRect().bottom)) : 0
}

/**
 * Right-hand slide-over detail panel that keeps underlying table filters and scroll position intact.
 * It opens below the page's global header, so the brand and theme toggle stay in reach.
 */
export function DetailDrawer(handle: Handle<DetailDrawerProps>) {
  const previouslyFocused =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined
  const layerId = `drawer:${handle.id}`
  const unregisterLayer = registerOverlayLayer(layerId)
  let panelEl: HTMLElement | undefined
  let didInitialFocus = false
  let topPx = 0

  function alignBelowPageHeader() {
    const next = panelEl === undefined ? topPx : readPageHeaderBottomPx(panelEl)
    if (next !== topPx) {
      topPx = next
      requestRender(handle)
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', alignBelowPageHeader, { signal: handle.signal })
    window.addEventListener('scroll', alignBelowPageHeader, { signal: handle.signal })
    window.addEventListener(
      'keydown',
      (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          if (!isTopOverlayLayer(layerId)) {
            return
          }
          event.stopPropagation()
          handle.props.onClose()
          return
        }
        if (event.key === 'Tab' && panelEl !== undefined && isTopOverlayLayer(layerId)) {
          trapTabKey(event, panelEl)
        }
      },
      { signal: handle.signal },
    )
  }

  handle.signal.addEventListener(
    'abort',
    () => {
      unregisterLayer()
      if (previouslyFocused !== undefined && previouslyFocused.isConnected) {
        previouslyFocused.focus()
      }
    },
    { once: true },
  )

  return () => {
    const { title, subtitle, onClose, children, footer } = handle.props
    handle.queueTask(alignBelowPageHeader)
    return (
      <div
        role="presentation"
        style={{ top: `${topPx}px` }}
        mix={[
          backdrop,
          on('click', (event) => {
            if (event.target === event.currentTarget) {
              onClose()
            }
          }),
        ]}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          tabIndex={-1}
          mix={[
            drawerPanel,
            ref((node: HTMLDivElement) => {
              panelEl = node
              if (!didInitialFocus) {
                didInitialFocus = true
                const first = focusableElements(node)[0]
                ;(first ?? node).focus()
              }
            }),
          ]}
        >
          <header mix={drawerHeader}>
            <div mix={headerCopy}>
              <h3 mix={drawerTitle}>{title}</h3>
              {subtitle ? <p mix={drawerSub}>{subtitle}</p> : null}
            </div>
            <button
              type="button"
              aria-label={`Close ${title}`}
              mix={[closeBtn, on('click', onClose)]}
            >
              <Icon name="x" size={16} />
            </button>
          </header>
          <div mix={drawerBody}>{children}</div>
          {footer ? <footer mix={drawerFooter}>{footer}</footer> : null}
        </div>
      </div>
    )
  }
}

const backdrop = css({
  position: 'fixed',
  inset: 0,
  zIndex: zIndex.popover,
  background: color.scrim,
  display: 'flex',
  justifyContent: 'flex-end',
  '@media print': { display: 'none' },
})
const drawerPanel = css({
  width: 'min(520px, 92vw)',
  height: '100%',
  background: color.surface,
  borderLeft: `1px solid ${color.border}`,
  boxShadow: elevation.xl,
  display: 'grid',
  gridTemplateRows: 'auto minmax(0, 1fr) auto',
  '@media (max-width: 640px)': { width: '100%', borderLeft: 'none' },
})
const drawerHeader = css({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '12px',
  padding: '14px 16px',
  borderBottom: `1px solid ${color.border}`,
})
const headerCopy = css({ display: 'grid', gap: '3px', minWidth: 0 })
const drawerTitle = css({
  margin: 0,
  fontSize: typeScale.md,
  fontWeight: 600,
  color: color.text,
  lineHeight: 1.3,
})
const drawerSub = css({
  margin: 0,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.4,
})
const closeBtn = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  width: '28px',
  height: '28px',
  borderRadius: '6px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flexShrink: 0,
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const drawerBody = css({
  overflowY: 'auto',
  padding: '16px',
  display: 'grid',
  gap: '12px',
  alignContent: 'start',
})
const drawerFooter = css({
  padding: '12px 16px',
  borderTop: `1px solid ${color.border}`,
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
  gap: '8px',
  // Touch: one button a row, in reading order, each 44px or taller.
  '& > *': { flexBasis: density.actionBasis },
  '@media (max-width: 599px)': { '& > *': { flexBasis: '100%', minHeight: '44px' } },
})
