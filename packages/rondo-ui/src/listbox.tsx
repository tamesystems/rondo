import { css, on, ref, type RemixNode } from 'remix/component'

import { color, typeScale } from './styles.ts'

// Shared WAI-ARIA 1.2 Combobox / Listbox controller & accessible list renderer.
// Guarantees visual-order keyboard indexing, scrollIntoView({ block: 'nearest' }),
// pointer-move hover guard after keyboard nav, and valid ARIA listbox/group/option nesting.

export interface ListboxGroup<T> {
  readonly id?: string | undefined
  readonly label: string
  readonly items: readonly T[]
}

export interface ListboxKeyOptions<T> {
  readonly open: boolean
  readonly items: readonly T[]
  readonly onOpen?: (() => void) | undefined
  readonly onSelect: (item: T) => void
  readonly onEscape?: (() => void) | undefined
  readonly selectOnTab?: boolean | undefined
  readonly allowHomeEnd?: boolean | undefined
  readonly onRender: () => void
}

export interface ComboboxAriaProps {
  readonly role: 'combobox'
  readonly ariaAutocomplete: 'list'
  readonly ariaExpanded: boolean
  readonly ariaControls: string | undefined
  readonly ariaActiveDescendant: string | undefined
}

export interface ListboxController {
  readonly listboxId: string
  readonly getActiveIndex: () => number
  readonly setListEl: (el: HTMLElement | undefined) => void
  readonly optionId: (index: number) => string
  readonly activeOptionId: (open: boolean, count: number) => string | undefined
  readonly clamp: (count: number) => number
  readonly reset: () => void
  readonly setActiveIndex: (index: number, count: number, scroll?: boolean) => void
  readonly handlePointerMove: (index: number, onRender: () => void) => void
  readonly handleKeyDown: <T>(event: KeyboardEvent, options: ListboxKeyOptions<T>) => boolean
  readonly comboboxProps: (open: boolean, count: number) => ComboboxAriaProps
}

const KEYBOARD_HOVER_GUARD_MS = 140
const PAGE_JUMP_STEP = 5

/** Flattens grouped options in exact visual order so keyboard indexing can never drift from DOM order. */
export function flattenListboxGroups<T>(groups: readonly ListboxGroup<T>[]): T[] {
  const out: T[] = []
  for (const group of groups) {
    for (const item of group.items) {
      out.push(item)
    }
  }
  return out
}

function resolveNavDelta(
  key: string,
  current: number,
  count: number,
  allowHomeEnd: boolean,
): number | undefined {
  if (key === 'ArrowDown') {
    return (current + 1) % count
  }
  if (key === 'ArrowUp') {
    return (current - 1 + count) % count
  }
  if (key === 'PageDown') {
    return Math.min(count - 1, current + PAGE_JUMP_STEP)
  }
  if (key === 'PageUp') {
    return Math.max(0, current - PAGE_JUMP_STEP)
  }
  if (allowHomeEnd && key === 'Home') {
    return 0
  }
  if (allowHomeEnd && key === 'End') {
    return count - 1
  }
  return undefined
}

interface ListboxInternalState {
  activeIndex: number
  listEl: HTMLElement | undefined
  lastKeyboardNavAt: number
}

function scrollListboxOption(
  st: ListboxInternalState,
  optionId: (index: number) => string,
  index: number,
): void {
  const targetId = optionId(index)
  queueMicrotask(() => {
    const target =
      st.listEl?.querySelector(`[id="${targetId}"]`) ??
      (typeof document !== 'undefined' ? document.getElementById(targetId) : null)
    if (target instanceof HTMLElement && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' })
    }
  })
}

function handleOpenListboxKey<T>(
  event: KeyboardEvent,
  st: ListboxInternalState,
  optionId: (index: number) => string,
  options: ListboxKeyOptions<T>,
): boolean {
  const count = options.items.length
  if (count === 0) {
    return false
  }
  const current = st.activeIndex < 0 || st.activeIndex >= count ? 0 : st.activeIndex
  const nextIndex = resolveNavDelta(event.key, current, count, options.allowHomeEnd === true)
  if (nextIndex !== undefined) {
    event.preventDefault()
    st.lastKeyboardNavAt = Date.now()
    st.activeIndex = nextIndex
    options.onRender()
    scrollListboxOption(st, optionId, nextIndex)
    return true
  }
  if (event.key === 'Enter' || (options.selectOnTab === true && event.key === 'Tab')) {
    const chosen = options.items[current]
    if (chosen !== undefined) {
      event.preventDefault()
      options.onSelect(chosen)
      return true
    }
  }
  return false
}

/** Creates a stateful WAI-ARIA 1.2 combobox/listbox keyboard + scroll + hover-guard controller. */
export function createListboxController(baseId: string): ListboxController {
  const listboxId = `${baseId}-listbox`
  const st: ListboxInternalState = { activeIndex: 0, listEl: undefined, lastKeyboardNavAt: 0 }
  const optionId = (index: number) => `${baseId}-opt-${index}`

  const clamp = (count: number): number => {
    if (count <= 0 || st.activeIndex < 0 || st.activeIndex >= count) {
      st.activeIndex = 0
    }
    return st.activeIndex
  }

  const activeOptionId = (open: boolean, count: number): string | undefined =>
    open && count > 0 ? optionId(clamp(count)) : undefined

  return {
    listboxId,
    getActiveIndex: () => st.activeIndex,
    setListEl: (el) => {
      st.listEl = el
    },
    optionId,
    activeOptionId,
    clamp,
    reset: () => {
      st.activeIndex = 0
    },
    setActiveIndex: (index, count, scroll = false) => {
      st.activeIndex = count <= 0 ? 0 : Math.max(0, Math.min(index, count - 1))
      if (scroll && count > 0) {
        scrollListboxOption(st, optionId, st.activeIndex)
      }
    },
    handlePointerMove: (index, onRender) => {
      if (Date.now() - st.lastKeyboardNavAt < KEYBOARD_HOVER_GUARD_MS) {
        return
      }
      if (st.activeIndex !== index) {
        st.activeIndex = index
        onRender()
      }
    },
    handleKeyDown: (event, options) => {
      if (event.key === 'Escape') {
        if (options.open && options.onEscape) {
          event.preventDefault()
          event.stopPropagation()
          options.onEscape()
          return true
        }
        return false
      }
      if (!options.open) {
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.onOpen) {
          event.preventDefault()
          options.onOpen()
          return true
        }
        return false
      }
      return handleOpenListboxKey(event, st, optionId, options)
    },
    comboboxProps: (open, count) => ({
      role: 'combobox',
      ariaAutocomplete: 'list',
      ariaExpanded: open,
      ariaControls: open ? listboxId : undefined,
      ariaActiveDescendant: activeOptionId(open, count),
    }),
  }
}

type CssRule = ReturnType<typeof css>

export interface AccessibleListboxOptions<T> {
  readonly controller: ListboxController
  readonly ariaLabel: string
  readonly groups?: readonly ListboxGroup<T>[] | undefined
  readonly items?: readonly T[] | undefined
  readonly getKey: (item: T, index: number) => string
  readonly isSelected?: ((item: T, index: number) => boolean) | undefined
  readonly renderOption: (
    item: T,
    state: { readonly active: boolean; readonly selected: boolean; readonly index: number },
  ) => RemixNode
  readonly onSelect: (item: T) => void
  readonly onRender: () => void
  readonly maxHeight?: string | undefined
  readonly listMix?: CssRule | undefined
  readonly groupHeadingMix?: CssRule | undefined
  readonly optionMix?: CssRule | undefined
  readonly activeOptionMix?: CssRule | undefined
  readonly selectedOptionMix?: CssRule | undefined
  readonly footer?: RemixNode | undefined
  readonly header?: RemixNode | undefined
}

function renderListboxOptionButton<T>(options: {
  readonly controller: ListboxController
  readonly item: T
  readonly index: number
  readonly active: boolean
  readonly selected: boolean
  readonly getKey: (item: T, index: number) => string
  readonly renderOption: AccessibleListboxOptions<T>['renderOption']
  readonly onSelect: (item: T) => void
  readonly onRender: () => void
  readonly optionMix?: CssRule | undefined
  readonly activeOptionMix?: CssRule | undefined
  readonly selectedOptionMix?: CssRule | undefined
}): RemixNode {
  const {
    controller,
    item,
    index,
    active,
    selected,
    getKey,
    renderOption,
    onSelect,
    onRender,
    optionMix,
    activeOptionMix,
    selectedOptionMix,
  } = options
  return (
    <button
      key={getKey(item, index)}
      id={controller.optionId(index)}
      type="button"
      role="option"
      tabIndex={-1}
      aria-selected={selected}
      mix={[
        optionReset,
        optionMix,
        active ? activeOptionMix : undefined,
        selected ? selectedOptionMix : undefined,
        on('mousedown', (event) => event.preventDefault()),
        on('pointermove', () => controller.handlePointerMove(index, onRender)),
        on('click', () => onSelect(item)),
      ]}
    >
      {renderOption(item, { active, selected, index })}
    </button>
  )
}

/**
 * Renders a WAI-ARIA 1.2 compliant `role="listbox"` with flex-column layout (immune to CSS Grid
 * row-squish), `role="group"` headings, `tabIndex={-1}` options, and guaranteed visual-order IDs.
 */
export function renderAccessibleListbox<T>(options: AccessibleListboxOptions<T>): RemixNode {
  const {
    controller,
    ariaLabel,
    groups,
    items,
    getKey,
    isSelected,
    renderOption,
    onSelect,
    onRender,
    maxHeight,
    listMix,
    groupHeadingMix,
    optionMix,
    activeOptionMix,
    selectedOptionMix,
    header,
    footer,
  } = options

  const flatCount = groups ? flattenListboxGroups(groups).length : (items?.length ?? 0)
  const activeIdx = controller.clamp(flatCount)
  let runningIdx = 0

  return (
    <div
      id={controller.listboxId}
      role="listbox"
      aria-label={ariaLabel}
      style={maxHeight ? { maxHeight } : undefined}
      mix={[
        listboxBase,
        listMix,
        ref((el: HTMLDivElement) => {
          controller.setListEl(el)
        }),
      ]}
    >
      {header ?? null}
      {groups
        ? groups.map((group, groupIdx) => {
            const headingId = `${controller.listboxId}-grp-${group.id ?? groupIdx}`
            return (
              <div
                key={group.id ?? group.label}
                role="group"
                aria-labelledby={headingId}
                mix={groupBox}
              >
                <div id={headingId} mix={[groupHeading, groupHeadingMix]}>
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const idx = runningIdx++
                  const active = idx === activeIdx
                  const selected = isSelected ? isSelected(item, idx) : active
                  return renderListboxOptionButton({
                    controller,
                    item,
                    index: idx,
                    active,
                    selected,
                    getKey,
                    renderOption,
                    onSelect,
                    onRender,
                    optionMix,
                    activeOptionMix,
                    selectedOptionMix,
                  })
                })}
              </div>
            )
          })
        : (items ?? []).map((item, idx) => {
            const active = idx === activeIdx
            const selected = isSelected ? isSelected(item, idx) : active
            return renderListboxOptionButton({
              controller,
              item,
              index: idx,
              active,
              selected,
              getKey,
              renderOption,
              onSelect,
              onRender,
              optionMix,
              activeOptionMix,
              selectedOptionMix,
            })
          })}
      {footer ?? null}
    </div>
  )
}

const listboxBase = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  overflowY: 'auto',
  overflowX: 'hidden',
  minWidth: 0,
})

const groupBox = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  flexShrink: 0,
  minWidth: 0,
})

const groupHeading = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.05em',
  textTransform: 'uppercase',
  color: color.textSecondary,
  padding: '4px 8px 2px',
  flexShrink: 0,
})

const optionReset = css({
  appearance: 'none',
  margin: 0,
  width: '100%',
  flexShrink: 0,
  minWidth: 0,
  textAlign: 'left',
  fontFamily: 'inherit',
  cursor: 'pointer',
})
