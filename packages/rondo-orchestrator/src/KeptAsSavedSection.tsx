import { css, type Handle, type RemixNode } from 'remix/component'

import { Button, color, requestRender, typeScale } from '@tamesystems/rondo-ui'

import type { KeptAsSavedEntry } from './graph-ir.ts'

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
    const label = entry.note ?? humanizeWirePath(entry.path)
    const bucketKey = entry.note ? `note:${entry.note}` : `label:${label}`
    const existing = buckets.get(bucketKey)
    if (existing) {
      existing.items.push(entry)
    } else {
      buckets.set(bucketKey, { label, items: [entry] })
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
  return () => {
    const { entries, variant = 'card' } = handle.props
    if (entries.length === 0) {
      return null
    }
    const countLabel =
      entries.length === 1 ? '1 setting kept as saved' : `${entries.length} settings kept as saved`
    const rows = expanded ? groupKeptEntries(entries) : []
    const body: RemixNode = expanded ? (
      <div mix={bodyCol}>
        <div mix={helperText}>
          Studio does not edit these settings yet. They are saved back exactly as loaded.
        </div>
        <div mix={rowsCol}>
          {rows.map((row) => (
            <div key={row.id} mix={keptRow} title={row.rawPaths}>
              <span mix={keptLabel}>{row.label}</span>
              <span mix={keptValue}>{row.summary}</span>
            </div>
          ))}
        </div>
      </div>
    ) : null
    return (
      <div mix={variant === 'inspector' ? inspectorWrap : cardWrap} aria-label="Kept as saved">
        <div mix={headerRow}>
          <span mix={headerTitle}>{countLabel}</span>
          <Button
            size="sm"
            variant="ghost"
            ariaExpanded={expanded}
            onPress={() => {
              expanded = !expanded
              requestRender(handle)
            }}
          >
            {expanded ? 'Hide' : 'Show'}
          </Button>
        </div>
        {body}
      </div>
    )
  }
}

const cardWrap = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  minWidth: 0,
})
const inspectorWrap = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '8px',
  paddingTop: '10px',
  borderTop: `1px solid ${color.border}`,
  minWidth: 0,
})
const headerRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
})
const headerTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const bodyCol = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '6px',
  minWidth: 0,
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
