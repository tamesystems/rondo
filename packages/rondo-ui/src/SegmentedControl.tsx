import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { observeResize } from './render.ts'
import { color, elevation, font, typeScale } from './styles.ts'

export interface SegmentedOption<T extends string> {
  readonly value: T
  readonly label: string
  readonly disabled?: boolean | undefined
  readonly badge?: number | string | undefined
  readonly badgeAlert?: boolean | undefined
  /** Tooltip and accessible description, such as the breakdown behind a badge. */
  readonly title?: string | undefined
  readonly panelId?: string | undefined
}

export interface SegmentedControlProps<T extends string> {
  readonly ariaLabel: string
  readonly value: T
  readonly options: readonly SegmentedOption<T>[]
  readonly onChange: (value: T) => void
  readonly role?: 'group' | 'tablist' | undefined
  readonly idPrefix?: string | undefined
  readonly size?: 'xs' | 'sm' | undefined
  readonly mono?: boolean | undefined
  readonly fullWidth?: boolean | undefined
}

/** Deterministic tab button ID helper for WAI-ARIA `aria-labelledby` linkage on `role="tabpanel"`. */
export function segmentedTabId(idPrefix: string, value: string): string {
  return `${idPrefix}-tab-${value}`
}

/** Deterministic tab panel ID helper for WAI-ARIA `aria-controls` linkage on `role="tab"`. */
export function segmentedPanelId(idPrefix: string, value: string): string {
  return `${idPrefix}-panel-${value}`
}

function buttonStyleFor(size: 'xs' | 'sm', active: boolean) {
  if (size === 'xs') {
    return active ? btnXsActive : btnXs
  }
  return active ? btnSmActive : btnSm
}

function nextEnabledTabIndex<T extends string>(
  options: readonly SegmentedOption<T>[],
  currentIndex: number,
  key: string,
): number | undefined {
  const enabled = options
    .map((opt, idx) => (opt.disabled === true ? -1 : idx))
    .filter((idx) => idx >= 0)
  if (enabled.length === 0) {
    return undefined
  }
  if (key === 'Home') {
    return enabled[0]
  }
  if (key === 'End') {
    return enabled[enabled.length - 1]
  }
  const pos = enabled.indexOf(currentIndex)
  if (pos < 0) {
    return enabled[0]
  }
  if (key === 'ArrowRight' || key === 'ArrowDown') {
    return enabled[(pos + 1) % enabled.length]
  }
  if (key === 'ArrowLeft' || key === 'ArrowUp') {
    return enabled[(pos - 1 + enabled.length) % enabled.length]
  }
  return undefined
}

function focusTabSibling(target: EventTarget | null, index: number): void {
  const buttonEl = target instanceof HTMLElement ? target : null
  const parent = buttonEl?.parentElement
  if (!parent) {
    return
  }
  const tabs = parent.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  tabs[index]?.focus()
}

function resolveTabAriaAttrs<T extends string>(
  props: SegmentedControlProps<T>,
  opt: SegmentedOption<T>,
  active: boolean,
  isTablist: boolean,
) {
  if (!isTablist) {
    return {
      tabId: undefined,
      controlsId: undefined,
      tabIndex: undefined,
      ariaSelected: undefined,
      ariaPressed: active,
    }
  }
  return {
    tabId: props.idPrefix ? segmentedTabId(props.idPrefix, opt.value) : undefined,
    controlsId:
      opt.panelId ?? (props.idPrefix ? segmentedPanelId(props.idPrefix, opt.value) : undefined),
    tabIndex: active ? 0 : -1,
    ariaSelected: active,
    ariaPressed: undefined,
  }
}

function handleTabKeyDown<T extends string>(
  props: SegmentedControlProps<T>,
  idx: number,
  event: KeyboardEvent,
): void {
  const nextIdx = nextEnabledTabIndex(props.options, idx, event.key)
  if (nextIdx === undefined || nextIdx === idx) {
    return
  }
  const nextOpt = props.options[nextIdx]
  if (nextOpt === undefined) {
    return
  }
  event.preventDefault()
  props.onChange(nextOpt.value)
  focusTabSibling(event.currentTarget, nextIdx)
}

function hasVisibleBadge(badge: number | string | undefined): boolean {
  return badge !== undefined && badge !== '' && badge !== 0
}

/**
 * Shared Oracle JET Redwood segmented switcher / WAI-ARIA Tabs primitive.
 * In `role="tablist"` mode, provides roving `tabIndex`, ArrowLeft/ArrowRight/Home/End keyboard
 * navigation, `aria-selected`, `aria-controls` linkage, and `forced-colors: active` outlines.
 */
export function SegmentedControl<T extends string>(handle: Handle<SegmentedControlProps<T>>) {
  let strip: Element | undefined
  // Marks a tab strip with tabs past its trailing edge, so that edge fades until it is scrolled there.
  const markMore = () =>
    strip?.toggleAttribute(
      'data-more',
      Math.abs(strip.scrollLeft) + strip.clientWidth < strip.scrollWidth - 1,
    )
  const trackMore = ref((node: Element, signal) => {
    strip = node
    node.addEventListener('scroll', markMore, { passive: true, signal })
    observeResize(node, signal, markMore)
  })
  return (): RemixNode => {
    handle.queueTask(markMore)
    const props = handle.props
    const role = props.role ?? 'group'
    const isTablist = role === 'tablist'
    const itemRole = isTablist ? 'tab' : undefined
    const size = props.size ?? 'sm'
    return (
      <div
        role={role}
        aria-label={props.ariaLabel}
        mix={[wrapBase, ...(props.fullWidth ? [wrapFull] : []), isTablist ? trackMore : undefined]}
      >
        {props.options.map((opt, idx) => {
          const active = opt.value === props.value
          const aria = resolveTabAriaAttrs(props, opt, active, isTablist)
          return (
            <button
              key={opt.value}
              id={aria.tabId}
              type="button"
              title={opt.title}
              role={itemRole}
              tabIndex={aria.tabIndex}
              disabled={opt.disabled === true}
              aria-selected={aria.ariaSelected}
              aria-controls={aria.controlsId}
              aria-pressed={aria.ariaPressed}
              mix={[
                buttonStyleFor(size, active),
                ...(props.mono ? [monoText] : []),
                on('click', () => {
                  if (!active && !opt.disabled) {
                    props.onChange(opt.value)
                  }
                }),
                on('keydown', (event) => {
                  if (isTablist) {
                    handleTabKeyDown(props, idx, event)
                  }
                }),
              ]}
            >
              <span>{opt.label}</span>
              {hasVisibleBadge(opt.badge) ? (
                <span mix={opt.badgeAlert ? badgeAlert : badgeNormal}>{opt.badge}</span>
              ) : null}
            </button>
          )
        })}
      </div>
    )
  }
}

const wrapBase = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  boxSizing: 'border-box',
  // Options that do not fit scroll sideways inside the strip, so a narrow screen never widens.
  maxWidth: '100%',
  overflowX: 'auto',
  scrollbarWidth: 'none',
  padding: '2px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  '&[data-more]': {
    maskImage: 'linear-gradient(to right, black calc(100% - 28px), transparent)',
  },
  '[dir="rtl"] &[data-more]': {
    maskImage: 'linear-gradient(to left, black calc(100% - 28px), transparent)',
  },
})
const wrapFull = css({
  display: 'grid',
  gridAutoFlow: 'column',
  gridAutoColumns: '1fr',
  width: '100%',
})
const monoText = css({ fontFamily: font.mono })
const badgeNormal = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: '16px',
  padding: '0 4px',
  borderRadius: '999px',
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  lineHeight: 1.35,
})
const badgeAlert = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: '16px',
  padding: '0 4px',
  borderRadius: '999px',
  background: color.warningTint,
  color: color.warning,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  lineHeight: 1.35,
})
// Focus rings sit on the button edge (-1px): the strip clips at its 2px padding now that it scrolls.
const btnSm = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '5px',
  border: '1px solid transparent',
  background: 'transparent',
  color: color.textSecondary,
  fontSize: typeScale.xs,
  fontWeight: 600,
  padding: '3px 8px',
  borderRadius: '4px',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
})
const btnSmActive = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '5px',
  border: `1px solid ${color.borderStrong}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xs,
  fontWeight: 700,
  padding: '3px 8px',
  borderRadius: '4px',
  boxShadow: elevation.xs,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  // Bright Teal on the dark selected wash is only 4.6:1, so dark mode uses the primary text colour.
  '.oj-color-invert &': { color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-2px',
  },
})
const btnXs = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  border: '1px solid transparent',
  background: 'transparent',
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '1px 5px',
  borderRadius: '4px',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
  '&:hover:not(:disabled)': { color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
})
const btnXsActive = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  padding: '1px 5px',
  borderRadius: '4px',
  boxShadow: elevation.xs,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-2px',
  },
})
