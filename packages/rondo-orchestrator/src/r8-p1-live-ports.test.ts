import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  dispatchPreparedMutation,
  listUnresolvedStudioClaims,
  resolveStudioDurableJournalStore,
  type JournalStore,
} from '@tamesystems/rondo-stacks/core'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

import {
  admitLiveExecution,
  executeLiveOrchestration,
  parseOrchestrationMetadata,
  runOrchestrationTestSuite,
  type ExecutionTargetBinding,
  type OrchestrationTestCase,
} from './core.ts'

vi.mock('@tamesystems/rondo-stacks/core', { spy: true })
vi.mock('@tamesystems/rondo-stacks/testing', { spy: true })

const hostOrigin = 'https://ais-dv.example.invalid:7077'
const user = { userId: 'JDE_DEV', environment: 'JDV920' }

const mutatingDoc = parseOrchestrationMetadata(
  {
    name: 'ORCH_InventoryUpdate',
    omwObjectName: 'ORCH_MUT_PORT_01',
    orchestrationSteps: [
      {
        stepId: 1,
        name: 'Update Inventory',
        type: 'ServiceRequest',
        subType: 'FORM',
        omwObjectName: 'SREQ_MUT_PORT_01',
      },
    ],
  },
  { name: 'ORCH_InventoryUpdate', omwObjectName: 'ORCH_MUT_PORT_01' },
)

const readOnlyDoc = parseOrchestrationMetadata(
  {
    name: 'ORCH_ItemLookup',
    omwObjectName: 'ORCH_RO_PORT_01',
    orchestrationSteps: [
      {
        stepId: 1,
        name: 'Query F4101',
        type: 'ServiceRequest',
        omwObjectName: 'SREQ_RO_PORT_01',
      },
    ],
  },
  { name: 'ORCH_ItemLookup', omwObjectName: 'ORCH_RO_PORT_01' },
)

const readOnlyResolved = new Map<string, Readonly<Record<string, unknown>>>([
  [
    'SREQ_RO_PORT_01',
    {
      name: 'SREQ_ItemQuery',
      omwObjectName: 'SREQ_RO_PORT_01',
      serviceRequestSteps: [
        { type: 'dataRequest', dataRequest: { dataServiceType: 'BROWSE', formActions: [] } },
      ],
    },
  ],
])

function createStrictStudioJournalStore(): JournalStore {
  const map = new Map<string, string>()
  const fakeLs = {
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
  const g = globalThis as Record<string, unknown>
  const prevLs = g['localStorage']
  const prevIdb = g['indexedDB']
  g['indexedDB'] = undefined
  g['localStorage'] = fakeLs
  try {
    const store = resolveStudioDurableJournalStore()
    if (!store) {
      throw new Error('Expected strict Studio JournalStore from in-memory localStorage adapter')
    }
    return store
  } finally {
    g['localStorage'] = prevLs
    g['indexedDB'] = prevIdb
  }
}

async function withoutDurableBrowserStorage<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as Record<string, unknown>
  const prevLs = g['localStorage']
  const prevIdb = g['indexedDB']
  g['localStorage'] = undefined
  g['indexedDB'] = undefined
  try {
    return await fn()
  } finally {
    g['localStorage'] = prevLs
    g['indexedDB'] = prevIdb
  }
}

function targetFor(doc: typeof mutatingDoc): ExecutionTargetBinding {
  return {
    omwObjectName: doc.omwObjectName,
    orchestrationName: doc.name,
    environment: user.environment,
    catalogEnvironment: user.environment,
    hostOrigin,
    catalogOrigin: hostOrigin,
    ambiguousName: false,
    verifiedOmwIdentity: true,
    metadataStale: false,
    hasUnsavedDraftEdits: false,
    confirmedDeployedVersionDespiteDraft: false,
    confirmedByOperator: true,
  }
}

async function admitSingle(
  enterpriseOne: {
    readonly client: ReturnType<typeof createFakeOrchestrationClient>['client']
    readonly user: typeof user
    readonly targetIdentity: string
  },
  doc: typeof mutatingDoc,
  payload: Readonly<Record<string, unknown>>,
  resolvedComponents?: typeof readOnlyResolved,
) {
  const admission = await admitLiveExecution(
    { enterpriseOne },
    { doc, target: targetFor(doc), payload, resolvedComponents },
  )
  if (admission.status !== 'admitted') {
    throw new Error(`Expected admitted ticket, got ${admission.status}`)
  }
  return admission.ticket
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('R8 P1 / R10.3: Strict live mutation ports in test-suites.ts', () => {
  it('AT1: builds an explicit strict StackRuntimeEnv backed by journalStore without createMemoryStackRuntimeEnv, claims before sending, and settles on reply', async () => {
    const journalStore = createStrictStudioJournalStore()
    let pendingClaimsDuringInvoke = 0
    const fake = createFakeOrchestrationClient(async () => {
      const unresolved = await listUnresolvedStudioClaims(journalStore)
      pendingClaimsDuringInvoke = unresolved.filter((r) => r.status === 'pending').length
      return { jde__status: 'SUCCESS', DocumentNumber: '4200' }
    })
    const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
    const payload = { ItemNumber: '210' }

    const ticket = await admitSingle(enterpriseOne, mutatingDoc, payload)
    expect(ticket.riskAssessment.requiresConfirmation).toBe(true)

    const result = await executeLiveOrchestration(enterpriseOne, ticket, payload, {
      isTicketStillValid: () => true,
      journalStore,
    })

    expect(result.status).toBe('sent')
    if (result.status === 'sent') {
      expect(result.outcome.status).toBe('success')
    }
    expect(fake.calls).toHaveLength(1)
    expect(pendingClaimsDuringInvoke).toBe(1)
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)

    expect(createMemoryStackRuntimeEnv).not.toHaveBeenCalled()
    expect(dispatchPreparedMutation).toHaveBeenCalledTimes(1)
    const dispatchArg = vi.mocked(dispatchPreparedMutation).mock.calls[0]?.[0]
    expect(dispatchArg?.env.journalStore).toBe(journalStore)
    expect(dispatchArg?.env.storage()).toBeUndefined()
    expect(dispatchArg?.env.locks()).toBeUndefined()
    expect(dispatchArg?.env.mutationDurability).toBe('strict')
    expect(dispatchArg?.env.effectMode).toBe('live')
  })

  it('AT2a: executeLiveOrchestration fails closed with zero transport calls when durable storage is unavailable', async () => {
    await withoutDurableBrowserStorage(async () => {
      const fake = createFakeOrchestrationClient(async () => ({ jde__status: 'SUCCESS' }))
      const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
      const payload = { ItemNumber: '310' }

      const ticket = await admitSingle(enterpriseOne, mutatingDoc, payload)
      expect(ticket.riskAssessment.requiresConfirmation).toBe(true)

      const singleResult = await executeLiveOrchestration(enterpriseOne, ticket, payload, {
        isTicketStillValid: () => true,
      })
      expect(singleResult.status).toBe('blocked')
      if (singleResult.status === 'blocked') {
        expect(singleResult.reason).toMatch(/durable.*storage/i)
        expect(singleResult.reason).toMatch(/nothing was sent/i)
      }
      expect(fake.calls).toHaveLength(0)
    })
  })

  it('AT2b: runOrchestrationTestSuite (live mode) fails closed with zero transport calls when durable storage is unavailable', async () => {
    await withoutDurableBrowserStorage(async () => {
      const fake = createFakeOrchestrationClient(async () => ({ jde__status: 'SUCCESS' }))
      const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
      const cases: readonly OrchestrationTestCase[] = [
        {
          id: 'mut_1',
          name: 'First mutation case',
          payload: { OrderNumber: '9001' },
          ruleOverrides: {},
          assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
        },
        {
          id: 'mut_2',
          name: 'Second mutation case',
          payload: { OrderNumber: '9002' },
          ruleOverrides: {},
          assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
        },
      ]
      const suiteReport = await runOrchestrationTestSuite({
        mode: 'live',
        doc: mutatingDoc,
        cases,
        enterpriseOne,
        liveGuard: targetFor(mutatingDoc),
      })
      expect(suiteReport.blocked).toBe(true)
      expect(suiteReport.blockReason).toMatch(/durable.*storage/i)
      expect(suiteReport.blockReason).toMatch(/nothing was sent/i)
      expect(suiteReport.executedCount).toBe(0)
      expect(suiteReport.passed).toBe(false)
      expect(suiteReport.results.every((r) => r.blocked === true)).toBe(true)
      expect(fake.calls).toHaveLength(0)
    })
  })

  it('AT2 (strict durability): blocks a best-effort journalStore with zero transport calls', async () => {
    const strictStore = createStrictStudioJournalStore()
    const bestEffortStore: JournalStore = {
      ...strictStore,
      durability: 'best-effort',
    }
    const fake = createFakeOrchestrationClient(async () => ({ jde__status: 'SUCCESS' }))
    const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
    const payload = { ItemNumber: '311' }

    const ticket = await admitSingle(enterpriseOne, mutatingDoc, payload)
    const result = await executeLiveOrchestration(enterpriseOne, ticket, payload, {
      isTicketStillValid: () => true,
      journalStore: bestEffortStore,
    })

    expect(result.status).toBe('blocked')
    expect(fake.calls).toHaveLength(0)
  })

  it('AT3: runs read-only query orchestrations cleanly and returns sent even when durable storage is unavailable', async () => {
    await withoutDurableBrowserStorage(async () => {
      const fake = createFakeOrchestrationClient(async () => ({
        jde__status: 'SUCCESS',
        ItemDescription: 'Bearing Assembly',
      }))
      const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
      const payload = { ItemNumber: '100' }

      const ticket = await admitSingle(enterpriseOne, readOnlyDoc, payload, readOnlyResolved)
      expect(ticket.riskAssessment.requiresConfirmation).toBe(false)

      const result = await executeLiveOrchestration(enterpriseOne, ticket, payload, {
        isTicketStillValid: () => true,
      })

      expect(result.status).toBe('sent')
      if (result.status === 'sent') {
        expect(result.outcome.status).toBe('success')
      }
      expect(fake.calls).toHaveLength(1)
      expect(dispatchPreparedMutation).not.toHaveBeenCalled()
    })
  })
})
