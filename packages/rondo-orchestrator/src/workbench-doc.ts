import {
  applyWirePatch,
  applyWirePatches,
  computeSourceFingerprint,
  diffComponentToPatches,
  diffOrchestrationDocuments,
  diffOrchestrationToPatches,
  diffWireTrees,
  parseComponentDocument,
  parseOrchestrationMetadata,
  type AttachmentRequestDoc,
  type ComponentCodecDocument,
  type ConnectionDoc,
  type ConnectorDoc,
  type CrossReferenceDoc,
  type CustomRequestDoc,
  type DataRequestDoc,
  type FormRequestDoc,
  type LogicExtensionDoc,
  type NotificationDoc,
  type OrchestrationDiffEntry,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type ReportRequestDoc,
  type RuleDoc,
  type ScheduleDoc,
  type WatchlistRequestDoc,
  type WhiteListDoc,
  type WidgetDoc,
  type WirePatch,
  type WireTreeDiffEntry,
  type WorkflowDoc,
} from './component-codecs.ts'
import {
  assertComponentExportAllowed,
  isConnectionSecretWirePath,
  type ConnectionSecretReplacement,
} from './connection-editor-model.ts'
import { formatWirePath, isWirePathEditable, isWirePathKnown } from './graph-ir.ts'
import {
  buildOrchestratorGitBundle,
  buildStepTransferPatch,
  hydrateScopedPatchDraft,
  isSameStepLane,
  relocateStepInDoc,
  removeStepFromDoc,
  type HydratedPatchDraft,
  type OrchestratorGitBundle,
  type StepBranchTarget,
  type StepDragMove,
  type StepLaneSegment,
  type StoredPatchDraft,
} from './draft-workspace.ts'
import {
  allocateStepAllocationStamp,
  createStepBaseline,
  foldStepIdentity,
  promoteStepIdentity,
  type StepAllocationStamp,
  type StepHistoryEntry,
  type StepIdentityBaseline,
  type StepIndex,
  type StepKey,
} from './step-index.ts'
import {
  CANVAS_SELECTION_NONE,
  CANVAS_SELECTION_START,
  isCanvasTicketCurrent,
  planCanvasCommand,
  selectCanvasStep,
  type CanvasCommand,
  type CanvasCommandDocument,
  type CanvasCommandRejection,
  type CanvasSelection,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
} from './canvas-command.ts'
export {
  CANVAS_SELECTION_END,
  CANVAS_SELECTION_NONE,
  CANVAS_SELECTION_START,
  selectCanvasStep,
  selectedStepKeyOf,
  type CanvasCommand,
  type CanvasCommandAction,
  type CanvasCommandPlan,
  type CanvasCommandRejection,
  type CanvasSelection,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
} from './canvas-command.ts'
import type { StudioSingleUdoResponse } from './studio-client.ts'
import {
  findComponentDescriptor,
  type StudioComponentId,
  type StudioUdoType,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'

// Single family-discriminated open-document session (`WorkbenchDoc<F>`) for Orchestrator Studio.
// Replaces the 4 synchronized copies of truth (`originalDoc`, `draftHistory`, `componentMetaData`,
// `componentDoc`) with one immutable server baseline + typed WirePatch stack + undo cursor +
// `CanvasSelection` union + explicit baseline conflict state.

export type EditableComponentFamily =
  | 'form_request'
  | 'data_request'
  | 'rule'
  | 'custom_request'
  | 'connector'
  | 'notification'
  | 'message'
  | 'logic_extension'
  | 'report'
  | 'attachment_request'
  | 'watchlist_request'
  | 'schedule'
  | 'cross_reference'
  | 'whitelist'
  | 'workflow'
  | 'widget'
  | 'connection'

export type ReadOnlyComponentFamily = Exclude<
  StudioComponentId,
  'orchestration' | EditableComponentFamily
>

export type EditableWorkbenchFamily = 'orchestration' | EditableComponentFamily

export type EditableComponentCodecDocument =
  | FormRequestDoc
  | DataRequestDoc
  | RuleDoc
  | CustomRequestDoc
  | ConnectorDoc
  | NotificationDoc
  | LogicExtensionDoc
  | ReportRequestDoc
  | AttachmentRequestDoc
  | WatchlistRequestDoc
  | ScheduleDoc
  | CrossReferenceDoc
  | WhiteListDoc
  | WorkflowDoc
  | WidgetDoc
  | ConnectionDoc

const EDITABLE_COMPONENT_FAMILIES: ReadonlySet<StudioComponentId> = new Set<StudioComponentId>([
  'form_request',
  'data_request',
  'rule',
  'custom_request',
  'connector',
  'notification',
  'message',
  'logic_extension',
  'report',
  'attachment_request',
  'watchlist_request',
  'schedule',
  'cross_reference',
  'whitelist',
  'workflow',
  'widget',
  'connection',
])

export function isEditableComponentFamily(
  family: StudioComponentId,
): family is EditableComponentFamily {
  return EDITABLE_COMPONENT_FAMILIES.has(family)
}

export function isEditableWorkbenchFamily(
  family: StudioComponentId,
): family is EditableWorkbenchFamily {
  return family === 'orchestration' || EDITABLE_COMPONENT_FAMILIES.has(family)
}

export function isEditableComponentCodecDocument(
  doc: ComponentCodecDocument | undefined,
): doc is EditableComponentCodecDocument {
  return doc !== undefined && isEditableComponentFamily(doc.kind)
}

/** Server identity & snapshot kept strictly outside undo/redo patch history. */
export interface WorkbenchServerState {
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly udoType: StudioUdoType
  readonly udoSubtype?: string | undefined
  readonly productCode: string
  readonly category?: string | undefined
  readonly snapshot: Readonly<Record<string, unknown>>
  readonly fingerprint: string
  readonly lifecycle: UdoLifecycleState
}

export type WorkbenchConflictReason =
  | 'draft-baseline-mismatch'
  | 'draft-structure-unverified'
  | 'lifecycle-server-changed'
  | 'patch-replay-failed'
  | 'save-history-diverged'

export interface WorkbenchConflict {
  readonly baseFingerprint: string
  readonly serverFingerprint: string
  readonly savedAt?: string | undefined
  readonly reason: WorkbenchConflictReason
  readonly detail?: string | undefined
  readonly serverSnapshot?: Readonly<Record<string, unknown>> | undefined
  readonly serverLifecycle?: UdoLifecycleState | undefined
  readonly preservedDraft?: StoredPatchDraft | undefined
}

export interface OrchestrationWorkbenchDoc {
  readonly family: 'orchestration'
  readonly editable: true
  readonly server: WorkbenchServerState
  readonly patches: readonly WirePatch[]
  readonly cursor: number
  readonly undoStops: readonly number[]
  readonly selection: CanvasSelection
  readonly conflict: WorkbenchConflict | undefined
  readonly baseFingerprint: string
  readonly revision: number
  readonly stepIdentity: StepIdentityBaseline
  readonly stepAllocationStamps: readonly StepAllocationStamp[]
  readonly stepAllocationHighWater: number
  readonly stepIndex: StepIndex
  readonly nativeStepIdHighWater: number
  readonly toolsVersion?: string | undefined
}

export interface ComponentWorkbenchDoc<
  F extends EditableComponentFamily = EditableComponentFamily,
> {
  readonly family: F
  readonly editable: true
  readonly server: WorkbenchServerState
  readonly patches: readonly WirePatch[]
  readonly cursor: number
  readonly undoStops: readonly number[]
  readonly selection: { readonly kind: 'none' }
  readonly conflict: WorkbenchConflict | undefined
  readonly baseFingerprint: string
  readonly revision: number
  readonly toolsVersion?: string | undefined
}

export interface ReadOnlyWorkbenchDoc<F extends ReadOnlyComponentFamily = ReadOnlyComponentFamily> {
  readonly family: F
  readonly editable: false
  readonly server: WorkbenchServerState
  readonly patches: readonly []
  readonly cursor: 0
  readonly undoStops: readonly [0]
  readonly selection: { readonly kind: 'none' }
  readonly conflict: undefined
  readonly baseFingerprint: string
  readonly revision: number
}

export type WorkbenchDoc<F extends StudioComponentId = StudioComponentId> =
  | (Extract<F, 'orchestration'> extends never ? never : OrchestrationWorkbenchDoc)
  | (Extract<F, EditableComponentFamily> extends never
      ? never
      : ComponentWorkbenchDoc<Extract<F, EditableComponentFamily>>)
  | (Extract<F, ReadOnlyComponentFamily> extends never
      ? never
      : ReadOnlyWorkbenchDoc<Extract<F, ReadOnlyComponentFamily>>)

export type EditableWorkbenchDoc = OrchestrationWorkbenchDoc | ComponentWorkbenchDoc

export interface WorkbenchDocumentIdentity {
  readonly family: StudioComponentId
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly udoType: StudioUdoType
  readonly udoSubtype?: string | undefined
  readonly productCode: string
  readonly category?: string | undefined
  readonly lifecycle: UdoLifecycleState
  readonly baseFingerprint: string
  readonly serverFingerprint: string
}

const MAX_UNDO_STOPS = 50
const STEP_ROOT_FIELDS = ['orchestrationSteps', 'steps'] as const
const STEP_BRANCH_FIELDS = ['trueActions', 'falseActions'] as const

let nextStepNamespaceSequence = 0

function createStepNamespace(): string {
  nextStepNamespaceSequence += 1
  return `${Date.now().toString(36)}-${nextStepNamespaceSequence.toString(36)}`
}

function cloneRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(record)) as Record<string, unknown>
}

function isPlainRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numericNativeStepId(row: Record<string, unknown>): number | undefined {
  for (const candidate of [row['stepId'], row['id']]) {
    if (typeof candidate === 'number' || (typeof candidate === 'string' && candidate !== '')) {
      const numeric = Number(candidate)
      return Number.isSafeInteger(numeric) ? numeric : undefined
    }
  }
  return undefined
}

function highestNativeStepIdInRows(rows: readonly unknown[], current: number): number {
  let highest = current
  for (const row of rows) {
    if (!isPlainRow(row)) {
      continue
    }
    const numeric = numericNativeStepId(row)
    if (numeric !== undefined) {
      highest = Math.max(highest, numeric)
    }
    for (const field of STEP_BRANCH_FIELDS) {
      const children = row[field]
      if (Array.isArray(children)) {
        highest = highestNativeStepIdInRows(children, highest)
      }
    }
  }
  return highest
}

function highestNativeStepIdInSnapshot(snapshot: Readonly<Record<string, unknown>>): number {
  let highest = 0
  for (const field of STEP_ROOT_FIELDS) {
    const rows = snapshot[field]
    if (Array.isArray(rows)) {
      highest = highestNativeStepIdInRows(rows, highest)
    }
  }
  return highest
}

function buildStepHistoryEntries(
  patches: readonly WirePatch[],
  stamps: readonly StepAllocationStamp[],
  count: number,
): readonly StepHistoryEntry[] {
  const entries: StepHistoryEntry[] = []
  const limit = Math.min(count, patches.length, stamps.length)
  for (let index = 0; index < limit; index += 1) {
    const patch = patches[index]
    const allocationStamp = stamps[index]
    if (patch !== undefined && allocationStamp !== undefined) {
      entries.push({ patch, allocationStamp })
    }
  }
  return entries
}

function initialStepAllocation(patches: readonly WirePatch[]): {
  readonly stamps: readonly StepAllocationStamp[]
  readonly highWater: number
} {
  const stamps: StepAllocationStamp[] = []
  let highWater = 0
  for (let index = 0; index < patches.length; index += 1) {
    const stamp = allocateStepAllocationStamp(highWater)
    stamps.push(stamp)
    highWater = stamp
  }
  return { stamps, highWater }
}

function foldStepIndexForActive(
  baseline: StepIdentityBaseline,
  patches: readonly WirePatch[],
  stamps: readonly StepAllocationStamp[],
  cursor: number,
): StepIndex {
  return foldStepIdentity(baseline, buildStepHistoryEntries(patches, stamps, cursor)).index
}

function readOptionalNonEmptyString(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const val = record[key]
  return typeof val === 'string' && val.trim() !== '' ? val : undefined
}

function buildServerState(
  family: StudioComponentId,
  single: StudioSingleUdoResponse,
): WorkbenchServerState {
  const snapshot = cloneRecord(single.metaData)
  return {
    omwObjectName: single.omwObjectName,
    name: single.name,
    description: single.description,
    udoType: findComponentDescriptor(family).udoType,
    udoSubtype: single.udoSubtype,
    productCode: single.productCode,
    category: single.category,
    snapshot,
    fingerprint: computeSourceFingerprint(snapshot),
    lifecycle: single.lifecycle,
  }
}

function hydrateInitialPatches(
  server: WorkbenchServerState,
  savedDraft: StoredPatchDraft | undefined,
): {
  readonly patches: readonly WirePatch[]
  readonly cursor: number
  readonly undoStops: readonly number[]
  readonly baseFingerprint: string
  readonly conflict: WorkbenchConflict | undefined
} {
  if (!savedDraft) {
    return {
      patches: [],
      cursor: 0,
      undoStops: [0],
      baseFingerprint: server.fingerprint,
      conflict: undefined,
    }
  }
  const hydrated = hydrateScopedPatchDraft(savedDraft, {
    snapshot: server.snapshot,
    fingerprint: server.fingerprint,
    lifecycle: server.lifecycle,
  })
  if (hydrated.structureIssue !== undefined) {
    return {
      patches: [],
      cursor: 0,
      undoStops: [0],
      baseFingerprint: server.fingerprint,
      conflict: {
        baseFingerprint: hydrated.baseFingerprint,
        serverFingerprint: server.fingerprint,
        savedAt: hydrated.savedAt,
        reason: 'draft-structure-unverified',
        detail: structureIssueDetail(hydrated.structureIssue),
        preservedDraft: hydrated.preservedDraft,
      },
    }
  }
  if (hydrated.replayError !== undefined) {
    return {
      patches: [],
      cursor: 0,
      undoStops: [0],
      baseFingerprint: server.fingerprint,
      conflict: {
        baseFingerprint: hydrated.baseFingerprint,
        serverFingerprint: server.fingerprint,
        savedAt: hydrated.savedAt,
        reason: 'patch-replay-failed',
        detail: hydrated.replayError,
        preservedDraft: hydrated.preservedDraft,
      },
    }
  }
  const count = hydrated.patches.length
  return {
    patches: hydrated.patches,
    cursor: count,
    undoStops: count > 0 ? [0, count] : [0],
    baseFingerprint: hydrated.baseFingerprint,
    conflict: hydrated.hasBaselineConflict
      ? {
          baseFingerprint: hydrated.baseFingerprint,
          serverFingerprint: server.fingerprint,
          savedAt: hydrated.savedAt,
          reason: 'draft-baseline-mismatch',
          preservedDraft: hydrated.preservedDraft,
        }
      : undefined,
  }
}

function structureIssueDetail(issue: NonNullable<HydratedPatchDraft['structureIssue']>): string {
  switch (issue) {
    case 'digest-missing':
      return 'The saved draft has no structure digest, so its positional edits cannot be safely replayed.'
    case 'digest-mismatch':
      return 'The arrays addressed by the saved draft changed on the server, so its positional edits cannot be safely replayed.'
    case 'coverage-uncertain':
      return 'The saved draft edits arrays whose baseline structure could not be verified, so its positional edits cannot be safely replayed.'
  }
}

/**
 * Opens a Studio UDO directly into its family-discriminated `WorkbenchDoc<F>`.
 * Non-ORCH families NEVER pass through `parseOrchestrationMetadata`.
 */
export function openWorkbenchDoc(options: {
  readonly family: StudioComponentId
  readonly single: StudioSingleUdoResponse
  readonly savedDraft?: StoredPatchDraft | undefined
  readonly toolsVersion?: string | undefined
}): WorkbenchDoc {
  const { family, single, savedDraft, toolsVersion } = options
  const server = buildServerState(family, single)

  if (family === 'orchestration') {
    const initial = hydrateInitialPatches(server, savedDraft)
    const stepIdentity = createStepBaseline({
      namespace: createStepNamespace(),
      snapshot: server.snapshot,
    })
    const allocation = initialStepAllocation(initial.patches)
    const stepIndex = foldStepIndexForActive(
      stepIdentity,
      initial.patches,
      allocation.stamps,
      initial.cursor,
    )
    const activeWire =
      initial.patches.length === 0
        ? server.snapshot
        : applyWirePatches(server.snapshot, initial.patches.slice(0, initial.cursor))
    const nativeStepIdHighWater = Math.max(
      highestNativeStepIdInSnapshot(server.snapshot),
      highestNativeStepIdInSnapshot(activeWire),
    )
    const provisional: OrchestrationWorkbenchDoc = {
      family: 'orchestration',
      editable: true,
      server,
      patches: initial.patches,
      cursor: initial.cursor,
      undoStops: initial.undoStops,
      selection: CANVAS_SELECTION_START,
      conflict: initial.conflict,
      baseFingerprint: initial.baseFingerprint,
      revision: 0,
      stepIdentity,
      stepAllocationStamps: allocation.stamps,
      stepAllocationHighWater: allocation.highWater,
      stepIndex,
      nativeStepIdHighWater,
      ...(toolsVersion !== undefined ? { toolsVersion } : {}),
    }
    return provisional
  }

  if (isEditableComponentFamily(family)) {
    const initial = hydrateInitialPatches(server, savedDraft)
    return {
      family,
      editable: true,
      server,
      patches: initial.patches,
      cursor: initial.cursor,
      undoStops: initial.undoStops,
      selection: { kind: 'none' },
      conflict: initial.conflict,
      baseFingerprint: initial.baseFingerprint,
      revision: 0,
      ...(toolsVersion !== undefined ? { toolsVersion } : {}),
    }
  }

  return {
    family,
    editable: false,
    server,
    patches: [],
    cursor: 0,
    undoStops: [0],
    selection: { kind: 'none' },
    conflict: undefined,
    baseFingerprint: server.fingerprint,
    revision: 0,
  }
}

export function activeWorkbenchPatches(doc: WorkbenchDoc): readonly WirePatch[] {
  return doc.cursor === 0 ? [] : doc.patches.slice(0, doc.cursor)
}

/** Returns the revision-cached step key index for an open orchestration document. */
export function workbenchStepIndex(doc: OrchestrationWorkbenchDoc): StepIndex {
  return doc.stepIndex
}

export function stepNodeKeyMap(
  doc: OrchestrationDocument,
  stepIndex: StepIndex,
): ReadonlyMap<OrchestrationStepNode, StepKey> {
  const byPath = new Map(stepIndex.entries.map((entry) => [JSON.stringify(entry.path), entry.key]))
  const out = new Map<OrchestrationStepNode, StepKey>()
  const root = Array.isArray(doc.rawSnapshot['orchestrationSteps']) ? 'orchestrationSteps' : 'steps'
  const visit = (
    rawRows: unknown,
    parsedSteps: readonly OrchestrationStepNode[],
    prefix: readonly (string | number)[],
  ): void => {
    if (!Array.isArray(rawRows)) {
      return
    }
    let parsedIndex = 0
    rawRows.forEach((row, rawIndex) => {
      if (!isPlainRow(row)) {
        return
      }
      const node = parsedSteps[parsedIndex++]
      if (node === undefined) {
        return
      }
      const path = [...prefix, rawIndex]
      const key = byPath.get(JSON.stringify(path))
      if (key !== undefined) {
        out.set(node, key)
      }
      visit(row['trueActions'], node.trueActions, [...path, 'trueActions'])
      visit(row['falseActions'], node.falseActions, [...path, 'falseActions'])
    })
  }
  visit(doc.rawSnapshot[root], doc.steps, [root])
  return out
}

export interface WorkbenchRunStamp {
  readonly ticket: WorkbenchAsyncTicket
  readonly structure: string
}

export type WorkbenchRunFreshness = 'current' | 'out-of-date' | 'different-document'

/** Canonical keyed tree state: keys, wire paths and branch parents, independent of field values. */
export function stepStructureSignature(stepIndex: StepIndex): string {
  return JSON.stringify(
    stepIndex.entries
      .map((entry) => ({
        key: entry.key,
        path: entry.path,
        parent: entry.parent,
        arm: entry.arm,
      }))
      .sort((left, right) => {
        if (left.key === right.key) {
          return 0
        }
        return left.key < right.key ? -1 : 1
      }),
  )
}

/** Records the workbench ticket and structural state a trace, timing or test run used. */
export function captureWorkbenchRunStamp(
  doc: OrchestrationWorkbenchDoc,
  ticket: WorkbenchAsyncTicket,
): WorkbenchRunStamp {
  return { ticket, structure: stepStructureSignature(doc.stepIndex) }
}

/**
 * A run belongs to the current document only at the same identity and structural state.
 * Field-only edits keep the structure signature, so their runs stay attached; structural
 * edits change it. Undo back to the recorded structure makes the run current again.
 */
export function workbenchRunFreshness(
  doc: OrchestrationWorkbenchDoc | undefined,
  stamp: WorkbenchRunStamp | undefined,
  context: WorkbenchEditContext,
): WorkbenchRunFreshness {
  if (doc === undefined || stamp === undefined) {
    return 'different-document'
  }
  const { ticket } = stamp
  if (
    context.sessionId !== ticket.sessionId ||
    context.docLoadId !== ticket.docLoadId ||
    doc.family !== ticket.family ||
    doc.server.omwObjectName !== ticket.omwObjectName
  ) {
    return 'different-document'
  }
  return stepStructureSignature(doc.stepIndex) === stamp.structure ? 'current' : 'out-of-date'
}

export function currentWireSnapshot(doc: WorkbenchDoc): Record<string, unknown> {
  if (!doc.editable || doc.cursor === 0) {
    return cloneRecord(doc.server.snapshot)
  }
  return applyWirePatches(doc.server.snapshot, activeWorkbenchPatches(doc))
}

export function outgoingWireDiffs(doc: WorkbenchDoc): readonly WireTreeDiffEntry[] {
  if (!doc.editable || doc.cursor === 0) {
    return []
  }
  return diffWireTrees(doc.server.snapshot, currentWireSnapshot(doc))
}

export function hasBaselineConflict(doc: WorkbenchDoc): boolean {
  return doc.conflict !== undefined
}

export function canUndoWorkbenchDoc(doc: WorkbenchDoc): boolean {
  return doc.editable && doc.undoStops.some((stop) => stop < doc.cursor)
}

export function canRedoWorkbenchDoc(doc: WorkbenchDoc): boolean {
  return doc.editable && doc.undoStops.some((stop) => stop > doc.cursor)
}

function serverParseOptions(
  server: WorkbenchServerState,
): Parameters<typeof parseOrchestrationMetadata>[1] {
  return {
    omwObjectName: server.omwObjectName,
    name: server.name,
    description: server.description,
    productCode: server.productCode,
    category: server.category,
    lifecycle: server.lifecycle,
  }
}

export function viewOrchestrationBaseline(doc: OrchestrationWorkbenchDoc): OrchestrationDocument {
  const parsed = parseOrchestrationMetadata(doc.server.snapshot, serverParseOptions(doc.server))
  return {
    ...parsed,
    lifecycle: doc.server.lifecycle,
    sourceFingerprint: doc.server.fingerprint,
  }
}

export function viewOrchestrationDraft(doc: OrchestrationWorkbenchDoc): OrchestrationDocument {
  const wire = currentWireSnapshot(doc)
  const parsed = parseOrchestrationMetadata(wire, serverParseOptions(doc.server))
  return {
    ...parsed,
    lifecycle: doc.server.lifecycle,
    sourceFingerprint: doc.baseFingerprint,
    rawSnapshot: wire,
  }
}

export function viewEditableComponentDraft(
  doc: ComponentWorkbenchDoc,
): EditableComponentCodecDocument {
  const wire = currentWireSnapshot(doc)
  const parsed = parseComponentDocument(doc.family, wire, doc.server.name)
  if (!isEditableComponentCodecDocument(parsed)) {
    throw new Error(`Expected editable component view for family ${doc.family}`)
  }
  return parsed
}

export function workbenchDocumentIdentity(doc: WorkbenchDoc): WorkbenchDocumentIdentity {
  const wire = currentWireSnapshot(doc)
  const name = readOptionalNonEmptyString(wire, 'name') ?? doc.server.name
  const description =
    readOptionalNonEmptyString(wire, 'shortDesc') ??
    readOptionalNonEmptyString(wire, 'description') ??
    doc.server.description
  return {
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    name,
    description,
    udoType: doc.server.udoType,
    udoSubtype: doc.server.udoSubtype,
    productCode: doc.server.productCode,
    category: doc.server.category,
    lifecycle: doc.server.lifecycle,
    baseFingerprint: doc.baseFingerprint,
    serverFingerprint: doc.server.fingerprint,
  }
}

/**
 * Builds the `OrchestrationDocument` envelope required by `StudioWriteClient` / `omw-handoff`
 * WITHOUT calling `parseOrchestrationMetadata` for non-ORCH component families.
 */
export function toLifecycleEnvelope(doc: WorkbenchDoc): OrchestrationDocument {
  if (doc.family === 'orchestration') {
    return viewOrchestrationDraft(doc)
  }
  const id = workbenchDocumentIdentity(doc)
  return {
    omwObjectName: id.omwObjectName,
    name: id.name,
    description: id.description,
    productCode: id.productCode,
    category: id.category,
    lifecycle: id.lifecycle,
    sourceFingerprint: id.baseFingerprint,
    inputs: [],
    outputs: [],
    steps: [],
    rawSnapshot: currentWireSnapshot(doc),
  }
}

export function toBaselineLifecycleEnvelope(doc: WorkbenchDoc): OrchestrationDocument {
  if (doc.family === 'orchestration') {
    return viewOrchestrationBaseline(doc)
  }
  return {
    omwObjectName: doc.server.omwObjectName,
    name: doc.server.name,
    description: doc.server.description,
    productCode: doc.server.productCode,
    category: doc.server.category,
    lifecycle: doc.server.lifecycle,
    sourceFingerprint: doc.server.fingerprint,
    inputs: [],
    outputs: [],
    steps: [],
    rawSnapshot: cloneRecord(doc.server.snapshot),
  }
}

function summarizeWireValue(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > 100 ? `${text.slice(0, 97)}...` : text
}

/**
 * Uniform diff entries across ALL 19 families:
 * - Orchestrations use semantic + wire diff summaries (`diffOrchestrationDocuments`).
 * - Non-ORCH families derive entries directly from exact wire tree diffs (`outgoingWireDiffs`).
 */
export function diffWorkbenchDocEntries(doc: WorkbenchDoc): readonly OrchestrationDiffEntry[] {
  if (!doc.editable || doc.cursor === 0) {
    return []
  }
  if (doc.family === 'orchestration') {
    return diffOrchestrationDocuments(viewOrchestrationBaseline(doc), viewOrchestrationDraft(doc))
  }
  return outgoingWireDiffs(doc).map((entry) => ({
    kind: entry.kind,
    path: `wire.${entry.path}`,
    summary: `${entry.kind.charAt(0).toUpperCase()}${entry.kind.slice(1)} ${entry.path}`,
    before: summarizeWireValue(entry.before),
    after: summarizeWireValue(entry.after),
  }))
}

function reconcileOrchestrationSelection(
  doc: OrchestrationWorkbenchDoc,
): OrchestrationWorkbenchDoc {
  if (doc.selection.kind !== 'step') {
    return doc
  }
  if (doc.stepIndex.byKey.has(doc.selection.key)) {
    return doc
  }
  return { ...doc, selection: CANVAS_SELECTION_NONE }
}

function appendUndoStops(
  undoStops: readonly number[],
  cursor: number,
  nextCursor: number,
): readonly number[] {
  const kept = undoStops.filter((stop) => stop < cursor)
  const merged = [...kept, cursor, nextCursor]
  return merged.length > MAX_UNDO_STOPS + 1
    ? merged.slice(merged.length - (MAX_UNDO_STOPS + 1))
    : merged
}

function assertEditableComponentPatches(
  doc: ComponentWorkbenchDoc,
  delta: readonly WirePatch[],
): void {
  const snapshot = doc.family === 'connection' ? currentWireSnapshot(doc) : undefined
  for (const patch of delta) {
    const dotPath = formatWirePath(patch.path)
    if (doc.family === 'connection') {
      if (
        !isWirePathEditable('connection', dotPath, doc.toolsVersion) ||
        (snapshot !== undefined && isConnectionSecretWirePath(snapshot, patch.path))
      ) {
        throw new Error(`Refused non-editable connection wire patch at "${dotPath}".`)
      }
    } else if (doc.toolsVersion !== undefined) {
      if (
        !isVerifiedToolsVersion(doc.toolsVersion) ||
        !isWirePathEditable(doc.family, dotPath, doc.toolsVersion)
      ) {
        throw new Error(`Refused non-editable ${doc.family} wire patch at "${dotPath}".`)
      }
    } else if (isWirePathKnown(doc.family, dotPath) && !isWirePathEditable(doc.family, dotPath)) {
      throw new Error(`Refused non-editable ${doc.family} wire patch at "${dotPath}".`)
    }
  }
}

const ORCHESTRATION_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  'name',
  'description',
  'productCode',
  'category',
])

const ORCHESTRATION_ARRAY_CONTAINERS: ReadonlySet<string> = new Set([
  'orchestrationSteps',
  'inputTypes',
  'variableTypes',
])

function isAllowedOrchestrationPatchPath(path: WirePatch['path'], toolsVersion: string): boolean {
  const first = path[0]
  const rootPath = first !== undefined ? formatWirePath([first]) : formatWirePath(path)
  if (ORCHESTRATION_IDENTITY_KEYS.has(rootPath)) {
    return path.length <= 1
  }
  if (!isWirePathEditable('orchestration', rootPath, toolsVersion)) {
    return false
  }
  if (path.length <= 1) {
    return true
  }
  // Only verified array containers allow indexed descendant edits; scalar roots reject nested paths.
  return ORCHESTRATION_ARRAY_CONTAINERS.has(rootPath) && typeof path[1] === 'number'
}

function assertEditableOrchestrationPatches(
  doc: OrchestrationWorkbenchDoc,
  delta: readonly WirePatch[],
): void {
  if (doc.toolsVersion === undefined) {
    return
  }
  for (const patch of delta) {
    if (!isAllowedOrchestrationPatchPath(patch.path, doc.toolsVersion)) {
      throw new Error(
        `Refused non-editable orchestration wire patch at "${formatWirePath(patch.path)}".`,
      )
    }
  }
}

/**
 * Returns true only when `toolsVersion` is a concrete numeric JD Edwards Tools Release version
 * (e.g. `9.2.6.0`, `9.2.8.2`), rejecting `undefined`, blank strings, and `'unknown'`.
 */
export function isVerifiedToolsVersion(toolsVersion: string | undefined): boolean {
  if (toolsVersion === undefined) {
    return false
  }
  const clean = toolsVersion.trim()
  if (clean === '' || clean.toLowerCase() === 'unknown') {
    return false
  }
  return /^\d+\.\d+(?:\.\d+){0,2}(?:\s*\([^)]+\))?$/.test(clean)
}

/** Validates live Tools Release verification and patch evidence before saving a new UDO. */
export function validateNewServiceSaveToolsEvidence(
  mode: string,
  doc: WorkbenchDoc,
): { readonly headline: string; readonly detail: string } | undefined {
  const toolsVersion = doc.editable ? doc.toolsVersion : undefined
  if (mode === 'live' && !isVerifiedToolsVersion(toolsVersion)) {
    return {
      headline: 'Cannot save UDO until Studio Tools Release version is verified',
      detail:
        'Connect to JD Edwards and verify the live Tools Release version before saving a new UDO.',
    }
  }
  try {
    assertEditableDocPatches(doc)
    return undefined
  } catch (err: unknown) {
    return {
      headline: 'Draft edits require verified Tools evidence before save',
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Revalidates EVERY active patch on a `WorkbenchDoc` against its current `toolsVersion` wire
 * evidence (P2 #2: closes the async `versionInfo` arrival & restored-draft save window).
 */
export function assertEditableDocPatches(doc: WorkbenchDoc): void {
  if (!doc.editable) {
    return
  }
  const active = doc.patches.slice(0, doc.cursor)
  if (active.length === 0) {
    return
  }
  if (doc.family === 'orchestration') {
    assertEditableOrchestrationPatches(doc, active)
  } else {
    assertEditableComponentPatches(doc, active)
  }
}

/** Appends typed wire patches onto an editable `WorkbenchDoc`, truncating any redo tail. */
export function pushWorkbenchPatches<T extends WorkbenchDoc>(
  doc: T,
  delta: readonly WirePatch[],
  nextSelection?: CanvasSelection,
): T {
  if (!doc.editable) {
    return doc
  }
  if (delta.length === 0) {
    if (doc.family === 'orchestration' && nextSelection !== undefined) {
      return { ...doc, selection: nextSelection } as T
    }
    return doc
  }
  if (doc.family === 'orchestration') {
    assertEditableOrchestrationPatches(doc, delta)
  } else {
    assertEditableComponentPatches(doc, delta)
  }
  const active = doc.patches.slice(0, doc.cursor)
  const nextPatches = [...active, ...delta]
  const nextCursor = nextPatches.length
  const nextStops = appendUndoStops(doc.undoStops, doc.cursor, nextCursor)
  if (doc.family === 'orchestration') {
    const stamp = allocateStepAllocationStamp(doc.stepAllocationHighWater)
    const activeStamps = doc.stepAllocationStamps.slice(0, doc.cursor)
    const nextStamps = [...activeStamps, ...delta.map(() => stamp)]
    const stepIndex = foldStepIndexForActive(doc.stepIdentity, nextPatches, nextStamps, nextCursor)
    const nextSnapshot = applyWirePatches(currentWireSnapshot(doc), delta)
    const nativeStepIdHighWater = Math.max(
      doc.nativeStepIdHighWater,
      highestNativeStepIdInSnapshot(nextSnapshot),
    )
    const updated: OrchestrationWorkbenchDoc = {
      ...doc,
      patches: nextPatches,
      cursor: nextCursor,
      undoStops: nextStops,
      selection: nextSelection ?? doc.selection,
      revision: doc.revision + 1,
      stepAllocationStamps: nextStamps,
      stepAllocationHighWater: stamp,
      stepIndex,
      nativeStepIdHighWater,
    }
    return reconcileOrchestrationSelection(updated) as T
  }
  return {
    ...doc,
    patches: nextPatches,
    cursor: nextCursor,
    undoStops: nextStops,
    revision: doc.revision + 1,
  } as T
}

export function editOrchestrationDoc(
  doc: OrchestrationWorkbenchDoc,
  updater: (current: OrchestrationDocument) => OrchestrationDocument,
  nextSelection?: CanvasSelection,
): OrchestrationWorkbenchDoc {
  const current = viewOrchestrationDraft(doc)
  const next = updater(current)
  const delta = diffOrchestrationToPatches(
    {
      ...next,
      rawSnapshot: current.rawSnapshot,
      ...(current.viewContext !== undefined ? { viewContext: current.viewContext } : {}),
    },
    { stepIdHighWater: doc.nativeStepIdHighWater },
  )
  return pushWorkbenchPatches(doc, delta, nextSelection)
}

/**
 * Applies a cross-lane step move as one checked transfer patch against the current wire snapshot.
 * Invalid or malformed moves return the exact same document without publishing a revision.
 */
export function transferOrchestrationStep(
  doc: OrchestrationWorkbenchDoc,
  move: StepDragMove,
): OrchestrationWorkbenchDoc {
  const current = viewOrchestrationDraft(doc)
  const patch = buildStepTransferPatch(current, move)
  if (patch === undefined) {
    return doc
  }
  try {
    applyWirePatch(currentWireSnapshot(doc), patch)
  } catch {
    return doc
  }
  return pushWorkbenchPatches(doc, [patch])
}

export type WorkbenchEditRejection = CanvasCommandRejection

export type WorkbenchEditResult<T extends WorkbenchDoc> =
  | { readonly kind: 'applied'; readonly doc: T }
  | { readonly kind: 'unchanged'; readonly doc: T }
  | { readonly kind: 'rejected'; readonly reason: WorkbenchEditRejection; readonly doc: T }

/** Checks the complete edit ticket: session, load, family, object identity, revision and baseline. */
export function isWorkbenchEditTicketCurrent(
  doc: WorkbenchDoc | undefined,
  ticket: WorkbenchAsyncTicket,
  context: WorkbenchEditContext,
): boolean {
  if (doc === undefined) {
    return false
  }
  return isCanvasTicketCurrent(
    {
      family: doc.family,
      omwObjectName: doc.server.omwObjectName,
      revision: doc.revision,
      baseFingerprint: doc.baseFingerprint,
    },
    ticket,
    context,
    true,
  )
}

export type CanvasCommandResult =
  | { readonly kind: 'applied'; readonly doc: OrchestrationWorkbenchDoc }
  | { readonly kind: 'unchanged'; readonly doc: OrchestrationWorkbenchDoc }
  | {
      readonly kind: 'rejected'
      readonly reason: CanvasCommandRejection
      readonly doc: OrchestrationWorkbenchDoc
    }

export type CommandResult = CanvasCommandResult

/**
 * The single dispatch path for canvas commands: checks the revision ticket, validates legality
 * against the current document and applies the resulting patch batch once through WorkbenchDoc.
 */
export function applyCanvasCommand(
  doc: OrchestrationWorkbenchDoc,
  command: CanvasCommand,
  context: WorkbenchEditContext,
): CanvasCommandResult {
  const documentState: CanvasCommandDocument = {
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
    selection: doc.selection,
    conflicted: doc.conflict !== undefined,
    stepIndex: doc.stepIndex,
    snapshot: currentWireSnapshot(doc),
    nativeStepIdHighWater: doc.nativeStepIdHighWater,
  }
  const plan = planCanvasCommand(documentState, command, context)
  if (plan.kind === 'rejected') {
    return { kind: 'rejected', reason: plan.reason, doc }
  }
  if (plan.kind === 'unchanged') {
    return { kind: 'unchanged', doc }
  }
  if (plan.kind === 'selection') {
    return { kind: 'applied', doc: { ...doc, selection: plan.selection } }
  }
  const next = pushWorkbenchPatches(doc, plan.patches)
  if (next === doc || next.revision === doc.revision) {
    return { kind: 'unchanged', doc: next }
  }
  let finalDoc = next
  if (plan.selectNewStep === true) {
    const oldKeys = doc.stepIndex.byKey
    const newKey = next.stepIndex.keys.find((key) => !oldKeys.has(key))
    if (newKey !== undefined) {
      finalDoc = { ...next, selection: selectCanvasStep(newKey) }
    }
  }
  return { kind: 'applied', doc: finalDoc }
}

export function activeRuleOverrides(
  stepIndex: StepIndex,
  overrides: Readonly<Record<string, boolean>>,
): Readonly<Record<string, boolean>> {
  const activeKey = (key: string): boolean => stepIndex.byKey.has(key as StepKey)
  return Object.fromEntries(Object.entries(overrides).filter(([key]) => activeKey(key)))
}

type StepInspectorEditPlan =
  | { readonly kind: 'missing' | 'illegal' }
  | { readonly kind: 'delta'; readonly delta: readonly WirePatch[] }

function planStepInspectorEdit(
  doc: OrchestrationWorkbenchDoc,
  key: StepKey,
  updater: (step: OrchestrationStepNode) => OrchestrationStepNode,
): StepInspectorEditPlan {
  const draft = viewOrchestrationDraft(doc)
  const currentStep = [...stepNodeKeyMap(draft, doc.stepIndex)].find(([, k]) => k === key)?.[0]
  if (currentStep === undefined) {
    return { kind: 'missing' }
  }
  const nextStep = updater(currentStep)
  const frozen = (s: OrchestrationStepNode) => [s.id, s.type, s.trueActions, s.falseActions]
  if (JSON.stringify(frozen(nextStep)) !== JSON.stringify(frozen(currentStep))) {
    return { kind: 'illegal' }
  }
  Object.assign(currentStep, nextStep)
  const delta = diffOrchestrationToPatches(draft, { stepIdHighWater: doc.nativeStepIdHighWater })
  return { kind: 'delta', delta }
}

export function commitTicketedStepInspectorEdit(
  doc: OrchestrationWorkbenchDoc,
  ticket: WorkbenchAsyncTicket,
  context: WorkbenchEditContext,
  key: StepKey,
  updater: (step: OrchestrationStepNode) => OrchestrationStepNode,
): WorkbenchEditResult<OrchestrationWorkbenchDoc> {
  if (!isWorkbenchEditTicketCurrent(doc, ticket, context)) {
    return { kind: 'rejected', reason: 'stale', doc }
  }
  const plan = planStepInspectorEdit(doc, key, updater)
  if (plan.kind !== 'delta') {
    return { kind: 'rejected', reason: plan.kind, doc }
  }
  return plan.delta.length === 0
    ? { kind: 'unchanged', doc }
    : { kind: 'applied', doc: pushWorkbenchPatches(doc, plan.delta) }
}

export function commitTicketedOrchestrationEdit(
  doc: OrchestrationWorkbenchDoc,
  ticket: WorkbenchAsyncTicket,
  context: WorkbenchEditContext,
  updater: (current: OrchestrationDocument) => OrchestrationDocument,
  nextSelection?: CanvasSelection,
): WorkbenchEditResult<OrchestrationWorkbenchDoc> {
  if (!isWorkbenchEditTicketCurrent(doc, ticket, context)) {
    return { kind: 'rejected', reason: 'stale', doc }
  }
  const next = editOrchestrationDoc(doc, updater, nextSelection)
  if (next === doc || next.revision === doc.revision) {
    return { kind: 'unchanged', doc: next }
  }
  return { kind: 'applied', doc: next }
}

export function commitTicketedComponentEdit(
  doc: WorkbenchDoc,
  ticket: WorkbenchAsyncTicket,
  context: WorkbenchEditContext,
  nextComponent: EditableComponentCodecDocument,
): WorkbenchEditResult<WorkbenchDoc> {
  if (!isWorkbenchEditTicketCurrent(doc, ticket, context)) {
    return { kind: 'rejected', reason: 'stale', doc }
  }
  if (doc.family === 'orchestration' || !doc.editable) {
    return { kind: 'rejected', reason: 'missing', doc }
  }
  const next = editComponentDoc(doc, nextComponent)
  if (next === doc) {
    return { kind: 'unchanged', doc }
  }
  return { kind: 'applied', doc: next }
}

function isStepLaneSegment(value: unknown): value is StepLaneSegment {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const segment = value as { readonly index?: unknown; readonly branch?: unknown }
  return (
    typeof segment.index === 'number' &&
    Number.isSafeInteger(segment.index) &&
    segment.index >= 0 &&
    (segment.branch === 'true' || segment.branch === 'false')
  )
}

function isStepLane(value: unknown): value is readonly StepLaneSegment[] {
  return Array.isArray(value) && value.every(isStepLaneSegment)
}

function resolveMoveDestination(
  doc: OrchestrationDocument,
  move: StepDragMove,
): { readonly target: StepBranchTarget; readonly index: number } | undefined {
  const lane = move.destination.lane
  const index = move.destination.index
  if (!isStepLane(lane) || !Number.isSafeInteger(index) || index < 0) {
    return undefined
  }
  if (lane.length === 0) {
    return { target: { kind: 'root' }, index }
  }
  let steps: readonly OrchestrationStepNode[] = doc.steps
  for (let position = 0; position < lane.length; position += 1) {
    const segment = lane[position]
    if (segment === undefined) {
      return undefined
    }
    const node = steps[segment.index]
    if (node === undefined) {
      return undefined
    }
    if (position === lane.length - 1) {
      return {
        target: { kind: 'ruleBranch', ruleStepId: node.id, branch: segment.branch },
        index,
      }
    }
    steps = segment.branch === 'true' ? node.trueActions : node.falseActions
  }
  return undefined
}

/** Applies a structured step move to the current document; malformed moves return it unchanged. */
export function applyStepDragMove(
  doc: OrchestrationDocument,
  move: StepDragMove,
): OrchestrationDocument {
  const stripped = removeStepFromDoc(doc, move.stepId)
  const destination = resolveMoveDestination(stripped, move)
  if (destination === undefined) {
    return doc
  }
  return relocateStepInDoc(doc, move.stepId, destination.target, destination.index)
}

/**
 * Commits the moved step derived from the current document, only if the drag ticket still
 * matches the open document's session/load/identity/revision. Malformed moves are refused.
 */
export function commitTicketedStepMove(
  doc: OrchestrationWorkbenchDoc,
  ticket: WorkbenchAsyncTicket,
  context: WorkbenchEditContext,
  move: StepDragMove,
): WorkbenchEditResult<OrchestrationWorkbenchDoc> {
  if (!isWorkbenchEditTicketCurrent(doc, ticket, context)) {
    return { kind: 'rejected', reason: 'stale', doc }
  }
  if (!isSameStepLane(move)) {
    const next = transferOrchestrationStep(doc, move)
    if (next === doc) {
      return { kind: 'rejected', reason: 'illegal', doc }
    }
    return { kind: 'applied', doc: next }
  }
  const next = editOrchestrationDoc(doc, (current) => applyStepDragMove(current, move))
  if (next === doc) {
    return { kind: 'rejected', reason: 'illegal', doc }
  }
  return { kind: 'applied', doc: next }
}

export function editComponentDoc<F extends EditableComponentFamily>(
  doc: ComponentWorkbenchDoc<F>,
  nextComponent: EditableComponentCodecDocument,
): ComponentWorkbenchDoc<F> {
  const delta = diffComponentToPatches(nextComponent)
  if (delta.length === 0) {
    return doc
  }
  const active = doc.patches.slice(0, doc.cursor)
  const nextPatches = [...active, ...delta]
  const nextCursor = nextPatches.length
  return {
    ...doc,
    patches: nextPatches,
    cursor: nextCursor,
    undoStops: appendUndoStops(doc.undoStops, doc.cursor, nextCursor),
    revision: doc.revision + 1,
  }
}

export function undoWorkbenchDoc<T extends WorkbenchDoc>(doc: T): T {
  if (!doc.editable) {
    return doc
  }
  let prevStop: number | undefined
  for (const stop of doc.undoStops) {
    if (stop < doc.cursor) {
      prevStop = stop
    }
  }
  if (prevStop === undefined) {
    return doc
  }
  if (doc.family === 'orchestration') {
    return reconcileOrchestrationSelection({
      ...doc,
      cursor: prevStop,
      revision: doc.revision + 1,
      stepIndex: foldStepIndexForActive(
        doc.stepIdentity,
        doc.patches,
        doc.stepAllocationStamps,
        prevStop,
      ),
    }) as T
  }
  return { ...doc, cursor: prevStop, revision: doc.revision + 1 } as T
}

export function redoWorkbenchDoc<T extends WorkbenchDoc>(doc: T): T {
  if (!doc.editable) {
    return doc
  }
  const nextStop = doc.undoStops.find((stop) => stop > doc.cursor)
  if (nextStop === undefined) {
    return doc
  }
  if (doc.family === 'orchestration') {
    return reconcileOrchestrationSelection({
      ...doc,
      cursor: nextStop,
      revision: doc.revision + 1,
      stepIndex: foldStepIndexForActive(
        doc.stepIdentity,
        doc.patches,
        doc.stepAllocationStamps,
        nextStop,
      ),
    }) as T
  }
  return { ...doc, cursor: nextStop, revision: doc.revision + 1 } as T
}

function serverStateAfterConflictReset(doc: WorkbenchDoc): WorkbenchServerState {
  const incoming = doc.conflict?.serverSnapshot
  if (incoming === undefined) {
    return doc.server
  }
  const snapshot = cloneRecord(incoming)
  const name = readOptionalNonEmptyString(snapshot, 'name') ?? doc.server.name
  const description =
    readOptionalNonEmptyString(snapshot, 'shortDesc') ??
    readOptionalNonEmptyString(snapshot, 'description') ??
    doc.server.description
  return {
    ...doc.server,
    name,
    description,
    snapshot,
    fingerprint: doc.conflict?.serverFingerprint ?? doc.server.fingerprint,
    lifecycle: doc.conflict?.serverLifecycle ?? doc.server.lifecycle,
  }
}

export function resetWorkbenchDraft<T extends WorkbenchDoc>(doc: T): T {
  if (!doc.editable) {
    return doc
  }
  const server = serverStateAfterConflictReset(doc)
  if (doc.family === 'orchestration') {
    const stepIdentity = createStepBaseline({
      namespace: createStepNamespace(),
      snapshot: server.snapshot,
    })
    const reset: OrchestrationWorkbenchDoc = {
      ...doc,
      server,
      patches: [],
      cursor: 0,
      undoStops: [0],
      conflict: undefined,
      baseFingerprint: server.fingerprint,
      revision: doc.revision + 1,
      stepIdentity,
      stepAllocationStamps: [],
      stepAllocationHighWater: 0,
      stepIndex: foldStepIndexForActive(stepIdentity, [], [], 0),
      nativeStepIdHighWater: highestNativeStepIdInSnapshot(server.snapshot),
    }
    return reconcileOrchestrationSelection(reset) as T
  }
  return {
    ...doc,
    server,
    patches: [],
    cursor: 0,
    undoStops: [0],
    conflict: undefined,
    baseFingerprint: server.fingerprint,
    revision: doc.revision + 1,
  } as T
}

/**
 * Explicit operator resolution acknowledging a baseline conflict and rebasing active edits
 * onto the latest server fingerprint. Never called automatically.
 */
export function rebaseWorkbenchConflict<T extends WorkbenchDoc>(doc: T): T {
  if (
    !doc.editable ||
    doc.conflict === undefined ||
    doc.conflict.reason === 'draft-structure-unverified' ||
    doc.conflict.reason === 'patch-replay-failed' ||
    doc.conflict.reason === 'save-history-diverged'
  ) {
    return doc
  }
  return {
    ...doc,
    baseFingerprint: doc.server.fingerprint,
    conflict: undefined,
    revision: doc.revision + 1,
  } as T
}

/**
 * Updates server lifecycle & fingerprint (e.g. Reserve / Unreserve / Publish) strictly OUTSIDE
 * undo history without erasing unsaved patches and without silently advancing `baseFingerprint`
 * when edits exist against an older server snapshot.
 */
export function applyWorkbenchLifecycleUpdate<T extends WorkbenchDoc>(
  doc: T,
  update: {
    readonly lifecycle: UdoLifecycleState
    readonly serverFingerprint: string
    readonly serverSnapshot?: Readonly<Record<string, unknown>> | undefined
  },
): T {
  const nextServer: WorkbenchServerState = {
    ...doc.server,
    lifecycle: update.lifecycle,
    fingerprint: update.serverFingerprint,
    snapshot: update.serverSnapshot ? cloneRecord(update.serverSnapshot) : doc.server.snapshot,
  }
  if (!doc.editable) {
    return {
      ...doc,
      server: nextServer,
      baseFingerprint: update.serverFingerprint,
      revision: doc.revision + 1,
    } as T
  }
  const hasUnsaved = doc.cursor > 0
  const conflict: WorkbenchConflict | undefined =
    hasUnsaved && update.serverFingerprint !== doc.baseFingerprint
      ? {
          baseFingerprint: doc.baseFingerprint,
          serverFingerprint: update.serverFingerprint,
          reason: 'lifecycle-server-changed',
        }
      : doc.conflict
  if (doc.family === 'orchestration' && update.serverSnapshot !== undefined) {
    const stepIdentity = createStepBaseline({
      namespace: createStepNamespace(),
      snapshot: nextServer.snapshot,
    })
    return {
      ...doc,
      server: nextServer,
      baseFingerprint: hasUnsaved ? doc.baseFingerprint : update.serverFingerprint,
      conflict,
      revision: doc.revision + 1,
      stepIdentity,
      stepIndex: foldStepIndexForActive(
        stepIdentity,
        doc.patches,
        doc.stepAllocationStamps,
        doc.cursor,
      ),
      nativeStepIdHighWater: Math.max(
        doc.nativeStepIdHighWater,
        highestNativeStepIdInSnapshot(nextServer.snapshot),
      ),
    } as T
  }
  return {
    ...doc,
    server: nextServer,
    baseFingerprint: hasUnsaved ? doc.baseFingerprint : update.serverFingerprint,
    conflict,
    revision: doc.revision + 1,
  } as T
}

interface CommittedSaveState {
  readonly snapshot: Readonly<Record<string, unknown>>
  readonly fingerprint: string
  readonly lifecycle: UdoLifecycleState
}

function buildCommittedServerState(
  doc: WorkbenchDoc,
  committed: CommittedSaveState,
): WorkbenchServerState {
  const snapshot = cloneRecord(committed.snapshot)
  const name = readOptionalNonEmptyString(snapshot, 'name') ?? doc.server.name
  const description =
    readOptionalNonEmptyString(snapshot, 'shortDesc') ??
    readOptionalNonEmptyString(snapshot, 'description') ??
    doc.server.description
  return {
    ...doc.server,
    name,
    description,
    snapshot,
    fingerprint: committed.fingerprint,
    lifecycle: committed.lifecycle,
  }
}

function shiftUndoStopsAfterPrefix(
  undoStops: readonly number[],
  offset: number,
  cursor: number,
): readonly number[] {
  const shifted = new Set<number>([0, cursor])
  for (const stop of undoStops) {
    if (stop > offset) {
      shifted.add(stop - offset)
    }
  }
  return [...shifted].sort((a, b) => a - b)
}

export interface WorkbenchSaveReply extends CommittedSaveState {
  readonly submittedPatches: readonly WirePatch[]
  readonly baseFingerprint: string
}

/**
 * Applies a confirmed Save reply to the current document. The submitted patch prefix is dropped
 * only when it is still the identical active prefix through the cursor on the same replay base;
 * otherwise the original replay base and history stay frozen behind an explicit conflict.
 */
export function applyWorkbenchSaveReply<T extends WorkbenchDoc>(
  doc: T,
  reply: WorkbenchSaveReply,
): T {
  const nextServer = buildCommittedServerState(doc, reply)
  if (!doc.editable) {
    return {
      ...doc,
      server: nextServer,
      baseFingerprint: reply.fingerprint,
      revision: doc.revision + 1,
    } as T
  }
  const prefix = reply.submittedPatches
  const prefixIntact =
    doc.baseFingerprint === reply.baseFingerprint &&
    doc.cursor >= prefix.length &&
    prefix.every((patch, index) => doc.patches[index] === patch)
  if (!prefixIntact) {
    const conflict: WorkbenchConflict = {
      baseFingerprint: doc.baseFingerprint,
      serverFingerprint: reply.fingerprint,
      reason: 'save-history-diverged',
      serverSnapshot: cloneRecord(reply.snapshot),
      serverLifecycle: reply.lifecycle,
    }
    return { ...doc, conflict, revision: doc.revision + 1 } as T
  }
  const patches = doc.patches.slice(prefix.length)
  const cursor = doc.cursor - prefix.length
  if (doc.family === 'orchestration') {
    const prefixEntries = buildStepHistoryEntries(
      doc.patches,
      doc.stepAllocationStamps,
      prefix.length,
    )
    const stepIdentity = promoteStepIdentity(foldStepIdentity(doc.stepIdentity, prefixEntries))
    const stepAllocationStamps = doc.stepAllocationStamps.slice(prefix.length)
    const stepIndex = foldStepIndexForActive(stepIdentity, patches, stepAllocationStamps, cursor)
    const next: OrchestrationWorkbenchDoc = {
      ...doc,
      server: nextServer,
      patches,
      cursor,
      undoStops: shiftUndoStopsAfterPrefix(doc.undoStops, prefix.length, cursor),
      conflict: undefined,
      baseFingerprint: reply.fingerprint,
      revision: doc.revision + 1,
      stepIdentity,
      stepAllocationStamps,
      stepIndex,
      nativeStepIdHighWater: Math.max(
        doc.nativeStepIdHighWater,
        highestNativeStepIdInSnapshot(reply.snapshot),
      ),
    }
    return reconcileOrchestrationSelection(next) as T
  }
  return {
    ...doc,
    server: nextServer,
    patches,
    cursor,
    undoStops: shiftUndoStopsAfterPrefix(doc.undoStops, prefix.length, cursor),
    conflict: undefined,
    baseFingerprint: reply.fingerprint,
    revision: doc.revision + 1,
  } as T
}

/** Commits a confirmed Save to Studio, adopting the saved snapshot as the new clean baseline. */
export function commitWorkbenchSave<T extends WorkbenchDoc>(
  doc: T,
  committed: CommittedSaveState,
): T {
  const nextServer = buildCommittedServerState(doc, committed)
  if (!doc.editable) {
    return {
      ...doc,
      server: nextServer,
      baseFingerprint: committed.fingerprint,
      revision: doc.revision + 1,
    } as T
  }
  if (doc.family === 'orchestration') {
    const activeEntries = buildStepHistoryEntries(doc.patches, doc.stepAllocationStamps, doc.cursor)
    const stepIdentity = promoteStepIdentity(foldStepIdentity(doc.stepIdentity, activeEntries))
    return {
      ...doc,
      server: nextServer,
      patches: [],
      cursor: 0,
      undoStops: [0],
      conflict: undefined,
      baseFingerprint: committed.fingerprint,
      revision: doc.revision + 1,
      stepIdentity,
      stepAllocationStamps: [],
      stepIndex: foldStepIndexForActive(stepIdentity, [], [], 0),
      nativeStepIdHighWater: Math.max(
        doc.nativeStepIdHighWater,
        highestNativeStepIdInSnapshot(committed.snapshot),
      ),
    } as T
  }
  return {
    ...doc,
    server: nextServer,
    patches: [],
    cursor: 0,
    undoStops: [0],
    conflict: undefined,
    baseFingerprint: committed.fingerprint,
    revision: doc.revision + 1,
  } as T
}

/**
 * Builds a family-aware Git review bundle directly from `WorkbenchDoc`.
 * Orchestrations emit the 6-file graph/statechart bundle; non-ORCH components emit native
 * component JSON + wire diffs without passing through `serializeOrchestrationMetadata`.
 */
export function buildWorkbenchGitBundle(
  doc: WorkbenchDoc,
  dependencies: readonly UdoDependencyRef[] = [],
  options?: {
    readonly pendingConnectionSecrets?: readonly ConnectionSecretReplacement[] | undefined
  },
): OrchestratorGitBundle {
  if (doc.family === 'orchestration') {
    return buildOrchestratorGitBundle(
      viewOrchestrationDraft(doc),
      viewOrchestrationBaseline(doc),
      dependencies,
    )
  }
  const wire = currentWireSnapshot(doc)
  assertComponentExportAllowed(doc.family, wire, options?.pendingConnectionSecrets)
  const id = workbenchDocumentIdentity(doc)
  const diffs = diffWorkbenchDocEntries(doc)
  const slug =
    id.omwObjectName
      .toLowerCase()
      .replaceAll(/[^a-z0-9_-]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || doc.family
  const prefix = `components/${doc.family}/${slug}`
  const manifest = {
    schemaVersion: 1,
    family: doc.family,
    omwObjectName: id.omwObjectName,
    name: id.name,
    productCode: id.productCode,
    lifecycle: id.lifecycle,
    sourceFingerprint: id.baseFingerprint,
    serverFingerprint: id.serverFingerprint,
    diffCount: diffs.length,
  }
  return {
    schemaVersion: 1,
    omwObjectName: id.omwObjectName,
    name: id.name,
    sourceFingerprint: id.baseFingerprint,
    files: {
      [`${prefix}/manifest.json`]: JSON.stringify(manifest, null, 2),
      [`${prefix}/metadata.json`]: JSON.stringify(wire, null, 2),
      [`${prefix}/dependencies.json`]: JSON.stringify(dependencies, null, 2),
      [`${prefix}/review.json`]: JSON.stringify({ diffs }, null, 2),
    },
  }
}
