import { css, on, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  density,
  Icon,
  plural,
  TextInput,
  Tooltip,
  typeScale,
  type IconName,
  type Noun,
} from '@tamesystems/rondo-ui'

/** One control in an inspector's option registry: drives render order, the filter and copy tests. */
export interface InspectorOption {
  readonly id: string
  readonly section: string
  readonly label: string
  readonly hint?: string | undefined
  readonly keywords: readonly string[]
  readonly wirePath: string
}

/** A summary fact: plain text, or a count rendered with `plural`. Zero counts and blank text are dropped. */
export type InspectorFact = string | { readonly count: number; readonly noun: string | Noun }

export function factTexts(facts: readonly InspectorFact[]): readonly string[] {
  return facts.flatMap((fact) => {
    if (typeof fact === 'string') {
      return fact.trim() === '' ? [] : [fact]
    }
    return fact.count === 0 ? [] : [plural(fact.count, fact.noun)]
  })
}

export function summaryText(facts: readonly InspectorFact[]): string {
  return factTexts(facts).join(' · ')
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase()
}

/** Case-insensitive substring match; a blank query matches everything. */
export function matchesQuery(text: string, query: string): boolean {
  return text.toLowerCase().includes(normalizeQuery(query))
}

export function optionMatches(option: InspectorOption, query: string): boolean {
  const { label, hint = '', section, wirePath, keywords } = option
  return [label, hint, section, wirePath, ...keywords].some((field) => matchesQuery(field, query))
}

/** Wraps every case-insensitive occurrence of the query in a styled `<mark>`. */
export function highlightMatch(text: string, query: string): RemixNode {
  const needle = normalizeQuery(query)
  if (needle === '') {
    return text
  }
  const haystack = text.toLowerCase()
  const parts: RemixNode[] = []
  let from = 0
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, from)) {
    const end = at + needle.length
    parts.push(text.slice(from, at), <mark mix={markStyle}>{text.slice(at, end)}</mark>)
    from = end
  }
  parts.push(text.slice(from))
  return <>{parts}</>
}

export interface InspectorSectionProps {
  readonly id: string
  readonly title: string
  readonly summary?: readonly InspectorFact[] | undefined
  readonly expanded: boolean
  readonly onToggle: () => void
  readonly body: RemixNode
  readonly highlightQuery?: string | undefined
}

const DANGER_FACT_RE = /\b(?:missing|unmapped)\b/

/** A stacked disclosure separated by a 1px divider: no box, background or radius. */
export function renderInspectorSection(props: InspectorSectionProps): RemixNode {
  const { id, title, summary = [], expanded, onToggle, body, highlightQuery } = props
  const bodyId = `${id}-body`
  const parts = factTexts(summary)
  const chevron: IconName = expanded ? 'chevronDown' : 'chevronRight'
  return (
    <div mix={sectionWrap}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={bodyId}
        mix={[disclosure, inlineRow, sectionHeader, on('click', onToggle)]}
      >
        <Icon name={chevron} size={12} />
        <span mix={sectionTitle}>
          {highlightQuery ? highlightMatch(title, highlightQuery) : title}
        </span>
        {parts.length === 0 ? null : (
          <span mix={[secondaryText, sectionSummary]}>
            {parts.map((part, i) => {
              const bad = DANGER_FACT_RE.test(part)
              return (
                <span key={part} mix={bad ? dangerFact : undefined}>
                  {i > 0 ? ' · ' : null}
                  {bad ? <Icon name="alert" size={12} color={color.dangerText} /> : null}
                  {part}
                </span>
              )
            })}
          </span>
        )}
      </button>
      <div id={bodyId} hidden={!expanded} mix={sectionBody}>
        {expanded ? body : null}
      </div>
    </div>
  )
}

export interface RowListProps<Row> {
  readonly id: string
  readonly rows: readonly Row[]
  readonly renderSummary: (row: Row, index: number) => RemixNode
  readonly renderEditor: (row: Row, index: number) => RemixNode
  readonly expandedIndex: number | undefined
  readonly onExpandedChange: (index: number | undefined) => void
  readonly emptyText: string
  readonly addLabel: string
  readonly onAdd: () => void
  readonly removeLabel: string
  readonly onRemove: (index: number) => void
  /** Omit for order-insensitive lists: no move buttons are rendered. */
  readonly onMove?: ((index: number, offset: -1 | 1) => void) | undefined
  readonly readOnly: boolean
}

function renderRowAction(label: string, icon: IconName, onPress: () => void, off: boolean) {
  return (
    <Tooltip label={label} align="end">
      <Button variant="ghost" size="sm" ariaLabel={label} disabled={off} onPress={onPress}>
        <Icon name={icon} size={14} />
      </Button>
    </Tooltip>
  )
}

function renderRowActions<Row>(props: RowListProps<Row>, index: number): RemixNode {
  const { onMove, removeLabel, onRemove } = props
  const last = index === props.rows.length - 1
  return (
    <span mix={rowActions}>
      {onMove ? renderRowAction('Move up', 'arrowUp', () => onMove(index, -1), index === 0) : null}
      {onMove ? renderRowAction('Move down', 'arrowDown', () => onMove(index, 1), last) : null}
      {renderRowAction(removeLabel, 'trash', () => onRemove(index), false)}
    </span>
  )
}

/** Summary rows divided by 1px lines; activating a row opens its editor directly beneath it, one at a time. */
export function renderRowList<Row>(props: RowListProps<Row>): RemixNode {
  const { id, rows, renderSummary, renderEditor, expandedIndex, onExpandedChange, readOnly } = props
  return (
    <div mix={rowListWrap}>
      {rows.length === 0 ? <p mix={[secondaryText, emptyLine]}>{props.emptyText}</p> : null}
      {rows.map((row, index) => {
        const open = expandedIndex === index
        const editorId = `${id}-row-${index}-editor`
        return (
          <div key={editorId} mix={rowGroup}>
            <div data-inspector-row="" data-open={open ? '' : undefined} mix={rowStyle}>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={editorId}
                mix={[
                  disclosure,
                  rowToggle,
                  on('click', () => onExpandedChange(open ? undefined : index)),
                ]}
              >
                {renderSummary(row, index)}
              </button>
              {readOnly ? null : renderRowActions(props, index)}
            </div>
            <div id={editorId} hidden={!open} mix={rowEditor}>
              {open ? renderEditor(row, index) : null}
            </div>
          </div>
        )
      })}
      {readOnly ? null : (
        <span mix={addSlot}>
          <Button variant="secondary" size="sm" onPress={props.onAdd}>
            {props.addLabel}
          </Button>
        </span>
      )}
    </div>
  )
}

export interface InspectorFilterProps {
  readonly query: string
  readonly onQueryChange: (query: string) => void
}

/** The inspector's "Find an option" search field; Escape clears a non-empty query. */
export function renderInspectorFilter(props: InspectorFilterProps): RemixNode {
  const { query, onQueryChange } = props
  return (
    <TextInput
      type="search"
      size="sm"
      leadingIcon="search"
      ariaLabel="Find an option"
      placeholder="Find an option"
      value={query}
      onChange={onQueryChange}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && query !== '') {
          event.preventDefault()
          onQueryChange('')
        }
      }}
    />
  )
}

export interface FilterStatusProps {
  readonly query: string
  readonly matchCount: number
  readonly onClear: () => void
}

const MATCH: Noun = { one: 'match', other: 'matches' }

/** The polite live region under the filter field: a match count, or no matches with a way out. */
export function renderFilterStatus(props: FilterStatusProps): RemixNode {
  const { query, matchCount, onClear } = props
  const trimmed = query.trim()
  let content: RemixNode = null
  if (trimmed !== '' && matchCount > 0) {
    content = plural(matchCount, MATCH)
  } else if (trimmed !== '') {
    content = (
      <>
        <span>{`No options match “${trimmed}”`}</span>
        <Button variant="ghost" size="sm" onPress={onClear}>
          Clear filter
        </Button>
      </>
    )
  }
  return (
    <div aria-live="polite" mix={[inlineRow, secondaryText]}>
      {content}
    </div>
  )
}

export interface ReserveBannerProps {
  readonly editable: boolean
  /** `security.reserveAuthority`; undefined while unknown, which offers no action. */
  readonly canReserve: boolean | undefined
  readonly onReserve: () => void
}

/** The single read-only banner under the filter field; nothing when the orchestration is editable. */
export function renderReserveBanner(props: ReserveBannerProps): RemixNode {
  const { editable, canReserve, onReserve } = props
  if (editable) {
    return null
  }
  if (canReserve === false) {
    return <Banner tone="info" headline="You can view this orchestration but not change it" />
  }
  const action =
    canReserve === true ? (
      <Button size="sm" onPress={onReserve}>
        Reserve
      </Button>
    ) : undefined
  return (
    <Banner tone="info" headline="Reserve this orchestration to make changes" action={action} />
  )
}

const markStyle = css({ background: color.brandTintStrong, color: color.text, padding: 0 })
const sectionWrap = css({
  borderTop: `1px solid ${color.border}`,
  minWidth: 0,
  // Straight under the inspector's sticky bar, the bar's own rule is the first section's top edge.
  '[data-inspector-sticky] + * > &:first-child': { borderTop: 'none' },
})
export const disclosure = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  minWidth: 0,
  minHeight: density.rowHeight,
  color: color.text,
  fontFamily: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})
const inlineRow = css({ display: 'flex', alignItems: 'center', gap: '8px' })
const secondaryText = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
const sectionHeader = css({
  width: '100%',
  padding: '6px 12px',
  '& > svg': { flex: '0 0 auto' },
})
const sectionTitle = css({
  flex: '1 1 auto',
  minWidth: 0,
  whiteSpace: 'normal',
  lineHeight: 1.3,
  fontSize: typeScale.sm,
  fontWeight: 600,
})
const sectionSummary = css({
  flex: '0 0 auto',
  maxWidth: '45%',
  marginInlineStart: 'auto',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const dangerFact = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  color: color.dangerText,
  fontWeight: 600,
})
const sectionBody = css({ padding: '8px 12px 16px', minWidth: 0 })
const rowListWrap = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 })
const rowGroup = css({ borderBottom: `1px solid ${color.border}`, minWidth: 0 })
const addSlot = css({ paddingTop: '8px' })
const rowStyle = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'center',
  minHeight: density.rowHeight,
  minWidth: 0,
})
const rowToggle = css({ padding: '0 4px', fontSize: typeScale.sm })
const rowActions = css({
  display: 'flex',
  gap: '4px',
  opacity: 0,
  ':where([data-inspector-row]:is(:hover, :focus-within, [data-open])) &': { opacity: 1 },
  '@media (hover: none) and (pointer: coarse)': { opacity: 1 },
})
const rowEditor = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  padding: '12px',
  background: color.surfaceSubtle,
  '&[hidden]': { display: 'none' },
  '@container (min-width: 600px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
})
const emptyLine = css({ margin: '8px 0 0' })
