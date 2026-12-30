import { describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  listUnresolvedStudioClaims,
  reconcileStudioDurableClaim,
} from '@tamesystems/rondo-stacks/core'
import { createMemoryJournalStore } from '@tamesystems/rondo-stacks/testing'

function createStrictStudioJournalStore() {
  return createMemoryJournalStore({ durability: 'strict' })
}

import {
  admitLiveExecution,
  executeLiveOrchestration,
  evaluateExecutionPreflight,
  generateDefaultTestSuite,
  runTestSuiteDryRun,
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

  it('preserves unconfirmedScopeKey when a durable claim blocks a live test suite run', async () => {
    const journalStore = createStrictStudioJournalStore()
    const fake = createFakeOrchestrationClient(async () => ({ ok: true }))
    const enterpriseOne = { client: fake.client, user, targetIdentity: hostOrigin }
    const cases: readonly OrchestrationTestCase[] = [
      {
        id: 'c1',
        name: 'First mutation',
        payload: { OrderNumber: '3101' },
        ruleOverrides: {},
        assertions: [],
      },
      {
        id: 'c2',
        name: 'Second mutation',
        payload: { OrderNumber: '3102' },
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
    const unresolved = await listUnresolvedStudioClaims(journalStore)
    expect(unresolved).toHaveLength(1)
    const expectedScopeKey = unresolved[0]!.scopeKey

    const blockedReport = await runOrchestrationTestSuite({
      mode: 'live',
      doc: mutatingDoc,
      cases,
      enterpriseOne,
      liveGuard: targetFor(mutatingDoc),
      journalStore,
    })
    expect(blockedReport.blocked).toBe(true)
    expect(blockedReport.executedCount).toBe(0)
    expect(blockedReport.unconfirmedScopeKey).toBe(expectedScopeKey)
    expect(blockedReport.results[0]?.unconfirmedScopeKey).toBe(expectedScopeKey)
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

describe.each(['JPY920', 'JPD920'])('protected environment %s', (environment) => {
  const fake = createFakeOrchestrationClient(async () => ({ jde__status: 'SUCCESS' }))
  const enterpriseOne = {
    client: fake.client,
    user: { ...user, environment },
    targetIdentity: hostOrigin,
  }
  const policy = { allowLiveExecutionEnvironments: [environment] }
  const target = { ...targetFor(mutatingDoc), environment, catalogEnvironment: environment }
  const request = { doc: mutatingDoc, target, payload: {} }

  it('blocks confirmed writes and unresolved risk before admission even when authoring allowNonDevEnvironments is enabled', async () => {
    for (const doc of [mutatingDoc, readOnlyDoc]) {
      const binding = { ...targetFor(doc), environment, catalogEnvironment: environment }
      const decision = evaluateExecutionPreflight(doc, binding)
      expect(decision.status).toBe('blocked')
      expect(decision.reasons.join(' ')).toContain('protected environment ' + environment)
      expect(
        evaluateExecutionPreflight(doc, binding, undefined, undefined, {
          allowNonDevEnvironments: true,
        }).status,
      ).toBe('blocked')
      expect(
        await admitLiveExecution(
          { enterpriseOne },
          { doc, target: binding, payload: {}, policy: { allowNonDevEnvironments: true } },
        ),
      ).toMatchObject({
        status: 'blocked',
        reasons: decision.reasons,
      })
      if (environment === 'JPD920') {
        expect(
          evaluateExecutionPreflight(doc, binding, undefined, undefined, {
            allowLiveExecutionEnvironments: ['JPY920'],
          }).status,
        ).toBe('blocked')
      }
      expect(
        await admitLiveExecution({ enterpriseOne }, { doc, target: binding, payload: {} }),
      ).toMatchObject({
        status: 'blocked',
        reasons: decision.reasons,
      })
    }
  })

  it('refuses a confirmed suite without invoking AIS even with authoring allowNonDevEnvironments', async () => {
    for (const suitePolicy of [undefined, { allowNonDevEnvironments: true }]) {
      const report = await runOrchestrationTestSuite({
        mode: 'live',
        doc: mutatingDoc,
        enterpriseOne,
        liveGuard: target,
        policy: suitePolicy,
        cases: [{ id: 'write', name: 'Write', payload: {}, ruleOverrides: {}, assertions: [] }],
        journalStore: createStrictStudioJournalStore(),
      })
      expect(fake.calls).toHaveLength(0)
      expect(report.blockReason).toContain('protected environment ' + environment)
    }
  })

  it('retains confirmation and invalidates the review on policy revocation', async () => {
    const review = await admitLiveExecution(
      { enterpriseOne },
      {
        ...request,
        policy,
        target: { ...target, confirmedByOperator: false },
      },
    )
    expect(review.status).toBe('needs-confirmation')
    const admission = await admitLiveExecution({ enterpriseOne }, { ...request, policy })
    expect(admission.status).toBe('admitted')
    if (admission.status === 'admitted') {
      expect(admission.matches(enterpriseOne, request)).toBe(false)
    }
  })

  it('admits verified reads without an override but still checks parity', async () => {
    const binding = {
      ...targetFor(readOnlyDoc),
      environment,
      catalogEnvironment: environment,
      confirmedByOperator: false,
    }
    const read = {
      doc: readOnlyDoc,
      target: binding,
      payload: {},
      resolvedComponents: readOnlyResolved,
    }
    expect((await admitLiveExecution({ enterpriseOne }, read)).status).toBe('admitted')
    expect(
      (
        await admitLiveExecution(
          { enterpriseOne },
          { ...read, target: { ...binding, catalogOrigin: 'https://other.test' } },
        )
      ).status,
    ).toBe('blocked')
  })
})

const sampleCase: OrchestrationTestCase = {
  id: 'case_missing_foo',
  name: 'Lookup',
  payload: {},
  ruleOverrides: {},
  assertions: [],
}
const localChecks = [
  { kind: 'contractValid', expected: true },
  { kind: 'traceIncludesStep', stepId: 'a' },
  { kind: 'traceExcludesStep', stepId: 'b' },
] as const
const liveChecks = [
  { kind: 'outcomeStatus', expected: 'success' },
  { kind: 'outputFieldPresent', field: 'DocumentNumber' },
] as const

async function runChecks(assertions: OrchestrationTestCase['assertions'], status = 'SUCCESS') {
  const fake = createFakeOrchestrationClient(async () => ({
    jde__status: status,
    DocumentNumber: '1',
  }))
  const report = await runOrchestrationTestSuite({
    mode: 'live',
    doc: readOnlyDoc,
    cases: [{ ...sampleCase, assertions }],
    enterpriseOne: { client: fake.client, user, targetIdentity: hostOrigin },
    liveGuard: targetFor(readOnlyDoc),
    resolvedComponents: readOnlyResolved,
  })
  expect(report.executedCount).toBe(1)
  return report.results[0]!
}

it('marks live checks skipped locally and requires at least one applicable passing assertion', () => {
  const [skipped, mixed, failed] = runTestSuiteDryRun(
    readOnlyDoc,
    [
      { ...sampleCase, assertions: liveChecks },
      { ...sampleCase, assertions: [...liveChecks, localChecks[0]] },
      { ...sampleCase, assertions: [...liveChecks, localChecks[1]] },
    ],
    () => undefined,
  )
  expect(skipped).toMatchObject({ passed: false, skipped: true })
  expect(skipped?.assertions).toMatchObject(
    liveChecks.map(() => ({ passed: false, skipped: true })),
  )
  expect(mixed?.passed).toBe(true)
  expect(failed?.passed).toBe(false)
})

it('marks local checks skipped live and scores only applicable checks', async () => {
  const mixed = await runChecks([...localChecks, ...liveChecks])
  expect(mixed.assertions.slice(0, 3)).toMatchObject(
    localChecks.map(() => ({ passed: false, skipped: true })),
  )
  expect(mixed.passed).toBe(true)
  expect((await runChecks(localChecks)).passed).toBe(false)
  expect(
    (await runChecks([...localChecks, { kind: 'outputFieldPresent', field: 'Absent' }])).passed,
  ).toBe(false)
})

it('never infers expected failure from the case ID', async () => {
  const result = await runChecks([], 'ERROR')
  expect(result.liveOutcomeStatus).toBe('failure')
  expect((await runChecks([liveChecks[1]], 'ERROR')).passed).toBe(false)
  expect(result.passed).toBe(false)
})

it('declares the expected failure in the generated missing-input case', async () => {
  const doc = {
    ...readOnlyDoc,
    inputs: [{ name: 'ItemNumber', type: 'String' as const, required: true, extra: {} }],
  }
  const missing = generateDefaultTestSuite(doc, () => {
    throw new Error('Unexpected rule')
  }).find((c) => c.id === 'case_missing_required')
  expect(missing?.assertions).toContainEqual({ kind: 'outcomeStatus', expected: 'failure' })
  expect((await runChecks(missing!.assertions, 'ERROR')).passed).toBe(true)
  expect((await runChecks(missing!.assertions)).passed).toBe(false)
})
