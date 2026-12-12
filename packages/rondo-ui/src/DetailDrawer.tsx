import { css, on, type Handle, type RemixNode } from 'remix/component'

import { Icon } from './icons.tsx'
import { color, elevation } from './styles.ts'

export interface DetailDrawerProps {
  title: string
  subtitle?: string | undefined
  onClose: () => void
  children?: RemixNode
  footer?: RemixNode
}

/** Right-hand slide-over detail panel that keeps underlying table filters and scroll position intact. */
export function DetailDrawer(handle: Handle<DetailDrawerProps>) {
  return () => {
    const { title, subtitle, onClose, children, footer } = handle.props
    return (
      <div
        role="presentation"
        mix={[
          backdrop,
          on('click', (event) => {
            if (event.target === event.currentTarget) {
              onClose()
            }
          }),
          on('keydown', (event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              onClose()
            }
          }),
        ]}
      >
        <div role="dialog" aria-modal="true" aria-label={title} mix={drawerPanel}>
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
  zIndex: 80,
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
  fontSize: '15px',
  fontWeight: 600,
  color: color.text,
  lineHeight: 1.3,
})
const drawerSub = css({
  margin: 0,
  fontSize: '12px',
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
  justifyContent: 'flex-end',
  gap: '8px',
})
