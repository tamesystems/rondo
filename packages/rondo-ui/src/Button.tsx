import { on, ref, type Handle, type RemixNode } from 'remix/component'

import { Icon } from './icons.tsx'
import { button, invertedLink, link } from './styles.ts'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md'

export interface ButtonProps {
  id?: string | undefined
  variant?: ButtonVariant | undefined
  size?: ButtonSize | undefined
  type?: 'button' | 'submit' | 'reset' | undefined
  disabled?: boolean | undefined
  loading?: boolean | undefined
  onPress?: (() => void) | undefined
  title?: string | undefined
  ariaDescribedBy?: string | undefined
  ariaLabel?: string | undefined
  ariaExpanded?: boolean | undefined
  ariaControls?: string | undefined
  buttonRef?: ((node: HTMLButtonElement) => void) | undefined
  children: RemixNode
}

function resolveButtonSizeStyle(variant: ButtonVariant, size: ButtonSize) {
  if (size === 'sm') {
    return variant === 'ghost' ? button.smallGhost : button.small
  }
  return variant === 'ghost' ? button.mediumGhost : button.medium
}

/** Standard Oracle JET Redwood button with semantic variants and desktop ERP density. */
export function Button(handle: Handle<ButtonProps>) {
  return () => {
    const {
      id,
      variant = 'primary',
      size = 'md',
      type = 'button',
      disabled = false,
      loading = false,
      onPress,
      title,
      ariaDescribedBy,
      ariaLabel,
      ariaExpanded,
      ariaControls,
      buttonRef,
      children,
    } = handle.props

    const sizeStyle = resolveButtonSizeStyle(variant, size)

    return (
      <button
        id={id}
        type={type}
        title={title}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        aria-describedby={ariaDescribedBy}
        aria-label={ariaLabel}
        aria-expanded={ariaExpanded}
        aria-controls={ariaControls}
        mix={[
          button[variant],
          sizeStyle,
          ref((node: HTMLButtonElement) => buttonRef?.(node)),
          on('click', () => onPress?.()),
        ]}
      >
        {loading ? <Icon name="loader" size={14} /> : null}
        {children}
      </button>
    )
  }
}

export interface ActionLinkProps {
  href: string
  label: string
  external?: boolean | undefined
  variant?: 'link' | 'ghost' | undefined
  inverted?: boolean | undefined
}

/** Standard Redwood Teal link (or Warm Gold on dark Redwood headers); external links announce new tab. */
export function ActionLink(handle: Handle<ActionLinkProps>) {
  return () => {
    const { href, label, external = false, variant = 'link', inverted = false } = handle.props
    let linkStyle = link
    if (inverted) {
      linkStyle = invertedLink
    } else if (variant === 'ghost') {
      linkStyle = button.ghost
    }
    return (
      <a
        href={href}
        target={external ? '_blank' : undefined}
        rel={external ? 'noreferrer' : undefined}
        mix={variant === 'ghost' ? [button.ghost, button.mediumGhost] : linkStyle}
      >
        {label}
        {external ? <Icon name="external" size={14} label="(opens in a new tab)" /> : null}
      </a>
    )
  }
}
