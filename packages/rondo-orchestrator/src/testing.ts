import {
  applyCanvasCommand,
  buildFlowTree,
  declareMoves,
  openWorkbenchDoc,
  serializeOrchestrationMetadata,
  viewOrchestrationDraft,
  type FlowTreeMoveCandidate,
  type OrchestrationDocument,
  type OrchestrationWorkbenchDoc,
  type Slot,
  type StepKey,
  type StudioSingleUdoResponse,
  type WorkbenchAsyncTicket,
} from './core.ts'

// Test-only helpers that derive Flow drag candidates and preview documents from declareMoves and
// the ticket-checked canvas command path. Production code never imports this module.

export const TEST_EDIT_CONTEXT = { sessionId: 1, docLoadId: 1 } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function makeTestSingle(
  omwObjectName: string,
  snapshot: Readonly<Record<string, unknown>>,
): StudioSingleUdoResponse {
  return {
    omwObjectName,
    name: omwObjectName,
    description: `${omwObjectName} description`,
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData: structuredClone(snapshot) as Record<string, unknown>,
    rawEnvelope: {},
  }
}

export function openTestOrchestration(
  snapshot: Readonly<Record<string, unknown>>,
  omwObjectName = 'ORCH_Test',
): OrchestrationWorkbenchDoc {
  const opened = openWorkbenchDoc({
    family: 'orchestration',
    single: makeTestSingle(omwObjectName, snapshot),
  })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected an orchestration workbench document')
  }
  return opened
}

export function testTicket(doc: OrchestrationWorkbenchDoc): WorkbenchAsyncTicket {
  return {
    sessionId: TEST_EDIT_CONTEXT.sessionId,
    docLoadId: TEST_EDIT_CONTEXT.docLoadId,
    family: doc.family,
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
  }
}

export function stepKeyForStepId(
  doc: OrchestrationWorkbenchDoc,
  stepId: string,
): StepKey | undefined {
  const draft = viewOrchestrationDraft(doc)
  const byPath = new Map<string, StepKey>()
  for (const entry of doc.stepIndex.entries) {
    byPath.set(JSON.stringify(entry.path), entry.key)
  }
  const rootField = Array.isArray(draft.rawSnapshot['orchestrationSteps'])
    ? 'orchestrationSteps'
    : 'steps'
  let found: StepKey | undefined
  const visit = (
    rawRows: unknown,
    parsedSteps: readonly (typeof draft.steps)[number][],
    prefix: readonly (string | number)[],
  ): void => {
    if (!Array.isArray(rawRows) || found !== undefined) {
      return
    }
    let parsedIndex = 0
    for (let rawIndex = 0; rawIndex < rawRows.length; rawIndex += 1) {
      const row: unknown = rawRows[rawIndex]
      if (!isRecord(row)) {
        continue
      }
      const node = parsedSteps[parsedIndex]
      parsedIndex += 1
      if (node === undefined) {
        continue
      }
      const path = [...prefix, rawIndex]
      if (node.id === stepId) {
        found = byPath.get(JSON.stringify(path))
        return
      }
      visit(row['trueActions'], node.trueActions, [...path, 'trueActions'])
      if (found !== undefined) {
        return
      }
      visit(row['falseActions'], node.falseActions, [...path, 'falseActions'])
      if (found !== undefined) {
        return
      }
    }
  }
  visit(draft.rawSnapshot[rootField], draft.steps, [rootField])
  return found
}

export function declaredMovesForId(
  doc: OrchestrationWorkbenchDoc,
  stepId: string,
): readonly FlowTreeMoveCandidate[] {
  const snapshot = doc.server.snapshot
  const key = stepKeyForStepId(doc, stepId)
  if (key === undefined) {
    return []
  }
  return declareMoves(buildFlowTree(snapshot, doc.stepIndex), key)
}

export function declaredMoveCount(
  snapshot: Readonly<Record<string, unknown>>,
  stepId: string,
): number {
  const opened = openTestOrchestration(snapshot)
  return declaredMovesForId(opened, stepId).length
}

export interface DeclaredDocumentCandidate {
  readonly id: string
  readonly label: string
  readonly move: Slot | null
  readonly state: () => OrchestrationDocument
}

export function declaredDocumentCandidates(
  snapshot: Readonly<Record<string, unknown>>,
  stepId: string,
): readonly DeclaredDocumentCandidate[] {
  const opened = openTestOrchestration(snapshot)
  const key = stepKeyForStepId(opened, stepId)
  if (key === undefined) {
    return []
  }
  const ticket = testTicket(opened)
  return declaredMovesForId(opened, stepId).map((candidate) => {
    let cached: OrchestrationDocument | undefined
    return {
      id: candidate.id,
      label: candidate.label,
      move: candidate.move,
      state: () => {
        if (cached !== undefined) {
          return cached
        }
        if (candidate.move === null) {
          cached = viewOrchestrationDraft(opened)
          return cached
        }
        const result = applyCanvasCommand(
          opened,
          { ticket, action: { kind: 'move', key, to: candidate.move } },
          TEST_EDIT_CONTEXT,
        )
        if (result.kind !== 'applied') {
          throw new Error(`Declared candidate ${candidate.id} was rejected: ${result.kind}`)
        }
        cached = viewOrchestrationDraft(result.doc)
        return cached
      },
    }
  })
}

export function snapshotOfDocument(doc: OrchestrationDocument): Record<string, unknown> {
  return serializeOrchestrationMetadata(doc)
}

/** Records every way an editor could reach AIS or the network, so a test can assert that it did not. */
export function installRequestLedger() {
  const requests: string[] = []
  const restores: (() => void)[] = []
  const patch = (target: object, name: string, replacement: unknown): void => {
    const original: unknown = Reflect.get(target, name)
    Reflect.set(target, name, replacement)
    restores.push(() => Reflect.set(target, name, original))
  }
  patch(globalThis, 'fetch', (input: RequestInfo | URL) => {
    requests.push(`fetch ${input instanceof Request ? input.url : String(input)}`)
    return Promise.reject(new Error('The request ledger allows no network request'))
  })
  patch(XMLHttpRequest.prototype, 'send', () => requests.push('xhr'))
  patch(navigator, 'sendBeacon', (url: string | URL) => {
    requests.push(`beacon ${String(url)}`)
    return false
  })
  return {
    requests,
    /** Wraps a client so that every method an editor calls on it is recorded as an AIS request. */
    watch<T extends object>(client: T): T {
      return new Proxy(client, {
        get(target, name, receiver) {
          const value: unknown = Reflect.get(target, name, receiver)
          if (typeof value !== 'function') {
            return value
          }
          return (...args: readonly unknown[]): unknown => {
            requests.push(`ais ${String(name)}`)
            return Reflect.apply(value, target, args)
          }
        },
      })
    },
    restore() {
      for (const undo of restores.splice(0)) {
        undo()
      }
    },
  }
}
