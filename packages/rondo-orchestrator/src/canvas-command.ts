import type { OrchestrationStepType, WirePatch, WirePathSegment } from './graph-ir.ts'
import type { StudioComponentId } from './udo-catalog.ts'
import type { StepIndex, StepIndexEntry, StepKey } from './step-index.ts'
import {
  buildFlowTree,
  flowTreeHasKey,
  flowTreeLane,
  planFlowTreeMove,
  type FlowTree,
  type Lane,
  type Slot,
} from './flow-tree.ts'

// Pure Tier-0 command planner for Orchestrator Studio canvas edits. Commands carry the full
// workbench ticket and address existing rows by session StepKey, never by array paths or native
// step IDs. Only WorkbenchDoc turns the planned command into document patches.

export type CanvasSelection =
  | { readonly kind: 'none' }
  | { readonly kind: 'start' }
  | { readonly kind: 'end' }
  | { readonly kind: 'step'; readonly key: StepKey }

export const CANVAS_SELECTION_NONE: CanvasSelection = { kind: 'none' }
export const CANVAS_SELECTION_START: CanvasSelection = { kind: 'start' }
export const CANVAS_SELECTION_END: CanvasSelection = { kind: 'end' }

export function selectCanvasStep(key: StepKey): CanvasSelection {
  return { kind: 'step', key }
}

export function selectedStepKeyOf(selection: CanvasSelection): StepKey | undefined {
  return selection.kind === 'step' ? selection.key : undefined
}

export interface WorkbenchAsyncTicket {
  readonly sessionId: number
  readonly docLoadId: number
  readonly family: StudioComponentId | undefined
  readonly omwObjectName: string | undefined
  readonly revision: number
  readonly baseFingerprint?: string | undefined
}

export interface WorkbenchEditContext {
  readonly sessionId: number
  readonly docLoadId: number
}

export type CanvasCommandAction =
  | { readonly kind: 'select'; readonly to: CanvasSelection }
  | { readonly kind: 'move'; readonly key: StepKey; readonly to: Slot }
  | { readonly kind: 'insert'; readonly at: Slot; readonly stepKind: OrchestrationStepType }
  | { readonly kind: 'delete'; readonly key: StepKey }

export interface CanvasCommand {
  readonly ticket: WorkbenchAsyncTicket
  readonly action: CanvasCommandAction
}

export type CanvasCommandRejection = 'stale' | 'conflict' | 'missing' | 'illegal'

export interface CanvasCommandDocument {
  readonly family: StudioComponentId
  readonly omwObjectName: string
  readonly revision: number
  readonly baseFingerprint: string
  readonly selection: CanvasSelection
  readonly conflicted: boolean
  readonly stepIndex: StepIndex
  readonly snapshot: Readonly<Record<string, unknown>>
  readonly nativeStepIdHighWater: number
}

export interface CanvasTicketDocument {
  readonly family: StudioComponentId
  readonly omwObjectName: string
  readonly revision: number
  readonly baseFingerprint: string
}

export type CanvasCommandPlan =
  | { readonly kind: 'selection'; readonly selection: CanvasSelection }
  | {
      readonly kind: 'patches'
      readonly patches: readonly WirePatch[]
      readonly selectNewStep?: boolean | undefined
    }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'rejected'; readonly reason: CanvasCommandRejection }

function selectionEquals(left: CanvasSelection, right: CanvasSelection): boolean {
  if (left.kind !== right.kind) {
    return false
  }
  return left.kind !== 'step' || (right.kind === 'step' && left.key === right.key)
}

/** Checks the document ticket, optionally including the revision (select skips revision). */
export function isCanvasTicketCurrent(
  doc: CanvasTicketDocument | undefined,
  ticket: WorkbenchAsyncTicket,
  context: WorkbenchEditContext,
  checkRevision: boolean,
): boolean {
  if (doc === undefined) {
    return false
  }
  if (context.sessionId !== ticket.sessionId || context.docLoadId !== ticket.docLoadId) {
    return false
  }
  if (doc.family !== ticket.family || doc.omwObjectName !== ticket.omwObjectName) {
    return false
  }
  if (checkRevision && doc.revision !== ticket.revision) {
    return false
  }
  if (ticket.baseFingerprint !== undefined && doc.baseFingerprint !== ticket.baseFingerprint) {
    return false
  }
  return true
}

const NATIVE_STEP_DISCRIMINATORS: Readonly<
  Record<string, { readonly type: string; readonly subType?: string } | undefined>
> = {
  DataRequest: { type: 'ServiceRequest', subType: 'DATA_REQUEST' },
  FormRequest: { type: 'ServiceRequest', subType: 'FORM_REQUEST' },
  Custom: { type: 'ServiceRequest', subType: 'CUSTOM' },
  Connector: { type: 'ServiceRequest', subType: 'CONNECTOR' },
  Report: { type: 'ServiceRequest', subType: 'REPORT' },
  Message: { type: 'ServiceRequest', subType: 'MESSAGE' },
  Attachment: { type: 'ServiceRequest', subType: 'ATTACHMENTS' },
  Watchlist: { type: 'ServiceRequest', subType: 'WATCHLISTS' },
  Rule: { type: 'Rule' },
  LogicExtension: { type: 'LogicExtension' },
  CrossReference: { type: 'CrossReference' },
  WhiteList: { type: 'WhiteList' },
  Orchestration: { type: 'Orchestration' },
  Notification: { type: 'Notification' },
  Pause: { type: 'Pause' },
}

function nativeDiscriminator(
  stepKind: OrchestrationStepType,
): { readonly type: string; readonly subType?: string } | undefined {
  return NATIVE_STEP_DISCRIMINATORS[stepKind]
}

function countTreeRows(rows: FlowTree['rows']): number {
  let count = 0
  for (const row of rows) {
    count += 1 + countTreeRows(row.trueBranch.rows) + countTreeRows(row.falseBranch.rows)
  }
  return count
}

function pathStartsWith(
  path: readonly WirePathSegment[],
  prefix: readonly WirePathSegment[],
): boolean {
  for (let index = 0; index < prefix.length; index += 1) {
    if (path[index] !== prefix[index]) {
      return false
    }
  }
  return true
}

function adjustPathAfterRemoval(
  path: readonly WirePathSegment[],
  sourceListPath: readonly WirePathSegment[],
  sourceRawIndex: number,
): readonly WirePathSegment[] {
  if (!pathStartsWith(path, sourceListPath)) {
    return [...path]
  }
  const next = path[sourceListPath.length] as number
  const shift = Math.max(0, Math.min(1, next - sourceRawIndex))
  const adjusted = [...path]
  adjusted[sourceListPath.length] = next - shift
  return adjusted
}

function wirePathForLane(
  tree: FlowTree,
  doc: CanvasCommandDocument,
  lane: Lane,
): readonly WirePathSegment[] {
  if (lane.kind === 'root') {
    return [tree.rootField]
  }
  const parent = doc.stepIndex.byKey.get(lane.parent) as StepIndexEntry
  return [...parent.path, lane.arm === 'true' ? 'trueActions' : 'falseActions']
}

function planSelect(doc: CanvasCommandDocument, to: CanvasSelection): CanvasCommandPlan {
  if (to.kind === 'step' && !doc.stepIndex.byKey.has(to.key)) {
    return { kind: 'rejected', reason: 'missing' }
  }
  if (selectionEquals(doc.selection, to)) {
    return { kind: 'unchanged' }
  }
  return { kind: 'selection', selection: to }
}

function planMove(
  doc: CanvasCommandDocument,
  tree: FlowTree,
  key: StepKey,
  to: Slot,
): CanvasCommandPlan {
  if (!flowTreeHasKey(tree, key)) {
    return { kind: 'rejected', reason: 'missing' }
  }
  const plan = planFlowTreeMove(tree, key, to)
  if (plan === undefined) {
    return { kind: 'rejected', reason: 'illegal' }
  }
  if (!plan.changed) {
    return { kind: 'unchanged' }
  }
  const sourceEntry = doc.stepIndex.byKey.get(key) as StepIndexEntry
  const sourceRawIndex = sourceEntry.path[sourceEntry.path.length - 1] as number
  const sourceListPath = sourceEntry.path.slice(0, -1)
  if (plan.sameLane) {
    return {
      kind: 'patches',
      patches: [
        {
          op: 'move',
          path: sourceListPath,
          fromIndex: sourceRawIndex,
          toIndex: plan.destination.index,
        },
      ],
    }
  }
  let destinationPath: readonly WirePathSegment[]
  if (to.lane.kind === 'root') {
    destinationPath = [tree.rootField]
  } else {
    const parent = doc.stepIndex.byKey.get(to.lane.parent) as StepIndexEntry
    const adjustedParentPath = adjustPathAfterRemoval(parent.path, sourceListPath, sourceRawIndex)
    destinationPath = [
      ...adjustedParentPath,
      to.lane.arm === 'true' ? 'trueActions' : 'falseActions',
    ]
  }
  return {
    kind: 'patches',
    patches: [
      {
        op: 'transfer',
        fromPath: sourceListPath,
        fromIndex: sourceRawIndex,
        path: destinationPath,
        index: plan.destination.index,
      },
    ],
  }
}

function planDelete(doc: CanvasCommandDocument, key: StepKey): CanvasCommandPlan {
  const entry = doc.stepIndex.byKey.get(key)
  if (entry === undefined) {
    return { kind: 'rejected', reason: 'missing' }
  }
  const rawIndex = entry.path[entry.path.length - 1] as number
  return {
    kind: 'patches',
    patches: [{ op: 'delete', path: entry.path.slice(0, -1), index: rawIndex }],
  }
}

function planInsert(
  doc: CanvasCommandDocument,
  tree: FlowTree,
  at: Slot,
  stepKind: OrchestrationStepType,
): CanvasCommandPlan {
  const laneKeys = flowTreeLane(tree, at.lane)
  if (laneKeys === undefined) {
    return { kind: 'rejected', reason: 'illegal' }
  }
  let index: number
  if (at.before === null) {
    index = laneKeys.length
  } else {
    index = laneKeys.indexOf(at.before)
    if (index < 0) {
      return { kind: 'rejected', reason: 'illegal' }
    }
  }
  const discriminator = nativeDiscriminator(stepKind)
  if (discriminator === undefined) {
    return { kind: 'rejected', reason: 'illegal' }
  }
  const count = countTreeRows(tree.rows)
  const nextStepId = doc.nativeStepIdHighWater + 1
  const requireStepId = doc.snapshot['requireStepId'] === true
  if (requireStepId && !Number.isSafeInteger(nextStepId)) {
    return { kind: 'rejected', reason: 'illegal' }
  }
  const row: Record<string, unknown> = {
    ...(requireStepId ? { stepId: nextStepId } : {}),
    name: `New ${stepKind} Step ${count + 1}`,
    type: discriminator.type,
    ...(discriminator.subType === undefined ? {} : { subType: discriminator.subType }),
    description: 'Added in local Orchestrator Studio draft.',
    transformations: [],
    trueActions: [],
    falseActions: [],
  }
  const path = wirePathForLane(tree, doc, at.lane)
  return {
    kind: 'patches',
    patches: [{ op: 'insert', path, index, value: row }],
    selectNewStep: true,
  }
}

/** Plans one canvas command after the document ticket and structural legality checks. */
export function planCanvasCommand(
  doc: CanvasCommandDocument,
  command: CanvasCommand,
  context: WorkbenchEditContext,
): CanvasCommandPlan {
  if (command.action.kind === 'select') {
    if (!isCanvasTicketCurrent(doc, command.ticket, context, false)) {
      return { kind: 'rejected', reason: 'stale' }
    }
    return planSelect(doc, command.action.to)
  }
  if (!isCanvasTicketCurrent(doc, command.ticket, context, true)) {
    return { kind: 'rejected', reason: 'stale' }
  }
  if (doc.conflicted) {
    return { kind: 'rejected', reason: 'conflict' }
  }
  const tree = buildFlowTree(doc.snapshot, doc.stepIndex)
  if (command.action.kind === 'move') {
    return planMove(doc, tree, command.action.key, command.action.to)
  }
  if (command.action.kind === 'delete') {
    return planDelete(doc, command.action.key)
  }
  return planInsert(doc, tree, command.action.at, command.action.stepKind)
}
