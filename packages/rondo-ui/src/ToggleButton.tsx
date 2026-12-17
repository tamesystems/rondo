import { css, on, type Handle, type RemixNode } from 'remix/component'

import { Icon, type IconName } from './icons.tsx'
import { color, typeScale } from './styles.ts'

export type ToggleButtonVariant = 'toolbar' | 'chip' | 'card' | 'bare'
export type ToggleButtonSize = 'xs' | 'sm' | 'md'
export type ToggleButtonTone = 'brand' | 'danger'

export interface ToggleButtonProps {
  readonly pressed: boolean
  readonly onToggle: (next: boolean) => void
  readonly variant?: ToggleButtonVariant | undefined
  readonly size?: ToggleButtonSize | undefined
  readonly tone?: ToggleButtonTone | undefined
  readonly icon?: IconName | undefined
  readonly disabled?: boolean | undefined
  readonly title?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly ariaDescribedBy?: string | undefined
  readonly stopPropagation?: boolean | undefined
  readonly fullWidth?: boolean | undefined
  readonly draggable?: boolean | undefined
  readonly tabIndex?: number | undefined
  readonly dataDragBody?: boolean | undefined
  readonly dataWireSource?: string | undefined
  readonly onHoverChange?: ((hovered: boolean) => void) | undefined
  readonly children?: RemixNode | undefined
}

function resolveChipStyle(size: ToggleButtonSize, tone: ToggleButtonTone, pressed: boolean) {
  if (pressed) {
    return tone === 'danger' ? chipDangerActive : chipActive
  }
  return size === 'xs' ? chipXs : chipSm
}

function resolveStyle(
  variant: ToggleButtonVariant,
  size: ToggleButtonSize,
  tone: ToggleButtonTone,
  pressed: boolean,
) {
  if (variant === 'bare') {
    return pressed ? bareActive : bareIdle
  }
  if (variant === 'card') {
    return pressed ? cardActive : cardIdle
  }
  if (variant === 'chip') {
    return resolveChipStyle(size, tone, pressed)
  }
  if (pressed) {
    return tone === 'danger' ? toolbarDangerActive : toolbarActive
  }
  if (size === 'xs') {
    return toolbarXs
  }
  return size === 'md' ? toolbarMd : toolbarSm
}

/**
 * Shared Oracle JET Redwood pressed/toggle control (`aria-pressed`) with mutually exclusive
 * inactive/pressed styles and `@media (forced-colors: active)` high-contrast outlines baked in.
 * Use `<Button ariaExpanded={...}>` instead for disclosure triggers (collapsing/expanding panes).
 */
export function ToggleButton(handle: Handle<ToggleButtonProps>) {
  return (): RemixNode => {
    const props = handle.props
    const variant = props.variant ?? 'toolbar'
    const size = props.size ?? 'sm'
    const tone = props.tone ?? 'brand'
    const styleCls = resolveStyle(variant, size, tone, props.pressed)
    const iconSize = size === 'xs' ? 11 : 12

    return (
      <button
        type="button"
        disabled={props.disabled === true}
        tabIndex={props.tabIndex}
        aria-pressed={props.pressed}
        aria-label={props.ariaLabel}
        aria-describedby={props.ariaDescribedBy}
        title={props.title}
        data-drag-body={props.dataDragBody ? 'true' : undefined}
        data-wire-source={props.dataWireSource}
        mix={[
          styleCls,
          ...(props.fullWidth ? [fullWidthStyle] : []),
          ...(props.draggable ? [draggableStyle] : []),
          on('click', (event) => {
            if (props.stopPropagation) {
              event.stopPropagation()
            }
            if (!props.disabled) {
              props.onToggle(!props.pressed)
            }
          }),
          on('mouseenter', () => props.onHoverChange?.(true)),
          on('mouseleave', () => props.onHoverChange?.(false)),
          on('focus', () => props.onHoverChange?.(true)),
          on('blur', () => props.onHoverChange?.(false)),
        ]}
      >
        {props.icon !== undefined ? <Icon name={props.icon} size={iconSize} /> : null}
        {props.children}
      </button>
    )
  }
}

const forcedColorsActive = {
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-2px',
  },
} as const

const fullWidthStyle = css({ width: '100%' })
const draggableStyle = css({ cursor: 'grab' })

const toolbarSm = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '5px',
  padding: '4px 9px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { background: color.surfaceSubtle, borderColor: color.borderStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const toolbarXs = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  padding: '2px 7px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { color: color.text, borderColor: color.borderStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const toolbarMd = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '6px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.sm,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { background: color.surfaceSubtle, borderColor: color.borderStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const toolbarActive = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '5px',
  padding: '4px 9px',
  borderRadius: '5px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xs,
  fontWeight: 700,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  ...forcedColorsActive,
})

const toolbarDangerActive = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '5px',
  padding: '4px 9px',
  borderRadius: '5px',
  border: `1px solid ${color.danger}`,
  background: color.dangerTint,
  color: color.danger,
  fontSize: typeScale.xs,
  fontWeight: 700,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  ...forcedColorsActive,
})

const chipSm = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '5px',
  padding: '3px 9px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { color: color.text, borderColor: color.borderStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const chipXs = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  padding: '2px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { color: color.text, borderColor: color.borderStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const chipActive = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  ...forcedColorsActive,
})

const chipDangerActive = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.danger}`,
  background: color.dangerTint,
  color: color.danger,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  ...forcedColorsActive,
})

const cardIdle = css({
  appearance: 'none',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: '4px',
  width: '100%',
  textAlign: 'left',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { background: color.surfaceSubtle, borderColor: color.borderStrong },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const cardActive = css({
  appearance: 'none',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: '4px',
  width: '100%',
  textAlign: 'left',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.text,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  ...forcedColorsActive,
})

/** Fills a container that draws its own border, background and pressed state. */
const bareIdle = css({
  appearance: 'none',
  display: 'block',
  boxSizing: 'border-box',
  width: '100%',
  height: '100%',
  padding: 0,
  textAlign: 'left',
  border: 0,
  borderRadius: 'inherit',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '3px' },
})

const bareActive = css({
  appearance: 'none',
  display: 'block',
  boxSizing: 'border-box',
  width: '100%',
  height: '100%',
  padding: 0,
  textAlign: 'left',
  border: 0,
  borderRadius: 'inherit',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '3px' },
  ...forcedColorsActive,
})
