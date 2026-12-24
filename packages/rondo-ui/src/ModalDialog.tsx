import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { Icon } from './icons.tsx'
import { isTopOverlayLayer, registerOverlayLayer } from './overlay-stack.ts'
import { color, density, elevation, muted, typeScale } from './styles.ts'

export interface ModalDialogProps {
  title: string
  subtitle?: string | undefined
  titleId?: string | undefined
  /** Dialog width preset: `'md'` (520px, default), `'lg'` (760px), or `'xl'` (900px). */
  size?: 'md' | 'lg' | 'xl' | undefined
  /** Called when the user presses Escape (default browser close is prevented). */
  onCancel?: (() => void) | undefined
  /** Returns the element that should receive initial focus when the dialog opens. */
  initialFocus?: (() => HTMLElement | undefined) | undefined
  subheader?: RemixNode | undefined
  footer?: RemixNode | undefined
  children: RemixNode
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function dialogFocusableElements(dialog: HTMLDialogElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hidden && el.closest('[hidden], [inert]') === null,
  )
}

function trapDialogTabKey(event: KeyboardEvent, dialog: HTMLDialogElement): void {
  const items = dialogFocusableElements(dialog)
  const first = items[0]
  const last = items[items.length - 1]
  if (first === undefined || last === undefined) {
    event.preventDefault()
    return
  }
  const active = document.activeElement
  if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
    event.preventDefault()
    last.focus()
  } else if (
    !event.shiftKey &&
    (active === last || active === dialog || !dialog.contains(active))
  ) {
    event.preventDefault()
    first.focus()
  }
}

/**
 * Reusable native `<dialog>` modal with focus containment, Escape handling, and Oracle JET Redwood
 * surface styling.
 */
export function ModalDialog(handle: Handle<ModalDialogProps>) {
  const previouslyFocused =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined

  const layerId = `modal:${handle.id}`
  const unregisterLayer = registerOverlayLayer(layerId)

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
    const {
      title,
      subtitle,
      titleId = `${handle.id}-title`,
      size = 'md',
      onCancel,
      initialFocus,
      subheader,
      footer,
      children,
    } = handle.props

    return (
      <dialog
        aria-labelledby={titleId}
        mix={[
          dialogSurface,
          size === 'lg' ? dialogLarge : undefined,
          size === 'xl' ? dialogXLarge : undefined,
          ref((node: HTMLDialogElement) => {
            if (!node.open) {
              node.showModal()
            }
            initialFocus?.()?.focus()
          }),
          on('keydown', (event) => {
            if (!isTopOverlayLayer(layerId)) {
              return
            }
            if (event.key === 'Escape') {
              event.stopPropagation()
              return
            }
            if (event.key === 'Tab' && !event.defaultPrevented) {
              trapDialogTabKey(event, event.currentTarget)
            }
          }),
          on('cancel', (event) => {
            if (onCancel && isTopOverlayLayer(layerId)) {
              event.preventDefault()
              onCancel()
            }
          }),
        ]}
      >
        <div mix={dialogLayout}>
          <div mix={dialogHeader}>
            <div mix={dialogHeaderCopy}>
              <h2 id={titleId} mix={dialogTitle}>
                {title}
              </h2>
              {subtitle ? <p mix={[muted, dialogSubtitle]}>{subtitle}</p> : null}
            </div>
            {onCancel ? (
              <button
                type="button"
                aria-label="Close dialog"
                title="Close (Esc)"
                mix={[dialogCloseBtn, on('click', onCancel)]}
              >
                <Icon name="x" size={16} />
              </button>
            ) : null}
          </div>
          {subheader ? <div mix={dialogSubheader}>{subheader}</div> : null}
          <div mix={dialogBody}>{children}</div>
          {footer ? <div mix={dialogFooter}>{footer}</div> : null}
        </div>
      </dialog>
    )
  }
}

const dialogSurface = css({
  boxSizing: 'border-box',
  margin: 'min(7vh, 56px) auto auto',
  border: `1px solid ${color.border}`,
  padding: 0,
  borderRadius: density.radiusCard,
  width: 'min(520px, calc(100vw - 32px))',
  maxHeight: 'calc(100vh - 88px)',
  overflow: 'hidden',
  boxShadow: elevation.lg,
  background: color.surface,
  color: color.text,
  '&::backdrop': { background: color.scrim },
})

const dialogLarge = css({
  width: 'min(760px, calc(100vw - 32px))',
})

const dialogXLarge = css({
  width: 'min(920px, calc(100vw - 32px))',
})

const dialogLayout = css({
  display: 'flex',
  flexDirection: 'column',
  maxHeight: 'calc(100vh - 88px)',
  minWidth: 0,
})

const dialogHeader = css({
  flexShrink: 0,
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '12px',
  padding: '18px 24px 12px',
})

const dialogHeaderCopy = css({
  display: 'grid',
  gap: '4px',
  minWidth: 0,
})

const dialogTitle = css({
  margin: 0,
  fontSize: typeScale.xl,
  fontWeight: 600,
})

const dialogSubtitle = css({
  margin: 0,
  fontSize: density.bodyFontSize,
})

const dialogCloseBtn = css({
  appearance: 'none',
  flexShrink: 0,
  margin: '-2px -6px 0 0',
  width: '28px',
  height: '28px',
  padding: 0,
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const dialogSubheader = css({
  flexShrink: 0,
  minWidth: 0,
  padding: '4px 24px 12px',
  borderBottom: `1px solid ${color.border}`,
})

const dialogBody = css({
  boxSizing: 'border-box',
  flex: '1 1 auto',
  minHeight: 0,
  minWidth: 0,
  overflowY: 'auto',
  padding: '4px 24px 18px',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '14px',
})

const dialogFooter = css({
  flexShrink: 0,
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '8px',
  padding: '12px 24px 18px',
  borderTop: `1px solid ${color.border}`,
  background: color.surface,
  // Touch: one button a row, in reading order, each 44px or taller.
  '& > *': { flexBasis: density.actionBasis },
  '@media (max-width: 599px)': { '& > *': { flexBasis: '100%', minHeight: '44px' } },
})
