import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  activeRuleOverrides,
  applyCanvasCommand,
  captureGoldenTrace,
  captureWorkbenchRunStamp,
  commitTicketedStepInspectorEdit,
  commitWorkbenchSave,
  computeSourceFingerprint,
  createLocalDebugController,
  currentWireSnapshot,
  openWorkbenchDoc,
  redoWorkbenchDoc,
  runTestSuiteDryRun,
  stepNodeKeyMap,
  undoWorkbenchDoc,
  validateAndSimulateContract,
  viewOrchestrationDraft,
  workbenchRunFreshness,
  type DebugDocumentView,
  type OrchestrationWorkbenchDoc,
  type StudioSingleUdoResponse,
  type WirePathSegment,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
} from './core.ts'
import type { StepKey } from './step-index.ts'

const CONTEXT: WorkbenchEditContext = { sessionId: 11, docLoadId: 4 }

function makeSingle(metaData: Record<string, unknown>): StudioSingleUdoResponse {
  return {
    omwObjectName: 'ORC_StepConsumers',
    name: 'ORC_StepConsumers',
    description: 'step consumers fixture',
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

function ticketOf(doc: OrchestrationWorkbenchDoc): WorkbenchAsyncTicket {
  return {
    sessionId: CONTEXT.sessionId,
    docLoadId: CONTEXT.docLoadId,
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
  }
}

function rowsOf(doc: OrchestrationWorkbenchDoc): readonly unknown[] {
  const snapshot = currentWireSnapshot(doc)
  const rows = snapshot['orchestrationSteps'] ?? snapshot['steps']
  return Array.isArray(rows) ? rows : []
}

function readAtPath(root: unknown, path: readonly WirePathSegment[]): unknown {
  let current = root
  for (const segment of path) {
    if (typeof segment === 'number') {
      current = Array.isArray(current) ? current[segment] : undefined
    } else if (typeof segment === 'string') {
      current =
        typeof current === 'object' && current !== null && !Array.isArray(current)
          ? (current as Record<string, unknown>)[segment]
          : undefined
    } else {
      return undefined
    }
  }
  return current
}

function keyByTag(doc: OrchestrationWorkbenchDoc, tag: string): StepKey {
  const snapshot = currentWireSnapshot(doc)
  for (const entry of doc.stepIndex.entries) {
    const row = readAtPath(snapshot, entry.path)
    if (
      typeof row === 'object' &&
      row !== null &&
      !Array.isArray(row) &&
      (row as Record<string, unknown>)['tag'] === tag
    ) {
      return entry.key
    }
  }
  throw new Error(`Missing tag ${tag}`)
}

function viewOf(doc: OrchestrationWorkbenchDoc): DebugDocumentView {
  return { doc: viewOrchestrationDraft(doc), stepIndex: doc.stepIndex }
}

describe('R12 slice 6a: step consumers address rows by key', () => {
  it('W2: a breakpoint follows its step through reorder, undo and Save', async () => {
    let doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    })
    const keyA = keyByTag(doc, 'A')
    const keyB = keyByTag(doc, 'B')
    const controller = createLocalDebugController(() => viewOf(doc))
    controller.toggleBreakpoint(keyA)
    expect(controller.getSnapshot().breakpoints).toEqual([keyA])

    doc = applyCanvasCommand(
      doc,
      {
        ticket: ticketOf(doc),
        action: { kind: 'move', key: keyA, to: { lane: { kind: 'root' }, before: null } },
      },
      CONTEXT,
    ).doc
    expect(viewOrchestrationDraft(doc).steps.map((step) => step.name)).toEqual(['B', 'A'])
    const afterMoveStart = await controller.start({})
    expect(afterMoveStart.currentStepName).toBe('B')
    expect(afterMoveStart.currentStepKey).toBe(keyB)
    const stoppedAfterMove = await controller.continueToBreakpoint()
    expect(stoppedAfterMove.status).toBe('paused')
    expect(stoppedAfterMove.currentStepName).toBe('A')
    expect(stoppedAfterMove.currentStepKey).toBe(keyA)

    doc = undoWorkbenchDoc(doc)
    expect(viewOrchestrationDraft(doc).steps.map((step) => step.name)).toEqual(['A', 'B'])
    const afterUndoStart = await controller.start({})
    expect(afterUndoStart.currentStepName).toBe('A')
    expect(afterUndoStart.currentStepKey).toBe(keyA)
    expect(controller.getSnapshot().breakpoints).toEqual([keyA])

    doc = redoWorkbenchDoc(doc)
    const snapshot = currentWireSnapshot(doc)
    doc = commitWorkbenchSave(doc, {
      snapshot,
      fingerprint: computeSourceFingerprint(snapshot),
      lifecycle: doc.server.lifecycle,
    })
    expect(doc.stepIndex.keys).toContain(keyA)
    expect(controller.getSnapshot().breakpoints).toEqual([keyA])
    const afterSaveStart = await controller.start({})
    expect(afterSaveStart.currentStepName).toBe('B')
    expect(afterSaveStart.currentStepKey).toBe(keyB)
    const stoppedAfterSave = await controller.continueToBreakpoint()
    expect(stoppedAfterSave.currentStepName).toBe('A')
    expect(stoppedAfterSave.currentStepKey).toBe(keyA)
  })

  it('duplicate native IDs: an inspector edit changes exactly the addressed row', () => {
    const doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        { id: 'dup', name: 'First', type: 'Notification', description: 'original' },
        { id: 'dup', name: 'Second', type: 'Notification', description: 'original' },
      ],
    })
    const siblingBefore = JSON.stringify(rowsOf(doc)[1])
    const keyFirst = doc.stepIndex.keys[0] as StepKey
    const result = commitTicketedStepInspectorEdit(
      doc,
      ticketOf(doc),
      CONTEXT,
      keyFirst,
      (step) => ({ ...step, description: 'changed' }),
    )
    expect(result.kind).toBe('applied')
    const rows = rowsOf(result.doc) as Record<string, unknown>[]
    expect(rows[0]?.['description']).toBe('changed')
    expect(rows[1]?.['description']).toBe('original')
    expect(JSON.stringify(rows[1])).toBe(siblingBefore)
    expect(result.doc.stepIndex.keys).toEqual(doc.stepIndex.keys)

    const structureEdit = commitTicketedStepInspectorEdit(
      result.doc,
      ticketOf(result.doc),
      CONTEXT,
      keyFirst,
      (step) => ({ ...step, id: 'other' }),
    )
    expect(structureEdit.kind).toBe('rejected')
    if (structureEdit.kind === 'rejected') {
      expect(structureEdit.reason).toBe('illegal')
    }
    expect(structureEdit.doc).toBe(result.doc)
  })

  it('inspector transformation edits address the key row and leave the sibling byte-identical', () => {
    const doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        { id: 'dup', name: 'First', type: 'ServiceRequest', subType: 'DATA_REQUEST', tag: 'A' },
        {
          id: 'dup',
          name: 'Second',
          type: 'Notification',
          tag: 'B',
          transformations: [{ input: 'ItemNumber', output: 'Item' }],
        },
      ],
    })
    const keyA = keyByTag(doc, 'A')
    const siblingBefore = JSON.stringify(rowsOf(doc)[1])
    const added = commitTicketedStepInspectorEdit(doc, ticketOf(doc), CONTEXT, keyA, (step) => ({
      ...step,
      transformations: [...step.transformations, { target: 'Qty', source: 'Quantity', extra: {} }],
    }))
    expect(added.kind).toBe('applied')
    const rows = rowsOf(added.doc) as Record<string, unknown>[]
    expect(JSON.stringify(rows[1])).toBe(siblingBefore)
    expect(rows[0]?.['transformations']).toEqual([{ input: 'Quantity', output: 'Qty' }])
    const removed = commitTicketedStepInspectorEdit(
      added.doc,
      ticketOf(added.doc),
      CONTEXT,
      keyA,
      (step) => ({ ...step, transformations: [] }),
    )
    expect(removed.kind).toBe('applied')
    expect((rowsOf(removed.doc)[0] as Record<string, unknown>)['transformations']).toEqual([])
  })

  it('non-record stored rows before the edited step stay byte-identical', () => {
    for (const extra of [[null], [null, 'junk'], ['junk', null]] as const) {
      const doc = open({
        name: 'ORC_StepConsumers',
        orchestrationSteps: [
          ...extra,
          { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
          { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
          { id: 'c', name: 'C', type: 'Notification', tag: 'C' },
        ],
      })
      const keyB = keyByTag(doc, 'B')
      const before = rowsOf(doc)
      const result = commitTicketedStepInspectorEdit(doc, ticketOf(doc), CONTEXT, keyB, (step) => ({
        ...step,
        description: 'changed',
      }))
      expect(result.kind).toBe('applied')
      const after = rowsOf(result.doc)
      expect(after).toHaveLength(before.length)
      for (let index = 0; index < before.length; index += 1) {
        if (index < extra.length) {
          expect(JSON.stringify(after[index])).toBe(JSON.stringify(before[index]))
        }
      }
      const bIndex = extra.length + 1
      expect(after[bIndex]).toMatchObject({ id: 'b', tag: 'B', description: 'changed' })
      expect(JSON.stringify(after[extra.length])).toBe(JSON.stringify(before[extra.length]))
      expect(JSON.stringify(after[bIndex + 1])).toBe(JSON.stringify(before[bIndex + 1]))
    }

    const doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        null,
        {
          id: 'rule',
          name: 'R',
          type: 'Rule',
          tag: 'R',
          trueActions: [null, { id: 'b', name: 'B', type: 'Notification', tag: 'B' }],
          falseActions: [],
        },
      ],
    })
    const keyB = keyByTag(doc, 'B')
    const before = rowsOf(doc)
    const result = commitTicketedStepInspectorEdit(doc, ticketOf(doc), CONTEXT, keyB, (step) => ({
      ...step,
      description: 'changed',
    }))
    expect(result.kind).toBe('applied')
    const after = rowsOf(result.doc) as Record<string, unknown>[]
    expect(after[0]).toBeNull()
    const ruleBefore = before[1] as Record<string, unknown>
    const ruleAfter = after[1] as Record<string, unknown>
    expect(JSON.stringify(ruleAfter['falseActions'])).toBe(
      JSON.stringify(ruleBefore['falseActions']),
    )
    expect((ruleAfter['trueActions'] as unknown[])[0]).toBeNull()
    expect((ruleAfter['trueActions'] as unknown[])[1]).toMatchObject({
      id: 'b',
      tag: 'B',
      description: 'changed',
    })
  })

  it('property: generated documents with non-record rows edit only the key row', async () => {
    const rowArb = fc.record({
      id: fc.string({ minLength: 1, maxLength: 4 }),
      name: fc.string({ minLength: 1, maxLength: 4 }),
      type: fc.constantFrom('Notification', 'Pause', 'Rule'),
      tag: fc.string({ minLength: 1, maxLength: 6 }),
    })
    const nonRecordArb = fc.oneof(
      fc.constant(null),
      fc.string({ maxLength: 4 }),
      fc.integer({ min: -3, max: 3 }),
    )
    const listArb = fc.array(
      fc.oneof(
        rowArb.map((value) => ({ kind: 'row' as const, value })),
        nonRecordArb.map((value) => ({ kind: 'non' as const, value })),
      ),
      { maxLength: 6 },
    )
    await fc.assert(
      fc.property(listArb, listArb, fc.integer({ min: 0, max: 1000 }), (first, second, seed) => {
        const entries = first.map((entry, index) =>
          entry.kind === 'row' ? { ...entry.value, tag: `r_${index}` } : entry.value,
        )
        const nested = second.map((entry, index) =>
          entry.kind === 'row' ? { ...entry.value, tag: `b_${index}` } : entry.value,
        )
        const rows: unknown[] = [...entries]
        if (nested.length > 0) {
          rows.push({
            id: 'rule_row',
            name: 'Rule Row',
            type: 'Rule',
            tag: 'RULE',
            trueActions: nested,
            falseActions: [],
          })
        }
        const tags = [
          ...first.flatMap((entry, index) => (entry.kind === 'row' ? [`r_${index}`] : [])),
          ...second.flatMap((entry, index) => (entry.kind === 'row' ? [`b_${index}`] : [])),
        ]
        if (tags.length === 0) {
          return
        }
        const doc = open({ name: 'ORC_StepConsumers', orchestrationSteps: rows })
        const targetTag = tags[seed % tags.length] as string
        const before = JSON.stringify(rowsOf(doc))
        const result = commitTicketedStepInspectorEdit(
          doc,
          ticketOf(doc),
          CONTEXT,
          keyByTag(doc, targetTag),
          (step) => ({ ...step, description: `edit-${seed}` }),
        )
        expect(result.kind).toBe('applied')
        const afterRows = rowsOf(result.doc)
        expect(afterRows).toHaveLength(rows.length)
        let changed = 0
        const checkList = (beforeList: unknown, afterList: unknown): void => {
          if (!Array.isArray(beforeList) || !Array.isArray(afterList)) {
            expect(JSON.stringify(afterList)).toBe(JSON.stringify(beforeList))
            return
          }
          expect(afterList).toHaveLength(beforeList.length)
          for (let index = 0; index < beforeList.length; index += 1) {
            const beforeRow = beforeList[index]
            const afterRow = afterList[index]
            if (
              typeof beforeRow === 'object' &&
              beforeRow !== null &&
              !Array.isArray(beforeRow) &&
              typeof afterRow === 'object' &&
              afterRow !== null &&
              !Array.isArray(afterRow)
            ) {
              const beforeRecord = beforeRow as Record<string, unknown>
              const afterRecord = afterRow as Record<string, unknown>
              if (beforeRecord['tag'] === targetTag) {
                expect(afterRecord).toMatchObject({ description: `edit-${seed}` })
                expect(
                  JSON.stringify({ ...afterRecord, description: beforeRecord['description'] }),
                ).toBe(JSON.stringify(beforeRecord))
                changed += 1
              } else {
                const stripBranches = (record: Record<string, unknown>) => {
                  const { trueActions: _t, falseActions: _f, ...rest } = record
                  return rest
                }
                expect(JSON.stringify(stripBranches(afterRecord))).toBe(
                  JSON.stringify(stripBranches(beforeRecord)),
                )
                if ('trueActions' in beforeRecord) {
                  checkList(beforeRecord['trueActions'], afterRecord['trueActions'])
                  checkList(beforeRecord['falseActions'], afterRecord['falseActions'])
                }
              }
            } else {
              expect(JSON.stringify(afterRow)).toBe(JSON.stringify(beforeRow))
            }
          }
        }
        checkList(rowsOf(doc), afterRows)
        expect(changed).toBe(1)
        expect(JSON.stringify(rowsOf(result.doc))).not.toBe(before)
      }),
      { numRuns: 40, seed: 20261216 },
    )
  })

  it('refuses missing keys and stale tickets with a reason and changes nothing', () => {
    const doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [{ id: 'a', name: 'A', type: 'Notification', tag: 'A' }],
    })
    const keyA = keyByTag(doc, 'A')
    const stale = commitTicketedStepInspectorEdit(
      doc,
      { ...ticketOf(doc), revision: doc.revision + 1 },
      CONTEXT,
      keyA,
      (step) => ({ ...step, description: 'stale' }),
    )
    expect(stale.kind).toBe('rejected')
    if (stale.kind === 'rejected') {
      expect(stale.reason).toBe('stale')
    }
    expect(stale.doc).toBe(doc)

    const missing = commitTicketedStepInspectorEdit(
      doc,
      ticketOf(doc),
      CONTEXT,
      'missing-key' as StepKey,
      (step) => ({ ...step, description: 'missing' }),
    )
    expect(missing.kind).toBe('rejected')
    if (missing.kind === 'rejected') {
      expect(missing.reason).toBe('missing')
    }
    expect(missing.doc).toBe(doc)
    expect(rowsOf(missing.doc)).toEqual(rowsOf(doc))
  })

  it('golden trace follows the same rule branch as the keyed dry-run override', () => {
    const doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        {
          id: 'r',
          name: 'R',
          type: 'Rule',
          tag: 'R',
          trueActions: [{ id: 't', name: 'T', type: 'Notification', tag: 'T' }],
          falseActions: [{ id: 'f', name: 'F', type: 'Notification', tag: 'F' }],
        },
      ],
    })
    const draft = viewOrchestrationDraft(doc)
    const keyMap = stepNodeKeyMap(draft, doc.stepIndex)
    const ruleKey = keyByTag(doc, 'R')
    const dry = validateAndSimulateContract(draft, {}, { [ruleKey]: false }, (step) =>
      keyMap.get(step),
    )
    expect(dry.trace.map((step) => step.stepId)).toEqual(['r', 'f'])
    const golden = captureGoldenTrace(
      draft,
      {},
      {
        ruleOverrides: { [ruleKey]: false },
        stepKeyOf: (step) => keyMap.get(step),
      },
    )
    expect(golden.spans.map((span) => span.stepId)).toEqual(dry.trace.map((step) => step.stepId))
  })

  it('run stamps stay current through field edits and go out of date after structural moves', () => {
    let doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    })
    const keyA = keyByTag(doc, 'A')
    const keyB = keyByTag(doc, 'B')
    const stamp = captureWorkbenchRunStamp(doc, ticketOf(doc))
    expect(stamp.ticket.revision).toBe(0)
    expect(workbenchRunFreshness(doc, stamp, CONTEXT)).toBe('current')

    const fieldEdit = commitTicketedStepInspectorEdit(
      doc,
      ticketOf(doc),
      CONTEXT,
      keyA,
      (step) => ({ ...step, description: 'field only' }),
    )
    expect(fieldEdit.kind).toBe('applied')
    doc = fieldEdit.doc
    expect(doc.revision).toBe(1)
    expect(workbenchRunFreshness(doc, stamp, CONTEXT)).toBe('current')

    const moved = applyCanvasCommand(
      doc,
      {
        ticket: ticketOf(doc),
        action: { kind: 'move', key: keyB, to: { lane: { kind: 'root' }, before: keyA } },
      },
      CONTEXT,
    )
    expect(moved.kind).toBe('applied')
    doc = moved.doc
    expect(viewOrchestrationDraft(doc).steps.map((step) => step.name)).toEqual(['B', 'A'])
    expect(workbenchRunFreshness(doc, stamp, CONTEXT)).toBe('out-of-date')

    doc = undoWorkbenchDoc(doc)
    expect(viewOrchestrationDraft(doc).steps.map((step) => step.name)).toEqual(['A', 'B'])
    expect(workbenchRunFreshness(doc, stamp, CONTEXT)).toBe('current')

    expect(workbenchRunFreshness(doc, stamp, { sessionId: 99, docLoadId: 4 })).toBe(
      'different-document',
    )
    expect(workbenchRunFreshness(doc, stamp, { sessionId: 11, docLoadId: 5 })).toBe(
      'different-document',
    )
  })

  it('test-suite dry-run results record the StepKey of each traced step with duplicate native IDs', () => {
    const doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        {
          id: 'r',
          name: 'R',
          type: 'Rule',
          tag: 'R',
          trueActions: [{ id: 'dup', name: 'True Duplicate', type: 'Notification', tag: 'T' }],
          falseActions: [{ id: 'dup', name: 'False Duplicate', type: 'Notification', tag: 'F' }],
        },
      ],
    })
    const draft = viewOrchestrationDraft(doc)
    const keyMap = stepNodeKeyMap(draft, doc.stepIndex)
    const ruleKey = keyByTag(doc, 'R')
    const trueKey = keyByTag(doc, 'T')
    const falseKey = keyByTag(doc, 'F')
    const results = runTestSuiteDryRun(
      draft,
      [
        {
          id: 'true_case',
          name: 'True case',
          payload: {},
          ruleOverrides: { [ruleKey]: true },
          assertions: [{ kind: 'traceIncludesStep', stepId: 'dup' }],
        },
        {
          id: 'false_case',
          name: 'False case',
          payload: {},
          ruleOverrides: { [ruleKey]: false },
          assertions: [{ kind: 'traceIncludesStep', stepId: 'dup' }],
        },
      ],
      (step) => keyMap.get(step),
    )
    expect(results[0]?.tracedStepKeys).toEqual([ruleKey, trueKey])
    expect(results[1]?.tracedStepKeys).toEqual([ruleKey, falseKey])
    expect(results[0]?.tracedStepKeys).not.toContain(falseKey)
    expect(results[1]?.tracedStepKeys).not.toContain(trueKey)
  })

  it('deleting a step makes its breakpoint and rule override dormant; undo restores both', async () => {
    let doc = open({
      name: 'ORC_StepConsumers',
      orchestrationSteps: [
        {
          id: 'r',
          name: 'R',
          type: 'Rule',
          tag: 'R',
          trueActions: [{ id: 't', name: 'T', type: 'Notification', tag: 'T' }],
          falseActions: [],
        },
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
      ],
    })
    const ruleKey = keyByTag(doc, 'R')
    const overrides: Record<string, boolean> = { [ruleKey]: false }
    const controller = createLocalDebugController(() => viewOf(doc))
    controller.toggleBreakpoint(ruleKey)
    expect(controller.getSnapshot().breakpoints).toEqual([ruleKey])
    expect(activeRuleOverrides(doc.stepIndex, overrides)).toEqual({ [ruleKey]: false })

    doc = applyCanvasCommand(
      doc,
      { ticket: ticketOf(doc), action: { kind: 'delete', key: ruleKey } },
      CONTEXT,
    ).doc
    expect(controller.getSnapshot().breakpoints).toEqual([])
    expect(activeRuleOverrides(doc.stepIndex, overrides)).toEqual({})
    const dormantStart = await controller.start({}, activeRuleOverrides(doc.stepIndex, overrides))
    expect(dormantStart.currentStepKey).toBe(keyByTag(doc, 'A'))
    const dormantContinue = await controller.continueToBreakpoint()
    expect(dormantContinue.status).toBe('completed')

    doc = undoWorkbenchDoc(doc)
    expect(controller.getSnapshot().breakpoints).toEqual([ruleKey])
    expect(activeRuleOverrides(doc.stepIndex, overrides)).toEqual({ [ruleKey]: false })
    const restoredStart = await controller.start({}, activeRuleOverrides(doc.stepIndex, overrides))
    expect(restoredStart.currentStepKey).toBe(ruleKey)
    expect(restoredStart.executedSteps[0]?.branchDecision).toBe('false')
    const restoredBreakpoint = await controller.start({}, {})
    expect(restoredBreakpoint.currentStepKey).toBe(ruleKey)
  })
})
