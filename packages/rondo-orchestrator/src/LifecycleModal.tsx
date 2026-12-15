import { css, type Handle, type RemixNode } from 'remix/component'

import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import {
  Banner,
  Button,
  color,
  Field,
  font,
  ModalDialog,
  requestRender,
  SegmentedControl,
  StatusBadge,
  TextAreaField,
  TextField,
  TextInput,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  compareEnvironmentClosure,
  createOfflineTargetEnvClient,
  type EnvComparisonReport,
  type EnvUdoDiffStatus,
} from './env-compare.ts'
import { parseOrchestrationMetadata, type OrchestrationDocument } from './graph-ir.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import {
  buildOmwPromotionChecklist,
  previewUdoImportDiff,
  type UdoImportPreviewReport,
} from './omw-handoff.ts'
import type { StudioReadClient } from './studio-client.ts'
import {
  reconcileAmbiguousStudioWrite,
  StudioConflictError,
  type AmbiguousWriteReconciliation,
  type StudioNoteContext,
  type StudioUdoNote,
  type StudioWriteClient,
  type StudioWriteResult,
} from './studio-write-client.ts'
import {
  formatLifecycleLabel,
  type StudioComponentId,
  type StudioUdoType,
  type UdoDependencyRef,
} from './udo-catalog.ts'

export type LifecycleWriteAction = 'reserve' | 'unreserve' | 'save' | 'saveAs' | 'publish'

export interface LifecycleModalProps {
  readonly udoType: StudioUdoType
  readonly udoSubtype?: string | undefined
  readonly componentId?: StudioComponentId | undefined
  readonly outgoingMetaData?: Readonly<Record<string, unknown>> | undefined
  readonly isReadOnlyFamily?: boolean | undefined
  readonly draft: OrchestrationDocument
  readonly original: OrchestrationDocument
  readonly dependencies: readonly UdoDependencyRef[]
  readonly usages: readonly StackOrchestrationUsage[]
  readonly readClient: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly onAppliedWrite: (result: StudioWriteResult, action: LifecycleWriteAction) => void
  readonly onClose: () => void
}

type ModalTab = 'lifecycle' | 'omw' | 'envCompare' | 'stageImport'

interface ModalState {
  tab: ModalTab
  busy: boolean
  omwProject: string
  targetEnv: string
  compareTargetEnv: 'JPY920' | 'JPD920'
  envCompareReport?: EnvComparisonReport | undefined
  approverNote: string
  saveAsName: string
  notes: readonly StudioUdoNote[]
  notesLoaded: boolean
  noteDraft: string
  activeNoteSequence?: number | undefined
  importJson: string
  importPreview?: UdoImportPreviewReport | undefined
  statusBanner?:
    | { readonly tone: Tone; readonly headline: string; readonly detail: string }
    | undefined
  ambiguousWritePending: boolean
  reconciliation?: AmbiguousWriteReconciliation | undefined
}

function resolveNonOrchMetaData(
  props: LifecycleModalProps,
): Readonly<Record<string, unknown>> | undefined {
  if (props.componentId !== undefined && props.componentId !== 'orchestration') {
    return props.outgoingMetaData
  }
  return undefined
}

function buildNoteContext(
  st: ModalState,
  props: LifecycleModalProps,
  noteSequence?: number,
): StudioNoteContext {
  const project = st.omwProject.trim() || undefined
  return {
    ...(noteSequence !== undefined ? { noteSequence } : {}),
    ...(project !== undefined ? { tokenProjectName: project } : {}),
    productCode: props.draft.productCode,
    description: props.draft.description,
    name: props.draft.name,
  }
}

function renderNotesCard(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly canWrite: boolean
  readonly onLoadNotes: () => void
  readonly onSaveNote: () => void
  readonly onDeleteNote: (note: StudioUdoNote) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, canWrite, onLoadNotes, onSaveNote, onDeleteNote, onRender } = options
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={subTitle}>UDO Notes ({st.notes.length})</div>
        <Button size="sm" variant="ghost" disabled={st.busy} onPress={onLoadNotes}>
          {st.notesLoaded ? 'Refresh Notes' : 'Load Notes'}
        </Button>
      </div>
      {st.notes.map((note) => (
        <div key={note.noteId} mix={rowBetween}>
          <div mix={mutedText}>
            <strong>{note.author}</strong>
            {note.noteSequence !== undefined ? ` (#${note.noteSequence})` : ''}: {note.text}
          </div>
          {canWrite ? (
            <Button size="sm" variant="ghost" disabled={st.busy} onPress={() => onDeleteNote(note)}>
              Delete
            </Button>
          ) : null}
        </div>
      ))}
      {canWrite ? (
        <Field
          id="lc-udo-note"
          label="Add or Update UDO Note"
          hint="Document authoring rationale for EnterpriseOne OMW reviewers."
        >
          <div mix={inlineActionRow}>
            <div mix={growField}>
              <TextInput
                id="lc-udo-note"
                value={st.noteDraft}
                describedBy="lc-udo-note-hint"
                onChange={(v) => {
                  st.noteDraft = v
                  onRender()
                }}
              />
            </div>
            <Button
              size="md"
              variant="secondary"
              disabled={st.busy || st.noteDraft.trim() === ''}
              onPress={onSaveNote}
            >
              Save Note
            </Button>
          </div>
        </Field>
      ) : null}
    </div>
  )
}

function renderPublishAndSaveAsCards(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly canWrite: boolean
  readonly runAction: (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, props, canWrite, runAction, onRender } = options
  const project = st.omwProject.trim() || undefined
  const outgoingMetaData = resolveNonOrchMetaData(props)
  return (
    <>
      <div mix={cardBox}>
        <div mix={subTitle}>Request OMW Publication</div>
        <Field
          id="lc-approver-note"
          label="Note to OMW Approver"
          hint={`Summarize graph, lint, and Stack impact review for ${props.draft.name}.`}
        >
          <div mix={inlineActionRow}>
            <div mix={growField}>
              <TextInput
                id="lc-approver-note"
                value={st.approverNote}
                describedBy="lc-approver-note-hint"
                onChange={(v) => {
                  st.approverNote = v
                  onRender()
                }}
              />
            </div>
            <Button
              size="md"
              variant="secondary"
              disabled={!canWrite || st.busy || st.approverNote.trim() === ''}
              onPress={() =>
                runAction('publish', () =>
                  props.writeClient.requestPublish(
                    props.udoType,
                    props.draft,
                    st.approverNote,
                    project,
                  ),
                )
              }
            >
              Request Publication
            </Button>
          </div>
        </Field>
      </div>

      <div mix={cardBox}>
        <div mix={subTitle}>Save As New UDO Copy</div>
        <Field id="lc-saveas-name" label="New UDO Name">
          <div mix={inlineActionRow}>
            <div mix={growField}>
              <TextInput
                id="lc-saveas-name"
                value={st.saveAsName}
                onChange={(v) => {
                  st.saveAsName = v
                  onRender()
                }}
              />
            </div>
            <Button
              size="md"
              variant="secondary"
              disabled={!canWrite || st.busy || st.saveAsName.trim() === ''}
              onPress={() =>
                runAction('saveAs', () =>
                  props.writeClient.saveAsUdo({
                    sourceOmwObjectName: props.draft.omwObjectName,
                    newName: st.saveAsName.trim(),
                    description: props.draft.description,
                    productCode: props.draft.productCode,
                    category: props.draft.category,
                    udoType: props.udoType,
                    subType: props.udoSubtype,
                    ...(project !== undefined ? { tokenProjectName: project } : {}),
                    ...(outgoingMetaData !== undefined ? { metaData: outgoingMetaData } : {}),
                    doc: props.draft,
                  }),
                )
              }
            >
              Save As Copy
            </Button>
          </div>
        </Field>
      </div>
    </>
  )
}

function renderAmbiguousReconcileCards(st: ModalState, onReconcile: () => void): RemixNode {
  return (
    <>
      {st.ambiguousWritePending ? (
        <div mix={cardBox}>
          <Banner
            tone="warning"
            headline="Ambiguous write outcome — do not auto-retry"
            guidance="The Studio server timed out or returned HTTP 5xx. Reconcile against the server snapshot before retrying."
          />
          <Button size="sm" variant="primary" disabled={st.busy} onPress={onReconcile}>
            Reconcile with Server
          </Button>
        </div>
      ) : null}
      {st.reconciliation ? (
        <Banner
          tone={st.reconciliation.status === 'committed' ? 'success' : 'warning'}
          headline={`Reconciliation: ${st.reconciliation.status.toUpperCase()}`}
          guidance={st.reconciliation.detail}
        />
      ) : null}
    </>
  )
}

function buildSaveUdoOptions(
  st: ModalState,
  props: LifecycleModalProps,
): { readonly metaData?: Readonly<Record<string, unknown>>; readonly tokenProjectName?: string } {
  const project = st.omwProject.trim() || undefined
  const outgoingMetaData = resolveNonOrchMetaData(props)
  return {
    ...(outgoingMetaData !== undefined ? { metaData: outgoingMetaData } : {}),
    ...(project !== undefined ? { tokenProjectName: project } : {}),
  }
}

function renderLifecycleActionsTab(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly runAction: (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => void
  readonly onReconcile: () => void
  readonly onLoadNotes: () => void
  readonly onSaveNote: () => void
  readonly onDeleteNote: (note: StudioUdoNote) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, props, runAction, onReconcile, onLoadNotes, onSaveNote, onDeleteNote, onRender } =
    options
  const isReadOnlyFamily = props.isReadOnlyFamily === true
  const envAllowsWrite = props.writeClient.canWriteInEnvironment
  const canWrite = envAllowsWrite && !isReadOnlyFamily
  const project = st.omwProject.trim() || undefined
  const saveOpts = buildSaveUdoOptions(st, props)
  return (
    <div mix={stackCol}>
      {isReadOnlyFamily ? (
        <Banner
          tone="warning"
          headline="Read-only UDO family — Studio writes disabled"
          guidance="This component family is currently open for read-only inspection. Reserve, Save, Save As, and Publish are disabled until a dedicated family editor is active."
        />
      ) : null}
      <div mix={cardBox}>
        <div mix={rowBetween}>
          <strong>Save to EnterpriseOne</strong>
          <StatusBadge
            tone={canWrite ? 'success' : 'neutral'}
            icon={canWrite ? 'checkCircle' : 'lock'}
            label={
              canWrite
                ? `Writes Permitted (${props.writeClient.environment})`
                : `Read-Only (${props.writeClient.environment})`
            }
          />
        </div>
        {!envAllowsWrite ? (
          <div mix={readOnlyNote}>
            {props.writeClient.environment} is read-only. Switch to Sandbox or a DV environment to
            reserve, save, copy, or publish UDOs — use the <strong>OMW Checklist</strong>,{' '}
            <strong>Compare environments</strong>, or <strong>Import Diff</strong> tabs above for
            promotion handoff.
          </div>
        ) : null}
        <div mix={mutedText} title={`Snapshot ${props.draft.sourceFingerprint}`}>
          Current lifecycle: <strong>{formatLifecycleLabel(props.draft.lifecycle)}</strong>
        </div>
        <div mix={btnRow}>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canWrite || st.busy}
            onPress={() =>
              runAction('reserve', () =>
                props.writeClient.reserveUdo(props.udoType, props.draft, project),
              )
            }
          >
            Reserve UDO
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canWrite || st.busy}
            onPress={() =>
              runAction('save', () =>
                props.writeClient.saveUdo(props.udoType, props.draft, props.udoSubtype, saveOpts),
              )
            }
          >
            Save to Studio
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canWrite || st.busy}
            onPress={() =>
              runAction('unreserve', () =>
                props.writeClient.unreserveUdo(props.udoType, props.draft, project),
              )
            }
          >
            Unreserve
          </Button>
        </div>
      </div>

      {renderAmbiguousReconcileCards(st, onReconcile)}
      {renderPublishAndSaveAsCards({ st, props, canWrite, runAction, onRender })}
      {renderNotesCard({ st, props, canWrite, onLoadNotes, onSaveNote, onDeleteNote, onRender })}
    </div>
  )
}

function renderOmwTab(st: ModalState, props: LifecycleModalProps, onRender: () => void): RemixNode {
  const checklist = buildOmwPromotionChecklist({
    draft: props.draft,
    original: props.original,
    dependencies: props.dependencies,
    usages: props.usages,
    sourceEnvironment: props.writeClient.environment,
    targetEnvironment: st.targetEnv,
    omwProject: st.omwProject,
  })
  return (
    <div mix={stackCol}>
      <div mix={fieldGrid}>
        <TextField
          id="omw-project"
          label="OMW Project ID"
          value={st.omwProject}
          onChange={(v) => {
            st.omwProject = v
            onRender()
          }}
        />
        <TextField
          id="omw-target-env"
          label="Target Environment"
          value={st.targetEnv}
          onChange={(v) => {
            st.targetEnv = v
            onRender()
          }}
        />
      </div>
      <div mix={rowBetween}>
        <strong>OMW Readiness</strong>
        <StatusBadge
          tone={checklist.readyForOmwSubmission ? 'success' : 'warning'}
          icon={checklist.readyForOmwSubmission ? 'checkCircle' : 'alert'}
          label={checklist.readyForOmwSubmission ? 'Ready for OMW Approval' : 'Action Needed'}
        />
      </div>
      <pre mix={codePre}>{checklist.markdownSummary}</pre>
    </div>
  )
}

function runImportPreview(st: ModalState, baseline: OrchestrationDocument): void {
  try {
    const parsed: unknown = JSON.parse(st.importJson || '{}')
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      st.statusBanner = {
        tone: 'danger',
        headline: 'Invalid import JSON',
        detail: 'Paste a Studio metadata JSON object to preview overwrite diffs.',
      }
      return
    }
    const staged = parseOrchestrationMetadata(parsed as Record<string, unknown>, {
      omwObjectName: baseline.omwObjectName,
      lifecycle: 'personal',
    })
    st.importPreview = previewUdoImportDiff([staged], [baseline])
    st.statusBanner = undefined
  } catch (caught: unknown) {
    st.statusBanner = {
      tone: 'danger',
      headline: 'Could not parse staged import JSON',
      detail: caught instanceof Error ? caught.message : String(caught),
    }
  }
}

function renderImportTab(
  st: ModalState,
  props: LifecycleModalProps,
  onRender: () => void,
): RemixNode {
  return (
    <div mix={stackCol}>
      <TextAreaField
        id="lc-import-json"
        label="Staged UDO Metadata JSON (Dry-Run Diff Preview)"
        rows={6}
        value={st.importJson}
        onChange={(v) => {
          st.importJson = v
          onRender()
        }}
      />
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          runImportPreview(st, props.original)
          onRender()
        }}
      >
        Preview Import Diff
      </Button>
      {st.importPreview ? (
        <div mix={cardBox}>
          <div mix={rowBetween}>
            <strong>Dry-Run Preview</strong>
            <StatusBadge
              tone={st.importPreview.hasBlockedItems ? 'danger' : 'info'}
              icon={st.importPreview.hasBlockedItems ? 'xCircle' : 'info'}
              label={`Create: ${st.importPreview.createCount} · Overwrite: ${st.importPreview.overwriteCount} · Blocked: ${st.importPreview.blockedCount}`}
            />
          </div>
          {st.importPreview.items.map((item) => (
            <div key={item.omwObjectName} mix={mutedText}>
              <strong>{item.name}</strong> [{item.action}]: {item.reason}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function envStatusBadge(status: EnvUdoDiffStatus): { readonly tone: Tone; readonly label: string } {
  switch (status) {
    case 'identical':
      return { tone: 'success', label: 'Identical' }
    case 'modified':
      return { tone: 'warning', label: 'Modified' }
    case 'missing_in_target':
      return { tone: 'info', label: 'New in Source' }
    case 'missing_in_source':
      return { tone: 'danger', label: 'Missing in Source' }
  }
}

function downloadManifestJson(report: EnvComparisonReport): void {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(report.manifest, null, 2))
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `omw-manifest-${report.rootOmwObjectName.toLowerCase()}-${report.targetEnv.toLowerCase()}.json`
    document.body.append(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  } catch {
    // Non-DOM test environments safely ignore blob downloads.
  }
}

function renderEnvCompareTab(
  st: ModalState,
  props: LifecycleModalProps,
  onRunCompare: () => void,
  onRender: () => void,
): RemixNode {
  const report = st.envCompareReport
  return (
    <div mix={stackCol}>
      <div mix={cardBox}>
        <div mix={rowBetween}>
          <strong>
            Recursive Closure Compare ({props.readClient.environment} → {st.compareTargetEnv})
          </strong>
          <div mix={btnRow}>
            <SegmentedControl<'JPY920' | 'JPD920'>
              ariaLabel="Target comparison environment"
              size="sm"
              mono
              value={st.compareTargetEnv}
              options={[
                { value: 'JPY920', label: 'JPY920' },
                { value: 'JPD920', label: 'JPD920' },
              ]}
              onChange={(env) => {
                st.compareTargetEnv = env
                onRender()
              }}
            />
            <Button size="sm" variant="primary" disabled={st.busy} onPress={onRunCompare}>
              {st.busy ? 'Comparing…' : 'Compare Closure'}
            </Button>
          </div>
        </div>
        <div mix={mutedText}>
          Walks the root UDO plus all referenced sub-UDOs, flags missing target objects and
          hardcoded DV hosts, and builds a rollback-ready OMW Promotion Manifest.
        </div>
      </div>

      {report ? (
        <div mix={cardBox}>
          <div mix={rowBetween}>
            <StatusBadge
              tone={report.readyToPromote ? 'success' : 'danger'}
              icon={report.readyToPromote ? 'checkCircle' : 'xCircle'}
              label={
                report.readyToPromote
                  ? `Ready to Promote (${report.entries.length} UDOs)`
                  : 'Promotion Blocked by Hazards'
              }
            />
            <Button size="sm" variant="secondary" onPress={() => downloadManifestJson(report)}>
              Download Promotion Manifest + Rollback
            </Button>
          </div>

          {report.hazards.map((h, idx) => (
            <Banner
              key={`${h.code}-${idx}`}
              tone={h.severity === 'error' ? 'danger' : 'warning'}
              headline={`${h.code} · ${h.udoName}`}
              guidance={h.message}
            />
          ))}

          {report.entries.map((entry) => {
            const badge = envStatusBadge(entry.status)
            return (
              <div key={entry.omwObjectName} mix={rowBetween}>
                <div>
                  <strong>{entry.name}</strong> <code mix={monoChip}>{entry.omwObjectName}</code>
                  {entry.fieldDiffs.length > 0 ? (
                    <div mix={mutedText}>
                      {entry.fieldDiffs[0]?.summary}
                      {entry.fieldDiffs.length > 1 ? ` (+${entry.fieldDiffs.length - 1} more)` : ''}
                    </div>
                  ) : null}
                </div>
                <StatusBadge tone={badge.tone} icon="code" label={badge.label} />
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function renderModalTabContent(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly runAction: (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => void
  readonly onReconcile: () => void
  readonly onLoadNotes: () => void
  readonly onSaveNote: () => void
  readonly onDeleteNote: (note: StudioUdoNote) => void
  readonly onRunCompare: () => void
  readonly onRender: () => void
}): RemixNode {
  switch (options.st.tab) {
    case 'lifecycle':
      return renderLifecycleActionsTab(options)
    case 'omw':
      return renderOmwTab(options.st, options.props, options.onRender)
    case 'envCompare':
      return renderEnvCompareTab(options.st, options.props, options.onRunCompare, options.onRender)
    case 'stageImport':
      return renderImportTab(options.st, options.props, options.onRender)
  }
}

function createInitialModalState(draft: OrchestrationDocument): ModalState {
  return {
    tab: 'lifecycle',
    busy: false,
    omwProject: `PRJ_${draft.productCode}_ORCH`,
    targetEnv: 'JPY920',
    compareTargetEnv: 'JPY920',
    approverNote: '',
    saveAsName: `${draft.name}_V2`,
    notes: [],
    notesLoaded: false,
    noteDraft: '',
    importJson: '{}',
    ambiguousWritePending: false,
  }
}

function createLifecycleNoteHandlers(
  st: ModalState,
  getProps: () => LifecycleModalProps,
  onRender: () => void,
) {
  return {
    onLoadNotes: () => {
      const props = getProps()
      st.busy = true
      onRender()
      void props.writeClient
        .getNotes(props.udoType, props.draft.omwObjectName)
        .then((notes) => {
          st.notes = notes
          st.notesLoaded = true
          st.activeNoteSequence = notes[0]?.noteSequence
        })
        .catch((caught: unknown) => {
          st.statusBanner = {
            tone: 'danger',
            headline: 'Could not load UDO notes',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .finally(() => {
          st.busy = false
          onRender()
        })
    },
    onSaveNote: () => {
      const text = st.noteDraft.trim()
      if (text === '') {
        return
      }
      const props = getProps()
      st.busy = true
      onRender()
      const ctx = buildNoteContext(st, props, st.activeNoteSequence)
      void props.writeClient
        .updateNote(props.udoType, props.draft.omwObjectName, text, ctx)
        .then((saved) => {
          st.notes = [saved, ...st.notes.filter((n) => n.noteId !== saved.noteId)]
          st.notesLoaded = true
          st.noteDraft = ''
          st.activeNoteSequence = saved.noteSequence
        })
        .catch((caught: unknown) => {
          st.statusBanner = {
            tone: 'danger',
            headline: 'Could not save UDO note',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .finally(() => {
          st.busy = false
          onRender()
        })
    },
    onDeleteNote: (note: StudioUdoNote) => {
      const props = getProps()
      st.busy = true
      onRender()
      const ctx = buildNoteContext(st, props, note.noteSequence)
      void props.writeClient
        .deleteNote(props.udoType, props.draft.omwObjectName, ctx)
        .then(() => {
          st.notes = st.notes.filter((n) => n.noteId !== note.noteId)
        })
        .catch((caught: unknown) => {
          st.statusBanner = {
            tone: 'danger',
            headline: 'Could not delete UDO note',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .finally(() => {
          st.busy = false
          onRender()
        })
    },
  }
}

/** Guarded UDO Lifecycle, Conflict Reconciliation, Import Preview & OMW Handoff modal. */
export function LifecycleModal(handle: Handle<LifecycleModalProps>) {
  const st: ModalState = createInitialModalState(handle.props.draft)
  const onRender = () => requestRender(handle)
  const { onLoadNotes, onSaveNote, onDeleteNote } = createLifecycleNoteHandlers(
    st,
    () => handle.props,
    onRender,
  )

  const runAction = (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => {
    st.busy = true
    st.statusBanner = undefined
    st.reconciliation = undefined
    onRender()
    void task()
      .then((res) => {
        st.ambiguousWritePending = false
        st.statusBanner = {
          tone: 'success',
          headline: res.message,
          detail: `Lifecycle: ${formatLifecycleLabel(res.lifecycle)} · Fingerprint: ${res.newFingerprint}`,
        }
        handle.props.onAppliedWrite(res, action)
      })
      .catch((caught: unknown) => {
        if (caught instanceof OutcomeUnknownError) {
          st.ambiguousWritePending = true
          st.statusBanner = {
            tone: 'warning',
            headline: 'Studio write outcome is unconfirmed',
            detail: caught.message,
          }
        } else if (caught instanceof StudioConflictError) {
          st.statusBanner = {
            tone: 'danger',
            headline: 'Optimistic concurrency conflict',
            detail: caught.message,
          }
        } else {
          st.statusBanner = {
            tone: 'danger',
            headline: 'Studio lifecycle action blocked',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        }
      })
      .finally(() => {
        st.busy = false
        onRender()
      })
  }

  const onReconcile = () => {
    st.busy = true
    onRender()
    void reconcileAmbiguousStudioWrite(
      handle.props.readClient,
      handle.props.udoType,
      handle.props.draft.omwObjectName,
      handle.props.draft,
    )
      .then((rec) => {
        st.reconciliation = rec
        st.ambiguousWritePending = false
      })
      .finally(() => {
        st.busy = false
        onRender()
      })
  }

  const onRunCompare = () => {
    st.busy = true
    st.statusBanner = undefined
    onRender()
    const targetClient = createOfflineTargetEnvClient(st.compareTargetEnv)
    void compareEnvironmentClosure({
      sourceClient: handle.props.readClient,
      targetClient,
      rootUdoType: handle.props.udoType,
      rootOmwObjectName: handle.props.draft.omwObjectName,
    })
      .then((report) => {
        st.envCompareReport = report
      })
      .catch((caught: unknown) => {
        st.statusBanner = {
          tone: 'danger',
          headline: 'Environment comparison failed',
          detail: caught instanceof Error ? caught.message : String(caught),
        }
      })
      .finally(() => {
        st.busy = false
        onRender()
      })
  }

  return () => {
    const props = handle.props
    return (
      <ModalDialog
        title={`UDO Lifecycle & OMW — ${props.draft.name}`}
        size="xl"
        onCancel={props.onClose}
        footer={
          <Button size="sm" variant="secondary" onPress={props.onClose}>
            Close
          </Button>
        }
      >
        <div mix={stackCol}>
          <SegmentedControl<ModalTab>
            ariaLabel="Lifecycle & OMW views"
            fullWidth
            value={st.tab}
            options={[
              { value: 'lifecycle', label: 'Reserve & Save' },
              { value: 'omw', label: 'OMW Checklist' },
              { value: 'envCompare', label: 'Compare environments' },
              { value: 'stageImport', label: 'Import Diff' },
            ]}
            onChange={(nextTab) => {
              st.tab = nextTab
              st.statusBanner = undefined
              onRender()
            }}
          />

          {st.statusBanner ? (
            <Banner
              tone={st.statusBanner.tone}
              headline={st.statusBanner.headline}
              guidance={st.statusBanner.detail}
            />
          ) : null}

          {renderModalTabContent({
            st,
            props,
            runAction,
            onReconcile,
            onLoadNotes,
            onSaveNote,
            onDeleteNote,
            onRunCompare,
            onRender,
          })}
        </div>
      </ModalDialog>
    )
  }
}

const stackCol = css({ display: 'grid', gap: '10px', minWidth: 0 })
const cardBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const rowBetween = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const btnRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const readOnlyNote = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.4,
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const inlineActionRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
})
const growField = css({ flex: '1 1 220px', minWidth: 0 })
const fieldGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  gap: '8px',
})
const subTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const mutedText = css({ fontSize: typeScale.xs, color: color.textSecondary })
const monoChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.page,
})
const codePre = css({
  margin: 0,
  padding: '10px',
  borderRadius: '6px',
  background: color.page,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  lineHeight: 1.5,
  overflowX: 'auto',
  maxHeight: '320px',
  color: color.text,
})
