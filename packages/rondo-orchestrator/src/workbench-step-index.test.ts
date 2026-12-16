import { describe, expect, it } from 'vite-plus/test'

import {
  activeWorkbenchPatches,
  applyCanvasCommand,
  applyWorkbenchLifecycleUpdate,
  applyWorkbenchSaveReply,
  CANVAS_SELECTION_START,
  commitTicketedStepInspectorEdit,
  commitWorkbenchSave,
  computeSourceFingerprint,
  currentWireSnapshot,
  editOrchestrationDoc,
  insertStepInDoc,
  moveStepInDoc,
  openWorkbenchDoc,
  pushWorkbenchPatches,
  redoWorkbenchDoc,
  resetWorkbenchDraft,
  undoWorkbenchDoc,
  type CanvasSelection,
  type OrchestrationWorkbenchDoc,
  type StudioSingleUdoResponse,
  type WirePathSegment,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
} from './core.ts'

function makeSingle(metaData: Record<string, unknown>): StudioSingleUdoResponse {
  return {
    omwObjectName: 'ORC_ID',
    name: 'ORC_ID',
    description: 'Step identity fixture',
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

function tagMap(doc: OrchestrationWorkbenchDoc): Map<string, string> {
  const snapshot = currentWireSnapshot(doc)
  const result = new Map<string, string>()
  for (const entry of doc.stepIndex.entries) {
    const tag = tagOf(readAtPath(snapshot, entry.path))
    if (tag !== undefined) {
      result.set(tag, entry.key)
    }
  }
  return result
}

function rawSteps(doc: OrchestrationWorkbenchDoc): readonly Record<string, unknown>[] {
  const snapshot = currentWireSnapshot(doc)
  const raw = Array.isArray(snapshot['orchestrationSteps'])
    ? snapshot['orchestrationSteps']
    : snapshot['steps']
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.filter(
    (row): row is Record<string, unknown> =>
      typeof row === 'object' && row !== null && !Array.isArray(row),
  )
}

function newStep(tag: string, extra: Record<string, unknown> = {}) {
  return {
    id: `draft_step_${tag}`,
    name: tag,
    type: 'Notification' as const,
    transformations: [],
    trueActions: [],
    falseActions: [],
    extra: { tag, ...extra },
  }
}

const SELECT_CONTEXT: WorkbenchEditContext = { sessionId: 3, docLoadId: 2 }

function selectByKey(
  doc: OrchestrationWorkbenchDoc,
  selection: CanvasSelection,
): OrchestrationWorkbenchDoc {
  const ticket: WorkbenchAsyncTicket = {
    sessionId: SELECT_CONTEXT.sessionId,
    docLoadId: SELECT_CONTEXT.docLoadId,
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
  }
  return applyCanvasCommand(
    doc,
    { ticket, action: { kind: 'select', to: selection } },
    SELECT_CONTEXT,
  ).doc
}

describe('R12 slice 4: WorkbenchDoc step-index projection and Save promotion', () => {
  it('projects keys through edits, undo/redo and keeps the projection cached across selection', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    })
    const initial = tagMap(doc)
    expect([...initial.keys()]).toEqual(['A', 'B'])
    expect(new Set(initial.values()).size).toBe(2)
    const projected = doc.stepIndex

    const selected = selectByKey(doc, CANVAS_SELECTION_START)
    expect(selected.stepIndex).toBe(projected)
    expect(selected.revision).toBe(doc.revision)

    const edited = commitTicketedStepInspectorEdit(
      doc,
      {
        sessionId: SELECT_CONTEXT.sessionId,
        docLoadId: SELECT_CONTEXT.docLoadId,
        family: doc.family,
        omwObjectName: doc.server.omwObjectName,
        revision: doc.revision,
        baseFingerprint: doc.baseFingerprint,
      },
      SELECT_CONTEXT,
      initial.get('B') as never,
      (step) => ({ ...step, description: 'edited' }),
    )
    expect(edited.kind).toBe('applied')
    const leafEdited = edited.doc
    expect(leafEdited.revision).toBe(doc.revision + 1)
    expect(leafEdited.stepIndex).not.toBe(projected)
    expect(tagMap(leafEdited)).toEqual(initial)

    const inserted = editOrchestrationDoc(doc, (current) => insertStepInDoc(current, newStep('C')))
    const afterInsert = tagMap(inserted)
    expect([...afterInsert.keys()]).toEqual(['A', 'B', 'C'])
    expect(afterInsert.get('A')).toBe(initial.get('A'))
    expect(afterInsert.get('B')).toBe(initial.get('B'))
    expect(afterInsert.get('C')).not.toBe(initial.get('A'))
    expect(afterInsert.get('C')).not.toBe(initial.get('B'))

    const undone = undoWorkbenchDoc(inserted)
    expect(tagMap(undone)).toEqual(initial)
    const redone = redoWorkbenchDoc(undone)
    expect(tagMap(redone)).toEqual(afterInsert)
  })

  it('deletes exactly one row when duplicate native IDs exist', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'dup', name: 'First', type: 'Notification', tag: 'FIRST' },
        { id: 'dup', name: 'Second', type: 'Notification', tag: 'SECOND' },
      ],
    })
    const before = tagMap(doc)
    const firstKey = before.get('FIRST')
    const secondKey = before.get('SECOND')
    expect(firstKey).toBeDefined()
    expect(secondKey).toBeDefined()
    expect(firstKey).not.toBe(secondKey)

    const deleted = pushWorkbenchPatches(doc, [
      { op: 'delete', path: ['orchestrationSteps'], index: 0 },
    ])
    const steps = rawSteps(deleted)
    expect(steps.map((step) => step['tag'])).toEqual(['SECOND'])
    expect(tagMap(deleted)).toEqual(new Map([['SECOND', secondKey as string]]))
    expect(deleted.stepIndex.byKey.get(firstKey as never)).toBeUndefined()
  })

  it('keeps key identity when positional reorder swaps visible positions', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    })
    const before = tagMap(doc)
    const moved = editOrchestrationDoc(doc, (current) => moveStepInDoc(current, 'a', 'down'))
    const after = tagMap(moved)
    expect(after.get('A')).toBe(before.get('A'))
    expect(after.get('B')).toBe(before.get('B'))
    const snapshot = currentWireSnapshot(moved)
    const entryA = moved.stepIndex.byKey.get(before.get('A') as never)
    const entryB = moved.stepIndex.byKey.get(before.get('B') as never)
    expect(tagOf(readAtPath(snapshot, entryA?.path ?? []))).toBe('A')
    expect(tagOf(readAtPath(snapshot, entryB?.path ?? []))).toBe('B')
    expect(entryA?.path).toEqual(['orchestrationSteps', 1])
    expect(entryB?.path).toEqual(['orchestrationSteps', 0])
  })

  it('promotes current keys to the baseline at a confirmed Save and mints fresh keys afterwards', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    })
    const inserted = editOrchestrationDoc(doc, (current) => insertStepInDoc(current, newStep('C')))
    const beforeSave = tagMap(inserted)
    const beforeKeys = new Set(beforeSave.values())
    const snapshot = currentWireSnapshot(inserted)
    const committed = applyWorkbenchSaveReply(inserted, {
      snapshot,
      fingerprint: computeSourceFingerprint(snapshot),
      lifecycle: inserted.server.lifecycle,
      submittedPatches: activeWorkbenchPatches(inserted),
      baseFingerprint: inserted.baseFingerprint,
    })
    expect(committed.conflict).toBeUndefined()
    expect(committed.patches).toEqual([])
    expect(committed.cursor).toBe(0)
    expect(tagMap(committed)).toEqual(beforeSave)
    const savedSnapshot = currentWireSnapshot(committed)
    expect(savedSnapshot['orchestrationSteps']).toEqual(snapshot['orchestrationSteps'])

    const afterSave = editOrchestrationDoc(committed, (current) =>
      insertStepInDoc(current, newStep('D')),
    )
    const afterKeys = tagMap(afterSave)
    expect(afterKeys.get('A')).toBe(beforeSave.get('A'))
    expect(afterKeys.get('B')).toBe(beforeSave.get('B'))
    expect(afterKeys.get('C')).toBe(beforeSave.get('C'))
    expect(beforeKeys.has(afterKeys.get('D') as string)).toBe(false)
    expect(new Set(afterKeys.values()).size).toBe(4)
  })

  it('keeps promoted keys and suffix stamps on a late Save reply', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    })
    const first = editOrchestrationDoc(doc, (current) => insertStepInDoc(current, newStep('C')))
    const submittedPatches = activeWorkbenchPatches(first)
    const submittedSnapshot = currentWireSnapshot(first)
    const baseFingerprint = first.baseFingerprint
    const second = editOrchestrationDoc(first, (current) => insertStepInDoc(current, newStep('D')))
    const beforeReply = tagMap(second)
    const committed = applyWorkbenchSaveReply(second, {
      snapshot: submittedSnapshot,
      fingerprint: computeSourceFingerprint(submittedSnapshot),
      lifecycle: second.server.lifecycle,
      submittedPatches,
      baseFingerprint,
    })
    expect(committed.conflict).toBeUndefined()
    expect(committed.patches).toHaveLength(second.patches.length - submittedPatches.length)
    expect(committed.cursor).toBe(second.cursor - submittedPatches.length)
    expect(tagMap(committed)).toEqual(beforeReply)
    expect(committed.baseFingerprint).toBe(computeSourceFingerprint(submittedSnapshot))

    const undone = undoWorkbenchDoc(committed)
    const undoneTags = tagMap(undone)
    expect([...undoneTags.keys()]).toEqual(['A', 'B', 'C'])
    expect(undoneTags.get('A')).toBe(beforeReply.get('A'))
    expect(undoneTags.get('B')).toBe(beforeReply.get('B'))
    expect(undoneTags.get('C')).toBe(beforeReply.get('C'))
    const redone = redoWorkbenchDoc(undone)
    expect(tagMap(redone)).toEqual(beforeReply)
  })

  it('preserves a redo tail across Save promotion with its stamps', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [{ id: 'a', name: 'A', type: 'Notification', tag: 'A' }],
    })
    const first = editOrchestrationDoc(doc, (current) => insertStepInDoc(current, newStep('B')))
    const second = editOrchestrationDoc(first, (current) => insertStepInDoc(current, newStep('C')))
    const undone = undoWorkbenchDoc(second)
    expect(tagMap(undone).has('C')).toBe(false)
    const beforeReply = tagMap(undone)
    const submittedSnapshot = currentWireSnapshot(undone)
    const committed = applyWorkbenchSaveReply(undone, {
      snapshot: submittedSnapshot,
      fingerprint: computeSourceFingerprint(submittedSnapshot),
      lifecycle: undone.server.lifecycle,
      submittedPatches: activeWorkbenchPatches(undone),
      baseFingerprint: undone.baseFingerprint,
    })
    expect(committed.conflict).toBeUndefined()
    expect(tagMap(committed)).toEqual(beforeReply)
    const redone = redoWorkbenchDoc(committed)
    expect(tagMap(redone)).toEqual(tagMap(second))
    expect(tagMap(redone).get('C')).toBe(tagMap(second).get('C'))
  })

  it('promotes on commitWorkbenchSave, resets to fresh keys, and isolates reopened sessions', () => {
    const metaData = {
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    }
    const doc = open(metaData)
    const inserted = editOrchestrationDoc(doc, (current) => insertStepInDoc(current, newStep('C')))
    const beforeCommit = tagMap(inserted)
    const snapshot = currentWireSnapshot(inserted)
    const committed = commitWorkbenchSave(inserted, {
      snapshot,
      fingerprint: computeSourceFingerprint(snapshot),
      lifecycle: inserted.server.lifecycle,
    })
    expect(committed.patches).toEqual([])
    expect(committed.cursor).toBe(0)
    expect(tagMap(committed)).toEqual(beforeCommit)
    const afterCommit = editOrchestrationDoc(committed, (current) =>
      insertStepInDoc(current, newStep('D')),
    )
    expect(new Set([...beforeCommit.values(), tagMap(afterCommit).get('D') as string]).size).toBe(4)

    const reset = resetWorkbenchDraft(inserted)
    const resetKeys = new Set(tagMap(reset).values())
    for (const key of beforeCommit.values()) {
      expect(resetKeys.has(key)).toBe(false)
    }
    const afterResetInsert = editOrchestrationDoc(reset, (current) =>
      insertStepInDoc(current, newStep('C')),
    )
    const resetInsertKey = tagMap(afterResetInsert).get('C')
    for (const key of beforeCommit.values()) {
      expect(resetInsertKey).not.toBe(key)
    }

    const reopened = open(metaData)
    const originalKeys = new Set(tagMap(doc).values())
    for (const key of tagMap(reopened).values()) {
      expect(originalKeys.has(key)).toBe(false)
    }
  })

  it('keeps keys across a cross-branch transfer and changes keys when the server baseline changes', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        {
          id: 'r',
          name: 'R',
          type: 'Rule',
          tag: 'R',
          falseActions: [{ id: 'f', name: 'F', type: 'Notification', tag: 'F' }],
        },
      ],
    })
    const before = tagMap(doc)
    const transferred = pushWorkbenchPatches(doc, [
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 0,
        path: ['orchestrationSteps', 0, 'falseActions'],
        index: 0,
      },
    ])
    expect(tagMap(transferred)).toEqual(before)
    const snapshot = currentWireSnapshot(transferred)
    const entryA = transferred.stepIndex.byKey.get(before.get('A') as never)
    expect(entryA).toMatchObject({
      path: ['orchestrationSteps', 0, 'falseActions', 0],
      parent: before.get('R'),
      arm: 'false',
      rawIndex: 0,
    })
    expect(tagOf(readAtPath(snapshot, entryA?.path ?? []))).toBe('A')

    const nextServer = {
      name: 'ORC_ID',
      orchestrationSteps: [{ id: 'a', name: 'A', type: 'Notification', tag: 'A_NEW' }],
    }
    const baselineDoc = open({
      name: 'ORC_ID',
      orchestrationSteps: [{ id: 'a', name: 'A', type: 'Notification', tag: 'A' }],
    })
    const oldKeys = new Set(tagMap(baselineDoc).values())
    const changed = applyWorkbenchLifecycleUpdate(baselineDoc, {
      lifecycle: 'reserved',
      serverFingerprint: 'server-moved',
      serverSnapshot: nextServer,
    })
    expect([...tagMap(changed).keys()]).toEqual(['A_NEW'])
    for (const key of tagMap(changed).values()) {
      expect(oldKeys.has(key)).toBe(false)
    }
  })

  it('keeps selection on its key through reorder and never repairs it by step name', () => {
    const doc = open({
      name: 'ORC_ID',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification', tag: 'A' },
        { id: 'b', name: 'B', type: 'Notification', tag: 'B' },
      ],
    })
    const keyB = tagMap(doc).get('B')
    expect(keyB).toBeDefined()
    const selected = selectByKey(doc, { kind: 'step', key: keyB as never })
    expect(selected.selection.kind).toBe('step')
    const reordered = editOrchestrationDoc(selected, (current) =>
      moveStepInDoc(current, 'a', 'down'),
    )
    expect(reordered.selection).toEqual(selected.selection)
    expect(tagMap(reordered).get('B')).toBe(keyB)
    const selectedEntry = reordered.stepIndex.byKey.get(keyB as never)
    expect(tagOf(readAtPath(currentWireSnapshot(reordered), selectedEntry?.path ?? []))).toBe('B')

    const insertedSameName = editOrchestrationDoc(reordered, (current) =>
      insertStepInDoc(current, newStep('B')),
    )
    expect(insertedSameName.selection).toEqual(selected.selection)
    const keptEntry = insertedSameName.stepIndex.byKey.get(keyB as never)
    expect(tagOf(readAtPath(currentWireSnapshot(insertedSameName), keptEntry?.path ?? []))).toBe(
      'B',
    )

    const ticket: WorkbenchAsyncTicket = {
      sessionId: SELECT_CONTEXT.sessionId,
      docLoadId: SELECT_CONTEXT.docLoadId,
      family: insertedSameName.family,
      omwObjectName: insertedSameName.server.omwObjectName,
      revision: insertedSameName.revision,
      baseFingerprint: insertedSameName.baseFingerprint,
    }
    const deleted = applyCanvasCommand(
      insertedSameName,
      {
        ticket,
        action: { kind: 'delete', key: keyB as never },
      },
      SELECT_CONTEXT,
    )
    expect(deleted.kind).toBe('applied')
    expect(deleted.doc.selection).toEqual({ kind: 'none' })
  })

  it('uses a session high-water mark for required numeric stepIds across undo', () => {
    const doc = open({
      name: 'ORC_ID',
      requireStepId: true,
      orchestrationSteps: [{ stepId: 1, name: 'A', type: 'Notification' }],
    })
    const withB = editOrchestrationDoc(doc, (current) => insertStepInDoc(current, newStep('B')))
    expect(rawSteps(withB).map((step) => step['stepId'])).toEqual([1, 2])
    const bKey = tagMap(withB).get('B')

    const undone = undoWorkbenchDoc(withB)
    expect(rawSteps(undone).map((step) => step['stepId'])).toEqual([1])
    const withC = editOrchestrationDoc(undone, (current) => insertStepInDoc(current, newStep('C')))
    expect(rawSteps(withC).map((step) => step['stepId'])).toEqual([1, 3])
    const cKey = tagMap(withC).get('C')
    expect(cKey).not.toBe(bKey)
    expect(tagMap(withC).get('A')).toBe(tagMap(doc).get('A'))
    // Existing native IDs stay untouched after session allocation.
    expect(rawSteps(withC)[0]?.['stepId']).toBe(1)
  })

  it('refuses unsafe numeric stepId overflow without rewriting the document', () => {
    const doc = open({
      name: 'ORC_ID',
      requireStepId: true,
      orchestrationSteps: [{ stepId: Number.MAX_SAFE_INTEGER, name: 'A', type: 'Notification' }],
    })
    const snapshotBefore = currentWireSnapshot(doc)
    expect(() =>
      editOrchestrationDoc(doc, (current) => insertStepInDoc(current, newStep('B'))),
    ).toThrow(RangeError)
    expect(currentWireSnapshot(doc)).toEqual(snapshotBefore)
    expect(doc.revision).toBe(0)
  })
})
