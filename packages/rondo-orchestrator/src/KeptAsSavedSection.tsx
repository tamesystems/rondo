import { css, type Handle, type RemixNode } from 'remix/component'

import { color, Icon, requestRender, typeScale } from '@tamesystems/rondo-ui'

import type { KeptAsSavedEntry } from './graph-ir.ts'
import { renderInspectorSection } from './inspector-primitives.tsx'

export const READ_ONLY_SAVED_NOTICE = "Can't be changed in Rondo. Saved to JD Edwards as it is."
export const EDIT_IN_ORACLE_NOTICE =
  "Edit this in Oracle's Orchestrator Studio. Rondo saves it back unchanged."

/** Names one control that shows a saved value Rondo can't change. Goes beside or under it. */
export const renderLockedNotice = (control: string): RemixNode => (
  <span mix={lockedNote}>
    <Icon name="lock" size={12} />
    <span>{`${control} can't be changed in Rondo`}</span>
  </span>
)

export interface KeptAsSavedSectionProps {
  readonly entries: readonly KeptAsSavedEntry[]
  readonly variant?: 'card' | 'inspector' | undefined
}

interface GroupedKeptRow {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly rawPaths: string
}

const FRIENDLY_NAMES = new Map([
  ['jobQueue', 'Job queue'],
  ['monitoringLevel', 'Monitoring levels'],
  ['variables', 'Variables'],
  ['assertions', 'Assertions'],
  ['outputScript', 'Output script'],
  ['fileOutput', 'File outputs'],
  ['gtStructureName', 'Media object structure'],
  ['moKeys', 'Media object keys'],
  ['intervalType', 'Schedule interval unit'],
  ['retryCount', 'Retry count'],
  ['allowCache', 'Response caching'],
  ['cacheTime', 'Cache duration'],
  ['action', 'Action command'],
  ['formActions', 'Form actions'],
  ['serviceRequestSteps', 'Service request steps'],
])

function humanizeWirePath(path: string): string {
  const cleaned = path
    .replaceAll(/\[\d+\]/g, '')
    .split('.')
    .filter((segment) => segment.length > 0 && segment !== 'serviceRequestSteps')
  const tail = cleaned.slice(-2).join(' ')
  const spaced = tail
    .replaceAll(/[_-]+/g, ' ')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
  if (!spaced) {
    return 'Saved setting'
  }
  const lower = spaced.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

function formatCount(count: number, singular: string, plural: string): string {
  if (count === 0) {
    return 'None'
  }
  return count === 1 ? `1 ${singular}` : `${count} ${plural}`
}

function formatStringValue(value: string): string {
  if (value.trim() === '') {
    return 'Blank'
  }
  return value.length > 48 ? `${value.slice(0, 45)}…` : value
}

function formatHumanValue(value: unknown): string {
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No'
  }
  if (value === null || value === undefined) {
    return 'None'
  }
  if (Array.isArray(value)) {
    return formatCount(value.length, 'item', 'items')
  }
  if (typeof value === 'string') {
    return formatStringValue(value)
  }
  if (typeof value === 'number') {
    return String(value)
  }
  if (typeof value === 'object') {
    return formatCount(Object.keys(value).length, 'field', 'fields')
  }
  return 'Saved'
}

function groupKeptEntries(entries: readonly KeptAsSavedEntry[]): readonly GroupedKeptRow[] {
  const buckets = new Map<string, { label: string; items: KeptAsSavedEntry[] }>()
  for (const entry of entries) {
    const label = FRIENDLY_NAMES.get(entry.key) ?? entry.note ?? humanizeWirePath(entry.path)
    const existing = buckets.get(label)
    if (existing) {
      existing.items.push(entry)
    } else {
      buckets.set(label, { label, items: [entry] })
    }
  }
  const rows: GroupedKeptRow[] = []
  for (const [id, bucket] of buckets) {
    const summary =
      bucket.items.length === 1
        ? formatHumanValue(bucket.items[0]?.value)
        : `${bucket.items.length} settings`
    rows.push({
      id,
      label: bucket.label,
      summary,
      rawPaths: bucket.items.map((item) => item.path).join(', '),
    })
  }
  return rows
}

/** Collapsible read-only disclosure for settings preserved unchanged on save. */
export function KeptAsSavedSection(handle: Handle<KeptAsSavedSectionProps>) {
  let expanded = false
  const toggle = () => {
    expanded = !expanded
    requestRender(handle)
  }
  return () => {
    const { entries, variant = 'card' } = handle.props
    if (entries.length === 0) {
      return null
    }
    const rows = expanded ? groupKeptEntries(entries) : []
    const body: RemixNode = (
      <div mix={bodyCol}>
        <div mix={helperText}>
          These settings were made in Oracle's Studio. Rondo keeps them exactly as they are when you
          save
        </div>
        <div mix={rowsCol}>
          {rows.map((row) => (
            <div key={row.id} mix={keptRow} title={row.rawPaths}>
              <span mix={keptLabel}>{row.label}</span>
              <span mix={keptValue}>{row.summary}</span>
            </div>
          ))}
        </div>
        <div mix={helperText}>Inspect the full raw JSON in Diff & Source.</div>
      </div>
    )
    return (
      <div
        mix={variant === 'inspector' ? inspectorWrap : cardWrap}
        aria-label={READ_ONLY_SAVED_NOTICE}
      >
        {renderInspectorSection({
          id: `kept-${handle.id}`,
          title: READ_ONLY_SAVED_NOTICE,
          summary: [{ count: entries.length, noun: 'setting' }],
          expanded,
          onToggle: toggle,
          body,
        })}
      </div>
    )
  }
}

// The wrapper owns the divider or border, so the section inside draws none.
const cardWrap = css({
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  minWidth: 0,
  '& > div': { borderTop: 0 },
})
const inspectorWrap = css({
  borderTop: `1px solid ${color.border}`,
  minWidth: 0,
  '& > div': { borderTop: 0 },
})
const bodyCol = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '6px',
  minWidth: 0,
})
const lockedNote = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  minWidth: 0,
  fontSize: typeScale.xs,
  color: color.textSecondary,
})
const helperText = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.4,
})
const rowsCol = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '4px',
  minWidth: 0,
})
const keptRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '5px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  minWidth: 0,
  overflow: 'hidden',
})
const keptLabel = css({
  fontSize: typeScale.xs,
  color: color.text,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const keptValue = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  flexShrink: 0,
  maxWidth: '48%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
