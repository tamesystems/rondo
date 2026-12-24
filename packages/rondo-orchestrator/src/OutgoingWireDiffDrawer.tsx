import { css, type Handle } from 'remix/component'

import {
  Button,
  capitalize,
  color,
  DetailDrawer,
  font,
  Icon,
  muted,
  plural,
  StatusBadge,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  extractKeptAsSavedEntries,
  isMaskedServerSecret,
  MASKED_SERVER_SECRET_LABEL,
  type WireTreeDiffEntry,
  type WireTreeDiffKind,
} from './graph-ir.ts'
import {
  currentWireSnapshot,
  outgoingWireDiffs,
  workbenchDocumentIdentity,
  type WorkbenchDoc,
} from './workbench-doc.ts'

export interface OutgoingWireDiffDrawerProps {
  readonly doc: WorkbenchDoc
  readonly open: boolean
  readonly onClose: () => void
  readonly onProceedToSave?: (() => void) | undefined
  readonly onOpenDiffAndSource?: (() => void) | undefined
}

const SECRET_NAME_RE =
  /(?:password|passwd|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|passphrase|credential)/i
const KIND_LABEL: Record<WireTreeDiffKind, string> = {
  added: 'Added',
  removed: 'Removed',
  changed: 'Changed',
}

const PATH_NOUNS: Record<string, string> = {
  orchestrationSteps: 'step',
  inputTypes: 'input',
  shortDesc: 'short description',
}

/** `orchestrationSteps[0].name` reads as "Step 1 name"; list positions count from one. */
function wireLabel(segments: WireTreeDiffEntry['segments']): string {
  const words = segments.map((segment, index) => {
    if (typeof segment === 'number') {
      return String(segment + 1)
    }
    const spaced = segment.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    const listed = typeof segments[index + 1] === 'number'
    return PATH_NOUNS[segment] ?? (listed ? spaced.replace(/s$/, '') : spaced)
  })
  return capitalize(words.join(' '))
}

/** Replaces masked values and anything stored under a secret-looking name, at any depth. */
function redact(value: unknown, secret: boolean): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, secret))
  }
  if (typeof value === 'object' && value !== null && !isMaskedServerSecret(value)) {
    return redactRecord(value as Record<string, unknown>, secret)
  }
  // A JSON definition stored as text is hidden whole when it names a secret.
  const embedded = typeof value === 'string' && /^\s*[[{]/.test(value) && SECRET_NAME_RE.test(value)
  return secret || embedded || isMaskedServerSecret(value) ? MASKED_SERVER_SECRET_LABEL : value
}

function redactRecord(record: Record<string, unknown>, secret: boolean): unknown {
  // Rows name their field beside the literal: header `key`, input `name`, mapping `output`.
  const named = ['key', 'name', 'input', 'output'].some((field) => {
    const name = record[field]
    return typeof name === 'string' && SECRET_NAME_RE.test(name)
  })
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [
      key,
      redact(
        item,
        secret ||
          SECRET_NAME_RE.test(key) ||
          (named && (key === 'value' || key === 'defaultValue')),
      ),
    ]),
  )
}

function preview(redactedRoot: unknown, segments: WireTreeDiffEntry['segments']): string {
  let value = redactedRoot
  for (const segment of segments) {
    // A redacted ancestor hides everything below it.
    if (value === MASKED_SERVER_SECRET_LABEL) {
      break
    }
    value = (value as Record<string | number, unknown> | undefined)?.[segment]
  }
  if (value === undefined) {
    return 'Not set'
  }
  const text = value === MASKED_SERVER_SECRET_LABEL ? value : JSON.stringify(value)
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}

export function OutgoingWireDiffDrawer(handle: Handle<OutgoingWireDiffDrawerProps>) {
  // Mounted only while open, so closing restores focus and releases the overlay layer.
  return () =>
    handle.props.open ? (
      <div mix={narrowDrawer}>
        <WireDiffPanel {...handle.props} />
      </div>
    ) : null
}

function WireDiffPanel(handle: Handle<OutgoingWireDiffDrawerProps>) {
  return () => {
    const { doc, onClose, onProceedToSave, onOpenDiffAndSource } = handle.props
    const identity = workbenchDocumentIdentity(doc)
    const wire = currentWireSnapshot(doc)
    const diffs = outgoingWireDiffs(doc)
    const before = redact(doc.server.snapshot, false)
    const after = redact(wire, false)
    const kept = extractKeptAsSavedEntries(doc.family, wire).length
    return (
      <DetailDrawer
        title="Unsaved changes"
        subtitle={`${identity.name} (${identity.omwObjectName})`}
        onClose={onClose}
        footer={
          <>
            <Button size="sm" variant="secondary" onPress={onClose}>
              Close
            </Button>
            {onProceedToSave ? (
              <Button size="sm" variant="primary" onPress={onProceedToSave}>
                Continue to lifecycle and save
              </Button>
            ) : null}
          </>
        }
      >
        {diffs.length === 0 ? (
          <p mix={muted}>No unsaved changes</p>
        ) : (
          <>
            <div>
              <StatusBadge
                tone="neutral"
                icon="info"
                label={plural(diffs.length, 'unsaved change')}
              />
            </div>
            <ul mix={list}>
              {diffs.map((diff) => (
                <li key={diff.path} data-wire-path={diff.path} mix={row}>
                  <strong>{wireLabel(diff.segments)}</strong>
                  <div mix={meta}>{KIND_LABEL[diff.kind]}</div>
                  <dl mix={sides}>
                    <div mix={[meta, side, sideBefore]}>
                      <dt>Before</dt>
                      <dd mix={sideValue}>{preview(before, diff.segments)}</dd>
                    </div>
                    <div mix={[meta, side, sideAfter]}>
                      <dt>After</dt>
                      <dd mix={sideValue}>{preview(after, diff.segments)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}
        <p mix={meta}>{plural(kept, 'other setting')} unchanged</p>
        {onOpenDiffAndSource ? (
          <div>
            <Button size="sm" variant="secondary" onPress={onOpenDiffAndSource}>
              Inspect in Diff & Source
            </Button>
          </div>
        ) : null}
        <details mix={[meta, technical]}>
          <summary>
            <Icon name="chevronRight" size={13} />
            Technical details
          </summary>
          Base fingerprint <code mix={mono}>{identity.baseFingerprint}</code>
          {diffs.map((diff) => (
            <div key={diff.path}>
              {KIND_LABEL[diff.kind]} <code mix={mono}>{diff.path}</code>
            </div>
          ))}
        </details>
      </DetailDrawer>
    )
  }
}

// The shared drawer sets 520px in its own, later cascade layer, so only `!important` narrows it.
const narrowDrawer = css({
  '& [role="dialog"]': { boxSizing: 'border-box', width: 'min(480px, 92vw) !important' },
})
const meta = css({
  margin: 0,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  overflowWrap: 'anywhere',
})
const technical = css({
  '& summary': { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' },
  '& summary::-webkit-details-marker': { display: 'none' },
  '&[open] summary svg': { transform: 'rotate(90deg)' },
})
const mono = css({ fontFamily: font.mono, overflowWrap: 'anywhere' })
const list = css({ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: '8px' })
const row = css({
  border: `1px solid ${color.border}`,
  borderRadius: '6px',
  padding: '8px 10px',
  fontSize: typeScale.sm,
})
const sides = css({ display: 'grid', gap: '2px', margin: '4px 0 0' })
const side = css({
  display: 'grid',
  gridTemplateColumns: '48px 1fr',
  gap: '8px',
  padding: '4px 8px',
})
const sideBefore = css({ background: color.dangerTint, borderRadius: '4px' })
const sideAfter = css({ background: color.successTint, borderRadius: '4px' })
const sideValue = css({ margin: 0, color: color.text })
