import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import type { StackSpec, TableColumnSpec } from '@tamesystems/rondo-stacks'
import {
  color,
  createListboxController,
  elevation,
  flattenListboxGroups,
  font,
  Icon,
  input,
  renderAccessibleListbox,
  requestRender,
  TextInput,
  typeScale,
  zIndex,
  type ComboboxAriaProps,
  type ListboxController,
  type ListboxGroup,
} from '@tamesystems/rondo-ui'

import {
  BINDABLE_CATEGORY_ORDER,
  collectBindableValues,
  evaluateTemplatePreview,
  filterBindableValues,
  findActiveTemplateQuery,
  findUnknownTemplateTokenMatches,
  inferColumnValueType,
  insertTemplateTokenAt,
  suggestClosestTemplateToken,
  type BindableValueOption,
  type BindableValueType,
} from './InspectorControls.tsx'

interface TemplateFieldProps {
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
  caret: number
  inputEl?: HTMLInputElement | HTMLTextAreaElement | undefined
  controller: ListboxController
  controllerId: string
}

function buildOptionsForField(props: TemplateFieldProps): BindableValueOption[] {
  if (props.bareRowColumns && props.itemColumns) {
    return props.itemColumns.map((col) => ({
      key: col.key,
      token: `{{${col.key}}}`,
      label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
      category: 'Row columns' as const,
      valueType: inferColumnValueType(col.format),
    }))
  }
  return collectBindableValues(props.spec, props.itemColumns, props.previewState)
}

function provenanceLabel(p: BindableValueOption['provenance']): string | undefined {
  if (p === 'jde') {
    return 'JDE'
  }
  if (p === 'cafeone') {
    return 'CaféOne'
  }
  if (p === 'inferred') {
    return 'Inferred'
  }
  return undefined
}

function renderBindMetaBadges(entry: BindableValueOption): RemixNode {
  const prov = provenanceLabel(entry.provenance)
  if (!entry.ddAlias && !entry.udcCode && !prov) {
    return null
  }
  return (
    <span mix={optionMetaRow}>
      {entry.ddAlias ? <span mix={[metaChipBase, metaChipDd]}>{`DD:${entry.ddAlias}`}</span> : null}
      {entry.udcCode ? (
        <span mix={[metaChipBase, metaChipUdc]}>{`UDC ${entry.udcCode}`}</span>
      ) : null}
      {prov ? (
        <span mix={[metaChipBase, entry.provenance === 'jde' ? metaChipJde : metaChipInferred]}>
          {prov}
        </span>
      ) : null}
    </span>
  )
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
): ListboxGroup<BindableValueOption>[] {
  return BINDABLE_CATEGORY_ORDER.map((category) => ({
    label: category,
    items: options.filter((entry) => entry.category === category),
  })).filter((group) => group.items.length > 0)
}

function focusTemplateInput(st: TemplateFieldState, caret?: number): void {
  queueMicrotask(() => {
    const el = st.inputEl
    if (el && el.isConnected) {
      el.focus()
      if (caret !== undefined && typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(caret, caret)
      }
    }
  })
}

function commitTokenInsertion(
  st: TemplateFieldState,
  props: TemplateFieldProps,
  token: string,
  rerender: () => void,
): void {
  const caret = st.inputEl?.selectionStart ?? st.caret
  const inserted = insertTemplateTokenAt(props.value, caret, token)
  setVariableMenuMode(st, 'closed')
  st.caret = inserted.caret
  props.onChange(inserted.value)
  rerender()
  focusTemplateInput(st, inserted.caret)
}

function setVariableMenuMode(
  st: TemplateFieldState,
  mode: 'closed' | 'picker',
  rerender?: () => void,
  props?: TemplateFieldProps,
  restoreFocus = false,
): void {
  const wasPicker = st.menuMode === 'picker'
  if (mode === 'picker' && props) {
    st.caret = st.inputEl?.selectionStart ?? props.value.length
  }
  st.menuMode = mode
  st.pickerFilter = ''
  st.controller.reset()
  rerender?.()
  if (mode === 'closed' && restoreFocus) {
    focusTemplateInput(st, wasPicker ? st.caret : undefined)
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
      setVariableMenuMode(st, 'picker', rerender, props)
    }
    return
  }
  st.controller.handleKeyDown(event, {
    open: true,
    items: ordered,
    selectOnTab: true,
    allowHomeEnd: st.menuMode === 'picker',
    onSelect: (chosen) => commitTokenInsertion(st, props, chosen.token, rerender),
    onEscape: () => setVariableMenuMode(st, 'closed', rerender, undefined, true),
    onRender: rerender,
  })
}

function renderSuggestionMenu(options: {
  readonly st: TemplateFieldState
  readonly props: TemplateFieldProps
  readonly grouped: readonly ListboxGroup<BindableValueOption>[]
  readonly ordered: readonly BindableValueOption[]
  readonly activeQuery: string | undefined
  readonly rerender: () => void
}): RemixNode {
  const { st, props, grouped, ordered, activeQuery, rerender } = options
  const pickerCombo = st.controller.comboboxProps(
    st.menuMode === 'picker' && ordered.length > 0,
    ordered.length,
  )

  return (
    <div mix={[popover, on('mousedown', (event) => event.preventDefault())]}>
      <div mix={popoverTop}>
        {st.menuMode === 'picker' ? (
          <div mix={pickerSearchWrap}>
            <TextInput
              type="text"
              size="xs"
              leadingIcon="search"
              autoFocus
              onInputRef={(el) => {
                queueMicrotask(() => {
                  if (el.isConnected && st.menuMode === 'picker') {
                    el.focus()
                  }
                })
              }}
              role={pickerCombo.role}
              ariaAutocomplete={pickerCombo.ariaAutocomplete}
              ariaExpanded={pickerCombo.ariaExpanded}
              ariaControls={pickerCombo.ariaControls}
              ariaActiveDescendant={pickerCombo.ariaActiveDescendant}
              ariaLabel="Filter variables"
              placeholder="Filter by name, type, or value…"
              value={st.pickerFilter}
              onChange={(val) => {
                st.pickerFilter = val
                st.controller.reset()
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
            on('click', () => setVariableMenuMode(st, 'closed', rerender, undefined, true)),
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
        renderAccessibleListbox({
          controller: st.controller,
          ariaLabel: 'Template variables',
          groups: grouped,
          getKey: (entry) => entry.key,
          renderOption: (entry) => (
            <>
              <span mix={optionMain}>
                <span mix={optionLabel}>{entry.label}</span>
                <code mix={optionToken}>{entry.token}</code>
                {renderBindMetaBadges(entry)}
              </span>
              <span mix={optionRight}>
                <span mix={[typeBadgeBase, typeBadgeMix(entry.valueType)]}>
                  {typeBadgeLabel(entry.valueType)}
                </span>
                {entry.valuePreview !== undefined ? (
                  <span mix={optionPreview} title={entry.valuePreview}>
                    {`Sample: ${entry.valuePreview}`}
                  </span>
                ) : null}
              </span>
            </>
          ),
          onSelect: (entry) => commitTokenInsertion(st, props, entry.token, rerender),
          onRender: rerender,
          listMix: popoverList,
          optionMix: optionBtn,
          activeOptionMix: optionBtnActive,
        })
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
    : findUnknownTemplateTokenMatches(
        props.value,
        props.spec,
        props.itemColumns,
        props.previewState,
        allOptions,
      )
  const firstMatch = unknown[0]
  if (firstMatch !== undefined) {
    const suggestion = suggestClosestTemplateToken(firstMatch.raw, allOptions)
    return (
      <div mix={warnRow} role="status">
        <span mix={warnCopy}>
          <Icon name="alert" size={12} color={color.dangerText} />
          {`Unknown variable: ${unknown.map((m) => `{{${m.raw}}}`).join(', ')}`}
        </span>
        {suggestion ? (
          <button
            type="button"
            mix={[
              quickFixBtn,
              on('click', () => {
                const next = `${props.value.slice(0, firstMatch.start)}${suggestion.token}${props.value.slice(firstMatch.end)}`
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
  const resolved = evaluateTemplatePreview(
    { $template: props.value },
    props.spec,
    props.previewState,
  )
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
  readonly combo: ComboboxAriaProps
  readonly syncFromInput: (nextValue: string, caretPos: number) => void
  readonly rerender: () => void
}): RemixNode {
  const { props, st, ordered, combo, syncFromInput, rerender } = options
  const closeTriggerOnBlur = () => {
    if (st.menuMode === 'trigger') {
      setVariableMenuMode(st, 'closed', rerender)
    }
  }
  if (props.multiline) {
    return (
      <textarea
        id={props.id}
        rows={props.rows ?? 3}
        value={props.value}
        placeholder={props.placeholder}
        aria-autocomplete={combo.ariaAutocomplete}
        aria-expanded={combo.ariaExpanded}
        aria-controls={combo.ariaControls}
        aria-activedescendant={combo.ariaActiveDescendant}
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
      role={combo.role}
      ariaAutocomplete={combo.ariaAutocomplete}
      ariaExpanded={combo.ariaExpanded}
      ariaControls={combo.ariaControls}
      ariaActiveDescendant={combo.ariaActiveDescendant}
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
    caret: 0,
    controller: createListboxController(handle.props.id),
    controllerId: handle.props.id,
  }
  const rerender = () => requestRender(handle)

  return () => {
    const props = handle.props
    if (st.controllerId !== props.id) {
      st.controller = createListboxController(props.id)
      st.controllerId = props.id
    }
    const isMenuOpen = st.menuMode !== 'closed'
    const allOptions = isMenuOpen || props.value.includes('{{') ? buildOptionsForField(props) : []
    const activeMatch = findActiveTemplateQuery(props.value, st.caret)
    const query = resolveMenuQuery(st.menuMode, activeMatch?.query, st.pickerFilter)
    const grouped = isMenuOpen ? groupOptions(filterBindableValues(allOptions, query)) : []
    const ordered = flattenListboxGroups(grouped)
    st.controller.clamp(ordered.length)
    const combo = st.controller.comboboxProps(
      st.menuMode === 'trigger' && ordered.length > 0,
      ordered.length,
    )

    const syncFromInput = (nextValue: string, caretPos: number) => {
      st.caret = caretPos
      const match = findActiveTemplateQuery(nextValue, caretPos)
      if (match) {
        st.menuMode = 'trigger'
        st.controller.reset()
      } else if (st.menuMode === 'trigger') {
        setVariableMenuMode(st, 'closed')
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
              on('click', () =>
                setVariableMenuMode(
                  st,
                  st.menuMode === 'picker' ? 'closed' : 'picker',
                  rerender,
                  props,
                  st.menuMode === 'picker',
                ),
              ),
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
            combo,
            syncFromInput,
            rerender,
          })}
          {isMenuOpen
            ? renderSuggestionMenu({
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
  gap: '6px',
  padding: '6px',
  maxHeight: 'min(420px, 50vh)',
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

const optionMetaRow = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  gap: '4px',
  marginTop: '2px',
})

const metaChipBase = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '0 4px',
  borderRadius: '3px',
})

const metaChipDd = css({
  fontFamily: font.mono,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  color: color.text,
})

const metaChipUdc = css({
  fontFamily: font.mono,
  background: color.brandTint,
  color: color.brand,
})

const metaChipJde = css({
  fontWeight: 700,
  background: color.successTint,
  color: color.successText,
})

const metaChipInferred = css({
  background: color.surfaceSubtle,
  color: color.textSecondary,
})
