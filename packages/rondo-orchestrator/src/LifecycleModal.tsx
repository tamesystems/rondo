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
import { diffWireTrees, parseOrchestrationMetadata, type WirePatch } from './graph-ir.ts'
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
import { formatLifecycleLabel, type UdoDependencyRef } from './udo-catalog.ts'
import {
  activeWorkbenchPatches,
  currentWireSnapshot,
  toBaselineLifecycleEnvelope,
  toLifecycleEnvelope,
  workbenchDocumentIdentity,
  type WorkbenchAsyncTicket,
  type WorkbenchDoc,
} from './workbench-doc.ts'

export type LifecycleWriteAction = 'reserve' | 'unreserve' | 'save' | 'saveAs' | 'publish'

export interface LifecycleModalProps {
  readonly doc: WorkbenchDoc
  readonly dependencies: readonly UdoDependencyRef[]
  readonly usages: readonly StackOrchestrationUsage[]
  readonly readClient: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly captureTicket: () => WorkbenchAsyncTicket
  readonly isDocumentTicketCurrent: (ticket: WorkbenchAsyncTicket) => boolean
  readonly onAppliedWrite: (
    result: StudioWriteResult,
    action: LifecycleWriteAction,
    ticket: WorkbenchAsyncTicket,
    submittedSnapshot: Readonly<Record<string, unknown>>,
    submittedPatches: readonly WirePatch[],
  ) => void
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

function resolveNonOrchMetaData(doc: WorkbenchDoc): Readonly<Record<string, unknown>> | undefined {
  return doc.family === 'orchestration' ? undefined : currentWireSnapshot(doc)
}

function buildNoteContext(
  st: ModalState,
  doc: WorkbenchDoc,
  noteSequence?: number,
): StudioNoteContext {
  const project = st.omwProject.trim() || undefined
  const id = workbenchDocumentIdentity(doc)
  return {
    ...(noteSequence !== undefined ? { noteSequence } : {}),
    ...(project !== undefined ? { tokenProjectName: project } : {}),
    productCode: id.productCode,
    description: id.description,
    name: id.name,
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
  const { doc } = props
  const id = workbenchDocumentIdentity(doc)
  const envelope = toLifecycleEnvelope(doc)
  const project = st.omwProject.trim() || undefined
  const outgoingMetaData = resolveNonOrchMetaData(doc)
  return (
    <>
      <div mix={cardBox}>
        <div mix={subTitle}>Request OMW Publication</div>
        <Field
          id="lc-approver-note"
          label="Note to OMW Approver"
          hint={`Summarize graph, lint, and Stack impact review for ${id.name}.`}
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
                  props.writeClient.requestPublish(id.udoType, envelope, st.approverNote, project),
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
                    sourceOmwObjectName: id.omwObjectName,
                    newName: st.saveAsName.trim(),
                    description: id.description,
                    productCode: id.productCode,
                    category: id.category,
                    udoType: id.udoType,
                    subType: id.udoSubtype,
                    ...(project !== undefined ? { tokenProjectName: project } : {}),
                    ...(outgoingMetaData !== undefined ? { metaData: outgoingMetaData } : {}),
                    doc: envelope,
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
  doc: WorkbenchDoc,
): { readonly metaData?: Readonly<Record<string, unknown>>; readonly tokenProjectName?: string } {
  const project = st.omwProject.trim() || undefined
  const outgoingMetaData = resolveNonOrchMetaData(doc)
  return {
    ...(outgoingMetaData !== undefined ? { metaData: outgoingMetaData } : {}),
    ...(project !== undefined ? { tokenProjectName: project } : {}),
  }
}

function canSubmitLifecycleWrites(canWrite: boolean, doc: WorkbenchDoc): boolean {
  return canWrite && doc.conflict === undefined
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
  const { doc } = props
  const id = workbenchDocumentIdentity(doc)
  const envelope = toLifecycleEnvelope(doc)
  const isReadOnlyFamily = !doc.editable
  const envAllowsWrite = props.writeClient.canWriteInEnvironment
  const canWrite = envAllowsWrite && !isReadOnlyFamily
  const canSubmit = canSubmitLifecycleWrites(canWrite, doc)
  const project = st.omwProject.trim() || undefined
  const saveOpts = buildSaveUdoOptions(st, doc)
  return (
    <div mix={stackCol}>
      {isReadOnlyFamily ? (
        <Banner
          tone="warning"
          headline="Read-only UDO family — Studio writes disabled"
          guidance="This component family is currently open for read-only inspection. Reserve, Save, Save As, and Publish are disabled until a dedicated family editor is active."
        />
      ) : null}
      {doc.conflict ? (
        <Banner
          tone="warning"
          headline="Local draft baseline differs from EnterpriseOne server snapshot"
          guidance={`Draft baseline ${doc.conflict.baseFingerprint} does not match server snapshot ${doc.conflict.serverFingerprint}. Review Diff & Source or reset your draft before saving.`}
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
        <div mix={mutedText} title={`Snapshot ${id.baseFingerprint}`}>
          Current lifecycle: <strong>{formatLifecycleLabel(id.lifecycle)}</strong>
        </div>
        <div mix={btnRow}>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canSubmit || st.busy}
            onPress={() =>
              runAction('reserve', () =>
                props.writeClient.reserveUdo(id.udoType, envelope, project),
              )
            }
          >
            Reserve UDO
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canSubmit || st.busy}
            onPress={() =>
              runAction('save', () =>
                props.writeClient.saveUdo(id.udoType, envelope, id.udoSubtype, saveOpts),
              )
            }
          >
            Save to Studio
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canSubmit || st.busy}
            onPress={() =>
              runAction('unreserve', () =>
                props.writeClient.unreserveUdo(id.udoType, envelope, project),
              )
            }
          >
            Unreserve
          </Button>
        </div>
      </div>

      {renderAmbiguousReconcileCards(st, onReconcile)}
      {renderPublishAndSaveAsCards({ st, props, canWrite: canSubmit, runAction, onRender })}
      {renderNotesCard({ st, props, canWrite, onLoadNotes, onSaveNote, onDeleteNote, onRender })}
    </div>
  )
}

function renderOmwTab(st: ModalState, props: LifecycleModalProps, onRender: () => void): RemixNode {
  const checklist = buildOmwPromotionChecklist({
    draft: toLifecycleEnvelope(props.doc),
    original: toBaselineLifecycleEnvelope(props.doc),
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

function buildNonOrchImportPreview(
  doc: WorkbenchDoc,
  parsedRecord: Record<string, unknown>,
): UdoImportPreviewReport {
  const wireDiffs = diffWireTrees(doc.server.snapshot, parsedRecord)
  const blocked = doc.server.lifecycle === 'reserved' || doc.server.lifecycle === 'pendingApproval'
  let action: 'unchanged' | 'blocked_lifecycle' | 'overwrite' = 'overwrite'
  let reason = `Will overwrite existing "${doc.server.lifecycle}" UDO (${wireDiffs.length} change(s)).`
  if (wireDiffs.length === 0) {
    action = 'unchanged'
    reason = 'Matches existing environment definition with zero structural changes.'
  } else if (blocked) {
    action = 'blocked_lifecycle'
    reason = `Overwrite blocked: existing UDO is currently "${doc.server.lifecycle}". Unreserve or resolve OMW approval first.`
  }
  return {
    items: [
      {
        omwObjectName: doc.server.omwObjectName,
        name: doc.server.name,
        action,
        existingLifecycle: doc.server.lifecycle,
        reason,
        diffs: wireDiffs.map((d) => ({
          kind: d.kind,
          path: `wire.${d.path}`,
          summary: `${d.kind.charAt(0).toUpperCase()}${d.kind.slice(1)} ${d.path}`,
        })),
      },
    ],
    hasBlockedItems: action === 'blocked_lifecycle',
    createCount: 0,
    overwriteCount: action === 'overwrite' ? 1 : 0,
    unchangedCount: action === 'unchanged' ? 1 : 0,
    blockedCount: action === 'blocked_lifecycle' ? 1 : 0,
  }
}

function runImportPreview(st: ModalState, doc: WorkbenchDoc): void {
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
    const parsedRecord = parsed as Record<string, unknown>
    if (doc.family === 'orchestration') {
      const baseline = toBaselineLifecycleEnvelope(doc)
      const staged = parseOrchestrationMetadata(parsedRecord, {
        omwObjectName: baseline.omwObjectName,
        lifecycle: 'personal',
      })
      st.importPreview = previewUdoImportDiff([staged], [baseline])
    } else {
      st.importPreview = buildNonOrchImportPreview(doc, parsedRecord)
    }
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
          runImportPreview(st, props.doc)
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

function createInitialModalState(doc: WorkbenchDoc): ModalState {
  const id = workbenchDocumentIdentity(doc)
  return {
    tab: 'lifecycle',
    busy: false,
    omwProject: `PRJ_${id.productCode}_ORCH`,
    targetEnv: 'JPY920',
    compareTargetEnv: 'JPY920',
    approverNote: '',
    saveAsName: `${id.name}_V2`,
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
  isCurrent: (ticket: WorkbenchAsyncTicket) => boolean,
  onRender: () => void,
) {
  return {
    onLoadNotes: () => {
      const props = getProps()
      const ticket = props.captureTicket()
      const id = workbenchDocumentIdentity(props.doc)
      st.busy = true
      onRender()
      void props.writeClient
        .getNotes(id.udoType, id.omwObjectName)
        .then((notes) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.notes = notes
          st.notesLoaded = true
          st.activeNoteSequence = notes[0]?.noteSequence
        })
        .catch((caught: unknown) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.statusBanner = {
            tone: 'danger',
            headline: 'Could not load UDO notes',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
    onSaveNote: () => {
      const text = st.noteDraft.trim()
      if (text === '') {
        return
      }
      const props = getProps()
      const ticket = props.captureTicket()
      const id = workbenchDocumentIdentity(props.doc)
      st.busy = true
      onRender()
      const ctx = buildNoteContext(st, props.doc, st.activeNoteSequence)
      void props.writeClient
        .updateNote(id.udoType, id.omwObjectName, text, ctx)
        .then((saved) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.notes = [saved, ...st.notes.filter((n) => n.noteId !== saved.noteId)]
          st.notesLoaded = true
          st.noteDraft = ''
          st.activeNoteSequence = saved.noteSequence
        })
        .catch((caught: unknown) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.statusBanner = {
            tone: 'danger',
            headline: 'Could not save UDO note',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
    onDeleteNote: (note: StudioUdoNote) => {
      const props = getProps()
      const ticket = props.captureTicket()
      const id = workbenchDocumentIdentity(props.doc)
      st.busy = true
      onRender()
      const ctx = buildNoteContext(st, props.doc, note.noteSequence)
      void props.writeClient
        .deleteNote(id.udoType, id.omwObjectName, ctx)
        .then(() => {
          if (!isCurrent(ticket)) {
            return
          }
          st.notes = st.notes.filter((n) => n.noteId !== note.noteId)
        })
        .catch((caught: unknown) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.statusBanner = {
            tone: 'danger',
            headline: 'Could not delete UDO note',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
  }
}

function createLifecycleActionHandlers(
  st: ModalState,
  getProps: () => LifecycleModalProps,
  isCurrent: (ticket: WorkbenchAsyncTicket) => boolean,
  onRender: () => void,
) {
  return {
    runAction: (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => {
      const props = getProps()
      if (props.doc.conflict !== undefined) {
        return
      }
      const ticket = props.captureTicket()
      const submittedSnapshot = currentWireSnapshot(props.doc)
      const submittedPatches = activeWorkbenchPatches(props.doc)
      st.busy = true
      st.statusBanner = undefined
      st.reconciliation = undefined
      onRender()
      void task()
        .then((res) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.ambiguousWritePending = false
          st.statusBanner = {
            tone: 'success',
            headline: res.message,
            detail: `Lifecycle: ${formatLifecycleLabel(res.lifecycle)} · Fingerprint: ${res.newFingerprint}`,
          }
          getProps().onAppliedWrite(res, action, ticket, submittedSnapshot, submittedPatches)
        })
        .catch((caught: unknown) => {
          if (!isCurrent(ticket)) {
            return
          }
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
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
    onReconcile: () => {
      const props = getProps()
      const ticket = props.captureTicket()
      const id = workbenchDocumentIdentity(props.doc)
      const envelope = toLifecycleEnvelope(props.doc)
      st.busy = true
      onRender()
      void reconcileAmbiguousStudioWrite(props.readClient, id.udoType, id.omwObjectName, envelope)
        .then((rec) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.reconciliation = rec
          st.ambiguousWritePending = false
        })
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
    onRunCompare: () => {
      const props = getProps()
      const ticket = props.captureTicket()
      const id = workbenchDocumentIdentity(props.doc)
      st.busy = true
      st.statusBanner = undefined
      onRender()
      const targetClient = createOfflineTargetEnvClient(st.compareTargetEnv)
      void compareEnvironmentClosure({
        sourceClient: props.readClient,
        targetClient,
        rootUdoType: id.udoType,
        rootOmwObjectName: id.omwObjectName,
      })
        .then((report) => {
          if (isCurrent(ticket)) {
            st.envCompareReport = report
          }
        })
        .catch((caught: unknown) => {
          if (isCurrent(ticket)) {
            st.statusBanner = {
              tone: 'danger',
              headline: 'Environment comparison failed',
              detail: caught instanceof Error ? caught.message : String(caught),
            }
          }
        })
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
  }
}

/** Guarded UDO Lifecycle, Conflict Reconciliation, Import Preview & OMW Handoff modal. */
export function LifecycleModal(handle: Handle<LifecycleModalProps>) {
  const st: ModalState = createInitialModalState(handle.props.doc)
  const onRender = () => requestRender(handle)
  const isCurrent = (ticket: WorkbenchAsyncTicket) =>
    !handle.signal.aborted && handle.props.isDocumentTicketCurrent(ticket)
  const { onLoadNotes, onSaveNote, onDeleteNote } = createLifecycleNoteHandlers(
    st,
    () => handle.props,
    isCurrent,
    onRender,
  )
  const { runAction, onReconcile, onRunCompare } = createLifecycleActionHandlers(
    st,
    () => handle.props,
    isCurrent,
    onRender,
  )

  return () => {
    const props = handle.props
    const id = workbenchDocumentIdentity(props.doc)
    return (
      <ModalDialog
        title={`UDO Lifecycle & OMW — ${id.name}`}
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
