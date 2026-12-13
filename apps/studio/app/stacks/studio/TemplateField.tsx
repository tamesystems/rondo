import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { evaluateText, type StackSpec, type TableColumnSpec } from '@tamesystems/rondo-stacks'
import {
  color,
  elevation,
  font,
  Icon,
  input,
  requestRender,
  TextInput,
  typeScale,
  zIndex,
} from '@tamesystems/rondo-ui'

import {
  BINDABLE_CATEGORY_ORDER,
  collectBindableValues,
  filterBindableValues,
  findActiveTemplateQuery,
  findUnknownTemplateTokens,
  insertTemplateTokenAt,
  suggestClosestTemplateToken,
  type BindableCategory,
  type BindableValueOption,
  type BindableValueType,
} from './InspectorControls.tsx'

export interface TemplateFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly spec: StackSpec
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly placeholder?: string | undefined
  readonly hint?: string | undefined
  readonly multiline?: boolean | undefined
  readonly rows?: number | undefined
  readonly compact?: boolean | undefined
  /** When true, row columns insert bare `{{ColumnKey}}` (for Table column templates) instead of `{{item.ColumnKey}}`. */
  readonly bareRowColumns?: boolean | undefined
  readonly onChange: (nextValue: string) => void
}

interface TemplateFieldState {
  menuMode: 'closed' | 'trigger' | 'picker'
  pickerFilter: string
  activeIndex: number
  caret: number
  inputEl?: HTMLInputElement | HTMLTextAreaElement | undefined
  listEl?: HTMLDivElement | undefined
}

function columnType(format: string | undefined): BindableValueType {
  if (format === 'number' || format === 'currency') {
    return 'number'
  }
  if (format === 'date') {
    return 'date'
  }
  return 'text'
}

function buildOptionsForField(props: TemplateFieldProps): BindableValueOption[] {
  if (props.bareRowColumns && props.itemColumns) {
    return props.itemColumns.map((col) => ({
      key: col.key,
      token: `{{${col.key}}}`,
      label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
      category: 'Row columns' as const,
      valueType: columnType(col.format),
    }))
  }
  return collectBindableValues(props.spec, props.itemColumns, props.previewState)
}

function typeBadgeLabel(valueType: BindableValueType): string {
  return valueType === 'boolean' ? 'bool' : valueType
}

function typeBadgeMix(valueType: BindableValueType) {
  if (valueType === 'number') {
    return typeBadgeNumber
  }
  if (valueType === 'date') {
    return typeBadgeDate
  }
  if (valueType === 'tag') {
    return typeBadgeTag
  }
  if (valueType === 'row' || valueType === 'list') {
    return typeBadgeRow
  }
  return typeBadgeText
}

function groupOptions(
  options: readonly BindableValueOption[],
): { readonly category: BindableCategory; readonly items: readonly BindableValueOption[] }[] {
  return BINDABLE_CATEGORY_ORDER.map((category) => ({
    category,
    items: options.filter((entry) => entry.category === category),
  })).filter((group) => group.items.length > 0)
}

function commitTokenInsertion(
  st: TemplateFieldState,
  props: TemplateFieldProps,
  token: string,
  rerender: () => void,
): void {
  const caret = st.inputEl?.selectionStart ?? st.caret ?? props.value.length
  const inserted = insertTemplateTokenAt(props.value, caret, token)
  st.menuMode = 'closed'
  st.pickerFilter = ''
  st.activeIndex = 0
  st.caret = inserted.caret
  props.onChange(inserted.value)
  rerender()
  queueMicrotask(() => {
    const el = st.inputEl
    if (el) {
      el.focus()
      try {
        el.setSelectionRange(inserted.caret, inserted.caret)
      } catch {
        // Ignore selection errors on detached elements
      }
    }
  })
}

function openVariablePicker(
  st: TemplateFieldState,
  props: TemplateFieldProps,
  rerender: () => void,
): void {
  st.caret = st.inputEl?.selectionStart ?? props.value.length
  st.menuMode = 'picker'
  st.pickerFilter = ''
  st.activeIndex = 0
  rerender()
}

function scrollActiveOptionIntoView(st: TemplateFieldState, optionId: string): void {
  queueMicrotask(() => {
    const target =
      st.listEl?.querySelector(`[id="${optionId}"]`) ?? document.getElementById(optionId)
    if (target instanceof HTMLElement && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' })
    }
  })
}

function handleOpenMenuKeyDown(
  event: KeyboardEvent,
  st: TemplateFieldState,
  props: TemplateFieldProps,
  ordered: readonly BindableValueOption[],
  rerender: () => void,
): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    st.menuMode = 'closed'
    st.pickerFilter = ''
    rerender()
    return
  }
  if (ordered.length === 0) {
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const delta = event.key === 'ArrowDown' ? 1 : -1
    st.activeIndex = (st.activeIndex + delta + ordered.length) % ordered.length
    rerender()
    scrollActiveOptionIntoView(st, `${props.id}-opt-${st.activeIndex}`)
    return
  }
  if (event.key === 'Enter' || event.key === 'Tab') {
    const chosen = ordered[st.activeIndex] ?? ordered[0]
    if (chosen) {
      event.preventDefault()
      commitTokenInsertion(st, props, chosen.token, rerender)
    }
  }
}

function handleFieldKeyDown(
  event: KeyboardEvent,
  st: TemplateFieldState,
  props: TemplateFieldProps,
  ordered: readonly BindableValueOption[],
  rerender: () => void,
): void {
  if (st.menuMode === 'closed') {
    if (event.key === ' ' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      openVariablePicker(st, props, rerender)
    }
    return
  }
  handleOpenMenuKeyDown(event, st, props, ordered, rerender)
}

function renderSuggestionMenu(options: {
  readonly id: string
  readonly st: TemplateFieldState
  readonly props: TemplateFieldProps
  readonly grouped: readonly {
    readonly category: BindableCategory
    readonly items: readonly BindableValueOption[]
  }[]
  readonly ordered: readonly BindableValueOption[]
  readonly activeQuery: string | undefined
  readonly rerender: () => void
}): RemixNode {
  const { id, st, props, grouped, ordered, activeQuery, rerender } = options
  const listboxId = `${id}-suggestions`
  const activeOptionId = ordered.length > 0 ? `${id}-opt-${st.activeIndex}` : undefined
  const flatIndex = new Map<string, number>()
  ordered.forEach((entry, idx) => flatIndex.set(entry.key, idx))

  return (
    <div mix={[popover, on('mousedown', (event) => event.preventDefault())]}>
      <div mix={popoverTop}>
        {st.menuMode === 'picker' ? (
          <div mix={pickerSearchWrap}>
            <TextInput
              type="search"
              size="xs"
              leadingIcon="search"
              autoFocus
              role="combobox"
              ariaAutocomplete="list"
              ariaExpanded={ordered.length > 0}
              ariaControls={listboxId}
              ariaActiveDescendant={activeOptionId}
              ariaLabel="Filter variables"
              placeholder="Filter by name, type, or value…"
              value={st.pickerFilter}
              onChange={(val) => {
                st.pickerFilter = val
                st.activeIndex = 0
                rerender()
              }}
              onKeyDown={(event) => handleFieldKeyDown(event, st, props, ordered, rerender)}
            />
          </div>
        ) : (
          <span mix={popoverHint} aria-live="polite">
            {activeQuery
              ? `Matching {{${activeQuery}}} (${ordered.length}) · ↑↓ · ↵`
              : `Insert variable (${ordered.length}) · ↑↓ · ↵`}
          </span>
        )}
        <button
          type="button"
          aria-label="Close variable suggestions"
          mix={[
            popoverCloseBtn,
            on('click', () => {
              st.menuMode = 'closed'
              st.pickerFilter = ''
              rerender()
            }),
          ]}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      {ordered.length === 0 ? (
        <p mix={emptyMenuCopy} role="status">
          No matching variables in this Stack.
        </p>
      ) : (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Template variables"
          mix={[
            popoverList,
            ref((el: HTMLDivElement) => {
              st.listEl = el
            }),
          ]}
        >
          {grouped.map((group, groupIdx) => {
            const groupHeadingId = `${id}-grp-${groupIdx}`
            return (
              <div
                key={group.category}
                role="group"
                aria-labelledby={groupHeadingId}
                mix={groupWrap}
              >
                <div id={groupHeadingId} mix={groupTitle}>
                  {group.category}
                </div>
                {group.items.map((entry) => {
                  const idx = flatIndex.get(entry.key) ?? 0
                  const isActive = idx === st.activeIndex
                  return (
                    <button
                      key={entry.key}
                      id={`${id}-opt-${idx}`}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={isActive}
                      mix={[
                        optionBtn,
                        isActive ? optionBtnActive : undefined,
                        on('pointermove', () => {
                          if (st.activeIndex !== idx) {
                            st.activeIndex = idx
                            rerender()
                          }
                        }),
                        on('click', () => commitTokenInsertion(st, props, entry.token, rerender)),
                      ]}
                    >
                      <span mix={optionMain}>
                        <span mix={optionLabel}>{entry.label}</span>
                        <code mix={optionToken}>{entry.token}</code>
                      </span>
                      <span mix={optionRight}>
                        <span mix={[typeBadgeBase, typeBadgeMix(entry.valueType)]}>
                          {typeBadgeLabel(entry.valueType)}
                        </span>
                        {entry.valuePreview !== undefined ? (
                          <span mix={optionPreview} title={entry.valuePreview}>
                            {entry.valuePreview}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function renderTemplateFeedback(
  props: TemplateFieldProps,
  allOptions: readonly BindableValueOption[],
): RemixNode {
  if (!props.value.includes('{{')) {
    return null
  }
  const unknown = props.bareRowColumns
    ? []
    : findUnknownTemplateTokens(props.value, props.spec, props.itemColumns, props.previewState)
  if (unknown.length > 0) {
    const firstUnknown = unknown[0] ?? ''
    const suggestion = suggestClosestTemplateToken(firstUnknown, allOptions)
    return (
      <div mix={warnRow} role="status">
        <span mix={warnCopy}>
          <Icon name="alert" size={12} color={color.dangerText} />
          {`Unknown variable: ${unknown.map((t) => `{{${t}}}`).join(', ')}`}
        </span>
        {suggestion ? (
          <button
            type="button"
            mix={[
              quickFixBtn,
              on('click', () => {
                const next = props.value.replace(`{{${firstUnknown}}}`, suggestion.token)
                props.onChange(next)
              }),
            ]}
          >
            <Icon name="sparkles" size={11} />
            {`Use ${suggestion.token}`}
          </button>
        ) : null}
      </div>
    )
  }
  if (props.bareRowColumns) {
    return null
  }
  const state = props.previewState
    ? { ...props.spec.initialState, ...props.previewState }
    : { ...props.spec.initialState }
  const resolved = evaluateText(
    { $template: props.value },
    { state, user: { userId: 'JDE_USER', environment: 'JDV920' } },
  ).trim()
  return (
    <p mix={previewBar}>
      <span mix={previewPill}>Preview</span>
      <span mix={previewText}>{resolved || '(empty until runtime values load)'}</span>
    </p>
  )
}

function resolveMenuQuery(
  menuMode: TemplateFieldState['menuMode'],
  activeQuery: string | undefined,
  pickerFilter: string,
): string {
  if (menuMode === 'trigger') {
    return activeQuery ?? ''
  }
  if (menuMode === 'picker') {
    return pickerFilter
  }
  return ''
}

function renderTemplateInputControl(options: {
  readonly props: TemplateFieldProps
  readonly st: TemplateFieldState
  readonly ordered: readonly BindableValueOption[]
  readonly isMenuOpen: boolean
  readonly listboxId: string
  readonly activeOptionId: string | undefined
  readonly syncFromInput: (nextValue: string, caretPos: number) => void
  readonly rerender: () => void
}): RemixNode {
  const { props, st, ordered, isMenuOpen, listboxId, activeOptionId, syncFromInput, rerender } =
    options
  const closeTriggerOnBlur = () => {
    if (st.menuMode === 'trigger') {
      st.menuMode = 'closed'
      rerender()
    }
  }
  if (props.multiline) {
    return (
      <textarea
        id={props.id}
        rows={props.rows ?? 3}
        value={props.value}
        placeholder={props.placeholder}
        aria-autocomplete="list"
        aria-expanded={isMenuOpen}
        aria-controls={isMenuOpen ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        mix={[
          input,
          areaInput,
          ref((el: HTMLTextAreaElement) => {
            st.inputEl = el
          }),
          on('input', (event) => {
            const el = event.currentTarget
            syncFromInput(el.value, el.selectionStart ?? el.value.length)
          }),
          on('keydown', (event) => handleFieldKeyDown(event, st, props, ordered, rerender)),
          on('blur', closeTriggerOnBlur),
        ]}
      />
    )
  }
  return (
    <TextInput
      id={props.id}
      type="text"
      size={props.compact ? 'xs' : 'md'}
      value={props.value}
      placeholder={props.placeholder}
      role="combobox"
      ariaAutocomplete="list"
      ariaExpanded={isMenuOpen}
      ariaControls={isMenuOpen ? listboxId : undefined}
      ariaActiveDescendant={activeOptionId}
      onInputRef={(el) => {
        st.inputEl = el
      }}
      onChange={(nextValue) => {
        const caretPos = st.inputEl?.selectionStart ?? nextValue.length
        syncFromInput(nextValue, caretPos)
      }}
      onKeyDown={(event) => handleFieldKeyDown(event, st, props, ordered, rerender)}
      onBlur={closeTriggerOnBlur}
    />
  )
}

/**
 * IDE-style template input with live `{{` autocomplete, typed variable badges,
 * evaluated value previews, keyboard navigation, and 1-click typo quick-fixes.
 */
export function TemplateField(handle: Handle<TemplateFieldProps>) {
  const st: TemplateFieldState = {
    menuMode: 'closed',
    pickerFilter: '',
    activeIndex: 0,
    caret: 0,
  }
  const rerender = () => requestRender(handle)

  return () => {
    const props = handle.props
    const allOptions = buildOptionsForField(props)
    const activeMatch = findActiveTemplateQuery(props.value, st.caret)
    const query = resolveMenuQuery(st.menuMode, activeMatch?.query, st.pickerFilter)
    const isMenuOpen = st.menuMode !== 'closed'
    const grouped = isMenuOpen ? groupOptions(filterBindableValues(allOptions, query)) : []
    const ordered = grouped.flatMap((group) => group.items)
    if (st.activeIndex >= ordered.length) {
      st.activeIndex = 0
    }
    const listboxId = `${props.id}-suggestions`
    const activeOptionId =
      st.menuMode === 'trigger' && ordered.length > 0
        ? `${props.id}-opt-${st.activeIndex}`
        : undefined

    const syncFromInput = (nextValue: string, caretPos: number) => {
      st.caret = caretPos
      const match = findActiveTemplateQuery(nextValue, caretPos)
      if (match) {
        st.menuMode = 'trigger'
        st.activeIndex = 0
      } else if (st.menuMode === 'trigger') {
        st.menuMode = 'closed'
      }
      props.onChange(nextValue)
      rerender()
    }

    return (
      <div mix={fieldWrap}>
        <div mix={labelRow}>
          <label for={props.id} mix={props.compact ? labelCompact : labelStandard}>
            {props.label}
          </label>
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={isMenuOpen}
            title="Browse typed variables (or type {{)"
            mix={[
              varTriggerBtn,
              isMenuOpen ? varTriggerBtnOpen : undefined,
              on('mousedown', (event) => event.preventDefault()),
              on('click', () => {
                st.caret = st.inputEl?.selectionStart ?? props.value.length
                st.menuMode = st.menuMode === 'picker' ? 'closed' : 'picker'
                st.pickerFilter = ''
                st.activeIndex = 0
                rerender()
              }),
            ]}
          >
            <Icon name="code" size={12} />
            <span>Variables</span>
          </button>
        </div>

        <div mix={controlAnchor}>
          {renderTemplateInputControl({
            props,
            st,
            ordered,
            isMenuOpen,
            listboxId,
            activeOptionId,
            syncFromInput,
            rerender,
          })}
          {isMenuOpen
            ? renderSuggestionMenu({
                id: props.id,
                st,
                props,
                grouped,
                ordered,
                activeQuery: activeMatch?.query,
                rerender,
              })
            : null}
        </div>

        {renderTemplateFeedback(props, allOptions)}
        {props.hint ? <p mix={hintCopy}>{props.hint}</p> : null}
      </div>
    )
  }
}

const fieldWrap = css({
  display: 'grid',
  gap: '4px',
  minWidth: 0,
})

const labelRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
})

const labelStandard = css({
  fontSize: typeScale.sm,
  fontWeight: 500,
  color: color.text,
  minWidth: 0,
})

const labelCompact = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
  minWidth: 0,
})

const varTriggerBtn = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 7px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.brand,
  fontFamily: 'inherit',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  flexShrink: 0,
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})

const varTriggerBtnOpen = css({
  borderColor: color.brand,
  background: color.brandTint,
  color: color.brandHover,
})

const controlAnchor = css({
  position: 'relative',
  minWidth: 0,
})

const areaInput = css({
  width: '100%',
  height: 'auto',
  padding: '8px 10px',
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  lineHeight: 1.45,
  resize: 'vertical',
})

const popover = css({
  position: 'absolute',
  top: 'calc(100% + 4px)',
  left: 0,
  right: 0,
  zIndex: zIndex.dropdown,
  display: 'flex',
  flexDirection: 'column',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.lg,
  overflow: 'hidden',
})

const popoverTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '6px 8px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  flexShrink: 0,
})

const pickerSearchWrap = css({
  flex: '1 1 auto',
  minWidth: 0,
})

const popoverHint = css({
  fontSize: typeScale.xxs,
  fontWeight: 500,
  color: color.textSecondary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const popoverCloseBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '20px',
  height: '20px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flexShrink: 0,
  '&:hover': { background: color.surface, color: color.text },
})

const popoverList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  padding: '6px',
  maxHeight: '240px',
  overflowY: 'auto',
  overflowX: 'hidden',
})

const groupWrap = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  flexShrink: 0,
})

const groupTitle = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.05em',
  textTransform: 'uppercase',
  color: color.textSecondary,
  padding: '2px 6px',
})

const optionBtn = css({
  appearance: 'none',
  margin: 0,
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 8px',
  borderRadius: '6px',
  border: '1px solid transparent',
  background: 'transparent',
  textAlign: 'left',
  fontFamily: 'inherit',
  cursor: 'pointer',
  flexShrink: 0,
  '&:hover': { background: color.surfaceSubtle },
})

const optionBtnActive = css({
  background: color.brandTint,
  borderColor: `color-mix(in srgb, ${color.brand} 35%, transparent)`,
})

const optionMain = css({
  display: 'grid',
  gap: '1px',
  minWidth: 0,
  flex: '1 1 auto',
})

const optionLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const optionToken = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const optionRight = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  flexShrink: 0,
})

const typeBadgeBase = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '1px 5px',
  borderRadius: '4px',
  border: '1px solid transparent',
})

const typeBadgeText = css({
  background: color.surfaceSubtle,
  color: color.textSecondary,
  borderColor: color.border,
})

const typeBadgeNumber = css({
  background: color.brandTint,
  color: color.brandHover,
  borderColor: `color-mix(in srgb, ${color.brand} 25%, transparent)`,
})

const typeBadgeDate = css({
  background: color.warningTint,
  color: color.warning,
  borderColor: `color-mix(in srgb, ${color.warning} 22%, transparent)`,
})

const typeBadgeTag = css({
  background: color.successTint,
  color: color.successText,
  borderColor: `color-mix(in srgb, ${color.successText} 25%, transparent)`,
})

const typeBadgeRow = css({
  background: color.surfaceSubtle,
  color: color.text,
  borderColor: color.borderStrong,
})

const optionPreview = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  maxWidth: '72px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

const emptyMenuCopy = css({
  margin: 0,
  padding: '12px',
  fontSize: typeScale.xs,
  color: color.textSecondary,
  textAlign: 'center',
})

const previewBar = css({
  margin: 0,
  display: 'flex',
  alignItems: 'baseline',
  gap: '6px',
  padding: '5px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})

const previewPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: color.brand,
  flexShrink: 0,
})

const previewText = css({
  color: color.text,
  minWidth: 0,
  wordBreak: 'break-word',
})

const warnRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '5px 8px',
  borderRadius: '6px',
  background: color.dangerTint,
  border: `1px solid color-mix(in srgb, ${color.dangerText} 30%, transparent)`,
})

const warnCopy = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.dangerText,
})

const quickFixBtn = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 7px',
  borderRadius: '5px',
  border: `1px solid ${color.brand}`,
  background: color.surface,
  color: color.brand,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { background: color.brandTint },
})

const hintCopy = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
  color: color.textSecondary,
})
