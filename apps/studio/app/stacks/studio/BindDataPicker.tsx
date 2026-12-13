import { css, on, type Handle, type RemixNode } from 'remix/component'

import type { StackSpec } from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  elevation,
  font,
  Icon,
  requestRender,
  TextInput,
  typeScale,
  zIndex,
} from '@tamesystems/rondo-ui'

import {
  BINDABLE_CATEGORY_ORDER,
  collectBindableValues,
  filterBindableValues,
  type BindableCategory,
  type BindableValueOption,
} from './InspectorControls.tsx'

export interface BindDataPickerProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly spec: StackSpec
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly placeholder?: string | undefined
  readonly hint?: string | undefined
  readonly allowCategories?: readonly BindableCategory[] | undefined
  readonly preferLists?: boolean | undefined
  readonly onChange: (nextPath: string) => void
}

const DEFAULT_PATH_CATEGORIES: readonly BindableCategory[] = [
  'Saved state',
  'Form fields',
  'Selected row',
  'CaféOne parent',
]

function provenanceTag(option: BindableValueOption): string | undefined {
  if (option.provenance === 'jde') {
    return 'From JDE'
  }
  if (option.provenance === 'cafeone') {
    return 'CaféOne'
  }
  if (option.provenance === 'inferred') {
    return 'Inferred'
  }
  return undefined
}

function listPreferenceRank(option: BindableValueOption): number {
  if (option.valueType === 'list') {
    return 0
  }
  return option.category === 'Saved state' ? 1 : 2
}

/** Filters bindable state paths by allowed categories and search query. */
export function collectBindableStatePaths(
  spec: StackSpec,
  options?: {
    readonly previewState?: Readonly<Record<string, unknown>> | undefined
    readonly categories?: readonly BindableCategory[] | undefined
    readonly query?: string | undefined
    readonly preferLists?: boolean | undefined
  },
): BindableValueOption[] {
  const allowed = new Set(options?.categories ?? DEFAULT_PATH_CATEGORIES)
  const all = collectBindableValues(spec, undefined, options?.previewState).filter((item) =>
    allowed.has(item.category),
  )
  const filtered = filterBindableValues(all, options?.query ?? '')
  if (!options?.preferLists) {
    return filtered
  }
  return [...filtered].sort((a, b) => listPreferenceRank(a) - listPreferenceRank(b))
}

function renderPickerOptionRow(
  entry: BindableValueOption,
  selected: boolean,
  onChoose: (key: string) => void,
): RemixNode {
  const prov = provenanceTag(entry)
  return (
    <button
      key={entry.key}
      type="button"
      mix={[
        optionRow,
        selected ? optionRowSelected : undefined,
        on('click', () => onChoose(entry.key)),
      ]}
    >
      <span mix={optionMain}>
        <span mix={optionLabel}>{entry.label}</span>
        <code mix={optionKey}>{entry.key}</code>
        {entry.ddAlias || entry.udcCode || prov ? (
          <span mix={badgeRow}>
            {entry.ddAlias ? <span mix={chipDd}>{`DD:${entry.ddAlias}`}</span> : null}
            {entry.udcCode ? <span mix={chipUdc}>{`UDC ${entry.udcCode}`}</span> : null}
            {prov ? (
              <span
                mix={entry.provenance === 'jde' ? chipJde : chipInferred}
                title={
                  entry.provenance === 'inferred'
                    ? 'Inferred from JD Edwards Data Dictionary alias matching'
                    : undefined
                }
              >
                {prov}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      <span mix={optionSampleWrap}>
        <span mix={chipType}>{entry.valueType}</span>
        {entry.valuePreview ? (
          <span mix={sampleText} title={`Sample value: ${entry.valuePreview}`}>
            {`e.g. ${entry.valuePreview}`}
          </span>
        ) : null}
      </span>
    </button>
  )
}

/** Unified searchable Bind Data picker for bare state keys and paths with DD alias, UDC, sample value, and provenance badges. */
export function BindDataPicker(handle: Handle<BindDataPickerProps>) {
  let open = false
  let query = ''
  const rerender = () => requestRender(handle)

  return () => {
    const props = handle.props
    const matches = open
      ? collectBindableStatePaths(props.spec, {
          previewState: props.previewState,
          categories: props.allowCategories,
          query,
          preferLists: props.preferLists,
        })
      : []
    const categoryOrder: readonly BindableCategory[] = props.preferLists
      ? ['Saved state', ...BINDABLE_CATEGORY_ORDER.filter((category) => category !== 'Saved state')]
      : BINDABLE_CATEGORY_ORDER
    const groups = categoryOrder
      .map((category) => ({
        category,
        items: matches.filter((m) => m.category === category),
      }))
      .filter((g) => g.items.length > 0)

    return (
      <div mix={pickerWrap} data-bind-data-picker={props.id}>
        <div mix={labelRow}>
          <label for={props.id} mix={fieldLabel}>
            {props.label}
          </label>
          <Button
            size="sm"
            variant={open ? 'secondary' : 'ghost'}
            onPress={() => {
              open = !open
              query = ''
              rerender()
            }}
          >
            <Icon name={open ? 'x' : 'link'} size={12} />
            {open ? 'Done' : 'Bind'}
          </Button>
        </div>
        <TextInput
          id={props.id}
          type="text"
          size="sm"
          value={props.value}
          placeholder={props.placeholder ?? 'State key or path…'}
          onChange={props.onChange}
        />
        {open ? (
          <div mix={popover}>
            <TextInput
              type="search"
              size="xs"
              leadingIcon="search"
              ariaLabel={`Filter bindable paths for ${props.label}`}
              placeholder="Search state, DD, UDC…"
              value={query}
              onChange={(next) => {
                query = next
                rerender()
              }}
            />
            {groups.length === 0 ? (
              <p mix={emptyCopy}>
                No matching bindable paths. Type a new state key directly above.
              </p>
            ) : (
              <div mix={listWrap}>
                {groups.map((group) => (
                  <div key={group.category} mix={groupWrap}>
                    <span mix={groupHeading}>{group.category}</span>
                    {group.items.map((entry) =>
                      renderPickerOptionRow(entry, entry.key === props.value, (chosen) => {
                        props.onChange(chosen)
                        open = false
                        query = ''
                        rerender()
                      }),
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
        {props.hint ? <span mix={hintText}>{props.hint}</span> : null}
      </div>
    )
  }
}

const pickerWrap = css({ position: 'relative', display: 'grid', gap: '4px', minWidth: 0 })
const labelRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const fieldLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const popover = css({
  display: 'grid',
  gap: '8px',
  padding: '8px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.md,
  zIndex: zIndex.dropdown,
})
const listWrap = css({
  display: 'grid',
  gap: '6px',
  maxHeight: '280px',
  overflowY: 'auto',
})
const groupWrap = css({ display: 'grid', gap: '3px' })
const groupHeading = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: color.textSecondary,
})
const optionRow = css({
  appearance: 'none',
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '6px',
  width: '100%',
  textAlign: 'left',
  padding: '5px 7px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, borderColor: color.brand },
})
const optionRowSelected = css({
  borderColor: color.brand,
  background: color.brandTint,
})
const optionMain = css({ display: 'grid', gap: '2px', minWidth: 0 })
const optionLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const optionKey = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const badgeRow = css({ display: 'inline-flex', flexWrap: 'wrap', gap: '4px', marginTop: '2px' })
const chipDd = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '0 4px',
  borderRadius: '3px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  color: color.text,
})
const chipUdc = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '0 4px',
  borderRadius: '3px',
  background: color.brandTint,
  color: color.brand,
})
const chipJde = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  padding: '0 4px',
  borderRadius: '3px',
  background: color.successTint,
  color: color.successText,
})
const chipInferred = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  padding: '0 4px',
  borderRadius: '3px',
  background: color.surfaceSubtle,
  color: color.textSecondary,
})
const optionSampleWrap = css({
  display: 'grid',
  justifyItems: 'end',
  gap: '2px',
  flexShrink: 0,
})
const chipType = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
const sampleText = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  maxWidth: '90px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const emptyCopy = css({
  margin: 0,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  textAlign: 'center',
  padding: '8px',
})
const hintText = css({ fontSize: typeScale.xs, color: color.textSecondary, lineHeight: 1.4 })
