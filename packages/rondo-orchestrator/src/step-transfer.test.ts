import { describe, expect, it } from 'vite-plus/test'

import {
  applyCanvasCommand,
  applyWirePatches,
  createStudioWriteClient,
  currentWireSnapshot,
  openWorkbenchDoc,
  parseStoredPatchDraft,
  redoWorkbenchDoc,
  saveScopedDraft,
  undoWorkbenchDoc,
  viewOrchestrationDraft,
  type DraftScope,
  type FlowTreeMoveCandidate,
  type OrchestrationWorkbenchDoc,
  type Slot,
  type StepKey,
  type StudioReadClient,
  type StudioSingleUdoResponse,
  type WirePatch,
} from './core.ts'
import { declaredMovesForId, stepKeyForStepId, testTicket, TEST_EDIT_CONTEXT } from './testing.ts'

const movedRow = {
  name: 'Moved Step',
  type: 'FutureKind',
  transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
  vendorFlag: true,
  nested: { list: [1, null, 'x'] },
}

const validMovedRow = {
  name: 'Moved Step',
  type: 'ServiceRequest',
  subType: 'DATA_REQUEST',
  transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
  vendorFlag: true,
  nested: { list: [1, null, 'x'] },
}

const ruleRow = {
  name: 'Later Rule',
  type: 'Rule',
  trueActions: [],
}

function makeSingle(metaData: Record<string, unknown>): StudioSingleUdoResponse {
  return {
    omwObjectName: 'ORC_1',
    name: 'ORC_1',
    description: 'Transfer fixture',
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData,
    rawEnvelope: {},
  }
}

function applyDeclaredMove(
  opened: OrchestrationWorkbenchDoc,
  stepId: string,
  predicate: (candidate: FlowTreeMoveCandidate, move: Slot) => boolean,
): {
  readonly key: StepKey
  readonly move: Slot
  readonly moved: OrchestrationWorkbenchDoc
} {
  const key = stepKeyForStepId(opened, stepId)
  if (key === undefined) {
    throw new Error(`Expected a key for step "${stepId}"`)
  }
  const candidate = declaredMovesForId(opened, stepId).find(
    (item): item is FlowTreeMoveCandidate & { readonly move: Slot } =>
      item.move !== null && predicate(item, item.move),
  )
  if (candidate === undefined) {
    throw new Error('Expected matching drag candidate')
  }
  const result = applyCanvasCommand(
    opened,
    {
      ticket: testTicket(opened),
      action: { kind: 'move', key, to: candidate.move },
    },
    TEST_EDIT_CONTEXT,
  )
  if (result.kind !== 'applied') {
    throw new Error(`Expected applied move, got ${result.kind}`)
  }
  return { key, move: candidate.move, moved: result.doc }
}

function makeTransfer(
  metaData: Record<string, unknown>,
  alias: 'orchestrationSteps' | 'steps',
  valid = false,
): {
  readonly opened: ReturnType<typeof openWorkbenchDoc>
  readonly moved: OrchestrationWorkbenchDoc
  readonly row: Record<string, unknown>
} {
  const row = valid ? validMovedRow : movedRow
  const opened = openWorkbenchDoc({ family: 'orchestration', single: makeSingle(metaData) })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration workbench doc')
  }
  const draft = viewOrchestrationDraft(opened)
  const stepId = draft.steps[0]?.id ?? ''
  const { moved } = applyDeclaredMove(
    opened,
    stepId,
    (candidate, move) =>
      move.lane.kind === 'branch' &&
      move.lane.arm === 'false' &&
      candidate.state().rows[0]?.falseBranch.rows[0]?.name === 'Moved Step',
  )
  const raw = currentWireSnapshot(moved) as Record<string, unknown>
  expect(raw[alias]).toBeDefined()
  return { opened, moved, row }
}

describe('M10 E3 cross-lane step transfer', () => {
  it.each(['orchestrationSteps', 'steps'] as const)(
    'moves root to a later Rule missing False verbatim for the %s alias',
    (alias) => {
      const row = { ...movedRow }
      const metaData = {
        name: 'ORC_1',
        productCode: '41',
        [alias]: [row, { ...ruleRow }],
      }
      const { moved, row: original } = makeTransfer(metaData, alias)
      const raw = currentWireSnapshot(moved) as Record<string, unknown>
      const steps = raw[alias] as Record<string, unknown>[]
      expect(steps).toHaveLength(1)
      expect(steps[0]).toEqual({ ...ruleRow, falseActions: [original] })
      expect(steps[0]).not.toHaveProperty('falseActions', undefined)
      expect(Object.hasOwn(original, 'id')).toBe(false)
      const targetRule = steps[0]
      expect(targetRule).toBeDefined()
      if (!targetRule) {
        throw new Error('Expected target rule')
      }
      const movedRowOnWire = (targetRule['falseActions'] as Record<string, unknown>[])[0]
      expect(movedRowOnWire).toEqual(original)
      expect(Object.hasOwn(movedRowOnWire ?? {}, 'id')).toBe(false)
      expect(movedRowOnWire?.['type']).toBe('FutureKind')
      expect(movedRowOnWire?.['transformations']).toEqual([
        { mapFrom: 'Lot', input: 'Line', custom: null },
      ])
      expect(movedRowOnWire?.['name']).toBe('Moved Step')
      expect(moved.patches).toHaveLength(1)
      expect(moved.patches[0]).toMatchObject({ op: 'transfer' })
      expect(moved.cursor).toBe(1)
      expect(moved.undoStops).toEqual([0, 1])
      expect(moved.revision).toBe(1)

      const draftAfter = viewOrchestrationDraft(moved)
      expect(draftAfter.steps[0]?.falseActions[0]?.type).toBe('Unknown')
      expect(draftAfter.rawSnapshot[alias]).toEqual(raw[alias])
    },
  )

  it.each(['orchestrationSteps', 'steps'] as const)(
    'moves Rule True to False verbatim for the %s alias',
    (alias) => {
      const metaData = {
        name: 'ORC_1',
        productCode: '41',
        [alias]: [
          {
            id: 'r1',
            name: 'Later Rule',
            type: 'Rule',
            trueActions: [{ ...movedRow }],
            falseActions: [],
          },
        ],
      }
      const opened = openWorkbenchDoc({ family: 'orchestration', single: makeSingle(metaData) })
      if (opened.family !== 'orchestration') {
        throw new Error('Expected orchestration workbench doc')
      }
      const draft = viewOrchestrationDraft(opened)
      const childId = draft.steps[0]?.trueActions[0]?.id ?? ''
      const ruleKey = stepKeyForStepId(opened, 'r1')
      expect(ruleKey).toBeDefined()
      const {
        key: childKey,
        move,
        moved,
      } = applyDeclaredMove(
        opened,
        childId,
        (candidate, slot) =>
          slot.lane.kind === 'branch' &&
          slot.lane.arm === 'false' &&
          candidate.state().rows[0]?.falseBranch.rows[0]?.name === 'Moved Step',
      )
      expect(childKey).toBe(stepKeyForStepId(opened, childId))
      expect(move).toEqual({
        lane: { kind: 'branch', parent: ruleKey, arm: 'false' },
        before: null,
      })
      const raw = currentWireSnapshot(moved) as Record<string, unknown>
      const steps = raw[alias] as Record<string, unknown>[]
      expect(steps).toEqual([
        {
          id: 'r1',
          name: 'Later Rule',
          type: 'Rule',
          trueActions: [],
          falseActions: [{ ...movedRow }],
        },
      ])
    },
  )

  it('keeps a server change to the moved row when replaying the transfer on a changed baseline', () => {
    const alias = 'orchestrationSteps'
    const metaData = {
      name: 'ORC_1',
      productCode: '41',
      [alias]: [{ ...movedRow }, { ...ruleRow }],
    }
    const { moved } = makeTransfer(metaData, alias)
    const patch = moved.patches[0]
    expect(moved.patches).toHaveLength(1)
    expect(patch).toBeDefined()
    const changed = structuredClone(metaData) as Record<string, unknown>
    const changedSteps = changed[alias] as Record<string, unknown>[]
    const changedRow = changedSteps[0] as Record<string, unknown>
    changedRow['name'] = 'Server Renamed Step'
    changedRow['fireAndForget'] = true
    const replayed = applyWirePatches(changed, [patch as WirePatch])
    const replayedSteps = replayed[alias] as Record<string, unknown>[]
    const replayedRule = replayedSteps[0]
    expect(replayedRule).toBeDefined()
    if (!replayedRule) {
      throw new Error('Expected replayed rule')
    }
    const movedOnWire = (replayedRule['falseActions'] as Record<string, unknown>[])[0]
    expect(movedOnWire).toEqual({
      ...movedRow,
      name: 'Server Renamed Step',
      fireAndForget: true,
    })
  })

  it('undoes and redoes exact snapshots, including absent introduced lists', () => {
    const alias = 'steps'
    const metaData = {
      name: 'ORC_1',
      productCode: '41',
      [alias]: [{ ...movedRow }, { ...ruleRow }],
    }
    const { opened, moved } = makeTransfer(metaData, alias)
    if (opened.family !== 'orchestration') {
      throw new Error('Expected orchestration workbench doc')
    }
    const before = currentWireSnapshot(opened)
    const after = currentWireSnapshot(moved)
    const undone = undoWorkbenchDoc(moved)
    expect(currentWireSnapshot(undone)).toEqual(before)
    expect(undone.patches).toEqual(moved.patches)
    expect(undone.cursor).toBe(0)
    const redone = redoWorkbenchDoc(undone)
    expect(currentWireSnapshot(redone)).toEqual(after)
    expect(redone.cursor).toBe(1)
    expect(
      Object.hasOwn((before[alias] as Record<string, unknown>[])[1] ?? {}, 'falseActions'),
    ).toBe(false)
    expect(
      Object.hasOwn((after[alias] as Record<string, unknown>[])[0] ?? {}, 'falseActions'),
    ).toBe(true)
  })

  it('keeps same-lane reorder as a move patch instead of a transfer', () => {
    const metaData = {
      name: 'ORC_1',
      productCode: '41',
      orchestrationSteps: [
        { id: 'a', name: 'A', type: 'Notification' },
        { id: 'b', name: 'B', type: 'Notification' },
      ],
    }
    const opened = openWorkbenchDoc({ family: 'orchestration', single: makeSingle(metaData) })
    if (opened.family !== 'orchestration') {
      throw new Error('Expected orchestration workbench doc')
    }
    const { move, moved: updated } = applyDeclaredMove(
      opened,
      'a',
      (candidate) =>
        candidate
          .state()
          .rows.map((row) => row.name)
          .join(',') === 'B,A',
    )
    expect(move).toEqual({ lane: { kind: 'root' }, before: null })
    expect(updated.patches.length).toBeGreaterThan(0)
    expect(updated.patches.every((patch) => patch.op === 'move')).toBe(true)
    expect(updated.revision).toBe(opened.revision + 1)
  })

  it('rejects malformed destination lists without publishing a patch, revision or undo stop', () => {
    const alias = 'orchestrationSteps'
    const metaData = {
      name: 'ORC_1',
      productCode: '41',
      [alias]: [{ ...movedRow }, { ...ruleRow, id: 'r1', falseActions: null }],
    }
    const opened = openWorkbenchDoc({ family: 'orchestration', single: makeSingle(metaData) })
    if (opened.family !== 'orchestration') {
      throw new Error('Expected orchestration workbench doc')
    }
    const draft = viewOrchestrationDraft(opened)
    const stepId = draft.steps[0]?.id ?? ''
    const key = stepKeyForStepId(opened, stepId)
    const ruleKey = stepKeyForStepId(opened, 'r1')
    expect(key).toBeDefined()
    expect(ruleKey).toBeDefined()
    if (key === undefined || ruleKey === undefined) {
      throw new Error('Expected step keys')
    }
    const candidates = declaredMovesForId(opened, stepId)
    expect(
      candidates.some(
        (candidate) =>
          candidate.move !== null &&
          candidate.move.lane.kind === 'branch' &&
          candidate.move.lane.parent === ruleKey &&
          candidate.move.lane.arm === 'false',
      ),
    ).toBe(false)
    const attempted = applyCanvasCommand(
      opened,
      {
        ticket: testTicket(opened),
        action: {
          kind: 'move',
          key,
          to: { lane: { kind: 'branch', parent: ruleKey, arm: 'false' }, before: null },
        },
      },
      TEST_EDIT_CONTEXT,
    )
    expect(attempted.kind).toBe('rejected')
    if (attempted.kind === 'rejected') {
      expect(attempted.reason).toBe('illegal')
    }
    expect(attempted.doc).toBe(opened)
    expect(attempted.doc.revision).toBe(opened.revision)
    expect(attempted.doc.patches).toEqual([])
    expect(attempted.doc.undoStops).toEqual([0])
  })

  it('accepts persisted transfer patches inside one JSON string field', () => {
    const transfer: WirePatch = {
      op: 'transfer',
      fromPath: [{ jsonKey: 'lexDefinition' }, 'statements'],
      fromIndex: 0,
      path: [{ jsonKey: 'lexDefinition' }, 'statements', 0, 'parameters', 'if', 'statements'],
      index: 0,
    }
    const scope: DraftScope = {
      serverOrigin: 'https://ais.example.invalid',
      environment: 'JDV920',
      user: 'ALICE',
      componentId: 'logic_extension',
      omwObjectName: 'LEX_1',
    }
    const stored = saveScopedDraft(
      {
        scope,
        baselineSnapshot: {
          name: 'LEX_1',
          lexDefinition: JSON.stringify({ statements: [{ type: 'assign', lineNumber: 1 }] }),
        },
        baseFingerprint: 'fp-1',
        patches: [transfer],
        savedAt: '2026-12-15T00:00:00Z',
      },
      {
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    )
    expect(parseStoredPatchDraft(stored)?.patches).toEqual([transfer])
  })

  it('parses and validates transfer patches in persisted drafts', () => {
    const transfer: WirePatch = {
      op: 'transfer',
      fromPath: ['orchestrationSteps'],
      fromIndex: 0,
      path: ['orchestrationSteps', 0, 'falseActions'],
      index: 0,
    }
    const scope: DraftScope = {
      serverOrigin: 'https://ais.example.invalid',
      environment: 'JDV920',
      user: 'ALICE',
      componentId: 'orchestration',
      omwObjectName: 'ORC_1',
    }
    const stored = saveScopedDraft(
      {
        scope,
        baselineSnapshot: {
          name: 'ORC_1',
          orchestrationSteps: [{ id: 'step_1', name: 'Step 1', trueActions: [], falseActions: [] }],
        },
        baseFingerprint: 'fp-1',
        patches: [transfer],
        savedAt: '2026-12-15T00:00:00Z',
      },
      {
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    )
    expect(parseStoredPatchDraft(stored)?.patches).toEqual([transfer])
    const base = {
      schemaVersion: 3,
      scope,
      baseFingerprint: 'fp-1',
      patches: [transfer],
      savedAt: '2026-12-15T00:00:00Z',
    }
    expect(
      parseStoredPatchDraft({
        ...base,
        patches: [{ ...transfer, fromIndex: Number.MAX_SAFE_INTEGER + 1 }],
      }),
    ).toBeUndefined()
    expect(
      parseStoredPatchDraft({
        ...base,
        patches: [{ ...transfer, index: -1 }],
      }),
    ).toBeUndefined()
    expect(
      parseStoredPatchDraft({
        ...base,
        patches: [{ ...transfer, fromPath: [{ jsonKey: 'lexDefinition' }, 'items'] }],
      }),
    ).toBeUndefined()
    expect(
      parseStoredPatchDraft({
        ...base,
        patches: [{ ...transfer, path: [{ jsonKey: 'lexDefinition' }, 'items'] }],
      }),
    ).toBeUndefined()
  })
})

describe('M10 E3 cross-lane transfer outgoing save', () => {
  function makeReadClient(getMetaData: () => Record<string, unknown>): StudioReadClient {
    return {
      async getActionSecurity() {
        return {
          udoType: 'ORCH',
          objectTypeEnabled: true,
          createAuthority: true,
          reserveAuthority: true,
          publishAuthority: true,
        }
      },
      async getSingleUdo(
        udoType: Parameters<StudioReadClient['getSingleUdo']>[0],
        omwObjectName: string,
      ): Promise<StudioSingleUdoResponse> {
        return {
          ...makeSingle(getMetaData()),
          udoType,
          omwObjectName,
        }
      },
    } as unknown as StudioReadClient
  }

  it('posts a valid moved row whose wire value equals the original', async () => {
    const alias = 'orchestrationSteps'
    const metaData = {
      name: 'ORC_1',
      productCode: '41',
      [alias]: [{ ...validMovedRow }, { ...ruleRow }],
    }
    const { moved } = makeTransfer(metaData, alias, true)
    const requests: { url: string; body: Record<string, unknown> }[] = []
    let stored: Record<string, unknown> = metaData
    const client = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient: makeReadClient(() => stored),
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (input, init) => {
        const rawBody = init?.body
        requests.push({
          url: String(input),
          body: JSON.parse(typeof rawBody === 'string' ? rawBody : '{}') as Record<string, unknown>,
        })
        stored = JSON.parse(String(requests.at(-1)?.body['metaData'])) as Record<string, unknown>
        return new Response(JSON.stringify({ omwObjectName: 'ORC_1', success: true }), {
          status: 200,
        })
      },
    })
    await client.saveUdo('ORCH', viewOrchestrationDraft(moved))
    expect(requests).toHaveLength(1)
    const posted = JSON.parse(String(requests[0]?.body['metaData'])) as Record<string, unknown>
    const steps = posted[alias] as Record<string, unknown>[]
    expect(steps).toHaveLength(1)
    const targetRule = steps[0]
    expect(targetRule).toBeDefined()
    if (!targetRule) {
      throw new Error('Expected posted target rule')
    }
    const wireRow = (targetRule['falseActions'] as Record<string, unknown>[])[0]
    expect(wireRow).toEqual(validMovedRow)
  })

  it('refuses to post an unknown moved type', async () => {
    const alias = 'orchestrationSteps'
    const metaData = {
      name: 'ORC_1',
      productCode: '41',
      [alias]: [{ ...movedRow }, { ...ruleRow }],
    }
    const { moved } = makeTransfer(metaData, alias)
    const requests: string[] = []
    const client = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient: makeReadClient(() => metaData),
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (input) => {
        requests.push(String(input))
        return new Response(JSON.stringify({ omwObjectName: 'ORC_1', success: true }), {
          status: 200,
        })
      },
    })
    await expect(client.saveUdo('ORCH', viewOrchestrationDraft(moved))).rejects.toThrow(
      /non-native wire discriminator/,
    )
    expect(requests).toHaveLength(0)
  })
})
