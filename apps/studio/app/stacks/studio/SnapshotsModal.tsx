import { css, on, type Handle } from 'remix/component'

import type { StackSpec } from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import { deleteSnapshot, listSnapshots, saveSnapshot, type StackSnapshot } from './snapshots.ts'

export interface SnapshotsModalProps {
  readonly spec: StackSpec
  readonly onRestore: (spec: StackSpec) => void
  readonly onClose: () => void
}

function formatStamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return iso
  }
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function defaultSnapshotName(): string {
  return `Snapshot ${formatStamp(new Date().toISOString())}`
}

/** Named version history dialog: create restore points and roll back any Stack undoably. */
export function SnapshotsModal(handle: Handle<SnapshotsModalProps>) {
  let label = defaultSnapshotName()
  let confirmingId: string | undefined

  return () => {
    const { spec, onRestore, onClose } = handle.props
    const snapshots: StackSnapshot[] = listSnapshots(spec.meta.id)

    const handleSave = () => {
      saveSnapshot(spec, label)
      label = defaultSnapshotName()
      requestRender(handle)
    }

    const settleDelete = (id: string | undefined) => {
      if (id !== undefined) {
        deleteSnapshot(spec.meta.id, id)
      }
      confirmingId = undefined
      requestRender(handle)
    }

    return (
      <ModalDialog
        title="Saved snapshots"
        onCancel={onClose}
        footer={
          <Button size="sm" variant="secondary" onPress={onClose}>
            Close
          </Button>
        }
      >
        <div mix={bodyGrid}>
          <div mix={createRow}>
            <TextField
              id="snapshot-name-input"
              label="Save current state as"
              value={label}
              placeholder="e.g. Before adding bulk approval"
              onChange={(v) => {
                label = v
                requestRender(handle)
              }}
            />
            <Button variant="primary" disabled={label.trim() === ''} onPress={handleSave}>
              <Icon name="history" size={14} />
              Save snapshot
            </Button>
          </div>
          <p mix={[muted, emptyCopy]}>Kept in this browser only (max 25); not stored in JDE</p>
          {snapshots.length === 0 ? (
            <p mix={[muted, emptyCopy]}>
              No saved snapshots for this app yet. Save a restore point before major edits.
            </p>
          ) : (
            <ul mix={snapList}>
              {snapshots.map((snap) => (
                <li key={snap.id} mix={snapRow}>
                  <div mix={snapInfo}>
                    <strong mix={snapName}>{snap.name}</strong>
                    <span mix={[muted, snapMeta]}>
                      {`${formatStamp(snap.createdAt)} · ${snap.cardCount} ${snap.cardCount === 1 ? 'card' : 'cards'} · ${snap.orchestrationCount} ${snap.orchestrationCount === 1 ? 'orchestration' : 'orchestrations'}`}
                    </span>
                  </div>
                  <div mix={snapActions}>
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => {
                        onRestore(snap.spec)
                        onClose()
                      }}
                    >
                      Restore
                    </Button>
                    <button
                      type="button"
                      aria-label={`Delete snapshot ${snap.name}`}
                      mix={[
                        deleteSnapBtn,
                        on('click', () => {
                          confirmingId = snap.id
                          requestRender(handle)
                        }),
                      ]}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                  {confirmingId === snap.id ? (
                    <span role="alert" mix={[snapActions, snapMeta]}>
                      Delete this snapshot?
                      <Button size="sm" variant="danger" onPress={() => settleDelete(snap.id)}>
                        Delete snapshot
                      </Button>
                      <Button size="sm" variant="secondary" onPress={() => settleDelete(undefined)}>
                        Keep snapshot
                      </Button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </ModalDialog>
    )
  }
}

const bodyGrid = css({ display: 'grid', gap: '12px', minWidth: 0 })
const createRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'end',
  gap: '8px',
})
const emptyCopy = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.45 })
const snapList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  maxHeight: '280px',
  overflowY: 'auto',
})
const snapRow = css({
  flexShrink: 0,
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const snapInfo = css({ display: 'grid', gap: '2px', minWidth: 0 })
const snapName = css({ fontSize: typeScale.sm, color: color.text })
const snapMeta = css({ fontSize: typeScale.xxs })
const snapActions = css({ display: 'flex', alignItems: 'center', gap: '6px' })
const deleteSnapBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '28px',
  height: '28px',
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { background: color.dangerTint, color: color.dangerText },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
