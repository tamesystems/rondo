import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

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
  footer?: RemixNode | undefined
  children: RemixNode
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
            if (event.key === 'Escape' && isTopOverlayLayer(layerId)) {
              event.stopPropagation()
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
        <div mix={dialogBody}>
          <div mix={css({ display: 'grid', gap: '4px' })}>
            <h2 id={titleId} mix={css({ margin: 0, fontSize: typeScale.xl, fontWeight: 600 })}>
              {title}
            </h2>
            {subtitle ? (
              <p mix={[muted, css({ margin: 0, fontSize: density.bodyFontSize })]}>{subtitle}</p>
            ) : null}
          </div>
          {children}
          {footer ? <div mix={dialogFooter}>{footer}</div> : null}
        </div>
      </dialog>
    )
  }
}

const dialogSurface = css({
  boxSizing: 'border-box',
  border: `1px solid ${color.border}`,
  padding: 0,
  borderRadius: density.radiusCard,
  width: 'min(520px, calc(100vw - 32px))',
  maxHeight: 'calc(100vh - 32px)',
  overflowY: 'auto',
  boxShadow: elevation.lg,
  background: color.surface,
  color: color.text,
  '&::backdrop': { background: color.scrim },
})

const dialogLarge = css({
  width: 'min(760px, calc(100vw - 32px))',
})

const dialogXLarge = css({
  width: 'min(900px, calc(100vw - 32px))',
})

const dialogBody = css({
  boxSizing: 'border-box',
  padding: '24px',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '16px',
})

const dialogFooter = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '8px',
  paddingTop: '12px',
  borderTop: `1px solid ${color.border}`,
})
