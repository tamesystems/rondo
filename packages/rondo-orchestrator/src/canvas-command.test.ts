import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyCanvasCommand,
  applyWorkbenchLifecycleUpdate,
  CANVAS_SELECTION_NONE,
  CANVAS_SELECTION_START,
  commitTicketedStepInspectorEdit,
  currentWireSnapshot,
  isCanvasTicketCurrent,
  openWorkbenchDoc,
  planCanvasCommand,
  selectCanvasStep,
  selectedStepKeyOf,
  undoWorkbenchDoc,
  viewOrchestrationDraft,
  type CanvasCommandAction,
  type OrchestrationWorkbenchDoc,
  type StudioSingleUdoResponse,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
} from './core.ts'
import { buildFlowTree, declareMoves, type FlowTree, type FlowTreeRow } from './flow-tree.ts'
import type { WirePathSegment } from './graph-ir.ts'
import type { StepKey } from './step-index.ts'

const CONTEXT: WorkbenchEditContext = { sessionId: 7, docLoadId: 3 }

function makeSingle(metaData: Record<string, unknown>): StudioSingleUdoResponse {
  return {
    omwObjectName: 'ORC_Canvas',
    name: 'ORC_Canvas',
    description: 'Canvas command fixture',
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData,
    rawEnvelope: {},
  }
}

function open(metaData: Record<string, unknown>): OrchestrationWorkbenchDoc {
  const opened = openWorkbenchDoc({ family: 'orchestration', single: makeSingle(metaData) })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration workbench doc')
  }
  return opened
}

function ticketOf(
  doc: OrchestrationWorkbenchDoc,
  overrides: Partial<WorkbenchAsyncTicket> = {},
): WorkbenchAsyncTicket {
  return {
    sessionId: CONTEXT.sessionId,
    docLoadId: CONTEXT.docLoadId,
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
    ...overrides,
  }
}

function apply(
  doc: OrchestrationWorkbenchDoc,
  action: CanvasCommandAction,
  ticket: WorkbenchAsyncTicket = ticketOf(doc),
) {
  return applyCanvasCommand(doc, { ticket, action }, CONTEXT)
}

function planFor(
  doc: OrchestrationWorkbenchDoc,
  action: CanvasCommandAction,
  ticket: WorkbenchAsyncTicket = ticketOf(doc),
) {
  return planCanvasCommand(
    {
      family: doc.family,
      omwObjectName: doc.server.omwObjectName,
      revision: doc.revision,
      baseFingerprint: doc.baseFingerprint,
      selection: doc.selection,
      conflicted: doc.conflict !== undefined,
      stepIndex: doc.stepIndex,
      snapshot: currentWireSnapshot(doc),
      nativeStepIdHighWater: doc.nativeStepIdHighWater,
    },
    { ticket, action },
    CONTEXT,
  )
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

function tagOf(row: unknown): string | undefined {
  if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
    const tag = (row as Record<string, unknown>)['tag']
    return typeof tag === 'string' ? tag : undefined
  }
  return undefined
}

function keysByTag(doc: OrchestrationWorkbenchDoc): Map<string, StepKey> {
  const snapshot = currentWireSnapshot(doc)
  const out = new Map<string, StepKey>()
  for (const entry of doc.stepIndex.entries) {
    const tag = tagOf(readAtPath(snapshot, entry.path))
    if (tag !== undefined) {
      out.set(tag, entry.key)
    }
  }
  return out
}

function keyByTag(doc: OrchestrationWorkbenchDoc, tag: string): StepKey {
  const key = keysByTag(doc).get(tag)
  if (key === undefined) {
    throw new Error(`Missing key for tag ${tag}`)
  }
  return key
}

function treeOf(doc: OrchestrationWorkbenchDoc): FlowTree {
  return buildFlowTree(currentWireSnapshot(doc), doc.stepIndex)
}

function describeTree(tree: FlowTree): unknown {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripBranches(value: unknown): unknown {
  if (!isRecord(value)) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => key !== 'trueActions' && key !== 'falseActions'),
  )
}

function ancestorKeys(doc: OrchestrationWorkbenchDoc, key: StepKey): Set<StepKey> {
  const out = new Set<StepKey>()
  let current = doc.stepIndex.byKey.get(key)
  while (current !== undefined) {
    out.add(current.key)
    current = current.parent === null ? undefined : doc.stepIndex.byKey.get(current.parent)
  }
  return out
}

function rowOfKey(doc: OrchestrationWorkbenchDoc, key: StepKey): unknown {
  const entry = doc.stepIndex.byKey.get(key)
  if (entry === undefined) {
    return undefined
  }
  return readAtPath(currentWireSnapshot(doc), entry.path)
}

function safelyRun(body: () => void | Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await body()
    } catch (error) {
      if (error instanceof Error && error.name === 'AssertionError') {
        throw error
      }
      expect(error).toBeUndefined()
    }
  }
}

const INSERTABLE_KINDS: readonly (readonly [string, string, string | undefined])[] = [
  ['DataRequest', 'ServiceRequest', 'DATA_REQUEST'],
  ['FormRequest', 'ServiceRequest', 'FORM_REQUEST'],
  ['Custom', 'ServiceRequest', 'CUSTOM'],
  ['Connector', 'ServiceRequest', 'CONNECTOR'],
  ['Report', 'ServiceRequest', 'REPORT'],
  ['Message', 'ServiceRequest', 'MESSAGE'],
  ['Attachment', 'ServiceRequest', 'ATTACHMENTS'],
  ['Watchlist', 'ServiceRequest', 'WATCHLISTS'],
  ['Rule', 'Rule', undefined],
  ['LogicExtension', 'LogicExtension', undefined],
  ['CrossReference', 'CrossReference', undefined],
  ['WhiteList', 'WhiteList', undefined],
  ['Orchestration', 'Orchestration', undefined],
  ['Notification', 'Notification', undefined],
  ['Pause', 'Pause', undefined],
]

function rowsOf(doc: OrchestrationWorkbenchDoc): Record<string, unknown>[] {
  return (currentWireSnapshot(doc) as Record<string, unknown>)['orchestrationSteps'] as Record<
    string,
    unknown
  >[]
}

function assertInsertKindEncoded(kind: string, type: string, subType: string | undefined): void {
  const doc = open({ name: 'ORC_Canvas', orchestrationSteps: [] })
  const result = apply(doc, {
    kind: 'insert',
    at: { lane: { kind: 'root' }, before: null },
    stepKind: kind as never,
  })
  expect(result.kind).toBe('applied')
  const row = rowsOf(result.doc)[0] ?? {}
  expect(row['type']).toBe(type)
  if (subType === undefined) {
    expect(Object.hasOwn(row, 'subType')).toBe(false)
  } else {
    expect(row['subType']).toBe(subType)
  }
  expect(Object.hasOwn(row, 'stepId')).toBe(false)
  expect(Object.hasOwn(row, 'id')).toBe(false)
  expect(row['name']).toBe(`New ${kind} Step 1`)
}

function assertRejectedInsertKinds(): void {
  for (const rejectedKind of ['ServiceRequest', 'Unknown']) {
    const doc = open({ name: 'ORC_Canvas', orchestrationSteps: [] })
    const result = apply(doc, {
      kind: 'insert',
      at: { lane: { kind: 'root' }, before: null },
      stepKind: rejectedKind as never,
    })
    expect(result.kind).toBe('rejected')
    if (result.kind === 'rejected') {
      expect(result.reason).toBe('illegal')
    }
    expect(result.doc).toBe(doc)
  }
}

function assertNestedInsertPlacement(): void {
  const nestedDoc = open({
    name: 'ORC_Canvas',
    orchestrationSteps: [
      {
        id: 'r',
        name: 'Rule R',
        type: 'Rule',
        tag: 'R',
        trueActions: [{ id: 't', name: 'T', type: 'Notification', tag: 'T' }],
        falseActions: [{ id: 'f', name: 'F', type: 'Notification', tag: 'F' }],
      },
    ],
  })
  const nestedInsert = apply(nestedDoc, {
    kind: 'insert',
    at: { lane: { kind: 'root' }, before: null },
    stepKind: 'Notification',
  })
  expect(nestedInsert.kind).toBe('applied')
  expect(rowsOf(nestedInsert.doc)[1]?.['name']).toBe('New Notification Step 4')

  const keyR = keyByTag(nestedDoc, 'R')
  const keyT = keyByTag(nestedDoc, 'T')
  const beforeOtherLane = apply(nestedDoc, {
    kind: 'insert',
    at: { lane: { kind: 'root' }, before: keyT },
    stepKind: 'Notification',
  })
  expect(beforeOtherLane.kind).toBe('rejected')
  if (beforeOtherLane.kind === 'rejected') {
    expect(beforeOtherLane.reason).toBe('illegal')
  }
  expect(beforeOtherLane.doc).toBe(nestedDoc)
  const beforeMissing = apply(nestedDoc, {
    kind: 'insert',
    at: { lane: { kind: 'root' }, before: 'missing' as StepKey },
    stepKind: 'Notification',
  })
  expect(beforeMissing.kind).toBe('rejected')
  const insertBefore = apply(nestedDoc, {
    kind: 'insert',
    at: { lane: { kind: 'root' }, before: keyR },
    stepKind: 'Notification',
  })
  expect(insertBefore.kind).toBe('applied')
  expect(rowsOf(insertBefore.doc).map((row) => row['tag'] ?? row['name'])).toEqual([
    'New Notification Step 4',
    'R',
  ])
}

describe('R12 slice 5 canvas commands', () => {
  it(
    'opens on Start',
    safelyRun(() => {
      const doc = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [{ id: 'a', name: 'A', type: 'Notification' }],
      })
      expect(doc.selection).toEqual(CANVAS_SELECTION_START)
    }),
  )

  it(
    'select checks key existence and document identity but ignores the revision',
    safelyRun(() => {
      const doc = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
          { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
        ],
      })
      const keyA = keyByTag(doc, 'A')
      const keyB = keyByTag(doc, 'B')
      const staleRevision = ticketOf(doc, { revision: doc.revision + 9 })
      const selected = apply(doc, { kind: 'select', to: selectCanvasStep(keyB) }, staleRevision)
      expect(selected.kind).toBe('applied')
      expect(selected.doc).not.toBe(doc)
      expect(selected.doc.revision).toBe(doc.revision)
      expect(selected.doc.patches).toEqual(doc.patches)
      expect(selectedStepKeyOf(selected.doc.selection)).toBe(keyB)

      const same = apply(selected.doc, {
        kind: 'select',
        to: selectCanvasStep(keyB),
      })
      expect(same.kind).toBe('unchanged')
      expect(same.doc).toBe(selected.doc)

      const missing = apply(selected.doc, {
        kind: 'select',
        to: selectCanvasStep('missing-key' as StepKey),
      })
      expect(missing.kind).toBe('rejected')
      if (missing.kind === 'rejected') {
        expect(missing.reason).toBe('missing')
      }
      expect(missing.doc).toBe(selected.doc)

      for (const staleTicket of [
        ticketOf(selected.doc, { sessionId: CONTEXT.sessionId + 1 }),
        ticketOf(selected.doc, { docLoadId: CONTEXT.docLoadId + 1 }),
        ticketOf(selected.doc, { family: 'data_request' }),
        ticketOf(selected.doc, { omwObjectName: 'ORC_Other' }),
        ticketOf(selected.doc, { baseFingerprint: 'other-base' }),
      ]) {
        const rejected = apply(
          selected.doc,
          { kind: 'select', to: CANVAS_SELECTION_START },
          staleTicket,
        )
        expect(rejected.kind).toBe('rejected')
        if (rejected.kind === 'rejected') {
          expect(rejected.reason).toBe('stale')
        }
        expect(rejected.doc).toBe(selected.doc)
      }

      const start = apply(selected.doc, { kind: 'select', to: CANVAS_SELECTION_START })
      expect(start.kind).toBe('applied')
      expect(start.doc.selection).toEqual(CANVAS_SELECTION_START)
      const startSame = apply(start.doc, { kind: 'select', to: CANVAS_SELECTION_START })
      expect(startSame.kind).toBe('unchanged')
      expect(startSame.doc).toBe(start.doc)
      const keyAFromB = apply(selected.doc, { kind: 'select', to: selectCanvasStep(keyA) })
      expect(keyAFromB.kind).toBe('applied')
      expect(selectedStepKeyOf(keyAFromB.doc.selection)).toBe(keyA)
      const keyBFromA = apply(keyAFromB.doc, { kind: 'select', to: selectCanvasStep(keyB) })
      expect(keyBFromA.kind).toBe('applied')
      expect(selectedStepKeyOf(keyBFromA.doc.selection)).toBe(keyB)
      const none = apply(start.doc, { kind: 'select', to: CANVAS_SELECTION_NONE })
      expect(none.kind).toBe('applied')
      expect(none.doc.selection).toEqual(CANVAS_SELECTION_NONE)
      const noneSame = apply(none.doc, { kind: 'select', to: CANVAS_SELECTION_NONE })
      expect(noneSame.kind).toBe('unchanged')
      expect(noneSame.doc).toBe(none.doc)
      expect(selectedStepKeyOf(none.doc.selection)).toBeUndefined()
      expect(keyA).not.toBe(keyB)
      const ticketDoc = {
        family: doc.family,
        omwObjectName: doc.server.omwObjectName,
        revision: doc.revision,
        baseFingerprint: doc.baseFingerprint,
      }
      expect(isCanvasTicketCurrent(undefined, ticketOf(doc), CONTEXT, true)).toBe(false)
      expect(
        isCanvasTicketCurrent(ticketDoc, ticketOf(doc, { revision: 99 }), CONTEXT, false),
      ).toBe(true)
      expect(isCanvasTicketCurrent(ticketDoc, ticketOf(doc, { revision: 99 }), CONTEXT, true)).toBe(
        false,
      )
      expect(isCanvasTicketCurrent(ticketDoc, ticketOf(doc), CONTEXT, true)).toBe(true)
    }),
  )

  it(
    'planner reports exact plan kinds for selection, move, transfer, delete and insert',
    safelyRun(() => {
      const doc = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [],
          },
        ],
      })
      const keyA = keyByTag(doc, 'A')
      const keyR = keyByTag(doc, 'R')
      const selectionPlan = planFor(doc, { kind: 'select', to: CANVAS_SELECTION_NONE })
      expect(selectionPlan.kind).toBe('selection')
      const unchangedPlan = planFor(doc, { kind: 'select', to: CANVAS_SELECTION_START })
      expect(unchangedPlan.kind).toBe('unchanged')
      const sameLanePlan = planFor(doc, {
        kind: 'move',
        key: keyA,
        to: { lane: { kind: 'root' }, before: null },
      })
      expect(sameLanePlan.kind).toBe('patches')
      const crossLanePlan = planFor(doc, {
        kind: 'move',
        key: keyA,
        to: { lane: { kind: 'branch', parent: keyR, arm: 'true' }, before: null },
      })
      expect(crossLanePlan.kind).toBe('patches')
      const deletePlan = planFor(doc, { kind: 'delete', key: keyA })
      expect(deletePlan.kind).toBe('patches')
      const insertPlan = planFor(doc, {
        kind: 'insert',
        at: { lane: { kind: 'root' }, before: null },
        stepKind: 'Notification',
      })
      expect(insertPlan.kind).toBe('patches')
      const missingPlan = planFor(doc, { kind: 'delete', key: 'missing' as StepKey })
      expect(missingPlan.kind).toBe('rejected')
    }),
  )

  it(
    'refuses stale, conflicting, missing and illegal move commands without changing the document',
    safelyRun(() => {
      const doc = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
          { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
        ],
      })
      const keyA = keyByTag(doc, 'A')
      const keyB = keyByTag(doc, 'B')
      const moveToEnd: CanvasCommandAction = {
        kind: 'move',
        key: keyA,
        to: { lane: { kind: 'root' }, before: null },
      }

      for (const staleTicket of [
        ticketOf(doc, { revision: doc.revision + 1 }),
        ticketOf(doc, { sessionId: CONTEXT.sessionId + 1 }),
        ticketOf(doc, { docLoadId: CONTEXT.docLoadId + 1 }),
        ticketOf(doc, { family: 'data_request' }),
        ticketOf(doc, { omwObjectName: 'ORC_Other' }),
        ticketOf(doc, { baseFingerprint: 'other-base' }),
      ]) {
        const rejected = apply(doc, moveToEnd, staleTicket)
        expect(rejected.kind).toBe('rejected')
        if (rejected.kind === 'rejected') {
          expect(rejected.reason).toBe('stale')
        }
        expect(rejected.doc).toBe(doc)
        expect(rejected.doc.revision).toBe(doc.revision)
        expect(rejected.doc.patches).toEqual([])
      }

      const noop = apply(doc, {
        kind: 'move',
        key: keyA,
        to: { lane: { kind: 'root' }, before: keyB },
      })
      expect(noop.kind).toBe('unchanged')
      expect(noop.doc).toBe(doc)
      expect(noop.doc.revision).toBe(doc.revision)

      const missing = apply(doc, {
        kind: 'move',
        key: 'missing-key' as StepKey,
        to: { lane: { kind: 'root' }, before: null },
      })
      expect(missing.kind).toBe('rejected')
      if (missing.kind === 'rejected') {
        expect(missing.reason).toBe('missing')
      }
      expect(missing.doc).toBe(doc)

      const beforeNotInLane = apply(doc, {
        kind: 'move',
        key: keyA,
        to: { lane: { kind: 'root' }, before: 'missing-before' as StepKey },
      })
      expect(beforeNotInLane.kind).toBe('rejected')
      if (beforeNotInLane.kind === 'rejected') {
        expect(beforeNotInLane.reason).toBe('illegal')
      }
      expect(beforeNotInLane.doc).toBe(doc)

      const selfMove = apply(doc, {
        kind: 'move',
        key: keyA,
        to: { lane: { kind: 'root' }, before: keyA },
      })
      expect(selfMove.kind).toBe('rejected')
      if (selfMove.kind === 'rejected') {
        expect(selfMove.reason).toBe('illegal')
      }
      expect(selfMove.doc).toBe(doc)

      const withRule = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [{ id: 't', name: 'T', type: 'Notification', tag: 'T' }],
            falseActions: null,
          },
        ],
      })
      const keyR = keyByTag(withRule, 'R')
      const keyT = keyByTag(withRule, 'T')
      const intoSelf = apply(withRule, {
        kind: 'move',
        key: keyR,
        to: { lane: { kind: 'branch', parent: keyR, arm: 'true' }, before: null },
      })
      expect(intoSelf.kind).toBe('rejected')
      if (intoSelf.kind === 'rejected') {
        expect(intoSelf.reason).toBe('illegal')
      }
      expect(intoSelf.doc).toBe(withRule)
      const intoMalformed = apply(withRule, {
        kind: 'move',
        key: keyT,
        to: { lane: { kind: 'branch', parent: keyR, arm: 'false' }, before: null },
      })
      expect(intoMalformed.kind).toBe('rejected')
      if (intoMalformed.kind === 'rejected') {
        expect(intoMalformed.reason).toBe('illegal')
      }
      expect(intoMalformed.doc).toBe(withRule)

      const dirty = commitTicketedStepInspectorEdit(
        doc,
        ticketOf(doc),
        CONTEXT,
        keyByTag(doc, 'A'),
        (step) => ({ ...step, description: 'changed' }),
      ).doc
      const conflicted = applyWorkbenchLifecycleUpdate(dirty, {
        lifecycle: 'reserved',
        serverFingerprint: 'server-moved',
      })
      expect(conflicted.conflict).toBeDefined()
      const blocked = apply(conflicted, moveToEnd)
      expect(blocked.kind).toBe('rejected')
      if (blocked.kind === 'rejected') {
        expect(blocked.reason).toBe('conflict')
      }
      expect(blocked.doc).toBe(conflicted)
    }),
  )

  it(
    'applies one move or transfer patch for a changed move and keeps every raw field',
    safelyRun(() => {
      const doc = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'a', name: 'A', type: 'FutureKind', tag: 'A', vendorFlag: true, nested: { x: 1 } },
          { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
        ],
      })
      const keyA = keyByTag(doc, 'A')
      const before = currentWireSnapshot(doc)
      const rawA = rowOfKey(doc, keyA)
      const moved = apply(doc, {
        kind: 'move',
        key: keyA,
        to: { lane: { kind: 'root' }, before: null },
      })
      expect(moved.kind).toBe('applied')
      expect(moved.doc.revision).toBe(doc.revision + 1)
      expect(moved.doc.patches).toHaveLength(1)
      expect(moved.doc.patches[0]).toMatchObject({
        op: 'move',
        path: ['orchestrationSteps'],
        fromIndex: 0,
        toIndex: 1,
      })
      expect(moved.doc.cursor).toBe(1)
      expect(moved.doc.undoStops).toEqual([0, 1])
      const after = currentWireSnapshot(moved.doc) as Record<string, unknown>
      const steps = after['orchestrationSteps'] as Record<string, unknown>[]
      expect(steps.map((row) => row['tag'])).toEqual(['B', 'A'])
      expect(steps[1]).toEqual(rawA)
      expect((before['orchestrationSteps'] as Record<string, unknown>[])[0]).toEqual(rawA)

      const cross = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'a', name: 'A', type: 'FutureKind', tag: 'A', vendorFlag: true },
          { id: 'r', name: 'Rule R', type: 'Rule', tag: 'R', trueActions: [] },
        ],
      })
      const crossA = keyByTag(cross, 'A')
      const crossR = keyByTag(cross, 'R')
      const crossRawA = rowOfKey(cross, crossA)
      const transferred = apply(cross, {
        kind: 'move',
        key: crossA,
        to: { lane: { kind: 'branch', parent: crossR, arm: 'true' }, before: null },
      })
      expect(transferred.kind).toBe('applied')
      expect(transferred.doc.patches).toHaveLength(1)
      expect(transferred.doc.patches[0]).toMatchObject({
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 0,
        path: ['orchestrationSteps', 0, 'trueActions'],
        index: 0,
      })
      const transferredSnapshot = currentWireSnapshot(transferred.doc) as Record<string, unknown>
      const ruleRow = (transferredSnapshot['orchestrationSteps'] as Record<string, unknown>[])[0]
      const trueActions = ruleRow?.['trueActions']
      expect(trueActions).toBeDefined()
      expect((trueActions as unknown[])[0]).toEqual(crossRawA)

      const parentBeforeSource = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'r', name: 'Rule R', type: 'Rule', tag: 'R', trueActions: [] },
          { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        ],
      })
      const beforeR = keyByTag(parentBeforeSource, 'R')
      const beforeA = keyByTag(parentBeforeSource, 'A')
      const intoEarlierParent = apply(parentBeforeSource, {
        kind: 'move',
        key: beforeA,
        to: { lane: { kind: 'branch', parent: beforeR, arm: 'true' }, before: null },
      })
      expect(intoEarlierParent.kind).toBe('applied')
      expect(intoEarlierParent.doc.patches[0]).toMatchObject({
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 1,
        path: ['orchestrationSteps', 0, 'trueActions'],
        index: 0,
      })

      const nested = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [{ id: 't', name: 'T', type: 'Notification', tag: 'T' }],
            falseActions: [{ id: 'f', name: 'F', type: 'Notification', tag: 'F' }],
          },
        ],
      })
      const nestedR = keyByTag(nested, 'R')
      const nestedT = keyByTag(nested, 'T')
      const nestedF = keyByTag(nested, 'F')
      const leafAcrossBranches = apply(nested, {
        kind: 'move',
        key: nestedT,
        to: { lane: { kind: 'branch', parent: nestedR, arm: 'false' }, before: nestedF },
      })
      expect(leafAcrossBranches.kind).toBe('applied')
      expect(leafAcrossBranches.doc.patches[0]).toMatchObject({
        op: 'transfer',
        fromPath: ['orchestrationSteps', 0, 'trueActions'],
        fromIndex: 0,
        path: ['orchestrationSteps', 0, 'falseActions'],
        index: 0,
      })
    }),
  )

  it(
    'inserts one encoded row at a slot, allocates numeric stepIds, selects it, and refuses overflow',
    safelyRun(() => {
      const doc = open({
        name: 'ORC_Canvas',
        requireStepId: true,
        orchestrationSteps: [{ stepId: 2, name: 'A', type: 'Notification', tag: 'A' }],
      })
      const inserted = apply(doc, {
        kind: 'insert',
        at: { lane: { kind: 'root' }, before: null },
        stepKind: 'Notification',
      })
      expect(inserted.kind).toBe('applied')
      expect(inserted.doc.patches).toHaveLength(1)
      expect(inserted.doc.patches[0]).toMatchObject({
        op: 'insert',
        path: ['orchestrationSteps'],
        index: 1,
      })
      expect(inserted.doc.revision).toBe(doc.revision + 1)
      const snapshot = currentWireSnapshot(inserted.doc) as Record<string, unknown>
      const rows = snapshot['orchestrationSteps'] as Record<string, unknown>[]
      expect(rows).toHaveLength(2)
      expect(rows[1]).toMatchObject({
        stepId: 3,
        name: 'New Notification Step 2',
        type: 'Notification',
        transformations: [],
        trueActions: [],
        falseActions: [],
      })
      expect(rows[1]?.['id']).toBeUndefined()
      const oldKeys = new Set(doc.stepIndex.keys)
      const newKey = inserted.doc.stepIndex.keys.find((key) => !oldKeys.has(key))
      expect(newKey).toBeDefined()
      expect(selectedStepKeyOf(inserted.doc.selection)).toBe(newKey)

      const undone = undoWorkbenchDoc(inserted.doc)
      expect(undone.cursor).toBe(0)
      expect(currentWireSnapshot(undone)).toEqual(currentWireSnapshot(doc))
      expect(undone.selection).toEqual(CANVAS_SELECTION_NONE)
      const insertedAgain = apply(undone, {
        kind: 'insert',
        at: { lane: { kind: 'root' }, before: null },
        stepKind: 'Notification',
      })
      expect(insertedAgain.kind).toBe('applied')
      const rowsAgain = (currentWireSnapshot(insertedAgain.doc) as Record<string, unknown>)[
        'orchestrationSteps'
      ] as Record<string, unknown>[]
      expect(rowsAgain[1]?.['stepId']).toBe(4)

      const branchDoc = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          {
            id: 'r',
            name: 'Rule R',
            type: 'Rule',
            tag: 'R',
            trueActions: [],
          },
        ],
      })
      const keyR = keyByTag(branchDoc, 'R')
      const branchInsert = apply(branchDoc, {
        kind: 'insert',
        at: { lane: { kind: 'branch', parent: keyR, arm: 'false' }, before: null },
        stepKind: 'Rule',
      })
      expect(branchInsert.kind).toBe('applied')
      const branchSnapshot = currentWireSnapshot(branchInsert.doc) as Record<string, unknown>
      const rule = (branchSnapshot['orchestrationSteps'] as Record<string, unknown>[])[0]
      expect(rule?.['falseActions']).toHaveLength(1)
      const falseActions = rule?.['falseActions']
      expect(Array.isArray(falseActions)).toBe(true)
      expect((falseActions as Record<string, unknown>[])[0]).toMatchObject({
        type: 'Rule',
        name: 'New Rule Step 2',
      })

      const malformed = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'r', name: 'Rule R', type: 'Rule', tag: 'R', falseActions: null },
        ],
      })
      const malformedR = keyByTag(malformed, 'R')
      const illegalBranch = apply(malformed, {
        kind: 'insert',
        at: { lane: { kind: 'branch', parent: malformedR, arm: 'false' }, before: null },
        stepKind: 'Notification',
      })
      expect(illegalBranch.kind).toBe('rejected')
      if (illegalBranch.kind === 'rejected') {
        expect(illegalBranch.reason).toBe('illegal')
      }
      expect(illegalBranch.doc).toBe(malformed)

      const badKind = apply(branchDoc, {
        kind: 'insert',
        at: { lane: { kind: 'root' }, before: null },
        stepKind: 'Unknown',
      })
      expect(badKind.kind).toBe('rejected')
      if (badKind.kind === 'rejected') {
        expect(badKind.reason).toBe('illegal')
      }
      expect(badKind.doc).toBe(branchDoc)

      const overflow = open({
        name: 'ORC_Canvas',
        requireStepId: true,
        orchestrationSteps: [
          { stepId: Number.MAX_SAFE_INTEGER, name: 'A', type: 'Notification', tag: 'A' },
        ],
      })
      const overflowResult = apply(overflow, {
        kind: 'insert',
        at: { lane: { kind: 'root' }, before: null },
        stepKind: 'Notification',
      })
      expect(overflowResult.kind).toBe('rejected')
      if (overflowResult.kind === 'rejected') {
        expect(overflowResult.reason).toBe('illegal')
      }
      expect(overflowResult.doc).toBe(overflow)
    }),
  )

  it(
    'encodes every insertable step kind and counts nested rows for the default name',
    safelyRun(() => {
      for (const [kind, type, subType] of INSERTABLE_KINDS) {
        assertInsertKindEncoded(kind, type, subType)
      }
      assertRejectedInsertKinds()
      assertNestedInsertPlacement()
    }),
  )

  it(
    'deletes exactly one key row and clears selection only when that key disappears',
    safelyRun(() => {
      const doc = open({
        name: 'ORC_Canvas',
        orchestrationSteps: [
          { id: 'dup', name: 'First', type: 'Notification', tag: 'F' },
          { id: 'dup', name: 'Second', type: 'Notification', tag: 'S' },
        ],
      })
      const keyF = keyByTag(doc, 'F')
      const keyS = keyByTag(doc, 'S')
      const selected = apply(doc, { kind: 'select', to: selectCanvasStep(keyS) })
      expect(selected.kind).toBe('applied')
      const deleted = apply(selected.doc, { kind: 'delete', key: keyS })
      expect(deleted.kind).toBe('applied')
      expect(deleted.doc.patches).toHaveLength(1)
      expect(deleted.doc.patches[0]).toMatchObject({
        op: 'delete',
        path: ['orchestrationSteps'],
        index: 1,
      })
      expect(deleted.doc.revision).toBe(selected.doc.revision + 1)
      expect(deleted.doc.selection).toEqual(CANVAS_SELECTION_NONE)
      const rows = (currentWireSnapshot(deleted.doc) as Record<string, unknown>)[
        'orchestrationSteps'
      ] as Record<string, unknown>[]
      expect(rows.map((row) => row['tag'])).toEqual(['F'])

      const selectedFirst = apply(doc, { kind: 'select', to: selectCanvasStep(keyF) })
      const deletedSecond = apply(selectedFirst.doc, { kind: 'delete', key: keyS })
      expect(deletedSecond.kind).toBe('applied')
      expect(selectedStepKeyOf(deletedSecond.doc.selection)).toBe(keyF)

      const missing = apply(deleted.doc, { kind: 'delete', key: keyS })
      expect(missing.kind).toBe('rejected')
      if (missing.kind === 'rejected') {
        expect(missing.reason).toBe('missing')
      }
      expect(missing.doc).toBe(deleted.doc)
    }),
  )

  it(
    'property: every declared candidate commits to state() as one verbatim command and one undo stop',
    safelyRun(async () => {
      await fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 4000 }),
          fc.integer({ min: 0, max: 4000 }),
          fc.integer({ min: 0, max: 4000 }),
          assertCandidateCommitProperty,
        ),
        { numRuns: 25, seed: 20261215 },
      )
    }),
  )
})

function assertRawFieldsPreserved(
  doc: OrchestrationWorkbenchDoc,
  resultDoc: OrchestrationWorkbenchDoc,
  movedKey: StepKey,
  destinationParentKey: StepKey | undefined,
): void {
  const originalSnapshot = currentWireSnapshot(doc)
  const nextSnapshot = currentWireSnapshot(resultDoc)
  expect([...resultDoc.stepIndex.keys].sort()).toEqual([...doc.stepIndex.keys].sort())
  const changingAncestors = new Set<StepKey>([
    ...ancestorKeys(doc, movedKey),
    ...(destinationParentKey === undefined ? [] : ancestorKeys(doc, destinationParentKey)),
  ])
  for (const entry of doc.stepIndex.entries) {
    const originalRaw = readAtPath(originalSnapshot, entry.path)
    const nextEntry = resultDoc.stepIndex.byKey.get(entry.key)
    expect(nextEntry).toBeDefined()
    if (nextEntry === undefined) {
      continue
    }
    const nextRaw = readAtPath(nextSnapshot, nextEntry.path)
    expect(stripBranches(nextRaw)).toEqual(stripBranches(originalRaw))
    if (entry.key === movedKey || !changingAncestors.has(entry.key)) {
      expect(nextRaw).toEqual(originalRaw)
    }
  }
}

function assertCandidateCommitProperty(
  structureSeed: number,
  keySeed: number,
  choiceSeed: number,
): void {
  const doc = open(generateMetaData(structureSeed))
  const tree = treeOf(doc)
  const keys = [...keysByTag(doc).values()]
  expect(keys.length).toBeGreaterThan(0)
  const key = keys[keySeed % keys.length] as StepKey
  const candidates = declareMoves(tree, key)
  expect(candidates.length).toBeGreaterThanOrEqual(1)
  const origins = candidates.filter((candidate) => candidate.move === null)
  expect(origins).toHaveLength(1)
  expect(origins[0]?.id).toBe('origin')
  expect(origins[0]?.state()).toEqual(tree)
  const nonOrigin = candidates.filter((candidate) => candidate.move !== null)
  expect(nonOrigin.length).toBeGreaterThan(0)
  const picked = nonOrigin[choiceSeed % nonOrigin.length]
  expect(picked).toBeDefined()
  if (picked?.move === null || picked?.move === undefined) {
    return
  }
  const commandTicket = ticketOf(doc)
  const result = applyCanvasCommand(
    doc,
    { ticket: commandTicket, action: { kind: 'move', key, to: picked.move } },
    CONTEXT,
  )
  expect(result.kind).toBe('applied')
  expect(result.doc).not.toBe(doc)
  expect(result.doc.revision).toBe(doc.revision + 1)
  expect(result.doc.patches).toHaveLength(1)
  expect(result.doc.cursor).toBe(doc.cursor + 1)
  expect(result.doc.undoStops).toContain(doc.cursor)
  expect(result.doc.undoStops).toContain(result.doc.cursor)
  expect(describeTree(treeOf(result.doc))).toEqual(describeTree(picked.state()))
  expect(() => viewOrchestrationDraft(result.doc)).not.toThrow()
  const destinationParentKey =
    picked.move.lane.kind === 'branch' ? picked.move.lane.parent : undefined
  assertRawFieldsPreserved(doc, result.doc, key, destinationParentKey)
  const stale = applyCanvasCommand(
    result.doc,
    { ticket: commandTicket, action: { kind: 'move', key, to: picked.move } },
    CONTEXT,
  )
  expect(stale.kind).toBe('rejected')
  if (stale.kind === 'rejected') {
    expect(stale.reason).toBe('stale')
  }
  expect(stale.doc).toBe(result.doc)
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function generatorStepType(rng: () => number, isRule: boolean): string {
  if (isRule) {
    return 'Rule'
  }
  return rng() < 0.25 ? 'FutureKind' : 'Notification'
}

function addRuleBranches(
  base: Record<string, unknown>,
  depth: number,
  rng: () => number,
  makeRows: (depth: number, maxCount: number) => unknown[],
): void {
  base['trueActions'] = depth < 2 ? makeRows(depth + 1, 2) : []
  const branchRoll = rng()
  if (branchRoll < 0.22) {
    return
  }
  if (branchRoll < 0.34) {
    base['falseActions'] = null
    return
  }
  base['falseActions'] = depth < 2 ? makeRows(depth + 1, 2) : []
}

function generateMetaData(seed: number): Record<string, unknown> {
  const rng = mulberry32(seed + 17)
  const rootField = seed % 2 === 0 ? 'orchestrationSteps' : 'steps'
  let rowSeq = 0
  const makeRows = (depth: number, maxCount: number): unknown[] => {
    const count = depth === 0 ? 2 + Math.floor(rng() * maxCount) : 1 + Math.floor(rng() * maxCount)
    const rows: unknown[] = []
    for (let i = 0; i < count; i += 1) {
      const tag = `n${rowSeq}`
      rowSeq += 1
      const isRule = rng() < 0.5 || rowSeq % 4 === 0
      const base: Record<string, unknown> = {
        id: `step_${tag}`,
        name: `Step ${tag}`,
        type: generatorStepType(rng, isRule),
        tag,
        vendorFlag: rng() < 0.5,
        nested: { list: [tag, null, Math.floor(rng() * 10)], spelling: 'keepMe' },
        transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
      }
      if (isRule) {
        addRuleBranches(base, depth, rng, makeRows)
      } else if (rng() < 0.2 && depth < 2) {
        base['trueActions'] = makeRows(depth + 1, 1)
      }
      rows.push(base)
      if (rng() < 0.08) {
        rows.push(null)
      }
    }
    return rows
  }
  return {
    name: 'ORC_Canvas',
    productCode: '41',
    [rootField]: makeRows(0, 3),
  }
}
