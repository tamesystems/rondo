import { css, type Handle, type RemixNode } from 'remix/component'

import { assert, OutcomeUnknownError } from '@tamesystems/rondo-host'
import * as gateway from '@tamesystems/rondo-stacks/core'
import {
  Banner,
  Button,
  color,
  Field,
  font,
  Icon,
  ModalDialog,
  requestRender,
  SegmentedControl,
  SelectField,
  StatusBadge,
  SwitchField,
  TextAreaField,
  TextField,
  TextInput,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  applyConnectionSecretOverridesForSubmit,
  assertComponentExportAllowed,
  type ConnectionSecretReplacement,
} from './connection-editor-model.ts'
import {
  compareEnvironmentClosure,
  connectLiveTargetEnvClient,
  createOfflineTargetEnvClient,
  createSnapshotTargetEnvClient,
  formatCncCompareReportMarkdown,
  type EnvCompareProvenance,
  type EnvComparisonReport,
  type EnvUdoDiffStatus,
  type LiveTargetEnvConnection,
} from './env-compare.ts'
import {
  computeSourceFingerprint,
  diffWireTrees,
  parseOrchestrationMetadata,
  type WirePatch,
} from './graph-ir.ts'
import * as lifecycle from './lifecycle-permissions.ts'
import { stackKind } from './impact-map.ts'
import type { StackOrchestrationUsage } from './impact.ts'
import {
  buildOmwPromotionChecklist,
  previewUdoImportDiff,
  type OmwApprovalCheck,
  type UdoImportPreviewReport,
} from './omw-handoff.ts'
import { NativeZipTransferPanel } from './NativeZipTransferPanel.tsx'
import { validateLiveCompareEndpoints, type LiveCompareValidationResult } from './tools-launcher.ts'
import type { StudioReadClient } from './studio-client.ts'
import {
  reconcileAmbiguousStudioWrite,
  StudioConflictError,
  type AmbiguousWriteReconciliation,
  type StudioUdoNote,
  type StudioWriteClient,
  type StudioWriteResult,
} from './studio-write-client.ts'
import { formatLifecycleLabel, type UdoCatalogItem, type UdoDependencyRef } from './udo-catalog.ts'
import {
  activeWorkbenchPatches,
  assertEditableDocPatches,
  isVerifiedToolsVersion,
  currentWireSnapshot,
  toBaselineLifecycleEnvelope,
  toLifecycleEnvelope,
  workbenchDocumentIdentity,
  type WorkbenchAsyncTicket,
  type WorkbenchDoc,
} from './workbench-doc.ts'

export type LifecycleWriteAction = 'reserve' | 'unreserve' | 'save' | 'saveAs' | 'publish'

export interface LifecycleModalProps {
  readonly onDisconnectError?: () => void
  readonly initialTab?: 'compare' | 'studioZip' | undefined
  readonly catalogItems?: readonly UdoCatalogItem[] | undefined
  readonly securityState?: lifecycle.LifecyclePermissionInput['securityState'] | undefined
  readonly security?: lifecycle.LifecyclePermissionInput['security']
  readonly doc: WorkbenchDoc
  readonly claimTargetId?: string | undefined
  readonly onClaimResolved?: ((verdict: 'confirmed' | 'absent') => void) | undefined
  readonly dependencies: readonly UdoDependencyRef[]
  readonly usages: readonly StackOrchestrationUsage[]
  /** What the flow canvas marks on a step card or End; the promotion checklist lists each line. */
  readonly canvasAttention: readonly string[]
  readonly readClient: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly journalStore?: gateway.JournalStore | undefined
  readonly pendingConnectionSecrets?: readonly ConnectionSecretReplacement[] | undefined
  readonly targetEnvClients?: Readonly<Record<string, StudioReadClient>> | undefined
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

type ModalTab = 'lifecycle' | 'omw' | 'compare' | 'stageImport' | 'studioZip'

type LiveForm = Omit<ModalState['liveForm'], 'injected'>

interface ModalState {
  tab: ModalTab
  busy: boolean
  omwProject: string
  targetEnv: string
  compareSource: EnvCompareProvenance
  compareTargetEnv: 'JPY920' | 'JPD920'
  compareMaxDepth: number
  compareStrictReadiness: boolean
  liveForm: {
    auth: 'credentials' | 'token'
    endpoint: string
    env: string
    user: string
    secret: string
    injected: string
    connection?: LiveTargetEnvConnection | undefined
  }
  sourceForm?: LiveForm | undefined
  snapshotJson: string
  envCompareReport?: EnvComparisonReport | undefined
  compared?: Extract<LiveCompareValidationResult, { ok: true }>
  comparisonRevision: number
  changedOnly: boolean
  approverNote: string
  saveAsName: string
  notes: readonly StudioUdoNote[]
  notesExpanded: boolean
  notesLoaded: boolean
  noteDraft: string
  activeNoteSequence?: number | undefined
  importJson: string
  importPreview?: UdoImportPreviewReport | undefined
  statusBanner?:
    | { readonly tone: Tone; readonly headline: string; readonly detail: string }
    | undefined
  /** True while the journal holds an unresolved claim for this object, or cannot be read. */
  ambiguousWritePending: boolean
  claimedAction?: gateway.StudioLifecycleAction | undefined
  reconciliation?: AmbiguousWriteReconciliation | undefined
}

const stagedSecrets = (pending?: readonly ConnectionSecretReplacement[]) =>
  (pending ?? []).map((item) => item.nextValue).filter(Boolean)

function redactError(cause: unknown, secrets: readonly string[]): unknown {
  const ordered = [...new Set(secrets)].sort((a, b) => b.length - a.length)
  const scrub = (s: string) =>
    ordered.reduce(
      (acc, v) => acc.replaceAll(v, '[REDACTED]'),
      s.replace(/(authorization\s*:\s*(?:basic|bearer)\s+)\S+/gi, '$1[REDACTED]'),
    )
  if (!(cause instanceof Error)) {
    return typeof cause === 'string' ? scrub(cause) : cause
  }
  const msg = scrub(cause.message)
  if (msg === cause.message) {
    return cause
  }
  if (cause instanceof OutcomeUnknownError || Object.isFrozen(cause)) {
    return cause instanceof OutcomeUnknownError ? new OutcomeUnknownError(msg) : new Error(msg)
  }
  return Object.defineProperty(cause, 'message', { value: msg, configurable: true, writable: true })
}

function redactLifecycleClient(client: StudioWriteClient, secrets: readonly string[]) {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver)
      return typeof value !== 'function'
        ? value
        : (...args: readonly unknown[]) =>
            Promise.resolve(Reflect.apply(value, target, args)).catch((e: unknown) => {
              throw redactError(e, secrets)
            })
    },
  })
}

function resolveNonOrchMetaData(
  doc: WorkbenchDoc,
  pendingSecrets?: readonly ConnectionSecretReplacement[],
): Readonly<Record<string, unknown>> | undefined {
  if (doc.family === 'orchestration') {
    return undefined
  }
  const draftSnapshot = currentWireSnapshot(doc)
  if (doc.family === 'connection') {
    return applyConnectionSecretOverridesForSubmit({
      serverSnapshot: doc.server.snapshot,
      draftSnapshot,
      pendingSecrets,
    })
  }
  return draftSnapshot
}

function connectionSaveAsBlockReason(
  doc: WorkbenchDoc,
  pendingSecrets?: readonly ConnectionSecretReplacement[],
): string | undefined {
  if (doc.family === 'orchestration') {
    return undefined
  }
  try {
    assertComponentExportAllowed(doc.family, currentWireSnapshot(doc), pendingSecrets)
    return undefined
  } catch (caught: unknown) {
    return caught instanceof Error ? caught.message : 'Component copy is blocked.'
  }
}

type Access = Pick<LifecycleModalProps, 'doc' | 'securityState' | 'security' | 'writeClient'>
export function documentPermissions({ doc, securityState, security, writeClient }: Access) {
  return lifecycle.evaluateLifecyclePermissionMatrix({
    lifecycle: doc.server.lifecycle,
    udoType: doc.server.udoType,
    isEmptyDocument: !doc.server.omwObjectName.trim(),
    hasConflict: doc.conflict !== undefined,
    environmentAllowsWrite: writeClient.canWriteInEnvironment,
    editable: doc.editable,
    securityState: securityState ?? 'failed',
    security,
  })
}

const CLAIM_BLOCKED =
  'An earlier change to this object is unconfirmed. Resolve it before making other changes.'

function modalPermissions(st: ModalState, props: Access) {
  return st.ambiguousWritePending
    ? lifecycle.readOnly('conflict', CLAIM_BLOCKED)
    : documentPermissions(props)
}

function claimScope({ doc, readClient, writeClient }: LifecycleModalProps): string {
  return gateway.studioScopeKey({
    kind: 'studioLifecycleWrite',
    endpoint: readClient.endpoint,
    username: readClient.username,
    environment: writeClient.environment,
    targetId: doc.server.omwObjectName.trim() || 'new:',
    detail: doc.server.udoType,
  })
}

async function readClaim(props: LifecycleModalProps) {
  const store = gateway.resolveStudioDurableJournalStore(props.journalStore)
  if (!store) {
    return undefined
  }
  const { doc, readClient, writeClient } = props
  const record =
    doc.server.omwObjectName.trim() === ''
      ? await gateway.inspectStudioBlankCreationClaim(store, {
          endpoint: readClient.endpoint,
          environment: writeClient.environment,
          username: readClient.username,
          udoType: doc.server.udoType,
        })
      : await gateway.inspectStudioUnresolvedClaim(store, claimScope(props))
  if (!record) {
    return undefined
  }
  if (record.status === 'quarantined') {
    return { store, scopeKey: record.scopeKey, attemptId: record.attemptId, intent: undefined }
  }
  const intent = gateway.extractClaimedWriteIntent(record.payload)
  assert(intent?.kind === 'studioLifecycleWrite', 'Expected a recorded Studio lifecycle change.')
  return { store, scopeKey: record.scopeKey, attemptId: record.attemptId, intent }
}

async function refreshClaim(st: ModalState, props: LifecycleModalProps): Promise<void> {
  try {
    const claim = await readClaim(props)
    st.ambiguousWritePending = claim !== undefined
    st.claimedAction = claim?.intent?.action
  } catch (caught: unknown) {
    st.ambiguousWritePending = true
    st.statusBanner ??= {
      tone: 'danger',
      headline: 'Could not check for unconfirmed changes',
      detail: caught instanceof Error ? caught.message : String(caught),
    }
  }
}

export function lifecycleDraftFingerprint(doc: WorkbenchDoc): string {
  const wire = currentWireSnapshot(doc)
  return computeSourceFingerprint({
    base: doc.baseFingerprint,
    lifecycle: doc.server.lifecycle,
    wire:
      doc.server.omwObjectName === '' && typeof wire['name'] === 'string'
        ? { ...wire, name: wire['name'].trim() }
        : wire,
  })
}

const draftFingerprint = lifecycleDraftFingerprint

/** Returns the write client's method for `action`, sent through one durable claim per object. */
function durableWrite<A extends gateway.StudioLifecycleAction>(
  props: LifecycleModalProps,
  action: A,
) {
  const { doc } = props
  const secrets = stagedSecrets(props.pendingConnectionSecrets)
  const client =
    doc.family === 'connection' || secrets.length > 0
      ? redactLifecycleClient(props.writeClient, secrets)
      : props.writeClient
  const ticket = props.captureTicket()
  const send = async (...args: readonly unknown[]) => {
    if (action === 'save') {
      const toolsVersion = doc.editable ? doc.toolsVersion : undefined
      if (props.readClient.mode === 'live' && !isVerifiedToolsVersion(toolsVersion)) {
        throw new Error(
          'Cannot save UDO to live JD Edwards until Studio Tools Release version is verified.',
        )
      }
      assertEditableDocPatches(doc)
    }
    if (await readClaim(props)) {
      throw new Error(CLAIM_BLOCKED)
    }
    const out = await gateway.runStudioDurableIntent({
      scopeKey: claimScope(props),
      journalStore: props.journalStore,
      releaseOnTerminal: true,
      admit: () => props.isDocumentTicketCurrent(ticket),
      intent: {
        kind: 'studioLifecycleWrite',
        action,
        udoType: doc.server.udoType,
        omwObjectName: props.claimTargetId ?? doc.server.omwObjectName,
        environment: client.environment,
        draftFingerprint: draftFingerprint(doc),
      },
      transports: {
        studioLifecycle: { client, args, isNotSent: (e) => e instanceof StudioConflictError },
      },
    })
    assert(out.kind === 'studioLifecycleWrite', 'Expected a lifecycle result.')
    return out.result
  }
  return send as unknown as StudioWriteClient[gateway.StudioLifecycleMethods[A]]
}

const LIFECYCLE_AFTER: Partial<Record<gateway.StudioLifecycleAction, string>> = {
  reserve: 'reserved',
  unreserve: 'personal',
  publish: 'pendingApproval',
}

/** Compares with the server, trusting the result only as evidence about the claimed action. */
async function reconcileClaim(
  { action, draftFingerprint: sentDraft }: gateway.StudioLifecycleWriteIntent,
  { doc, readClient }: LifecycleModalProps,
): Promise<AmbiguousWriteReconciliation> {
  const { omwObjectName, udoType, snapshot, lifecycle: before } = doc.server
  const rec = await reconcileAmbiguousStudioWrite(
    readClient,
    udoType,
    omwObjectName,
    { ...toLifecycleEnvelope(doc), rawSnapshot: snapshot },
    currentWireSnapshot(doc),
  )
  const sameDraft = sentDraft === draftFingerprint(doc)
  if (
    rec.status === 'diverged' ||
    rec.status === 'unreachable' ||
    (sameDraft && action === 'save')
  ) {
    return rec
  }
  const after = LIFECYCLE_AFTER[action]
  if (sameDraft && after && [after, before].includes(rec.serverLifecycle ?? '')) {
    const status = rec.serverLifecycle === after ? 'committed' : 'not_committed'
    return { ...rec, status, detail: 'Compared the object status in JD Edwards.' }
  }
  const detail =
    'The saved object cannot show whether this action was applied. Check JD Edwards, then record what you found.'
  return { ...rec, status: 'diverged', detail }
}

type Attestation = 'committed' | 'not_committed'

const UNREADABLE_CLAIM: AmbiguousWriteReconciliation = {
  status: 'diverged',
  detail: 'The local change record is unreadable. Check JD Edwards, then record what you found.',
}

async function resolveClaim(st: ModalState, props: LifecycleModalProps, attested?: Attestation) {
  const claim = await readClaim(props)
  if (!claim) {
    return
  }
  const auto = () => (claim.intent ? reconcileClaim(claim.intent, props) : UNREADABLE_CLAIM)
  const { status, detail } = (st.reconciliation = attested
    ? { status: attested, detail: 'You checked JD Edwards. Reload the object before changing it.' }
    : await auto())
  if (status === 'diverged' || status === 'unreachable') {
    return
  }
  const verdict = status === 'committed' ? 'confirmed' : 'absent'
  const { intent: _intent, ...target } = claim
  if (!(await gateway.reconcileStudioDurableClaim({ ...target, verdict, message: detail }))) {
    throw new Error('The request may still be running. Wait, then check JD Edwards again.')
  }
  props.onClaimResolved?.(verdict)
}

function selectNote(st: ModalState, note?: StudioUdoNote) {
  st.activeNoteSequence = note?.noteSequence
  st.noteDraft = note?.text ?? ''
}

function renderNotesCard(options: {
  readonly st: ModalState
  readonly permissions: lifecycle.LifecyclePermissionMatrix
  readonly onLoadNotes: () => void
  readonly onSaveNote: () => void
  readonly onDeleteNote: (note: StudioUdoNote) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, permissions, onLoadNotes, onSaveNote, onDeleteNote, onRender } = options
  const canLoad = permissions.canInspect && !st.busy
  const { allowed, reason } = permissions.actions.editNotes
  const choose = (note?: StudioUdoNote) => {
    selectNote(st, note)
    onRender()
  }
  function controls(note: StudioUdoNote) {
    const seq = note.noteSequence
    if (seq === undefined || !lifecycle.selectNoteForEdit(st.notes, seq)) {
      return <span mix={mutedText}>Reload the notes to verify the note number.</span>
    }
    const disabled = !canLoad || !st.notesLoaded || !allowed
    const action = { size: 'sm', variant: 'ghost', disabled } as const
    return (
      <div mix={btnRow}>
        <Button {...action} onPress={() => choose(note)}>
          Edit
        </Button>
        <Button {...action} onPress={() => onDeleteNote(note)}>
          Delete
        </Button>
      </div>
    )
  }
  const body = () => (
    <>
      {reason ? <div mix={mutedText}>{reason}</div> : null}
      {st.notesLoaded && st.notes.length > 0 ? null : (
        <div mix={mutedText}>
          {st.notesLoaded ? 'No notes on this object' : 'Notes are not loaded yet'}
        </div>
      )}
      {st.notes.map((note) => (
        <div key={note.noteId} mix={rowBetween}>
          <div mix={mutedText}>
            <strong>{note.author}</strong>
            {note.noteSequence !== undefined ? ` (#${note.noteSequence})` : ''}: {note.text}
          </div>
          {controls(note)}
        </div>
      ))}
      {(allowed || st.ambiguousWritePending) && st.notesLoaded ? (
        <Field
          id="lc-udo-note"
          label={
            st.activeNoteSequence === undefined ? 'New note' : `Edit note #${st.activeNoteSequence}`
          }
          hint="Describe the change for reviewers."
        >
          <div mix={inlineActionRow}>
            <div mix={growField}>
              <TextInput
                id="lc-udo-note"
                value={st.noteDraft}
                disabled={st.busy}
                describedBy="lc-udo-note-hint"
                onChange={(v) => {
                  st.noteDraft = v
                  onRender()
                }}
              />
            </div>
            <Button size="sm" variant="ghost" disabled={st.busy} onPress={() => choose()}>
              New note
            </Button>
            <Button
              size="md"
              variant="secondary"
              title={st.noteDraft.trim() ? undefined : 'Enter a note to save it.'}
              disabled={!allowed || st.busy || st.noteDraft.trim() === ''}
              onPress={onSaveNote}
            >
              Save Note
            </Button>
          </div>
        </Field>
      ) : null}
    </>
  )
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <Button
          size="sm"
          variant="ghost"
          ariaExpanded={st.notesExpanded}
          onPress={() => {
            st.notesExpanded = !st.notesExpanded
            onRender()
          }}
        >
          <Icon name={st.notesExpanded ? 'chevronDown' : 'chevronRight'} size={13} />
          {st.notesLoaded ? `Notes (${st.notes.length})` : 'Notes'}
        </Button>
        {st.notesExpanded ? (
          <Button size="sm" variant="ghost" disabled={!canLoad} onPress={onLoadNotes}>
            {st.notesLoaded ? 'Refresh notes' : 'Load notes'}
          </Button>
        ) : null}
      </div>
      {st.notesExpanded ? body() : null}
    </div>
  )
}

function actionProps(action: lifecycle.LifecyclePermission, busy: boolean, missing?: string) {
  return {
    variant: action.primary ? 'primary' : 'secondary',
    title: action.reason ?? missing,
    disabled: !action.allowed || busy || !!missing,
  } as const
}

function renderPublishAndSaveAsCards(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly permissions: lifecycle.LifecyclePermissionMatrix
  readonly runAction: (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, props, permissions, runAction, onRender } = options
  const { publish, saveAs } = permissions.actions
  const { doc } = props
  const saveAsBlocked = connectionSaveAsBlockReason(doc, props.pendingConnectionSecrets)
  const saveAsHint =
    saveAsBlocked ?? (st.saveAsName.trim() ? undefined : 'Enter a name for the copy.')
  const publishHint = st.approverNote.trim() ? undefined : 'Enter a note for the approver.'
  const id = workbenchDocumentIdentity(doc)
  const envelope = toLifecycleEnvelope(doc)
  const project = st.omwProject.trim() || undefined
  const outgoingMetaData = doc.family === 'orchestration' ? undefined : currentWireSnapshot(doc)
  return (
    <>
      <div mix={cardBox}>
        <div mix={subTitle}>Request publication</div>
        <Field
          id="lc-approver-note"
          label="Note to approver"
          hint="Tell the approver what changed and what you tested"
        >
          <div mix={inlineActionRow}>
            <div mix={growField}>
              <TextInput
                id="lc-approver-note"
                value={st.approverNote}
                disabled={!publish.allowed || st.busy}
                describedBy="lc-approver-note-hint"
                onChange={(v) => {
                  st.approverNote = v
                  onRender()
                }}
              />
            </div>
            <Button
              size="md"
              {...actionProps(publish, st.busy, publishHint)}
              onPress={() =>
                runAction('publish', () =>
                  durableWrite(props, 'publish')(id.udoType, envelope, st.approverNote, project),
                )
              }
            >
              Request publication
            </Button>
          </div>
        </Field>
        {renderPublishBlocker(publish.reason)}
      </div>

      <div mix={cardBox}>
        <div mix={subTitle}>Save as a new copy</div>
        <Field id="lc-saveas-name" label="New name">
          <div mix={inlineActionRow}>
            <div mix={growField}>
              <TextInput
                id="lc-saveas-name"
                value={st.saveAsName}
                disabled={!saveAs.allowed || st.busy}
                onChange={(v) => {
                  st.saveAsName = v
                  onRender()
                }}
              />
            </div>
            <Button
              size="md"
              {...actionProps(saveAs, st.busy, saveAsHint)}
              onPress={() =>
                runAction('saveAs', () => {
                  if (doc.family !== 'orchestration') {
                    assertComponentExportAllowed(
                      doc.family,
                      currentWireSnapshot(doc),
                      props.pendingConnectionSecrets,
                    )
                  }
                  return durableWrite(
                    props,
                    'saveAs',
                  )({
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
                  })
                })
              }
            >
              Save as a copy
            </Button>
          </div>
        </Field>
        {saveAs.reason ? <div mix={mutedText}>{saveAs.reason}</div> : null}
      </div>
    </>
  )
}

const PUBLISH_GRANT_HINT = ' The grant is a UDO security record in F00950W.'

/** Why publication is blocked. Missing UDO authority is a banner that names where the grant lives. */
function renderPublishBlocker(reason: string | undefined): RemixNode {
  if (!reason?.includes('publish authority')) {
    return reason ? <div mix={mutedText}>{reason}</div> : null
  }
  return <Banner tone="warning" headline={`${reason}${PUBLISH_GRANT_HINT}`} />
}

const actionLabels = (env: string): Record<gateway.StudioLifecycleAction, string> => ({
  reserve: 'Reserve',
  unreserve: 'Unreserve',
  save: `Save to ${env}`,
  saveAs: 'Save as a copy',
  publish: 'Request publication',
  updateNote: 'Save Note',
  deleteNote: 'Delete note',
})

function renderAmbiguousReconcileCards(
  st: ModalState,
  env: string,
  onReconcile: (attested?: Attestation) => void,
): RemixNode {
  const action = st.claimedAction ? actionLabels(env)[st.claimedAction] : 'Unknown'
  return (
    <>
      {st.ambiguousWritePending ? (
        <div mix={cardBox}>
          <Banner
            tone="warning"
            headline="Ambiguous write outcome — do not auto-retry"
            guidance={`Unconfirmed action: ${action}. Reconcile with the server or check JD Edwards before making other changes.`}
          />
          <div mix={btnRow}>
            <Button size="sm" variant="primary" disabled={st.busy} onPress={() => onReconcile()}>
              Reconcile with Server
            </Button>
            <Button size="sm" disabled={st.busy} onPress={() => onReconcile('committed')}>
              I checked JD Edwards: change applied
            </Button>
            <Button size="sm" disabled={st.busy} onPress={() => onReconcile('not_committed')}>
              I checked JD Edwards: change not applied
            </Button>
          </div>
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
  pendingSecrets?: readonly ConnectionSecretReplacement[],
): { readonly metaData?: Readonly<Record<string, unknown>>; readonly tokenProjectName?: string } {
  const project = st.omwProject.trim() || undefined
  const outgoingMetaData = resolveNonOrchMetaData(doc, pendingSecrets)
  return {
    ...(outgoingMetaData !== undefined ? { metaData: outgoingMetaData } : {}),
    ...(project !== undefined ? { tokenProjectName: project } : {}),
  }
}

function renderProjectField(st: ModalState, onRender: () => void) {
  return (
    <TextField
      id="omw-project"
      label="Project"
      value={st.omwProject}
      onChange={(v) => {
        st.omwProject = v
        onRender()
      }}
    />
  )
}

function renderLifecycleActionsTab(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly runAction: (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => void
  readonly onReconcile: (attested?: Attestation) => void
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
  const permissions = modalPermissions(st, props)
  const { reserve, save, unreserve } = permissions.actions
  const canWrite = Object.values(permissions.actions).some((action) => action.allowed)
  const reason = reserve.primary ? reserve.reason : save.reason
  const project = st.omwProject.trim() || undefined
  const saveOpts = () => buildSaveUdoOptions(st, doc, props.pendingConnectionSecrets)
  return (
    <div mix={stackCol}>
      {reason ? <Banner tone="warning" headline={reason} /> : null}
      {isReadOnlyFamily ? (
        <Banner
          tone="warning"
          headline="This component is for inspection only"
          guidance="You can view this component, but you can’t reserve, save, copy or publish it."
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
                ? `Writes allowed (${props.writeClient.environment})`
                : `Read-only (${props.writeClient.environment})`
            }
          />
        </div>
        {!envAllowsWrite ? (
          <div mix={readOnlyNote}>
            {props.writeClient.environment} is read-only. Switch to Sandbox or a DV environment to
            reserve, save, copy, or publish UDOs — use the <strong>Promotion checklist</strong>,{' '}
            <strong>Compare environments</strong>, or <strong>Import diff</strong> tabs above for
            promotion handoff.
          </div>
        ) : null}
        <div mix={mutedText} title={`Snapshot ${id.baseFingerprint}`}>
          Current lifecycle: <strong>{formatLifecycleLabel(id.lifecycle)}</strong>
        </div>
        {renderProjectField(st, onRender)}
        <div mix={btnRow}>
          <Button
            size="sm"
            {...actionProps(reserve, st.busy)}
            onPress={() =>
              runAction('reserve', () =>
                durableWrite(props, 'reserve')(id.udoType, envelope, project),
              )
            }
          >
            Reserve
          </Button>
          <Button
            size="sm"
            {...actionProps(save, st.busy)}
            onPress={() =>
              runAction('save', () =>
                durableWrite(props, 'save')(id.udoType, envelope, id.udoSubtype, saveOpts()),
              )
            }
          >
            {actionLabels(props.writeClient.environment).save}
          </Button>
          <Button
            size="sm"
            {...actionProps(unreserve, st.busy)}
            onPress={() =>
              runAction('unreserve', () =>
                durableWrite(props, 'unreserve')(id.udoType, envelope, project),
              )
            }
          >
            Unreserve
          </Button>
        </div>
      </div>

      {renderAmbiguousReconcileCards(st, props.writeClient.environment, onReconcile)}
      {renderPublishAndSaveAsCards({ st, props, permissions, runAction, onRender })}
      {renderNotesCard({ st, permissions, onLoadNotes, onSaveNote, onDeleteNote, onRender })}
    </div>
  )
}

const CHECK_BADGE: Record<OmwApprovalCheck['status'], Badge> = {
  pass: ['success', 'checkCircle', 'Ready'],
  action: ['warning', 'alert', 'Action needed'],
  confirm: ['info', 'info', 'Confirm in EnterpriseOne'],
}

function checklistRow(
  key: string,
  title: string,
  detail: string,
  [tone, icon, label]: Badge,
  items: readonly string[] = [],
): RemixNode {
  return (
    <li key={key}>
      <div mix={rowBetween}>
        <span mix={checkText}>
          <span>{title}</span>
          <span mix={mutedText}>{detail}</span>
        </span>
        <StatusBadge tone={tone} icon={icon} label={label} />
      </div>
      {items.length > 0 ? (
        <ul mix={checkItems}>
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

function checklistSection(name: string, rows: RemixNode[], counted = false): RemixNode {
  return (
    <section aria-label={name} mix={cardBox}>
      <div mix={subTitle}>{counted ? `${name} (${rows.length})` : name}</div>
      {rows.length > 0 ? <ul mix={entryList}>{rows}</ul> : <div mix={mutedText}>None</div>}
    </section>
  )
}

const COPY_OUTCOME = { copied: 'Copied', failed: 'Copy failed' } as const

/** A failed copy shows the checklist text, so it can still be selected and copied by hand. */
function CopyChecklistButton(handle: Handle<{ readonly markdown: string }>) {
  let last: { readonly text: string; readonly copied: boolean } | undefined
  const copy = async (text: string) => {
    // Pages served without HTTPS have no clipboard.
    const clipboard: Clipboard | undefined = navigator.clipboard
    const copied = await clipboard?.writeText(text).then(
      () => true,
      () => false,
    )
    last = { text, copied: copied === true }
    if (!handle.signal.aborted) {
      void handle.update()
    }
  }
  return () => {
    const { markdown } = handle.props
    // An outcome belongs to the text it copied; an edited checklist offers the copy again.
    const copied = last?.text === markdown ? last.copied : undefined
    const failed = copied === false
    return (
      <>
        <Button size="sm" variant="secondary" onPress={() => void copy(markdown)}>
          {copied === undefined ? 'Copy checklist' : COPY_OUTCOME[failed ? 'failed' : 'copied']}
        </Button>
        {failed ? <pre mix={codePre}>{markdown}</pre> : null}
      </>
    )
  }
}

function renderOmwTab(st: ModalState, props: LifecycleModalProps, onRender: () => void): RemixNode {
  const checklist = buildOmwPromotionChecklist({
    draft: toLifecycleEnvelope(props.doc),
    original: toBaselineLifecycleEnvelope(props.doc),
    dependencies: props.dependencies,
    usages: props.usages,
    canvasAttention: props.canvasAttention,
    sourceEnvironment: props.writeClient.environment,
    sourceMode: props.readClient.mode,
    targetEnvironment: st.targetEnv,
    omwProject: st.omwProject,
  })
  const route = `${checklist.sourceEnvironment} → ${checklist.targetEnvironment}`
  return (
    <div mix={stackCol}>
      <div mix={fieldGrid}>
        {renderProjectField(st, onRender)}
        <TextField
          id="omw-target-env"
          label="Target environment"
          value={st.targetEnv}
          onChange={(v) => {
            st.targetEnv = v
            onRender()
          }}
        />
      </div>
      <div mix={rowBetween}>
        <strong>Approval readiness</strong>
        <div mix={btnRow}>
          <StatusBadge
            tone={checklist.readyForOmwSubmission ? 'success' : 'warning'}
            icon={checklist.readyForOmwSubmission ? 'checkCircle' : 'alert'}
            label={checklist.readyForOmwSubmission ? 'Ready for approval' : 'Action needed'}
          />
          <CopyChecklistButton markdown={checklist.markdownSummary} />
        </div>
      </div>
      <section aria-label="Route and project" mix={cardBox}>
        <div mix={subTitle}>Route and project</div>
        <div mix={btnRow}>
          <strong>{route}</strong>
          <span mix={mutedText}>
            Project <code mix={monoChip}>{checklist.omwProject}</code>
          </span>
          <span mix={mutedText}>
            Snapshot <code mix={monoChip}>{checklist.sourceFingerprint}</code>
          </span>
        </div>
      </section>
      {checklistSection(
        'Approval checks',
        checklist.approvalChecks.map((c) =>
          checklistRow(c.label, c.label, c.detail, CHECK_BADGE[c.status], c.items),
        ),
      )}
      {checklistSection(
        'Changes',
        checklist.changeSummary.map((change, index) => (
          <li key={index} mix={mutedText}>
            {change}
          </li>
        )),
      )}
      {checklistSection(
        'Dependent UDOs',
        checklist.dependencies.map((d) =>
          checklistRow(
            d.omwObjectName,
            d.name,
            `${d.omwObjectName} · ${d.udoType}${d.requiresJointApproval ? ' · Approve in the same project' : ''}`,
            d.requiresJointApproval
              ? ['warning', 'alert', formatLifecycleLabel(d.lifecycle)]
              : ['success', 'checkCircle', formatLifecycleLabel(d.lifecycle)],
          ),
        ),
        true,
      )}
      {checklistSection(
        'Impacted Rondo apps',
        checklist.impactedStacks.map((u) =>
          checklistRow(
            `${u.stackId}:${u.bindingKey}`,
            u.stackTitle,
            stackKind(u.targets),
            u.driftWarnings.length > 0
              ? ['warning', 'alert', 'Contract drift']
              : ['success', 'checkCircle', 'Contract matches'],
            u.driftWarnings,
          ),
        ),
        true,
      )}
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
        label="Staged UDO metadata JSON (dry-run diff preview)"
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
        Preview import diff
      </Button>
      {st.importPreview ? (
        <div mix={cardBox}>
          <div mix={rowBetween}>
            <strong>Dry-run preview</strong>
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

type Badge = readonly [Tone, IconName, string]

function envStatusBadge(status: EnvUdoDiffStatus, targetEnv: string): Badge {
  switch (status) {
    case 'identical':
      return ['success', 'check', 'Identical']
    case 'modified':
      return ['warning', 'pencil', 'Modified']
    case 'unverified':
      return ['danger', 'xCircle', 'Unverified']
    case 'missing_in_target':
      return ['info', 'plus', `Not in ${targetEnv} yet`]
    case 'missing_in_source':
      return ['danger', 'minusCircle', `Only in ${targetEnv}`]
  }
}

function readinessStatus(report: EnvComparisonReport, sample: boolean): RemixNode {
  if (sample) {
    const label = 'Sample comparison — not promotion evidence'
    return <StatusBadge tone="neutral" icon="info" label={label} />
  }
  return report.readyToPromote ? (
    <StatusBadge
      tone="success"
      icon="checkCircle"
      label={`Ready to promote (${report.entries.length} UDOs)`}
    />
  ) : (
    <StatusBadge tone="danger" icon="xCircle" label="Promotion blocked by hazards" />
  )
}

/** A sample client has no server address; the badge beside this label names the sample. */
const connectionLabel = (client: StudioReadClient, lead: string) =>
  client.mode === 'offline' ? lead : `${lead} · ${client.endpoint}`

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

function downloadCncDiffMarkdown(report: EnvComparisonReport): void {
  try {
    const bytes = new TextEncoder().encode(formatCncCompareReportMarkdown(report))
    const url = URL.createObjectURL(new Blob([bytes], { type: 'text/markdown' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `cnc-diff-${report.rootOmwObjectName.toLowerCase()}-${report.sourceEnv.toLowerCase()}-to-${report.targetEnv.toLowerCase()}.md`
    document.body.append(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  } catch {
    // Non-DOM test environments safely ignore blob downloads.
  }
}

const PROVENANCE_BADGE: Record<EnvCompareProvenance, Badge> = {
  'live-ais': ['success', 'lock', 'Live AIS'],
  snapshot: ['info', 'file', 'Snapshot'],
  'offline-sample': ['warning', 'alert', 'Offline sample'],
}
const LIVE_SRC_OPTS = [
  { value: 'live-ais' as const, label: 'Live AIS' },
  { value: 'snapshot' as const, label: 'Snapshot' },
] as const
const OFFLINE_SRC_OPTS = [
  { value: 'offline-sample' as const, label: 'Offline sample' },
  ...LIVE_SRC_OPTS,
] as const
const LIVE_FIELDS = [
  ['lc-live-endpoint', 'endpoint', 'Target AIS server URL', 'HTTPS target AIS endpoint.'],
  ['lc-live-env', 'env', 'Target environment', 'Environment code (JPY920 or JPD920).'],
  ['lc-live-user', 'user', 'EnterpriseOne user ID', 'Read-only target user ID.'],
] as const

const SOURCE_FIELDS = [
  ['lc-source-endpoint', 'endpoint', 'Source AIS server URL', 'HTTPS source AIS endpoint.'],
  ['lc-source-env', 'env', 'Source environment', 'Enter the EnterpriseOne environment code.'],
  ['lc-source-user', 'user', 'EnterpriseOne user ID', 'Read-only source user ID.'],
] as const

const injectedTarget = (st: ModalState, props: LifecycleModalProps) =>
  st.liveForm.injected !== '' && st.liveForm.injected !== '__custom__'
    ? props.targetEnvClients?.[st.liveForm.injected]
    : undefined

function renderLiveLogin(
  st: ModalState,
  f: LiveForm,
  onConnect: () => void,
  onRender: () => void,
): RemixNode {
  const source = f === st.sourceForm
  const fields = source ? SOURCE_FIELDS : LIVE_FIELDS
  const prefix = source ? 'lc-source-' : 'lc-live-'
  const connectLabel = source ? 'Connect source read-only' : 'Connect read-only'
  const isTok = f.auth === 'token'
  const ready =
    fields.every(([, key]) => f[key].trim() !== '') &&
    (isTok ? f.secret.trim() !== '' : f.secret !== '')
  return (
    <div mix={stackCol}>
      <SegmentedControl<'credentials' | 'token'>
        ariaLabel={source ? 'Source AIS authentication method' : 'Target AIS authentication method'}
        size="sm"
        value={f.auth}
        options={[
          { value: 'credentials', label: 'AIS login' },
          { value: 'token', label: 'Pre-issued token' },
        ]}
        onChange={(auth) => {
          f.auth = auth
          f.secret = ''
          st.statusBanner = undefined
          onRender()
        }}
      />
      <div mix={fieldGrid}>
        {fields.map(([id, key, label, hint]) => (
          <TextField
            key={id}
            id={id}
            label={label}
            hint={hint}
            value={f[key]}
            onChange={(v) => {
              f[key] = v
              onRender()
            }}
          />
        ))}
        <TextField
          id={prefix + (isTok ? 'token' : 'password')}
          type="password"
          label={isTok ? 'Pre-issued AIS token' : 'Password'}
          hint="Cleared from memory immediately after connecting."
          value={f.secret}
          onChange={(v) => {
            f.secret = v
            onRender()
          }}
        />
      </div>
      <div mix={btnRow}>
        <Button size="sm" variant="secondary" disabled={st.busy || !ready} onPress={onConnect}>
          {st.busy ? 'Connecting…' : connectLabel}
        </Button>
      </div>
    </div>
  )
}

function renderCompareTarget(
  st: ModalState,
  props: LifecycleModalProps,
  live: LiveHandlers,
  onRender: () => void,
): RemixNode {
  if (st.compareSource === 'snapshot') {
    return (
      <TextAreaField
        id="lc-compare-snapshot-json"
        label="Target snapshot or promotion manifest JSON"
        hint="Paste a { environment, objects } bundle or OMW promotion manifest with rollbackSnapshots."
        rows={5}
        value={st.snapshotJson}
        onChange={(v) => {
          st.snapshotJson = v
          onRender()
        }}
      />
    )
  }
  if (st.compareSource === 'offline-sample') {
    return (
      <div mix={rowBetween}>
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
      </div>
    )
  }
  const onDisconnect = () => live.disconnect(st.liveForm)
  const onConnect = () => live.connect(st.liveForm)
  const keys = Object.keys(props.targetEnvClients ?? {})
  const injected = injectedTarget(st, props)
  const active = injected ?? st.liveForm.connection?.client
  const sample = active?.mode === 'offline'
  const [tone, icon] = PROVENANCE_BADGE[sample ? 'offline-sample' : 'live-ais']
  return (
    <div mix={stackCol}>
      {keys.length > 0 ? (
        <SelectField
          id="lc-compare-injected-target"
          label="Connected target environment"
          hint="Select a pre-connected read-only target environment or connect to another AIS server."
          value={st.liveForm.injected}
          options={[
            ...keys.map((k) => ({ value: k, label: k })),
            { value: '__custom__', label: 'Connect to another AIS server' },
          ]}
          onChange={(v) => {
            st.liveForm.injected = v
            st.statusBanner = undefined
            onRender()
          }}
        />
      ) : null}
      {active ? (
        <div mix={rowBetween}>
          <div mix={btnRow}>
            <StatusBadge
              tone={tone}
              icon={icon}
              label={`${sample ? 'Offline sample' : 'Connected read-only'}: ${active.environment}`}
            />
            <span mix={mutedText}>{connectionLabel(active, active.username)}</span>
          </div>
          {!injected ? (
            <Button size="sm" variant="ghost" disabled={st.busy} onPress={onDisconnect}>
              Disconnect
            </Button>
          ) : null}
        </div>
      ) : (
        renderLiveLogin(st, st.liveForm, onConnect, onRender)
      )}
    </div>
  )
}

/** Names what the comparison reads: the chosen sample, the connected target or a snapshot. */
function compareLabel(st: ModalState, props: LifecycleModalProps): string {
  if (st.compareSource === 'snapshot') {
    return 'Compare with snapshot'
  }
  const live = injectedTarget(st, props) ?? st.liveForm.connection?.client
  const env = st.compareSource === 'offline-sample' ? st.compareTargetEnv : live?.environment
  return env ? `Compare with ${env}` : 'Compare with target'
}

function selectedSource(st: ModalState, props: LifecycleModalProps) {
  return st.sourceForm ? st.sourceForm.connection?.client : props.readClient
}

function renderCompareSource(
  st: ModalState,
  props: LifecycleModalProps,
  live: LiveHandlers,
  render: () => void,
) {
  const form = st.sourceForm
  const source = selectedSource(st, props)
  const env = props.readClient.environment
  const toggle = () => {
    if (form?.connection) {
      live.disconnect(form)
      return
    }
    if (!form && st.compareSource === 'offline-sample') {
      st.compareSource = 'live-ais'
    }
    st.sourceForm = form
      ? undefined
      : { auth: 'credentials', endpoint: '', env, user: '', secret: '' }
    render()
  }
  const label = form ? 'Use active session' : 'Use another source'
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <strong>Source connection</strong>
        {source?.mode === 'offline' ? (
          <StatusBadge tone="warning" icon="alert" label="Offline sample" />
        ) : null}
        {source ? <span>{connectionLabel(source, source.environment)}</span> : null}
        <Button size="sm" variant="secondary" disabled={st.busy} onPress={toggle}>
          {form?.connection ? 'Disconnect source' : label}
        </Button>
      </div>
      {form && !source ? renderLiveLogin(st, form, () => live.connect(form), render) : null}
    </div>
  )
}

function renderCompareEntries(st: ModalState, report: EnvComparisonReport, onRender: () => void) {
  const { entries, sourceEnv, targetEnv } = report
  const count = (status: EnvUdoDiffStatus) => entries.filter((e) => e.status === status).length
  const identical = count('identical')
  const onlyTarget = count('missing_in_source')
  const unverified = count('unverified')
  const changed = entries.length - identical - onlyTarget - unverified
  return (
    <>
      <div mix={rowBetween}>
        <strong>{`${sourceEnv} → ${targetEnv} · ${changed} changed · ${identical} identical · ${onlyTarget} only in ${targetEnv}${unverified ? ` · ${unverified} unverified` : ''}`}</strong>
        <SwitchField
          label="Show changed only"
          checked={st.changedOnly}
          onChange={(checked) => {
            st.changedOnly = checked
            onRender()
          }}
        />
      </div>
      <ul aria-label="Compared objects" mix={entryList}>
        {entries
          .filter((entry) => !st.changedOnly || entry.status !== 'identical')
          .map((entry) => {
            const [tone, icon, label] = envStatusBadge(entry.status, targetEnv)
            return (
              <li key={entry.omwObjectName}>
                <div>
                  <div mix={rowBetween}>
                    <span>
                      <strong>{entry.name}</strong>{' '}
                      <code mix={monoChip}>{entry.omwObjectName}</code>
                    </span>
                    <StatusBadge tone={tone} icon={icon} label={label} />
                  </div>
                  {entry.fieldDiffs.length > 0 ? (
                    <table mix={diffTable}>
                      <thead>
                        <tr>
                          {['Change', sourceEnv, targetEnv].map((heading, column) => (
                            <th key={column} scope="col">
                              {heading}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {entry.fieldDiffs.map((diff, idx) => (
                          <tr key={`${diff.path}-${idx}`}>
                            <td title={diff.path}>{diff.summary}</td>
                            <td>{diff.after ?? '—'}</td>
                            <td>{diff.before ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}
                </div>
              </li>
            )
          })}
      </ul>
    </>
  )
}

const manifestLabel = {
  ready: 'Download promotion manifest + rollback',
  withheld: 'Promotion manifest withheld',
}

function renderEnvCompareTab(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly live: LiveHandlers
  readonly onRunCompare: () => void
  readonly onRender: () => void
}): RemixNode {
  const { st, props, live, onRunCompare } = options
  const onRender = () => {
    st.comparisonRevision += 1
    st.envCompareReport = undefined
    st.statusBanner = undefined
    options.onRender()
  }
  const report = st.envCompareReport
  const pair = st.compared
  const prov = pair && PROVENANCE_BADGE[pair.provenance]
  const sample = pair?.provenance === 'offline-sample'
  return (
    <div mix={stackCol}>
      {renderCompareSource(st, props, live, onRender)}
      <div mix={cardBox}>
        <div mix={rowBetween}>
          <strong>Target connection</strong>
          <SegmentedControl<EnvCompareProvenance>
            ariaLabel="Comparison target source"
            size="sm"
            value={st.compareSource}
            options={
              props.readClient.mode === 'live' || st.sourceForm ? LIVE_SRC_OPTS : OFFLINE_SRC_OPTS
            }
            onChange={(next) => {
              st.compareSource = next
              st.statusBanner = undefined
              onRender()
            }}
          />
        </div>
        {renderCompareTarget(st, props, live, onRender)}
        <div mix={rowBetween}>
          <div mix={btnRow}>
            <TextField
              id="lc-compare-depth"
              label="Dependency depth cap"
              value={String(st.compareMaxDepth)}
              onChange={(raw) => {
                const parsed = Number.parseInt(raw, 10)
                if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 16) {
                  st.compareMaxDepth = parsed
                  onRender()
                }
              }}
            />
            <SwitchField
              label="Strict target readiness"
              checked={st.compareStrictReadiness}
              onChange={(checked) => {
                st.compareStrictReadiness = checked
                onRender()
              }}
            />
          </div>
          <Button size="sm" variant="primary" disabled={st.busy} onPress={onRunCompare}>
            {st.busy ? 'Comparing…' : compareLabel(st, props)}
          </Button>
        </div>
      </div>

      {report && pair ? (
        <div mix={cardBox}>
          <header aria-label="Comparison report" mix={rowBetween}>
            <div mix={btnRow}>
              {sample ? null : <strong>{`${pair.sourceSummary} → ${pair.targetSummary}`}</strong>}
              {readinessStatus(report, sample)}
              {prov && !sample ? (
                <StatusBadge tone={prov[0]} icon={prov[1]} label={prov[2]} />
              ) : null}
            </div>
            <div mix={btnRow}>
              <Button
                size="sm"
                variant="secondary"
                disabled={sample}
                onPress={() => downloadCncDiffMarkdown(report)}
              >
                Download CNC diff (.md)
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={sample || report.manifest.status !== 'ready'}
                onPress={() => downloadManifestJson(report)}
              >
                {manifestLabel[report.manifest.status]}
              </Button>
            </div>
          </header>

          {report.hazards.map((h, idx) => (
            <Banner
              key={`${h.code}-${idx}`}
              tone={h.severity === 'error' ? 'danger' : 'warning'}
              headline={`${h.code} · ${h.udoName}`}
              guidance={h.message}
            />
          ))}

          {renderCompareEntries(st, report, options.onRender)}
        </div>
      ) : null}
    </div>
  )
}

function renderModalTabContent(options: {
  readonly st: ModalState
  readonly props: LifecycleModalProps
  readonly runAction: (action: LifecycleWriteAction, task: () => Promise<StudioWriteResult>) => void
  readonly onReconcile: (attested?: Attestation) => void
  readonly onLoadNotes: () => void
  readonly onSaveNote: () => void
  readonly onDeleteNote: (note: StudioUdoNote) => void
  readonly live: LiveHandlers
  readonly onRunCompare: () => void
  readonly onRender: () => void
}): RemixNode {
  switch (options.st.tab) {
    case 'lifecycle':
      return renderLifecycleActionsTab(options)
    case 'omw':
      return renderOmwTab(options.st, options.props, options.onRender)
    case 'compare':
      return renderEnvCompareTab(options)
    case 'studioZip':
      return <NativeZipTransferPanel {...options.props} />
    case 'stageImport':
      return renderImportTab(options.st, options.props, options.onRender)
  }
}

function createInitialModalState(props: LifecycleModalProps): ModalState {
  const id = workbenchDocumentIdentity(props.doc)
  return {
    tab: props.initialTab ?? 'lifecycle',
    busy: false,
    omwProject: `PRJ_${id.productCode}_ORCH`,
    targetEnv: 'JPY920',
    compareSource: props.readClient.mode === 'live' ? 'live-ais' : 'offline-sample',
    compareTargetEnv: 'JPY920',
    compareMaxDepth: 4,
    compareStrictReadiness: false,
    comparisonRevision: 0,
    changedOnly: false,
    liveForm: {
      auth: 'credentials',
      endpoint: '',
      env: 'JPY920',
      user: props.readClient.mode === 'live' ? props.readClient.username : '',
      secret: '',
      injected: Object.keys(props.targetEnvClients ?? {})[0] ?? '',
    },
    snapshotJson: '',
    approverNote: '',
    saveAsName: `${id.name}_V2`,
    notes: [],
    notesExpanded: false,
    notesLoaded: false,
    noteDraft: '',
    importJson: '{}',
    ambiguousWritePending: false,
  }
}

function noteContext(
  st: ModalState,
  onRender: () => void,
  props: LifecycleModalProps,
  seq?: number,
  deleting = false,
) {
  if (st.busy || !st.notesLoaded || !modalPermissions(st, props).actions.editNotes.allowed) {
    return undefined
  }
  try {
    const context = lifecycle.buildNoteMutationContext(st.notes, {
      ...workbenchDocumentIdentity(props.doc),
      tokenProjectName: st.omwProject,
      ...(seq === undefined
        ? { kind: 'create' }
        : { kind: deleting ? 'delete' : 'edit', noteSequence: seq }),
    })
    st.statusBanner = undefined
    const { noteSequence: _, ...offlineCreate } = context
    return seq === undefined && props.readClient.mode === 'offline' ? offlineCreate : context
  } catch (caught) {
    st.statusBanner = {
      tone: 'danger',
      headline: 'Could not select a note number',
      detail: caught instanceof Error ? caught.message : String(caught),
    }
    onRender()
    return undefined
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
      st.notesLoaded = false
      st.statusBanner = undefined
      onRender()
      void props.writeClient
        .getNotes(id.udoType, id.omwObjectName)
        .then((notes) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.notes = notes
          st.notesLoaded = true
          selectNote(st)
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
      const seq = st.activeNoteSequence
      const ctx = noteContext(st, onRender, props, seq)
      if (!ctx) {
        return
      }
      const ticket = props.captureTicket()
      const id = workbenchDocumentIdentity(props.doc)
      st.busy = true
      onRender()
      void durableWrite(props, 'updateNote')(id.udoType, id.omwObjectName, text, ctx)
        .then((saved) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.notes =
            seq === undefined
              ? [...st.notes, saved]
              : st.notes.map((n) => (n.noteSequence === seq ? saved : n))
          selectNote(st)
        })
        .catch((caught: unknown) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.statusBanner = {
            tone: 'danger',
            headline:
              caught instanceof OutcomeUnknownError
                ? 'Note update is unconfirmed. Check JD Edwards before trying again.'
                : 'Could not save the note',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .then(() => refreshClaim(st, props))
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
    onDeleteNote: (note: StudioUdoNote) => {
      const props = getProps()
      const ctx =
        note.noteSequence === undefined
          ? undefined
          : noteContext(st, onRender, props, note.noteSequence, true)
      if (!ctx) {
        return
      }
      const ticket = props.captureTicket()
      const id = workbenchDocumentIdentity(props.doc)
      st.busy = true
      onRender()
      void durableWrite(props, 'deleteNote')(id.udoType, id.omwObjectName, ctx)
        .then(() => {
          if (!isCurrent(ticket)) {
            return
          }
          st.notes = st.notes.filter((n) => n.noteSequence !== note.noteSequence)
          if (st.activeNoteSequence === note.noteSequence) {
            selectNote(st)
          }
        })
        .catch((caught: unknown) => {
          if (!isCurrent(ticket)) {
            return
          }
          st.statusBanner = {
            tone: 'danger',
            headline:
              caught instanceof OutcomeUnknownError
                ? 'Note deletion is unconfirmed. Check JD Edwards before trying again.'
                : 'Could not delete the note',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .then(() => refreshClaim(st, props))
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
  }
}

function resolveTarget(st: ModalState, props: LifecycleModalProps) {
  if (st.compareSource === 'snapshot') {
    const targetClient = createSnapshotTargetEnvClient(st.snapshotJson)
    return { targetClient, targetEndpoint: targetClient, targetSource: st.compareSource }
  }
  const targetClient =
    st.compareSource === 'offline-sample'
      ? createOfflineTargetEnvClient(st.compareTargetEnv)
      : (injectedTarget(st, props) ?? st.liveForm.connection?.client)
  const targetSource: EnvCompareProvenance =
    targetClient?.mode === 'offline' ? 'offline-sample' : st.compareSource
  return { targetClient, targetEndpoint: targetClient?.endpoint, targetSource }
}

function assertConfirmedCompareConnections(
  st: ModalState,
  targetSource: EnvCompareProvenance,
  props: LifecycleModalProps,
): void {
  if (st.sourceForm?.connection && st.sourceForm.connection.environmentConfirmed !== true) {
    throw new Error(
      'Source AIS environment was not confirmed by JD Edwards. Sign in with AIS credentials instead of a pre-issued token before comparing environments.',
    )
  }
  const hasUnconfirmedTarget =
    targetSource === 'live-ais' &&
    injectedTarget(st, props) === undefined &&
    st.liveForm.connection !== undefined &&
    st.liveForm.connection.environmentConfirmed !== true
  if (hasUnconfirmedTarget) {
    throw new Error(
      'Target AIS environment was not confirmed by JD Edwards. Sign in with AIS credentials instead of a pre-issued token before comparing environments.',
    )
  }
}

function resolveComparison(st: ModalState, props: LifecycleModalProps) {
  const sourceClient = selectedSource(st, props)
  const { targetClient, targetEndpoint, targetSource } = resolveTarget(st, props)
  assertConfirmedCompareConnections(st, targetSource, props)
  const pair = validateLiveCompareEndpoints({
    sourceMode: sourceClient?.mode ?? props.readClient.mode,
    sourceEndpoint: sourceClient?.endpoint,
    sourceEnvironment: sourceClient?.environment ?? st.sourceForm?.env,
    targetSource,
    targetEndpoint,
    targetEnvironment: targetClient?.environment ?? st.liveForm.env,
  })
  if (!pair.ok) {
    throw new Error(pair.reason)
  }
  assert(sourceClient && targetClient, 'Expected both validated comparison clients.')
  return { pair, sourceClient, targetClient }
}

function releaseConnection(conn: LiveTargetEnvConnection, props: LifecycleModalProps) {
  void conn.disconnect().catch(props.onDisconnectError ?? globalThis.reportError)
}

type LiveHandlers = ReturnType<typeof createLiveCompareHandlers>

function createLiveCompareHandlers(
  st: ModalState,
  getProps: () => LifecycleModalProps,
  isCurrent: (ticket: WorkbenchAsyncTicket) => boolean,
  onRender: () => void,
) {
  const runLive = <T extends LiveTargetEnvConnection | void>(
    headline: string,
    task: () => Promise<T>,
    onOk: (v: T) => void,
  ) => {
    const ticket = getProps().captureTicket()
    st.envCompareReport = undefined
    st.busy = true
    st.statusBanner = undefined
    onRender()
    void task()
      .then((v) => {
        if (isCurrent(ticket)) {
          onOk(v)
        } else if (v) {
          releaseConnection(v, getProps())
        }
      })
      .catch((e: unknown) => {
        if (isCurrent(ticket)) {
          st.statusBanner = {
            tone: 'danger',
            headline,
            detail: e instanceof Error ? e.message : String(e),
          }
        }
      })
      .finally(() => {
        if (isCurrent(ticket)) {
          st.busy = false
          onRender()
        }
      })
  }
  return {
    connect(f: LiveForm) {
      const side = f === st.liveForm ? 'target' : 'source'
      const base = { endpoint: f.endpoint, environment: f.env, username: f.user }
      const opts =
        f.auth === 'token' ? { ...base, token: f.secret } : { ...base, password: f.secret }
      f.secret = ''
      runLive(
        `Could not connect to ${side} AIS server`,
        () => connectLiveTargetEnvClient(opts),
        (conn) => {
          f.connection = conn
        },
      )
    },
    disconnect(f: LiveForm) {
      const conn = f.connection
      if (conn) {
        runLive(
          'Could not disconnect the AIS session',
          () => conn.disconnect(),
          () => {
            f.connection = undefined
          },
        )
      }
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
      if (st.busy || !modalPermissions(st, props).actions[action].allowed) {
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
          const currentProps = getProps()
          if (!currentProps.isDocumentTicketCurrent(ticket)) {
            return
          }
          // Reconcile confirmed Save/SaveAs replies even if the modal closed mid-flight.
          currentProps.onAppliedWrite(res, action, ticket, submittedSnapshot, submittedPatches)
          if (!isCurrent(ticket)) {
            return
          }
          st.ambiguousWritePending = false
          st.statusBanner = {
            tone: 'success',
            headline: res.message,
            detail: `Lifecycle: ${formatLifecycleLabel(res.lifecycle)} · Fingerprint: ${res.newFingerprint}`,
          }
        })
        .catch((raw: unknown) => {
          if (!isCurrent(ticket)) {
            return
          }
          const caught = redactError(raw, stagedSecrets(props.pendingConnectionSecrets))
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
        .then(() => refreshClaim(st, props))
        .finally(() => {
          if (isCurrent(ticket)) {
            st.busy = false
            onRender()
          }
        })
    },
    onReconcile: (attested?: Attestation) => {
      const props = getProps()
      const ticket = props.captureTicket()
      st.busy = true
      st.statusBanner = undefined
      onRender()
      void resolveClaim(st, props, attested)
        .catch((caught: unknown) => {
          st.reconciliation = undefined
          st.statusBanner = {
            tone: 'danger',
            headline: 'Could not resolve the unconfirmed change',
            detail: caught instanceof Error ? caught.message : String(caught),
          }
        })
        .then(() => refreshClaim(st, props))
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
      st.envCompareReport = undefined
      const revision = st.comparisonRevision
      let comparison: ReturnType<typeof resolveComparison>
      try {
        comparison = resolveComparison(st, props)
      } catch (e: unknown) {
        st.statusBanner = {
          tone: 'danger',
          headline: 'Environment comparison could not start',
          detail: e instanceof Error ? e.message : String(e),
        }
        onRender()
        return
      }
      st.busy = true
      st.statusBanner = undefined
      onRender()
      void compareEnvironmentClosure({
        sourceClient: comparison.sourceClient,
        targetClient: comparison.targetClient,
        rootUdoType: id.udoType,
        rootOmwObjectName: id.omwObjectName,
        maxDepth: st.compareMaxDepth,
        strictReadiness: st.compareStrictReadiness,
      })
        .then((report) => {
          if (isCurrent(ticket) && revision === st.comparisonRevision) {
            st.envCompareReport = report
            st.compared = comparison.pair
          }
        })
        .catch((caught: unknown) => {
          if (isCurrent(ticket) && revision === st.comparisonRevision) {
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
  const st: ModalState = createInitialModalState(handle.props)
  const onRender = () => requestRender(handle)
  const isCurrent = (ticket: WorkbenchAsyncTicket) =>
    !handle.signal.aborted && handle.props.isDocumentTicketCurrent(ticket)
  handle.queueTask(() => {
    void refreshClaim(st, handle.props).then(() => {
      if (!handle.signal.aborted) {
        onRender()
      }
    })
  })
  const { onLoadNotes, onSaveNote, onDeleteNote } = createLifecycleNoteHandlers(
    st,
    () => handle.props,
    isCurrent,
    onRender,
  )
  handle.signal.addEventListener('abort', () => {
    for (const form of [st.sourceForm, st.liveForm]) {
      if (form?.connection) {
        releaseConnection(form.connection, handle.props)
      }
    }
  })
  const live = createLiveCompareHandlers(st, () => handle.props, isCurrent, onRender)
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
        title={`Lifecycle and publishing — ${id.name}`}
        size="xl"
        onCancel={props.onClose}
        footer={
          <Button size="sm" variant="secondary" onPress={props.onClose}>
            Close
          </Button>
        }
        subheader={
          <SegmentedControl<ModalTab>
            ariaLabel="Lifecycle and publishing views"
            fullWidth
            value={st.tab}
            options={[
              { value: 'lifecycle', label: 'Reserve and save' },
              { value: 'omw', label: 'Promotion checklist' },
              { value: 'compare', label: 'Compare environments' },
              { value: 'stageImport', label: 'Import diff' },
              { value: 'studioZip', label: 'Studio ZIP' },
            ]}
            onChange={(nextTab) => {
              st.tab = nextTab
              st.statusBanner = undefined
              onRender()
            }}
          />
        }
      >
        <div mix={stackCol}>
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
            live,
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
const checkText = css({
  display: 'grid',
  gap: '2px',
  flex: '1 1 220px',
  minWidth: 0,
  fontSize: typeScale.sm,
})
const checkItems = css({
  margin: '4px 0 0',
  paddingLeft: '18px',
  fontSize: typeScale.xs,
  color: color.textSecondary,
})
const entryList = css({ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: '8px' })
const diffTable = css({
  width: '100%',
  tableLayout: 'fixed',
  marginTop: '4px',
  borderCollapse: 'collapse',
  fontSize: typeScale.xs,
  overflowWrap: 'anywhere',
  '& th, & td': { padding: '2px 12px 2px 0', textAlign: 'left', verticalAlign: 'top' },
  '& th': { boxSizing: 'border-box', color: color.textSecondary, fontWeight: 600, width: '41%' },
  '& th:first-child': { width: '18%' },
})
const monoChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.page,
})
const codePre = css({
  flexBasis: '100%',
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
