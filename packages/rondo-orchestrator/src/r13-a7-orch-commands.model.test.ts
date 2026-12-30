import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  activeWorkbenchPatches,
  applyCanvasCommand,
  applyWorkbenchSaveReply,
  buildFlowTree,
  CANVAS_SELECTION_NONE,
  canRedoWorkbenchDoc,
  canUndoWorkbenchDoc,
  currentWireSnapshot,
  declareMoves,
  hasBaselineConflict,
  openWorkbenchDoc,
  redoWorkbenchDoc,
  selectCanvasStep,
  selectedStepKeyOf,
  undoWorkbenchDoc,
  viewOrchestrationDraft,
  type CanvasCommandAction,
  type CanvasCommandResult,
  type CanvasSelection,
  type FlowTree,
  type FlowTreeRow,
  type OrchestrationWorkbenchDoc,
  type StepKey,
  type StudioSingleUdoResponse,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
  type WorkbenchSaveReply,
} from './core.ts'
import { computeSourceFingerprint } from './graph-ir.ts'
import type { Lane, Slot } from './flow-tree.ts'
import type { WirePathSegment } from './graph-ir.ts'

const ROOT_FIELD = 'orchestrationSteps'
const OBJECT_NAME = 'ORC_R13A7'
const INITIAL_SNAPSHOT = {
  name: OBJECT_NAME,
  description: 'R13.A7 model fixture',
  productCode: '41',
  orchestrationSteps: [
    {
      id: 'rule_1',
      name: 'Rule One',
      type: 'Rule',
      tag: 'R1',
      description: 'Rule one description',
      vendorFlag: true,
      nested: { list: ['keep', null, 7], spelling: 'keepMe' },
      transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
      trueActions: [
        {
          id: 'notif_a',
          name: 'Notify A',
          type: 'Notification',
          tag: 'A',
          description: 'A description',
          vendorFlag: false,
          nested: { keep: 'A' },
          transformations: [],
        },
      ],
      falseActions: [
        {
          id: 'pause_f',
          name: 'Pause F',
          type: 'Pause',
          tag: 'F',
          description: 'F description',
          vendorFlag: true,
          extra: { flag: 3 },
          transformations: [],
        },
      ],
    },
    {
      id: 'notif_b',
      name: 'Notify B',
      type: 'Notification',
      tag: 'B',
      description: 'B description',
      vendorCode: 'X1',
      transformations: [],
    },
    {
      id: 'rule_2',
      name: 'Rule Two',
      type: 'Rule',
      tag: 'R2',
      description: 'Rule two description',
      transformations: [],
      trueActions: [],
      falseActions: [
        {
          id: 'notif_c',
          name: 'Notify C',
          type: 'Notification',
          tag: 'C',
          description: 'C description',
          vendorCode: 'X2',
          transformations: [],
        },
      ],
    },
  ],
}
const INITIAL_META = Object.fromEntries(
  Object.entries(INITIAL_SNAPSHOT).filter(([key]) => key !== ROOT_FIELD),
)
const EDIT_CONTEXT: WorkbenchEditContext = { sessionId: 17, docLoadId: 3 }

interface StepKindChoice {
  readonly kind:
    | 'DataRequest'
    | 'FormRequest'
    | 'Rule'
    | 'LogicExtension'
    | 'Notification'
    | 'Pause'
    | 'Orchestration'
    | 'CrossReference'
  readonly type: string
  readonly subType?: string
}

const INSERT_KINDS: readonly StepKindChoice[] = [
  { kind: 'Rule', type: 'Rule' },
  { kind: 'Notification', type: 'Notification' },
  { kind: 'Pause', type: 'Pause' },
  { kind: 'DataRequest', type: 'ServiceRequest', subType: 'DATA_REQUEST' },
  { kind: 'FormRequest', type: 'ServiceRequest', subType: 'FORM_REQUEST' },
  { kind: 'LogicExtension', type: 'LogicExtension' },
  { kind: 'Orchestration', type: 'Orchestration' },
  { kind: 'CrossReference', type: 'CrossReference' },
]

interface ModelNode {
  key: string
  fields: Record<string, unknown>
  trueAction: ModelNode[] | undefined
  falseAction: ModelNode[] | undefined
}

interface ModelSnapshot {
  readonly rootField: typeof ROOT_FIELD
  rows: ModelNode[]
}

interface PendingSave {
  readonly reply: WorkbenchSaveReply
  readonly prefixLength: number
  readonly modelBaseKey: string
  readonly modelPrefixIds: readonly number[]
}

interface OrchModel {
  snapshot: ModelSnapshot
  selection: CanvasSelection
  past: ModelSnapshot[]
  future: ModelSnapshot[]
  patchIds: number[]
  nextPatchToken: number
  baseKey: string
  revision: number
  conflict: boolean
  pendingSaves: number
}

interface OrchReal {
  doc: OrchestrationWorkbenchDoc
  readonly context: WorkbenchEditContext
  readonly pendingSaves: PendingSave[]
  readonly options: { readonly ignoreStaleTicket: boolean }
}

function makeSingle(): StudioSingleUdoResponse {
  return {
    omwObjectName: OBJECT_NAME,
    name: OBJECT_NAME,
    description: 'R13.A7 model fixture',
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData: structuredClone(INITIAL_SNAPSHOT) as Record<string, unknown>,
    rawEnvelope: {},
  }
}

function openFixtureDoc(): OrchestrationWorkbenchDoc {
  const opened = openWorkbenchDoc({ family: 'orchestration', single: makeSingle() })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration doc')
  }
  return opened
}

function cloneNode(node: ModelNode): ModelNode {
  return {
    key: node.key,
    fields: structuredClone(node.fields),
    trueAction: node.trueAction?.map(cloneNode),
    falseAction: node.falseAction?.map(cloneNode),
  }
}

function cloneSnapshot(snapshot: ModelSnapshot): ModelSnapshot {
  return { rootField: snapshot.rootField, rows: snapshot.rows.map(cloneNode) }
}

function readAtPath(root: unknown, path: readonly WirePathSegment[]): unknown {
  let current = root
  for (const segment of path) {
    if (typeof segment === 'number') {
      if (!Array.isArray(current)) {
        return undefined
      }
      current = current[segment]
    } else if (typeof segment === 'string') {
      if (typeof current !== 'object' || current === null || Array.isArray(current)) {
        return undefined
      }
      current = (current as Record<string, unknown>)[segment]
    } else {
      return undefined
    }
  }
  return current
}

function snapshotFromDoc(doc: OrchestrationWorkbenchDoc): ModelSnapshot {
  const wire = currentWireSnapshot(doc)
  const pathToKey = new Map<string, StepKey>()
  for (const entry of doc.stepIndex.entries) {
    pathToKey.set(JSON.stringify(entry.path), entry.key)
  }
  const buildRows = (rawRows: unknown, prefix: readonly (string | number)[]): ModelNode[] => {
    if (!Array.isArray(rawRows)) {
      return []
    }
    const rows: ModelNode[] = []
    rawRows.forEach((raw, index) => {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return
      }
      const row = raw as Record<string, unknown>
      const path = [...prefix, index]
      const key = pathToKey.get(JSON.stringify(path))
      if (key === undefined) {
        throw new Error(`Missing key for row at ${JSON.stringify(path)}`)
      }
      const fields: Record<string, unknown> = {}
      for (const [field, value] of Object.entries(row)) {
        if (field !== 'trueActions' && field !== 'falseActions') {
          fields[field] = structuredClone(value)
        }
      }
      rows.push({
        key,
        fields,
        trueAction: Array.isArray(row['trueActions'])
          ? buildRows(row['trueActions'], [...path, 'trueActions'])
          : undefined,
        falseAction: Array.isArray(row['falseActions'])
          ? buildRows(row['falseActions'], [...path, 'falseActions'])
          : undefined,
      })
    })
    return rows
  }
  return {
    rootField: ROOT_FIELD,
    rows: buildRows(wire[ROOT_FIELD], [ROOT_FIELD]),
  }
}

function rawNode(node: ModelNode): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(node.fields)
  if (node.trueAction !== undefined) {
    out['trueActions'] = node.trueAction.map(rawNode)
  }
  if (node.falseAction !== undefined) {
    out['falseActions'] = node.falseAction.map(rawNode)
  }
  return out
}

function modelRowsRaw(snapshot: ModelSnapshot): Record<string, unknown>[] {
  return snapshot.rows.map(rawNode)
}

function walkNodes(rows: readonly ModelNode[], visit: (node: ModelNode) => void): void {
  for (const node of rows) {
    visit(node)
    if (node.trueAction !== undefined) {
      walkNodes(node.trueAction, visit)
    }
    if (node.falseAction !== undefined) {
      walkNodes(node.falseAction, visit)
    }
  }
}

function modelNodes(snapshot: ModelSnapshot): ModelNode[] {
  const out: ModelNode[] = []
  walkNodes(snapshot.rows, (node) => out.push(node))
  return out
}

function findModelNode(rows: readonly ModelNode[], key: string): ModelNode | undefined {
  for (const node of rows) {
    if (node.key === key) {
      return node
    }
    const trueFound =
      node.trueAction === undefined ? undefined : findModelNode(node.trueAction, key)
    if (trueFound !== undefined) {
      return trueFound
    }
    const falseFound =
      node.falseAction === undefined ? undefined : findModelNode(node.falseAction, key)
    if (falseFound !== undefined) {
      return falseFound
    }
  }
  return undefined
}

function modelHasKey(snapshot: ModelSnapshot, key: string): boolean {
  return findModelNode(snapshot.rows, key) !== undefined
}

function isRuleNode(node: ModelNode): boolean {
  const type = node.fields['type']
  return typeof type === 'string' && type.trim().toLowerCase().replaceAll(/[\s-]/g, '') === 'rule'
}

function countNodes(rows: readonly ModelNode[]): number {
  let count = 0
  walkNodes(rows, () => {
    count += 1
  })
  return count
}

function laneRowsMutable(snapshot: ModelSnapshot, lane: Lane): ModelNode[] | undefined {
  if (lane.kind === 'root') {
    return snapshot.rows
  }
  const parent = findModelNode(snapshot.rows, lane.parent)
  if (parent === undefined || !isRuleNode(parent)) {
    return undefined
  }
  if (lane.arm === 'true') {
    parent.trueAction ??= []
    return parent.trueAction
  }
  parent.falseAction ??= []
  return parent.falseAction
}

function laneRows(snapshot: ModelSnapshot, lane: Lane): readonly ModelNode[] | undefined {
  if (lane.kind === 'root') {
    return snapshot.rows
  }
  const parent = findModelNode(snapshot.rows, lane.parent)
  if (parent === undefined || !isRuleNode(parent)) {
    return undefined
  }
  return lane.arm === 'true' ? (parent.trueAction ?? []) : (parent.falseAction ?? [])
}

function modelLanes(snapshot: ModelSnapshot): Lane[] {
  const lanes: Lane[] = [{ kind: 'root' }]
  walkNodes(snapshot.rows, (node) => {
    if (isRuleNode(node)) {
      lanes.push({ kind: 'branch', parent: node.key as StepKey, arm: 'true' })
      lanes.push({ kind: 'branch', parent: node.key as StepKey, arm: 'false' })
    }
  })
  return lanes
}

function removeNodeFromList(rows: ModelNode[], key: string): ModelNode | undefined {
  const index = rows.findIndex((node) => node.key === key)
  if (index >= 0) {
    const [removed] = rows.splice(index, 1)
    return removed
  }
  for (const node of rows) {
    if (node.trueAction !== undefined) {
      const found = removeNodeFromList(node.trueAction, key)
      if (found !== undefined) {
        return found
      }
    }
    if (node.falseAction !== undefined) {
      const found = removeNodeFromList(node.falseAction, key)
      if (found !== undefined) {
        return found
      }
    }
  }
  return undefined
}

function modelApplyMove(
  snapshot: ModelSnapshot,
  key: string,
  slot: Slot,
): ModelSnapshot | undefined {
  const draft = cloneSnapshot(snapshot)
  const removed = removeNodeFromList(draft.rows, key)
  if (removed === undefined) {
    return undefined
  }
  const destination = laneRowsMutable(draft, slot.lane)
  if (destination === undefined) {
    return undefined
  }
  if (slot.before === null) {
    destination.push(removed)
    return draft
  }
  const index = destination.findIndex((node) => node.key === slot.before)
  if (index < 0) {
    return undefined
  }
  destination.splice(index, 0, removed)
  return draft
}

function modelInsert(
  snapshot: ModelSnapshot,
  slot: Slot,
  key: string,
  fields: Record<string, unknown>,
): ModelSnapshot | undefined {
  const draft = cloneSnapshot(snapshot)
  const destination = laneRowsMutable(draft, slot.lane)
  if (destination === undefined) {
    return undefined
  }
  const node: ModelNode = {
    key,
    fields: structuredClone(fields),
    trueAction: [],
    falseAction: [],
  }
  if (slot.before === null) {
    destination.push(node)
    return draft
  }
  const index = destination.findIndex((candidate) => candidate.key === slot.before)
  if (index < 0) {
    return undefined
  }
  destination.splice(index, 0, node)
  return draft
}

function modelDelete(snapshot: ModelSnapshot, key: string): ModelSnapshot | undefined {
  const draft = cloneSnapshot(snapshot)
  const removed = removeNodeFromList(draft.rows, key)
  return removed === undefined ? undefined : draft
}

function currentSelectionFor(snapshot: ModelSnapshot, selection: CanvasSelection): CanvasSelection {
  if (selection.kind !== 'step') {
    return selection
  }
  return modelHasKey(snapshot, selection.key) ? selection : CANVAS_SELECTION_NONE
}

function currentTicket(
  doc: OrchestrationWorkbenchDoc,
  context: WorkbenchEditContext,
): WorkbenchAsyncTicket {
  return {
    sessionId: context.sessionId,
    docLoadId: context.docLoadId,
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
  }
}

function editTicket(
  doc: OrchestrationWorkbenchDoc,
  context: WorkbenchEditContext,
  mode: number,
): WorkbenchAsyncTicket {
  const base = currentTicket(doc, context)
  switch (mode) {
    case 0:
      return base
    case 1:
      return { ...base, revision: doc.revision + 1 }
    case 2:
      return { ...base, sessionId: context.sessionId + 1 }
    case 3:
      return { ...base, omwObjectName: `${doc.server.omwObjectName}__OTHER` }
    default:
      return { ...base, baseFingerprint: 'r13-a7-stale-base-fingerprint' }
  }
}

function selectTicket(
  doc: OrchestrationWorkbenchDoc,
  context: WorkbenchEditContext,
  mode: number,
): WorkbenchAsyncTicket {
  const base = currentTicket(doc, context)
  if (mode === 1) {
    return { ...base, revision: doc.revision + 9 }
  }
  if (mode === 2) {
    return { ...base, docLoadId: context.docLoadId + 1 }
  }
  if (mode === 3) {
    return { ...base, baseFingerprint: 'r13-a7-stale-base-fingerprint' }
  }
  return base
}

function readRawRow(doc: OrchestrationWorkbenchDoc, key: StepKey): unknown {
  const entry = doc.stepIndex.byKey.get(key)
  return entry === undefined ? undefined : readAtPath(currentWireSnapshot(doc), entry.path)
}

function describeFlowTree(tree: FlowTree): unknown {
  const describeRows = (rows: readonly FlowTreeRow[]): unknown[] =>
    rows.map((row) => ({
      key: row.key,
      name: row.name,
      isRule: row.isRule,
      trueState: row.trueBranch.state,
      falseState: row.falseBranch.state,
      trueRows: describeRows(row.trueBranch.rows),
      falseRows: describeRows(row.falseBranch.rows),
    }))
  return { rootField: tree.rootField, rows: describeRows(tree.rows) }
}

function expectModelMatchesReal(model: OrchModel, real: OrchReal): void {
  const wire = currentWireSnapshot(real.doc)
  expect(wire[ROOT_FIELD], 'E3 persisted wire rows match the reference model').toEqual(
    modelRowsRaw(model.snapshot),
  )
  const { [ROOT_FIELD]: _steps, ...rest } = wire
  expect(rest).toEqual(INITIAL_META)
  expect(real.doc.revision).toBe(model.revision)
  expect(real.doc.selection).toEqual(model.selection)
  expect(real.doc.patches.length).toBe(model.patchIds.length)
  expect(real.doc.cursor).toBe(model.past.length)
  expect(activeWorkbenchPatches(real.doc).length).toBe(model.past.length)
  expect(real.doc.patches.length).toBe(model.past.length + model.future.length)
  expect(canUndoWorkbenchDoc(real.doc)).toBe(model.past.length > 0)
  expect(canRedoWorkbenchDoc(real.doc)).toBe(model.future.length > 0)
  expect(hasBaselineConflict(real.doc)).toBe(model.conflict)
  expect(real.doc.baseFingerprint).toBe(model.baseKey)
}

function setupOrchestrator(options: { readonly ignoreStaleTicket: boolean }): {
  model: OrchModel
  real: OrchReal
} {
  const doc = openFixtureDoc()
  const snapshot = snapshotFromDoc(doc)
  const model: OrchModel = {
    snapshot,
    selection: doc.selection,
    past: [],
    future: [],
    patchIds: [],
    nextPatchToken: 1,
    baseKey: doc.baseFingerprint,
    revision: doc.revision,
    conflict: false,
    pendingSaves: 0,
  }
  const real: OrchReal = {
    doc,
    context: EDIT_CONTEXT,
    pendingSaves: [],
    options,
  }
  return { model, real }
}

function recordAppliedEdit(
  model: OrchModel,
  beforeSnapshot: ModelSnapshot,
  nextSnapshot: ModelSnapshot,
  nextSelection?: CanvasSelection,
): void {
  const cursor = model.past.length
  model.past.push(beforeSnapshot)
  model.future = []
  model.snapshot = nextSnapshot
  model.patchIds = [...model.patchIds.slice(0, cursor), model.nextPatchToken]
  model.nextPatchToken += 1
  model.selection = currentSelectionFor(nextSnapshot, nextSelection ?? model.selection)
  model.revision += 1
}

function runEdit(
  real: OrchReal,
  action: CanvasCommandAction,
  ticketMode: number,
): {
  readonly before: OrchestrationWorkbenchDoc
  readonly stale: boolean
  readonly result: CanvasCommandResult
} {
  const before = real.doc
  const stale = ticketMode !== 0
  const ticket =
    stale && real.options.ignoreStaleTicket
      ? currentTicket(before, real.context)
      : editTicket(before, real.context, ticketMode)
  const result = applyCanvasCommand(before, { ticket, action }, real.context)
  return { before, stale, result }
}

function expectStaleRejected(
  model: OrchModel,
  real: OrchReal,
  before: OrchestrationWorkbenchDoc,
  result: CanvasCommandResult,
): void {
  expect(result.kind, 'E4 stale command must be rejected').toBe('rejected')
  if (result.kind === 'rejected') {
    expect(result.reason).toBe('stale')
  }
  expect(result.doc).toBe(before)
  expect(real.doc).toBe(before)
  expectModelMatchesReal(model, real)
}

function expectConflictRejected(
  model: OrchModel,
  real: OrchReal,
  before: OrchestrationWorkbenchDoc,
  result: CanvasCommandResult,
): void {
  expect(result.kind).toBe('rejected')
  if (result.kind === 'rejected') {
    expect(result.reason).toBe('conflict')
  }
  expect(result.doc).toBe(before)
  expect(real.doc).toBe(before)
  expectModelMatchesReal(model, real)
}

class MoveStepCommand {
  constructor(
    private readonly keySelector: number,
    private readonly candidateSelector: number,
    private readonly preferBranch: boolean,
    private readonly ticketMode: number,
  ) {}

  check(model: OrchModel): boolean {
    return modelNodes(model.snapshot).length > 0
  }

  toString(): string {
    return `MoveStep(${this.keySelector},${this.candidateSelector},${this.preferBranch},${this.ticketMode})`
  }

  run(model: OrchModel, real: OrchReal): void {
    const tree = buildFlowTree(currentWireSnapshot(real.doc), real.doc.stepIndex)
    const nodes = modelNodes(model.snapshot)
    let chosen = nodes[this.keySelector % nodes.length]!
    let candidates = declareMoves(tree, chosen.key as StepKey)
    if (this.candidateSelector !== 0 && candidates.length <= 1) {
      const movable = nodes.find((node) => declareMoves(tree, node.key as StepKey).length > 1)
      if (movable !== undefined) {
        chosen = movable
        candidates = declareMoves(tree, movable.key as StepKey)
      }
    }

    // E2: declareMoves has one origin, unique ids, and only non-null legal move slots.
    const origins = candidates.filter((candidate) => candidate.move === null)
    expect(origins.length, 'E2 declareMoves declares exactly one origin').toBe(1)
    expect(candidates.filter((candidate) => candidate.move === null).length).toBe(1)
    expect(new Set(candidates.map((candidate) => candidate.id)).size).toBe(candidates.length)
    expect(
      candidates.every((candidate) => candidate.move !== null || candidate.id === 'origin'),
    ).toBe(true)

    const nonOrigin = candidates.filter((candidate) => candidate.move !== null)
    const branchCandidates = nonOrigin.filter((candidate) => candidate.move?.lane.kind === 'branch')
    const pool = this.preferBranch && branchCandidates.length > 0 ? branchCandidates : nonOrigin
    const candidate =
      this.candidateSelector === 0 || pool.length === 0
        ? origins[0]!
        : pool[(this.candidateSelector - 1) % pool.length]!

    const before = real.doc
    const action: CanvasCommandAction =
      candidate.move === null
        ? { kind: 'move', key: chosen.key as StepKey, to: { lane: { kind: 'root' }, before: null } }
        : { kind: 'move', key: chosen.key as StepKey, to: candidate.move }
    const { stale, result } = runEdit(real, action, this.ticketMode)
    if (stale) {
      expectStaleRejected(model, real, before, result)
      return
    }
    if (model.conflict) {
      expectConflictRejected(model, real, before, result)
      return
    }
    if (candidate.move === null) {
      expect(result.kind, 'E6 origin move is unchanged').toBe('unchanged')
      expect(result.doc).toBe(before)
      expectModelMatchesReal(model, real)
      return
    }

    expect(result.kind).toBe('applied')
    expect(result.doc.revision).toBe(before.revision + 1)
    expect(result.doc.cursor).toBe(before.cursor + 1)
    expect(activeWorkbenchPatches(result.doc).length).toBe(
      activeWorkbenchPatches(before).length + 1,
    )
    const beforeKeySet = new Set(real.doc.stepIndex.keys)
    const nextKeySet = new Set(result.doc.stepIndex.keys)
    expect([...nextKeySet].sort()).toEqual([...beforeKeySet].sort())
    expect(readRawRow(result.doc, chosen.key as StepKey), 'E3 moved row is verbatim').toEqual(
      readRawRow(before, chosen.key as StepKey),
    )
    const resultTree = buildFlowTree(currentWireSnapshot(result.doc), result.doc.stepIndex)
    expect(describeFlowTree(resultTree), 'E1 preview equals commit').toEqual(
      describeFlowTree(candidate.state()),
    )
    expect(() => viewOrchestrationDraft(result.doc)).not.toThrow()

    const expectedSnapshot = modelApplyMove(model.snapshot, chosen.key, candidate.move)
    expect(expectedSnapshot).toBeDefined()
    real.doc = result.doc
    recordAppliedEdit(model, model.snapshot, expectedSnapshot!)
    expectModelMatchesReal(model, real)
  }
}

class InsertStepCommand {
  constructor(
    private readonly kindSelector: number,
    private readonly laneSelector: number,
    private readonly beforeSelector: number,
    private readonly ticketMode: number,
  ) {}

  check(model: OrchModel): boolean {
    return modelLanes(model.snapshot).length > 0
  }

  toString(): string {
    return `InsertStep(${this.kindSelector},${this.laneSelector},${this.beforeSelector},${this.ticketMode})`
  }

  run(model: OrchModel, real: OrchReal): void {
    const lanes = modelLanes(model.snapshot)
    const lane = lanes[this.laneSelector % lanes.length]!
    const rows = laneRows(model.snapshot, lane) ?? []
    const beforeKey =
      rows.length === 0 || this.beforeSelector % (rows.length + 1) === 0
        ? null
        : (rows[this.beforeSelector % rows.length]?.key as StepKey)
    const slot: Slot = { lane, before: beforeKey }
    const choice = INSERT_KINDS[this.kindSelector % INSERT_KINDS.length]!
    const action: CanvasCommandAction = { kind: 'insert', at: slot, stepKind: choice.kind }
    const before = real.doc
    const { stale, result } = runEdit(real, action, this.ticketMode)
    if (stale) {
      expectStaleRejected(model, real, before, result)
      return
    }
    if (model.conflict) {
      expectConflictRejected(model, real, before, result)
      return
    }

    expect(result.kind).toBe('applied')
    expect(result.doc.revision).toBe(before.revision + 1)
    expect(result.doc.cursor).toBe(before.cursor + 1)
    expect(activeWorkbenchPatches(result.doc).length).toBe(
      activeWorkbenchPatches(before).length + 1,
    )
    const beforeKeys = new Set(before.stepIndex.keys)
    const newKeys = result.doc.stepIndex.keys.filter((key) => !beforeKeys.has(key))
    expect(newKeys).toHaveLength(1)
    const newKey = newKeys[0]!
    const expectedFields: Record<string, unknown> = {
      name: `New ${choice.kind} Step ${countNodes(model.snapshot.rows) + 1}`,
      type: choice.type,
      ...(choice.subType === undefined ? {} : { subType: choice.subType }),
      description: 'Added in local Orchestrator Studio draft.',
      transformations: [],
    }
    const expectedSnapshot = modelInsert(model.snapshot, slot, newKey, expectedFields)
    expect(expectedSnapshot).toBeDefined()
    expect(readRawRow(result.doc, newKey), 'E6 insert writes one generated row').toEqual({
      ...expectedFields,
      trueActions: [],
      falseActions: [],
    })
    expect(selectedStepKeyOf(result.doc.selection)).toBe(newKey)
    expect(() => viewOrchestrationDraft(result.doc)).not.toThrow()
    real.doc = result.doc
    recordAppliedEdit(model, model.snapshot, expectedSnapshot!, selectCanvasStep(newKey))
    expectModelMatchesReal(model, real)
  }
}

class DeleteStepCommand {
  constructor(
    private readonly keySelector: number,
    private readonly ticketMode: number,
  ) {}

  check(model: OrchModel): boolean {
    return modelNodes(model.snapshot).length > 0
  }

  toString(): string {
    return `DeleteStep(${this.keySelector},${this.ticketMode})`
  }

  run(model: OrchModel, real: OrchReal): void {
    const nodes = modelNodes(model.snapshot)
    const target = nodes[this.keySelector % nodes.length]!
    const action: CanvasCommandAction = { kind: 'delete', key: target.key as StepKey }
    const before = real.doc
    const { stale, result } = runEdit(real, action, this.ticketMode)
    if (stale) {
      expectStaleRejected(model, real, before, result)
      return
    }
    if (model.conflict) {
      expectConflictRejected(model, real, before, result)
      return
    }

    expect(result.kind).toBe('applied')
    expect(result.doc.revision).toBe(before.revision + 1)
    expect(result.doc.cursor).toBe(before.cursor + 1)
    expect(activeWorkbenchPatches(result.doc).length).toBe(
      activeWorkbenchPatches(before).length + 1,
    )
    expect(result.doc.stepIndex.byKey.has(target.key as StepKey)).toBe(false)
    const expectedSnapshot = modelDelete(model.snapshot, target.key)
    expect(expectedSnapshot).toBeDefined()
    expect(() => viewOrchestrationDraft(result.doc)).not.toThrow()
    real.doc = result.doc
    recordAppliedEdit(model, model.snapshot, expectedSnapshot!)
    model.selection = currentSelectionFor(model.snapshot, model.selection)
    expect(model.selection).toEqual(result.doc.selection)
    expectModelMatchesReal(model, real)
  }
}

class SelectCommand {
  constructor(
    private readonly selector: number,
    private readonly ticketMode: number,
  ) {}

  check(): boolean {
    return true
  }

  toString(): string {
    return `Select(${this.selector},${this.ticketMode})`
  }

  run(model: OrchModel, real: OrchReal): void {
    const nodes = modelNodes(model.snapshot)
    let target: CanvasSelection
    if (this.selector % 6 === 0) {
      target = CANVAS_SELECTION_NONE
    } else if (this.selector % 6 === 1) {
      target = { kind: 'start' }
    } else if (this.selector % 6 === 2) {
      target = { kind: 'end' }
    } else if (this.selector % 6 === 3) {
      target = selectCanvasStep(`missing-${this.selector}` as StepKey)
    } else if (nodes.length > 0) {
      target = selectCanvasStep(nodes[this.selector % nodes.length]!.key as StepKey)
    } else {
      target = CANVAS_SELECTION_NONE
    }
    const before = real.doc
    const ticket = selectTicket(before, real.context, this.ticketMode)
    const result = applyCanvasCommand(
      before,
      { ticket, action: { kind: 'select', to: target } },
      real.context,
    )
    if (this.ticketMode >= 2) {
      expect(result.kind).toBe('rejected')
      if (result.kind === 'rejected') {
        expect(result.reason).toBe('stale')
      }
      expect(result.doc).toBe(before)
      expectModelMatchesReal(model, real)
      return
    }
    if (target.kind === 'step' && !modelHasKey(model.snapshot, target.key)) {
      expect(result.kind).toBe('rejected')
      if (result.kind === 'rejected') {
        expect(result.reason).toBe('missing')
      }
      expect(result.doc).toBe(before)
      expectModelMatchesReal(model, real)
      return
    }
    if (result.kind === 'unchanged') {
      expect(result.doc).toBe(before)
      expect(result.doc.selection).toEqual(model.selection)
      expectModelMatchesReal(model, real)
      return
    }
    expect(result.kind).toBe('applied')
    expect(result.doc.revision).toBe(before.revision)
    expect(result.doc.patches).toBe(before.patches)
    expect(result.doc.cursor).toBe(before.cursor)
    expect(result.doc.selection).toEqual(target)
    real.doc = result.doc
    model.selection = target
    expectModelMatchesReal(model, real)
  }
}

class UndoCommand {
  check(): boolean {
    return true
  }

  toString(): string {
    return 'Undo()'
  }

  run(model: OrchModel, real: OrchReal): void {
    const before = real.doc
    const result = undoWorkbenchDoc(before)
    if (model.past.length === 0) {
      expect(result).toBe(before)
      expectModelMatchesReal(model, real)
      return
    }
    expect(result.revision).toBe(before.revision + 1)
    expect(result.cursor).toBe(model.past.length - 1)
    const previous = model.past.at(-1)!
    model.past = model.past.slice(0, -1)
    model.future = [model.snapshot, ...model.future]
    model.snapshot = previous
    model.selection = currentSelectionFor(model.snapshot, model.selection)
    model.revision += 1
    real.doc = result
    expect(result.selection).toEqual(model.selection)
    expectModelMatchesReal(model, real)
  }
}

class RedoCommand {
  check(): boolean {
    return true
  }

  toString(): string {
    return 'Redo()'
  }

  run(model: OrchModel, real: OrchReal): void {
    const before = real.doc
    const result = redoWorkbenchDoc(before)
    if (model.future.length === 0) {
      expect(result).toBe(before)
      expectModelMatchesReal(model, real)
      return
    }
    expect(result.revision).toBe(before.revision + 1)
    expect(result.cursor).toBe(model.past.length + 1)
    const next = model.future[0]!
    model.future = model.future.slice(1)
    model.past = [...model.past, model.snapshot]
    model.snapshot = next
    model.selection = currentSelectionFor(model.snapshot, model.selection)
    model.revision += 1
    real.doc = result
    expect(result.selection).toEqual(model.selection)
    expectModelMatchesReal(model, real)
  }
}

class BeginSaveCommand {
  check(): boolean {
    return true
  }

  toString(): string {
    return 'BeginSave()'
  }

  run(model: OrchModel, real: OrchReal): void {
    const doc = real.doc
    const snapshot = currentWireSnapshot(doc)
    const submittedPatches = activeWorkbenchPatches(doc)
    expect(submittedPatches.length).toBe(model.past.length)
    const reply: WorkbenchSaveReply = {
      snapshot: structuredClone(snapshot),
      fingerprint: computeSourceFingerprint(snapshot),
      lifecycle: doc.server.lifecycle,
      submittedPatches,
      baseFingerprint: doc.baseFingerprint,
    }
    real.pendingSaves.push({
      reply,
      prefixLength: submittedPatches.length,
      modelBaseKey: model.baseKey,
      modelPrefixIds: model.patchIds.slice(0, model.past.length),
    })
    model.pendingSaves += 1
    expectModelMatchesReal(model, real)
  }
}

class CompleteSaveCommand {
  check(model: OrchModel): boolean {
    return model.pendingSaves > 0
  }

  toString(): string {
    return 'CompleteSave()'
  }

  run(model: OrchModel, real: OrchReal): void {
    const pending = real.pendingSaves.shift()!
    const before = real.doc
    const beforeSnapshot = currentWireSnapshot(before)
    const beforeKeys = [...before.stepIndex.keys].sort()
    const prefixIntact =
      model.baseKey === pending.modelBaseKey &&
      model.past.length >= pending.prefixLength &&
      pending.modelPrefixIds.every((token, index) => model.patchIds[index] === token)
    const result = applyWorkbenchSaveReply(before, pending.reply)

    expect(result.revision).toBe(before.revision + 1)
    if (prefixIntact) {
      expect(result.conflict).toBeUndefined()
      expect(result.baseFingerprint).toBe(pending.reply.fingerprint)
      expect(result.server.snapshot).toEqual(pending.reply.snapshot)
      expect(result.patches.length).toBe(before.patches.length - pending.prefixLength)
      for (let index = pending.prefixLength; index < before.patches.length; index += 1) {
        expect(result.patches[index - pending.prefixLength]).toBe(before.patches[index])
      }
      expect(result.cursor).toBe(before.cursor - pending.prefixLength)
      expect(currentWireSnapshot(result), 'E7 late save keeps later work exactly once').toEqual(
        beforeSnapshot,
      )
      expect([...result.stepIndex.keys].sort(), 'E7 late save promotion keeps step keys').toEqual(
        beforeKeys,
      )
      model.past = model.past.slice(pending.prefixLength)
      model.patchIds = model.patchIds.slice(pending.prefixLength)
      model.baseKey = pending.reply.fingerprint
      model.conflict = false
    } else {
      expect(result.conflict).toMatchObject({ reason: 'save-history-diverged' })
      expect(result.patches).toBe(before.patches)
      expect(result.cursor).toBe(before.cursor)
      expect(currentWireSnapshot(result), 'E7 divergent save keeps the draft unchanged').toEqual(
        beforeSnapshot,
      )
      expect([...result.stepIndex.keys].sort()).toEqual(beforeKeys)
      model.conflict = true
    }
    model.revision += 1
    model.pendingSaves -= 1
    real.doc = result
    expectModelMatchesReal(model, real)
  }
}

function commandArbs(): readonly fc.Arbitrary<fc.Command<OrchModel, OrchReal>>[] {
  const move = fc
    .tuple(
      fc.integer({ min: 0, max: 120 }),
      fc.integer({ min: 0, max: 120 }),
      fc.boolean(),
      fc.integer({ min: 0, max: 4 }),
    )
    .map(
      ([keySelector, candidateSelector, preferBranch, ticketMode]) =>
        new MoveStepCommand(keySelector, candidateSelector, preferBranch, ticketMode),
    ) as fc.Arbitrary<fc.Command<OrchModel, OrchReal>>
  const insert = fc
    .tuple(
      fc.integer({ min: 0, max: 80 }),
      fc.integer({ min: 0, max: 40 }),
      fc.integer({ min: 0, max: 40 }),
      fc.integer({ min: 0, max: 4 }),
    )
    .map(
      ([kindSelector, laneSelector, beforeSelector, ticketMode]) =>
        new InsertStepCommand(kindSelector, laneSelector, beforeSelector, ticketMode),
    ) as fc.Arbitrary<fc.Command<OrchModel, OrchReal>>
  const remove = fc
    .tuple(fc.integer({ min: 0, max: 80 }), fc.integer({ min: 0, max: 4 }))
    .map(
      ([keySelector, ticketMode]) => new DeleteStepCommand(keySelector, ticketMode),
    ) as fc.Arbitrary<fc.Command<OrchModel, OrchReal>>
  const select = fc
    .tuple(fc.integer({ min: 0, max: 80 }), fc.integer({ min: 0, max: 3 }))
    .map(([selector, ticketMode]) => new SelectCommand(selector, ticketMode)) as fc.Arbitrary<
    fc.Command<OrchModel, OrchReal>
  >
  const undo = fc.constant(new UndoCommand()) as fc.Arbitrary<fc.Command<OrchModel, OrchReal>>
  const redo = fc.constant(new RedoCommand()) as fc.Arbitrary<fc.Command<OrchModel, OrchReal>>
  const beginSave = fc.constant(new BeginSaveCommand()) as fc.Arbitrary<
    fc.Command<OrchModel, OrchReal>
  >
  const completeSave = fc.constant(new CompleteSaveCommand()) as fc.Arbitrary<
    fc.Command<OrchModel, OrchReal>
  >
  return [move, insert, remove, select, undo, redo, beginSave, completeSave]
}

describe('R13.A7 Orchestrator Studio fc.commands model', () => {
  it('satisfies E1-E4, E6 and E7 across shrunk command sequences with deterministic seeds', async () => {
    await fc.assert(
      fc.property(fc.commands(commandArbs(), { maxCommands: 16 }), (commands) =>
        fc.modelRun(() => setupOrchestrator({ ignoreStaleTicket: false }), commands),
      ),
      { numRuns: 50, seed: 20261229 },
    )
  })

  it('negative control: ignoring stale-ticket checks fails the E4 model invariant cleanly', async () => {
    const staleDelete = new DeleteStepCommand(0, 1) as fc.Command<OrchModel, OrchReal>
    const [commands] = await fc.sample(
      fc.commands([fc.constant(staleDelete)], { maxCommands: 1 }),
      { seed: 20261229 },
    )
    expect(() =>
      fc.modelRun(() => setupOrchestrator({ ignoreStaleTicket: true }), commands!),
    ).toThrow(/E4 stale command must be rejected/)
  })
})
