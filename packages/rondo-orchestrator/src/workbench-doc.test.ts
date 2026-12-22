import { describe, expect, it } from 'vite-plus/test'

import type { CasKv } from '@tamesystems/rondo-stacks/core'
import { createMemoryCasKv } from '@tamesystems/rondo-stacks/testing'

import {
  activeWorkbenchPatches,
  applyCanvasCommand,
  applyWorkbenchLifecycleUpdate,
  applyWorkbenchSaveReply,
  buildDraftScopeKey,
  buildScopedDraftStorageKey,
  buildWorkbenchGitBundle,
  CANVAS_SELECTION_END,
  CANVAS_SELECTION_NONE,
  CANVAS_SELECTION_START,
  canRedoWorkbenchDoc,
  canUndoWorkbenchDoc,
  commitWorkbenchSave,
  computeSourceFingerprint,
  createOfflineStudioClient,
  createScopedDraftCasStore,
  currentWireSnapshot,
  deleteScopedDraft,
  diffWorkbenchDocEntries,
  editComponentDoc,
  hasBaselineConflict,
  hydrateScopedPatchDraft,
  loadScopedDraft,
  openWorkbenchDoc,
  outgoingWireDiffs,
  parseStoredPatchDraft,
  preserveDraftAcrossLifecycle,
  pushWorkbenchPatches,
  rebaseWorkbenchConflict,
  redoWorkbenchDoc,
  resetWorkbenchDraft,
  saveScopedDraft,
  SCOPED_DRAFT_KEY_PREFIX,
  selectCanvasStep,
  selectedStepKeyOf,
  serializeWorkbenchDocToGitFiles,
  undoWorkbenchDoc,
  viewEditableComponentDraft,
  viewOrchestrationDraft,
  type DraftScope,
  type CanvasSelection,
  type KeyValueStore,
  type OrchestrationWorkbenchDoc,
  type StudioSingleUdoResponse,
  type WorkbenchAsyncTicket,
  type WorkbenchEditContext,
} from './core.ts'

function createSpyStore(): KeyValueStore & {
  readonly data: Map<string, string>
  readonly setCalls: string[]
} {
  const data = new Map<string, string>()
  const setCalls: string[] = []
  return {
    data,
    setCalls,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, val) => {
      setCalls.push(key)
      data.set(key, val)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

function makeComponentSingle(
  overrides: Partial<StudioSingleUdoResponse> = {},
): StudioSingleUdoResponse {
  const metaData = overrides.metaData ?? {
    name: 'SREQ_F41021_Qty',
    omwObjectName: 'SREQ_9001',
    targetName: 'F41021',
    targetType: 'table',
    dataServiceType: 'BROWSE',
    returnControlIDs: 'F41021.PQOH|F41021.HCOM',
  }
  return {
    omwObjectName: 'SREQ_9001',
    name: 'SREQ_F41021_Qty',
    description: 'Reads available lot quantity',
    udoType: 'SREQ',
    udoSubtype: 'DATA_REQUEST',
    productCode: '41',
    lifecycle: 'shared',
    metaData,
    rawEnvelope: metaData,
    ...overrides,
  }
}

const CANVAS_CONTEXT: WorkbenchEditContext = { sessionId: 11, docLoadId: 5 }

function canvasTicket(doc: OrchestrationWorkbenchDoc): WorkbenchAsyncTicket {
  return {
    sessionId: CANVAS_CONTEXT.sessionId,
    docLoadId: CANVAS_CONTEXT.docLoadId,
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
  }
}

function selectInWorkbench(
  doc: OrchestrationWorkbenchDoc,
  selection: CanvasSelection,
): OrchestrationWorkbenchDoc {
  const result = applyCanvasCommand(
    doc,
    { ticket: canvasTicket(doc), action: { kind: 'select', to: selection } },
    CANVAS_CONTEXT,
  )
  return result.doc
}

describe('Wave A7-3: Family-discriminated WorkbenchDoc<F> & per-scope patch drafts', () => {
  it('supports uniform patch-stack undo/redo, outgoing wire diffs, and lifecycle outside history for non-ORCH components', () => {
    const single = makeComponentSingle()
    const opened = openWorkbenchDoc({ family: 'data_request', single })
    expect(opened.family).toBe('data_request')
    expect(opened.editable).toBe(true)
    if (opened.family !== 'data_request') {
      throw new Error('Expected data_request workbench doc')
    }

    expect(canUndoWorkbenchDoc(opened)).toBe(false)
    expect(outgoingWireDiffs(opened)).toEqual([])

    const view1 = viewEditableComponentDraft(opened)
    if (view1.kind !== 'data_request') {
      throw new Error('Expected data_request view')
    }
    const edited1 = editComponentDoc(opened, { ...view1, targetName: 'F4102' })
    expect(canUndoWorkbenchDoc(edited1)).toBe(true)
    expect(canRedoWorkbenchDoc(edited1)).toBe(false)
    expect(outgoingWireDiffs(edited1).some((d) => d.path === 'targetName')).toBe(true)
    expect(diffWorkbenchDocEntries(edited1)).toHaveLength(1)

    const view2 = viewEditableComponentDraft(edited1)
    if (view2.kind !== 'data_request') {
      throw new Error('Expected data_request view')
    }
    const edited2 = editComponentDoc(edited1, { ...view2, description: 'Updated desc' })
    expect(diffWorkbenchDocEntries(edited2).length).toBeGreaterThanOrEqual(2)

    // Lifecycle update (Reserve) stays strictly OUTSIDE undo history and preserves patches
    const reserved = applyWorkbenchLifecycleUpdate(edited2, {
      lifecycle: 'reserved',
      serverFingerprint: edited2.server.fingerprint,
    })
    expect(reserved.server.lifecycle).toBe('reserved')
    expect(hasBaselineConflict(reserved)).toBe(false)
    expect(activeWorkbenchPatches(reserved)).toHaveLength(activeWorkbenchPatches(edited2).length)

    // Undo reverts edit #2 while keeping server.lifecycle === 'reserved'
    const undone1 = undoWorkbenchDoc(reserved)
    expect(undone1.server.lifecycle).toBe('reserved')
    expect(currentWireSnapshot(undone1)['targetName']).toBe('F4102')
    expect(canRedoWorkbenchDoc(undone1)).toBe(true)

    // Undo reverts edit #1 back to server snapshot while keeping server.lifecycle === 'reserved'
    const undone2 = undoWorkbenchDoc(undone1)
    expect(undone2.server.lifecycle).toBe('reserved')
    expect(currentWireSnapshot(undone2)['targetName']).toBe('F41021')
    expect(outgoingWireDiffs(undone2)).toEqual([])

    // Redo restores edit #1
    const redone = redoWorkbenchDoc(undone2)
    expect(currentWireSnapshot(redone)['targetName']).toBe('F4102')

    // Git bundle for non-ORCH emits native component JSON without ORCH keys
    const bundle = buildWorkbenchGitBundle(redone)
    const metaKey = Object.keys(bundle.files).find((k) => k.endsWith('/metadata.json'))
    expect(metaKey).toBe('components/data_request/sreq_9001/metadata.json')
    const metaJson = JSON.parse(bundle.files[metaKey ?? ''] ?? '{}') as Record<string, unknown>
    expect(metaJson['targetName']).toBe('F4102')
    expect(metaJson['orchestrationSteps']).toBeUndefined()
    expect(serializeWorkbenchDocToGitFiles(redone).length).toBe(1)

    // Commit save clears patches and updates clean server snapshot
    const savedSnap = currentWireSnapshot(redone)
    const committed = commitWorkbenchSave(redone, {
      snapshot: savedSnap,
      fingerprint: computeSourceFingerprint(savedSnap),
      lifecycle: 'reserved',
    })
    expect(committed.cursor).toBe(0)
    expect(committed.patches).toEqual([])
    expect(committed.server.snapshot['targetName']).toBe('F4102')
  })

  it('enforces zero patches on read-only families even when saved drafts or edits are passed', () => {
    const single: StudioSingleUdoResponse = {
      omwObjectName: 'JET_9901',
      name: 'JET_WarehouseBoard',
      description: 'Warehouse dispatch JET board',
      udoType: 'WLST',
      udoSubtype: 'FORM_REQUEST',
      productCode: '55',
      lifecycle: 'shared',
      metaData: { name: 'JET_WarehouseBoard', entryPoint: 'jet/board/index.html' },
      rawEnvelope: { name: 'JET_WarehouseBoard', entryPoint: 'jet/board/index.html' },
    }
    const opened = openWorkbenchDoc({ family: 'jet_development', single })
    expect(opened.editable).toBe(false)
    expect(opened.patches).toEqual([])
    expect(opened.cursor).toBe(0)

    const attempted = pushWorkbenchPatches(opened, [
      { op: 'set', path: ['entryPoint'], value: 'jet/board/v2.html' },
    ])
    expect(attempted).toBe(opened)
    expect(outgoingWireDiffs(attempted)).toEqual([])
    expect(currentWireSnapshot(attempted)['entryPoint']).toBe('jet/board/index.html')
  })

  it('opens on Start, supports CanvasSelection union (none | start | end | step key), and reconciles selection on undo', async () => {
    const client = createOfflineStudioClient()
    const items = await client.listComponentTree('orchestration')
    const first = items[0]!
    const single = await client.getSingleUdo(first.udoType, first.omwObjectName)
    const opened = openWorkbenchDoc({ family: 'orchestration', single })
    if (opened.family !== 'orchestration') {
      throw new Error('Expected orchestration workbench doc')
    }
    expect(opened.selection).toEqual(CANVAS_SELECTION_START)

    const endSel = selectInWorkbench(opened, CANVAS_SELECTION_END)
    expect(endSel.selection).toEqual({ kind: 'end' })

    const noneSel = selectInWorkbench(endSel, CANVAS_SELECTION_NONE)
    expect(noneSel.selection).toEqual({ kind: 'none' })

    const withNewStepResult = applyCanvasCommand(
      noneSel,
      {
        ticket: canvasTicket(noneSel),
        action: {
          kind: 'insert',
          at: { lane: { kind: 'root' }, before: null },
          stepKind: 'Rule',
        },
      },
      CANVAS_CONTEXT,
    )
    expect(withNewStepResult.kind).toBe('applied')
    const withNewStep = withNewStepResult.doc
    expect(withNewStep.selection.kind).toBe('step')
    const newStepKey = selectedStepKeyOf(withNewStep.selection)
    expect(newStepKey).toBeDefined()
    expect(newStepKey).not.toBe('draft_step_sel_test')
    expect(withNewStep.stepIndex.byKey.has(newStepKey as never)).toBe(true)
    expect(
      viewOrchestrationDraft(withNewStep).steps.some((s) => s.name.startsWith('New Rule Step')),
    ).toBe(true)

    const undone = undoWorkbenchDoc(withNewStep)
    expect(undone.selection).toEqual({ kind: 'none' })
    expect(selectCanvasStep(newStepKey as never).kind).toBe('step')
  })

  it('persists one key per scope with strict boundary validation and surfaces baseline conflicts explicitly', () => {
    const store = createSpyStore()
    const scopeA: DraftScope = {
      serverOrigin: 'https://ais-dv.example.invalid',
      environment: 'JDV920',
      user: 'ALICE',
      componentId: 'data_request',
      omwObjectName: 'SREQ_9001',
    }
    const scopeB: DraftScope = { ...scopeA, omwObjectName: 'SREQ_9002' }

    const keyA = buildScopedDraftStorageKey(scopeA)
    const keyB = buildScopedDraftStorageKey(scopeB)
    expect(keyA.startsWith(SCOPED_DRAFT_KEY_PREFIX)).toBe(true)
    expect(keyA).not.toBe(keyB)

    saveScopedDraft(
      {
        scope: scopeA,
        baselineSnapshot: { name: 'SREQ_F41021_Qty', targetName: 'F41021' },
        baseFingerprint: 'fp-a1',
        patches: [{ op: 'set', path: ['targetName'], value: 'F4102' }],
        lifecycle: 'reserved',
      },
      store,
    )
    saveScopedDraft(
      {
        scope: scopeB,
        baselineSnapshot: { name: 'SREQ_F41021_Qty', targetName: 'F41021' },
        baseFingerprint: 'fp-b1',
        patches: [{ op: 'set', path: ['targetName'], value: 'F4101' }],
        lifecycle: 'personal',
      },
      store,
    )

    // Strictly one independent key per scope
    expect(store.data.size).toBe(2)
    expect(store.data.has(keyA)).toBe(true)
    expect(store.data.has(keyB)).toBe(true)

    // Strict boundary parsing rejects corrupt JSON, wrong version, invalid componentId, and prototype pollution
    expect(parseStoredPatchDraft('{not-json')).toBeUndefined()
    expect(parseStoredPatchDraft({ schemaVersion: 2, scope: scopeA, patches: [] })).toBeUndefined()
    expect(
      parseStoredPatchDraft({
        schemaVersion: 3,
        scope: { ...scopeA, componentId: 'bogus_family' },
        baseFingerprint: 'fp-1',
        patches: [],
        savedAt: '2026-12-15T00:00:00Z',
      }),
    ).toBeUndefined()
    expect(
      parseStoredPatchDraft({
        schemaVersion: 3,
        scope: scopeA,
        baseFingerprint: 'fp-1',
        patches: [{ op: 'set', path: ['__proto__', 'polluted'], value: true }],
        savedAt: '2026-12-15T00:00:00Z',
      }),
    ).toBeUndefined()
    expect(
      parseStoredPatchDraft({
        schemaVersion: 3,
        scope: scopeA,
        baseFingerprint: 'fp-1',
        patches: [{ op: 'move', path: ['steps'], fromIndex: -1, toIndex: 0 }],
        savedAt: '2026-12-15T00:00:00Z',
      }),
    ).toBeUndefined()

    // Swapped payload under another scope key is rejected by scope binding check
    const rawA = store.data.get(keyA)!
    store.data.set(keyB, rawA)
    expect(loadScopedDraft(scopeB, store)).toBeUndefined()

    // preserveDraftAcrossLifecycle NEVER silently overwrites baseFingerprint
    const preserved = preserveDraftAcrossLifecycle(
      scopeA,
      { lifecycle: 'pendingApproval', serverSourceFingerprint: 'fp-a2-server-moved' },
      store,
    )
    expect(preserved?.hasBaselineConflict).toBe(true)
    expect(preserved?.draft.baseFingerprint).toBe('fp-a1')
    expect(preserved?.draft.lifecycle).toBe('pendingApproval')

    // Opening WorkbenchDoc with a mismatched saved draft surfaces conflict explicitly until user resolves it
    const single = makeComponentSingle({
      metaData: {
        name: 'SREQ_F41021_Qty',
        omwObjectName: 'SREQ_9001',
        targetName: 'F41021',
        serverVersion: 2,
      },
    })
    const openedConflict = openWorkbenchDoc({
      family: 'data_request',
      single,
      savedDraft: preserved?.draft,
    })
    expect(hasBaselineConflict(openedConflict)).toBe(true)
    expect(openedConflict.conflict?.reason).toBe('draft-baseline-mismatch')
    expect(openedConflict.baseFingerprint).toBe('fp-a1')
    expect(currentWireSnapshot(openedConflict)['targetName']).toBe('F4102')

    // Explicit rebase adopts server fingerprint and clears conflict while keeping edits
    const rebased = rebaseWorkbenchConflict(openedConflict)
    expect(hasBaselineConflict(rebased)).toBe(false)
    expect(rebased.baseFingerprint).toBe(rebased.server.fingerprint)
    expect(currentWireSnapshot(rebased)['targetName']).toBe('F4102')

    // Explicit reset clears edits & conflict cleanly
    const reset = resetWorkbenchDraft(openedConflict)
    expect(hasBaselineConflict(reset)).toBe(false)
    expect(reset.patches).toEqual([])
    expect(currentWireSnapshot(reset)['targetName']).toBe('F41021')

    // Patch replay failure fails safe without throwing
    const badPatchDraft = saveScopedDraft(
      {
        scope: scopeA,
        baselineSnapshot: { name: 'SREQ_F41021_Qty' },
        baseFingerprint: 'fp-old',
        patches: [{ op: 'delete', path: ['missingArray'], index: 99 }],
      },
      store,
    )
    expect(badPatchDraft.ok).toBe(true)
    if (!badPatchDraft.ok) {
      throw new Error('Expected the draft write to succeed')
    }
    const replayFailed = hydrateScopedPatchDraft(badPatchDraft.draft, {
      snapshot: { name: 'SREQ_F41021_Qty' },
      fingerprint: 'fp-new',
      lifecycle: 'shared',
    })
    expect(replayFailed.hasBaselineConflict).toBe(true)
    expect(replayFailed.replayError).toBeDefined()
    expect(replayFailed.patches).toEqual([])

    deleteScopedDraft(scopeA, store)
    expect(loadScopedDraft(scopeA, store)).toBeUndefined()
  })

  describe('M10 E7 late Save prefix identity', () => {
    it('drops only the identical active save prefix, preserves the redo tail, and freezes divergent history', () => {
      const single = makeComponentSingle()
      const opened = openWorkbenchDoc({ family: 'data_request', single })
      if (opened.family !== 'data_request') {
        throw new Error('Expected data_request workbench doc')
      }
      const targetInput = viewEditableComponentDraft(opened)
      if (targetInput.kind !== 'data_request') {
        throw new Error('Expected data_request view')
      }
      const first = editComponentDoc(opened, { ...targetInput, targetName: 'F4102' })
      const submitted = activeWorkbenchPatches(first)
      const submittedSnapshot = currentWireSnapshot(first)
      const secondView = viewEditableComponentDraft(first)
      if (secondView.kind !== 'data_request') {
        throw new Error('Expected data_request view')
      }
      const second = editComponentDoc(first, { ...secondView, targetName: 'F4103' })
      const redoTailBefore = second.patches[second.cursor - 1]

      const reply = {
        snapshot: submittedSnapshot,
        fingerprint: computeSourceFingerprint(submittedSnapshot),
        lifecycle: 'reserved' as const,
        submittedPatches: submitted,
        baseFingerprint: first.baseFingerprint,
      }
      const committed = applyWorkbenchSaveReply(second, reply)
      expect(committed.conflict).toBeUndefined()
      expect(committed.baseFingerprint).toBe(reply.fingerprint)
      expect(committed.patches).toEqual([redoTailBefore])
      expect(committed.patches[0]).toBe(redoTailBefore)
      expect(committed.cursor).toBe(1)
      expect(committed.undoStops).toEqual([0, 1])
      expect(committed.server.snapshot['targetName']).toBe('F4102')
      expect(currentWireSnapshot(committed)['targetName']).toBe('F4103')

      const undone = undoWorkbenchDoc(committed)
      expect(undone.cursor).toBe(0)
      expect(currentWireSnapshot(undone)['targetName']).toBe('F4102')
      const redone = redoWorkbenchDoc(undone)
      expect(currentWireSnapshot(redone)['targetName']).toBe('F4103')

      // A redo tail survives a save reply at the same cursor.
      const withTailSource = undoWorkbenchDoc(second)
      const withTailSnapshot = currentWireSnapshot(withTailSource)
      const withTail = applyWorkbenchSaveReply(withTailSource, {
        snapshot: withTailSnapshot,
        fingerprint: computeSourceFingerprint(withTailSnapshot),
        lifecycle: 'reserved',
        submittedPatches: activeWorkbenchPatches(withTailSource),
        baseFingerprint: withTailSource.baseFingerprint,
      })
      expect(withTail.conflict).toBeUndefined()
      expect(withTail.patches).toEqual([redoTailBefore])
      expect(withTail.patches[0]).toBe(redoTailBefore)
      expect(withTail.cursor).toBe(0)
      expect(canRedoWorkbenchDoc(withTail)).toBe(true)
      expect(currentWireSnapshot(redoWorkbenchDoc(withTail))['targetName']).toBe('F4103')

      // Undoing past the submitted prefix freezes the replay base and records the incoming server state.
      const undoneFirst = undoWorkbenchDoc(first)
      const undoneView = viewEditableComponentDraft(undoneFirst)
      if (undoneView.kind !== 'data_request') {
        throw new Error('Expected data_request view')
      }
      const rewritten = editComponentDoc(undoneFirst, { ...undoneView, targetName: 'F4102' })
      const conflicted = applyWorkbenchSaveReply(rewritten, reply)
      expect(hasBaselineConflict(conflicted)).toBe(true)
      expect(conflicted.conflict).toMatchObject({
        reason: 'save-history-diverged',
        baseFingerprint: opened.baseFingerprint,
        serverFingerprint: reply.fingerprint,
        serverSnapshot: submittedSnapshot,
      })
      expect(conflicted.server.snapshot).toEqual(opened.server.snapshot)
      expect(conflicted.patches).toEqual(rewritten.patches)
      expect(conflicted.cursor).toBe(rewritten.cursor)
      expect(rebaseWorkbenchConflict(conflicted)).toBe(conflicted)
      const reset = resetWorkbenchDraft(conflicted)
      expect(reset.conflict).toBeUndefined()
      expect(reset.server.snapshot).toEqual(submittedSnapshot)
      expect(reset.server.fingerprint).toBe(reply.fingerprint)
      expect(reset.baseFingerprint).toBe(reply.fingerprint)
    })
  })

  describe('A10-6c1: Scoped draft key escaping and corrupt CAS draft inspection', () => {
    it('escapes :: and % in DraftScope components so distinct scopes never collide on keys or storage', async () => {
      const scopeA: DraftScope = {
        serverOrigin: 'https://a',
        environment: 'JDV::1',
        user: 'U1',
        componentId: 'orchestration',
        omwObjectName: 'ORCH_1',
      }
      const scopeB: DraftScope = {
        serverOrigin: 'https://a',
        environment: 'JDV',
        user: '1::U1',
        componentId: 'orchestration',
        omwObjectName: 'ORCH_1',
      }
      const scopePercent: DraftScope = {
        serverOrigin: 'https://a',
        environment: 'JDV%3A%3A1',
        user: 'U1',
        componentId: 'orchestration',
        omwObjectName: 'ORCH_1',
      }
      const scopeOriginColon: DraftScope = {
        serverOrigin: 'https://a::jdv',
        environment: '1',
        user: 'U1',
        componentId: 'orchestration',
        omwObjectName: 'ORCH_1',
      }
      const scopeOmwColon: DraftScope = {
        serverOrigin: 'https://a',
        environment: 'JDV',
        user: 'U1',
        componentId: 'orchestration',
        omwObjectName: 'ORCH::1',
      }
      const scopeOmwPercent: DraftScope = {
        serverOrigin: 'https://a',
        environment: 'JDV',
        user: 'U1',
        componentId: 'orchestration',
        omwObjectName: 'ORCH%3A%3A1',
      }

      const scopes = [
        scopeA,
        scopeB,
        scopePercent,
        scopeOriginColon,
        scopeOmwColon,
        scopeOmwPercent,
      ]
      const scopeKeys = scopes.map(buildDraftScopeKey)
      const storageKeys = scopes.map(buildScopedDraftStorageKey)
      expect(new Set(scopeKeys).size).toBe(scopes.length)
      expect(new Set(storageKeys).size).toBe(scopes.length)

      // KeyValueStore persistence: saving scopeA and scopeB never collides or overwrites
      const kvStore = createSpyStore()
      const baseSnap = { name: 'ORCH_1', description: 'Original' }
      const savedA = saveScopedDraft(
        {
          scope: scopeA,
          baselineSnapshot: baseSnap,
          baseFingerprint: 'fp-a',
          patches: [{ op: 'set', path: ['description'], value: 'Draft A' }],
        },
        kvStore,
      )
      const savedB = saveScopedDraft(
        {
          scope: scopeB,
          baselineSnapshot: baseSnap,
          baseFingerprint: 'fp-b',
          patches: [{ op: 'set', path: ['description'], value: 'Draft B' }],
        },
        kvStore,
      )
      expect(savedA.ok).toBe(true)
      expect(savedB.ok).toBe(true)
      expect(kvStore.data.size).toBe(2)
      expect(loadScopedDraft(scopeA, kvStore)?.patches).toEqual([
        { op: 'set', path: ['description'], value: 'Draft A' },
      ])
      expect(loadScopedDraft(scopeB, kvStore)?.patches).toEqual([
        { op: 'set', path: ['description'], value: 'Draft B' },
      ])

      // CasKv persistence: saving scopeA and scopeB with ifMatch: null both succeed independently
      const casStore = createScopedDraftCasStore(createMemoryCasKv())
      const casA = await casStore.save(
        {
          scope: scopeA,
          baselineSnapshot: baseSnap,
          baseFingerprint: 'fp-a',
          patches: [{ op: 'set', path: ['description'], value: 'CAS A' }],
        },
        { ifMatch: null },
      )
      const casB = await casStore.save(
        {
          scope: scopeB,
          baselineSnapshot: baseSnap,
          baseFingerprint: 'fp-b',
          patches: [{ op: 'set', path: ['description'], value: 'CAS B' }],
        },
        { ifMatch: null },
      )
      expect(casA.ok).toBe(true)
      expect(casB.ok).toBe(true)
      expect((await casStore.load(scopeA))?.draft.patches).toEqual([
        { op: 'set', path: ['description'], value: 'CAS A' },
      ])
      expect((await casStore.load(scopeB))?.draft.patches).toEqual([
        { op: 'set', path: ['description'], value: 'CAS B' },
      ])
    })

    it('exposes corrupt draft revisions via inspect() and recovers via CAS delete and overwrite', async () => {
      const kv = createMemoryCasKv()
      const store = createScopedDraftCasStore(kv)
      const scope: DraftScope = {
        serverOrigin: 'https://ais.example.test',
        environment: 'JDV920',
        user: 'ALICE',
        componentId: 'orchestration',
        omwObjectName: 'ORCH_CORRUPT_RECOVERY',
      }
      const key = buildScopedDraftStorageKey(scope)
      const validOptions = {
        scope,
        baselineSnapshot: { name: 'ORCH_CORRUPT_RECOVERY', description: 'Original' },
        baseFingerprint: 'fp-clean',
        patches: [{ op: 'set', path: ['description'], value: 'Recovered' }] as const,
        savedAt: '2026-12-22T12:00:00Z',
      }

      // 1. Corrupt JSON entry: inspect returns revision + reason; CAS delete clears it cleanly
      const seededCorrupt = kv.seedRaw(key, '{not-valid-json')
      const inspectedCorrupt = await store.inspect(scope)
      expect(inspectedCorrupt.status).toBe('corrupt')
      if (inspectedCorrupt.status !== 'corrupt') {
        throw new Error('Expected corrupt status for malformed JSON')
      }
      expect(inspectedCorrupt.revision).toBe(seededCorrupt.revision)
      expect(inspectedCorrupt.reason.trim().length).toBeGreaterThan(0)
      expect(inspectedCorrupt.reason).not.toContain('\n')

      // Without the corrupt revision, ifMatch: null conflicts instead of clobbering
      const wedgedSave = await store.save(validOptions, { ifMatch: null })
      expect(wedgedSave).toMatchObject({ ok: false, reason: 'conflict' })

      const cleared = await store.delete(scope, { ifMatch: inspectedCorrupt.revision })
      expect(cleared).toEqual({ ok: true })
      expect(await store.inspect(scope)).toEqual({ status: 'absent' })

      // 2. Schema-invalid draft JSON: inspect returns revision + reason; CAS save overwrites cleanly
      const seededInvalid = kv.seedRaw(
        key,
        JSON.stringify({ schemaVersion: 2, scope, patches: [] }),
      )
      const inspectedInvalid = await store.inspect(scope)
      expect(inspectedInvalid.status).toBe('corrupt')
      if (inspectedInvalid.status !== 'corrupt') {
        throw new Error('Expected corrupt status for schema-invalid draft')
      }
      expect(inspectedInvalid.revision).toBe(seededInvalid.revision)
      expect(inspectedInvalid.reason.trim().length).toBeGreaterThan(0)
      expect(inspectedInvalid.reason).not.toContain('\n')

      const overwritten = await store.save(validOptions, { ifMatch: inspectedInvalid.revision })
      expect(overwritten.ok).toBe(true)
      if (!overwritten.ok) {
        throw new Error('Expected CAS overwrite of schema-invalid draft to succeed')
      }
      expect(overwritten.revision).not.toBe(seededInvalid.revision)
      expect(await store.inspect(scope)).toEqual({
        status: 'ok',
        draft: overwritten.draft,
        revision: overwritten.revision,
      })

      // 3. Scope-mismatched payload under scope key also reports corrupt with its revision
      const otherScope: DraftScope = { ...scope, user: 'BOB' }
      const mismatchedPayload = JSON.stringify({ ...overwritten.draft, scope: otherScope })
      const seededMismatch = kv.seedRaw(key, mismatchedPayload)
      const inspectedMismatch = await store.inspect(scope)
      expect(inspectedMismatch.status).toBe('corrupt')
      if (inspectedMismatch.status !== 'corrupt') {
        throw new Error('Expected corrupt status for scope-mismatched draft')
      }
      expect(inspectedMismatch.revision).toBe(seededMismatch.revision)
      expect(inspectedMismatch.reason.trim().length).toBeGreaterThan(0)
      expect(await store.delete(scope, { ifMatch: inspectedMismatch.revision })).toEqual({
        ok: true,
      })

      // 4. Storage-flagged corruptReason on CasKvValue preserves revision and reason
      const flaggedKv: CasKv = {
        get: async () => ({
          value: '{}',
          revision: 'rev-crc-bad',
          corruptReason: 'Checksum mismatch on stored draft',
        }),
        list: async () => [],
        cas: async (_k, expected, _v) =>
          expected === 'rev-crc-bad'
            ? { status: 'committed', revision: null }
            : { status: 'conflict' },
      }
      const flaggedStore = createScopedDraftCasStore(flaggedKv)
      const inspectedFlagged = await flaggedStore.inspect(scope)
      expect(inspectedFlagged).toEqual({
        status: 'corrupt',
        revision: 'rev-crc-bad',
        reason: 'Checksum mismatch on stored draft',
      })
      expect(await flaggedStore.delete(scope, { ifMatch: 'rev-crc-bad' })).toEqual({ ok: true })

      const blankReasonStore = createScopedDraftCasStore({
        get: async () => ({
          value: '{}',
          revision: 'rev-blank-reason',
          corruptReason: '   ',
        }),
        list: async () => [],
        cas: async () => ({ status: 'committed', revision: null }),
      })
      const inspectedBlank = await blankReasonStore.inspect(scope)
      expect(inspectedBlank.status).toBe('corrupt')
      if (inspectedBlank.status !== 'corrupt') {
        throw new Error('Expected corrupt status for blank corruptReason')
      }
      expect(inspectedBlank.revision).toBe('rev-blank-reason')
      expect(inspectedBlank.reason.trim().length).toBeGreaterThan(0)
      expect(inspectedBlank.reason).not.toContain('\n')
    })

    it('returns absent when missing and ok with draft and revision when valid via inspect()', async () => {
      const store = createScopedDraftCasStore(createMemoryCasKv())
      const scope: DraftScope = {
        serverOrigin: 'https://ais.example.test',
        environment: 'JDV920',
        user: 'ALICE',
        componentId: 'data_request',
        omwObjectName: 'SREQ_9001',
      }

      expect(await store.inspect(scope)).toEqual({ status: 'absent' })

      const saved = await store.save(
        {
          scope,
          baselineSnapshot: { name: 'SREQ_9001', targetName: 'F41021' },
          baseFingerprint: 'fp-1',
          patches: [{ op: 'set', path: ['targetName'], value: 'F4102' }],
          lifecycle: 'reserved',
          savedAt: '2026-12-22T12:15:00Z',
        },
        { ifMatch: null },
      )
      expect(saved.ok).toBe(true)
      if (!saved.ok) {
        throw new Error('Expected initial draft save to succeed')
      }

      expect(await store.inspect(scope)).toEqual({
        status: 'ok',
        draft: saved.draft,
        revision: saved.revision,
      })

      expect(await store.delete(scope, { ifMatch: saved.revision })).toEqual({ ok: true })
      expect(await store.inspect(scope)).toEqual({ status: 'absent' })
    })
  })
})
