import { describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  listUnresolvedStudioClaims,
  reconcileStudioDurableClaim,
  resolveStudioDurableJournalStore,
} from '@tamesystems/rondo-stacks/core'

function createStrictStudioJournalStore() {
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
  const prev = (globalThis as Record<string, unknown>)['localStorage']
  ;(globalThis as Record<string, unknown>)['localStorage'] = fakeLs
  try {
    return resolveStudioDurableJournalStore()!
  } finally {
    ;(globalThis as Record<string, unknown>)['localStorage'] = prev
  }
}

import {
  admitLiveExecution,
  executeLiveOrchestration,
  parseOrchestrationMetadata,
  runOrchestrationTestSuite,
  type ExecutionTargetBinding,
  type OrchestrationTestCase,
} from './core.ts'

const hostOrigin = 'https://ais-dv.example.invalid:7077'
const user = { userId: 'JDE_DEV', environment: 'JDV920' }

const mutatingDoc = parseOrchestrationMetadata(
  {
    name: 'ORCH_InventoryUpdate',
    omwObjectName: 'ORCH_MUT_01',
    orchestrationSteps: [
      {
        stepId: 1,
        name: 'Update Inventory',
        type: 'ServiceRequest',
        subType: 'FORM',
        omwObjectName: 'SREQ_MUT_01',
      },
    ],
  },
  { name: 'ORCH_InventoryUpdate', omwObjectName: 'ORCH_MUT_01' },
)

const readOnlyDoc = parseOrchestrationMetadata(
  {
    name: 'ORCH_ItemLookup',
    omwObjectName: 'ORCH_RO_01',
    orchestrationSteps: [
      {
        stepId: 1,
        name: 'Query F4101',
        type: 'ServiceRequest',
        omwObjectName: 'SREQ_RO_01',
      },
    ],
  },
  { name: 'ORCH_ItemLookup', omwObjectName: 'ORCH_RO_01' },
)

const readOnlyResolved = new Map<string, Readonly<Record<string, unknown>>>([
  [
    'SREQ_RO_01',
    {
      name: 'SREQ_ItemQuery',
      omwObjectName: 'SREQ_RO_01',
      serviceRequestSteps: [
        { type: 'dataRequest', dataRequest: { dataServiceType: 'BROWSE', formActions: [] } },
      ],
    },
  ],
])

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

describe('Durable claims for mutation-capable Studio live orchestration calls', () => {
  it('retains a durable uncertain claim on ambiguous reply and blocks duplicate execution until reconciled', async () => {
    const journalStore = createStrictStudioJournalStore()
    let replies = 0
    const fake = createFakeOrchestrationClient(async () => {
      replies += 1
      return replies === 1 ? { ok: true } : { jde__status: 'SUCCESS', DocumentNumber: '100' }
    })
    const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
    const payload = { ItemNumber: '210' }

    const firstTicket = await admitSingle(enterpriseOne, mutatingDoc, payload)
    const first = await executeLiveOrchestration(enterpriseOne, firstTicket, payload, {
      isTicketStillValid: () => true,
      journalStore,
    })
    expect(first.status).toBe('sent')
    if (first.status === 'sent') {
      expect(first.outcome.status).toBe('unknown')
    }
    expect(fake.calls).toHaveLength(1)

    const unresolved = await listUnresolvedStudioClaims(journalStore)
    expect(unresolved).toHaveLength(1)
    expect(unresolved[0]?.status).toBe('uncertain')

    const secondTicket = await admitSingle(enterpriseOne, mutatingDoc, payload)
    const second = await executeLiveOrchestration(enterpriseOne, secondTicket, payload, {
      isTicketStillValid: () => true,
      journalStore,
    })
    expect(second.status).toBe('blocked')
    if (second.status === 'blocked') {
      expect(second.reason).toMatch(/unconfirmed|reconcile/i)
    }
    expect(fake.calls).toHaveLength(1)

    expect(
      await reconcileStudioDurableClaim({
        store: journalStore,
        scopeKey: unresolved[0]!.scopeKey,
        verdict: 'absent',
        message: 'Verified absent in JD Edwards.',
      }),
    ).toBe(true)
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)

    const thirdTicket = await admitSingle(enterpriseOne, mutatingDoc, payload)
    const third = await executeLiveOrchestration(enterpriseOne, thirdTicket, payload, {
      isTicketStillValid: () => true,
      journalStore,
    })
    expect(third.status).toBe('sent')
    if (third.status === 'sent') {
      expect(third.outcome.status).toBe('success')
    }
    expect(fake.calls).toHaveLength(2)
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
  })

  it('retains a durable uncertain claim when a mutation throws after handoff and blocks retries until reconciled', async () => {
    const journalStore = createStrictStudioJournalStore()
    const fake = createFakeOrchestrationClient(async () => {
      throw new Error('504 Gateway Timeout after dispatch')
    })
    const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
    const payload = { ItemNumber: '220' }

    const firstTicket = await admitSingle(enterpriseOne, mutatingDoc, payload)
    await expect(
      executeLiveOrchestration(enterpriseOne, firstTicket, payload, {
        isTicketStillValid: () => true,
        journalStore,
      }),
    ).rejects.toThrow(/504 Gateway Timeout/)
    expect(fake.calls).toHaveLength(1)

    const unresolved = await listUnresolvedStudioClaims(journalStore)
    expect(unresolved).toHaveLength(1)
    expect(unresolved[0]?.status).toBe('uncertain')

    const secondTicket = await admitSingle(enterpriseOne, mutatingDoc, payload)
    const second = await executeLiveOrchestration(enterpriseOne, secondTicket, payload, {
      isTicketStillValid: () => true,
      journalStore,
    })
    expect(second.status).toBe('blocked')
    expect(fake.calls).toHaveLength(1)
  })

  it('persists uncertain claims for mutation-capable live test suites and blocks a second suite run until reconciled', async () => {
    const journalStore = createStrictStudioJournalStore()
    const fake = createFakeOrchestrationClient(async () => {
      throw new Error('Connection reset after handoff')
    })
    const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
    const cases: readonly OrchestrationTestCase[] = [
      {
        id: 'c1',
        name: 'First mutation',
        payload: { OrderNumber: '3001' },
        ruleOverrides: {},
        assertions: [],
      },
      {
        id: 'c2',
        name: 'Second mutation',
        payload: { OrderNumber: '3002' },
        ruleOverrides: {},
        assertions: [],
      },
    ]

    const firstReport = await runOrchestrationTestSuite({
      mode: 'live',
      doc: mutatingDoc,
      cases,
      enterpriseOne,
      liveGuard: targetFor(mutatingDoc),
      journalStore,
    })
    expect(firstReport.haltedOnUncertainOutcome).toBe(true)
    expect(fake.calls).toHaveLength(1)

    const unresolved = await listUnresolvedStudioClaims(journalStore)
    expect(unresolved).toHaveLength(1)
    expect(unresolved[0]?.status).toBe('uncertain')

    const secondReport = await runOrchestrationTestSuite({
      mode: 'live',
      doc: mutatingDoc,
      cases,
      enterpriseOne,
      liveGuard: targetFor(mutatingDoc),
      journalStore,
    })
    expect(secondReport.blocked).toBe(true)
    expect(secondReport.executedCount).toBe(0)
    expect(fake.calls).toHaveLength(1)
  })

  it('does not create blocking mutation claims for verified read-only queries', async () => {
    const journalStore = createStrictStudioJournalStore()
    const fake = createFakeOrchestrationClient(async () => ({ ok: true }))
    const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
    const payload = { ItemNumber: '100' }

    const ticket = await admitSingle(enterpriseOne, readOnlyDoc, payload, readOnlyResolved)
    const result = await executeLiveOrchestration(enterpriseOne, ticket, payload, {
      isTicketStillValid: () => true,
      journalStore,
    })
    expect(result.status).toBe('sent')
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
  })
})
