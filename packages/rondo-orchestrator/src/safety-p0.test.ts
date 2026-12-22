import { describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { resolveStudioDurableJournalStore, type JournalStore } from '@tamesystems/rondo-stacks/core'

import {
  computeSourceFingerprint,
  createOfflineStudioClient,
  parseOrchestrationMetadata,
  type StudioReadClient,
  type StudioSingleUdoResponse,
} from './core.ts'
import {
  buildDraftScopeKey,
  buildScopedDraftStorageKey,
  deleteScopedDraft,
  hydrateScopedPatchDraft,
  loadScopedDraft,
  preserveDraftAcrossLifecycle,
  saveScopedDraft,
  type DraftScope,
  type KeyValueStore,
} from './draft-workspace.ts'
import {
  classifyExecutionRisk,
  resolveExecutionRiskAsync,
  summarizeOrchestrationNarrative,
} from './explorer.ts'
import {
  admitLiveExecution,
  executeLiveOrchestration,
  evaluateExecutionPreflight,
  runOrchestrationTestSuite,
  runTestSuiteLive,
  type ExecutionTargetBinding,
  type OrchestrationTestCase,
} from './test-suites.ts'

function createMemoryStore(): KeyValueStore {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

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
      throw new Error('Expected strict Studio JournalStore')
    }
    return store
  } finally {
    g['localStorage'] = prevLs
    g['indexedDB'] = prevIdb
  }
}

function makeStubReadClient(
  udos: Readonly<Record<string, StudioSingleUdoResponse>>,
  failingIds: ReadonlySet<string> = new Set(),
): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(_udoType, omwObjectName) {
      if (failingIds.has(omwObjectName)) {
        throw new Error(`HTTP 403 forbidden reading ${omwObjectName}`)
      }
      const found = udos[omwObjectName]
      if (!found) {
        throw new Error(`UDO not found: ${omwObjectName}`)
      }
      return found
    },
  }
}

describe('P0-1: Fail-Closed Recursive Dependency-Graph Risk Classifier', () => {
  it('replays sample 50 -> sample 51 (Attachment BLOB INSERT) as mutates-jde requiring confirmation', async () => {
    const sample50Meta: Record<string, unknown> = {
      name: 'ORCH_Sample50_AttachBlob',
      omwObjectName: 'ORCH_50',
      fileInput: { acceptingFiles: true, fileInputsRequired: true },
      orchestrationSteps: [
        {
          stepId: 1,
          name: 'Upload Blob Attachment',
          type: 'ServiceRequest',
          subType: 'ATTACHMENTS',
          omwObjectName: 'SREQ_51',
          transformations: [{ input: 'FileName', output: 'FileName' }],
        },
      ],
    }
    const sample51Meta: Record<string, unknown> = {
      name: 'SREQ_Sample51_BlobInsert',
      omwObjectName: 'SREQ_51',
      serviceRequestSteps: [
        {
          type: 'attachments',
          blobTable: true,
          blobTableDetails: {
            crudOp: 'INSERT',
            tableName: 'F00165',
            blobColumnAlias: 'GTFILE',
            fileName: 'receipt.pdf',
          },
        },
      ],
    }
    const doc50 = parseOrchestrationMetadata(sample50Meta, {
      omwObjectName: 'ORCH_50',
      name: 'ORCH_Sample50_AttachBlob',
    })

    // Without resolved child SREQ metadata, MUST fail closed (never read-only!)
    const unresolved = classifyExecutionRisk(doc50)
    expect(unresolved.riskLevel).toBe('unknown-unverified')
    expect(unresolved.riskProfile).not.toBe('read-only')
    expect(unresolved.requiresConfirmation).toBe(true)
    expect(unresolved.hasUnresolvedDependencies).toBe(true)
    expect(unresolved.unresolvedRefs).toEqual(['SREQ_51'])

    // With resolved SREQ 51 metadata, MUST classify as mutates-jde with requiresConfirmation
    const resolvedMap = new Map<string, Readonly<Record<string, unknown>>>([
      ['SREQ_51', sample51Meta],
    ])
    const assessed = classifyExecutionRisk(doc50, { resolvedComponents: resolvedMap })
    expect(assessed.riskProfile).toBe('mutates-jde')
    expect(assessed.riskLevel).toBe('mutates-jde')
    expect(assessed.requiresConfirmation).toBe(true)
    expect(assessed.unresolvedRefs).toEqual([])
    expect(assessed.findings.some((f) => f.includes('INSERT'))).toBe(true)

    // Narrative summary reflects the resolved assessment
    const narrative = summarizeOrchestrationNarrative(doc50, [], [], undefined, resolvedMap)
    expect(narrative.riskProfile).toBe('mutates-jde')
    expect(narrative.requiresConfirmation).toBe(true)

    // Async resolver fetches SREQ 51 and reaches identical mutates-jde verdict
    const client = makeStubReadClient({
      SREQ_51: {
        omwObjectName: 'SREQ_51',
        name: 'SREQ_Sample51_BlobInsert',
        udoType: 'SREQ',
        udoSubtype: 'ATTACHMENTS',
        description: 'Insert BLOB',
        productCode: '55',
        lifecycle: 'shared',
        metaData: sample51Meta,
        rawEnvelope: {},
      },
    })
    const asyncAssessed = await resolveExecutionRiskAsync(doc50, { client })
    expect(asyncAssessed.riskProfile).toBe('mutates-jde')
    expect(asyncAssessed.requiresConfirmation).toBe(true)
  })

  it('replays sample 38 -> sample 8 (Rule trueActions invoking Connector) as external-io requiring confirmation', async () => {
    const sample38Meta: Record<string, unknown> = {
      name: 'ORCH_Sample38_RuleToConnector',
      omwObjectName: 'ORCH_38',
      orchestrationSteps: [
        {
          name: 'Lookup Query',
          type: 'ServiceRequest',
          omwObjectName: 'SREQ_7_DATA',
        },
        {
          name: 'Check Threshold Rule',
          type: 'Rule',
          omwObjectName: 'RULE_10',
          trueActions: [
            {
              name: 'Dispatch External Connector',
              type: 'ServiceRequest',
              omwObjectName: 'SREQ_8_CONNECTOR',
            },
          ],
        },
      ],
    }
    const sample7DataMeta: Record<string, unknown> = {
      name: 'SREQ_7_DATA',
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            dataServiceType: 'BROWSE',
            targetName: 'F41021',
            formActions: [],
          },
        },
      ],
    }
    const sample8ConnectorMeta: Record<string, unknown> = {
      name: 'SREQ_8_CONNECTOR',
      serviceRequestSteps: [
        {
          type: 'connector',
          connectorRequest: {
            connectionKey: 'CONN_EXT_WEBHOOK',
            endpoint: 'https://partner.example.invalid/hook',
          },
        },
      ],
    }
    const doc38 = parseOrchestrationMetadata(sample38Meta, {
      omwObjectName: 'ORCH_38',
      name: 'ORCH_Sample38_RuleToConnector',
    })

    // Without resolved components, fails closed on unresolved generic ServiceRequest refs
    const unresolved = classifyExecutionRisk(doc38)
    expect(unresolved.riskLevel).toBe('unknown-unverified')
    expect(unresolved.requiresConfirmation).toBe(true)
    expect(unresolved.unresolvedRefs).toEqual(['SREQ_7_DATA', 'SREQ_8_CONNECTOR'])

    // With resolved child SREQs, detects external-io inside trueActions[]
    const resolvedMap = new Map<string, Readonly<Record<string, unknown>>>([
      ['SREQ_7_DATA', sample7DataMeta],
      ['SREQ_8_CONNECTOR', sample8ConnectorMeta],
    ])
    const assessed = classifyExecutionRisk(doc38, { resolvedComponents: resolvedMap })
    expect(assessed.riskProfile).toBe('external-io')
    expect(assessed.riskLevel).toBe('external-io')
    expect(assessed.requiresConfirmation).toBe(true)
    expect(assessed.unresolvedRefs).toEqual([])
  })

  it('inspects native lexDefinition JSON, BSFN, Report, Message, Notification, and read-only Attachment accurately', () => {
    // Nested native Logic Extension with TableIO Insert inside If branch
    const lexWriteMeta: Record<string, unknown> = {
      name: 'LEX_NestedWrite',
      lexDefinition: JSON.stringify({
        statements: [
          {
            type: 'IfElse',
            parameters: {
              if: {
                statements: [
                  { type: 'TableIO', parameters: { operation: 'Insert', table: 'F4108' } },
                ],
              },
            },
          },
        ],
      }),
    }
    const lexWrite = classifyExecutionRisk(lexWriteMeta, { componentId: 'logic_extension' })
    expect(lexWrite.riskProfile).toBe('mutates-jde')
    expect(lexWrite.requiresConfirmation).toBe(true)

    // Malformed lexDefinition JSON fails closed
    const lexBroken = classifyExecutionRisk(
      { name: 'LEX_Broken', lexDefinition: '{not-valid-json' },
      { componentId: 'logic_extension' },
    )
    expect(lexBroken.riskLevel).toBe('unknown-unverified')
    expect(lexBroken.requiresConfirmation).toBe(true)

    // Read-only Attachment SELECT + Media Object LIST stay read-only
    const blobSelect = classifyExecutionRisk(
      {
        name: 'SREQ_BlobRead',
        serviceRequestSteps: [{ type: 'attachments', blobTableDetails: { crudOp: 'SELECT' } }],
      },
      { componentId: 'attachment_request' },
    )
    expect(blobSelect.riskProfile).toBe('read-only')
    expect(blobSelect.requiresConfirmation).toBe(false)

    // Media Object UPLOAD mutates JDE
    const moUpload = classifyExecutionRisk(
      {
        name: 'SREQ_MoUpload',
        serviceRequestSteps: [{ type: 'attachments', action: 'UPLOAD' }],
      },
      { componentId: 'attachment_request' },
    )
    expect(moUpload.riskProfile).toBe('mutates-jde')
    expect(moUpload.requiresConfirmation).toBe(true)

    // Native Notification requires confirmation
    const ntf = classifyExecutionRisk(
      { name: 'NTF_Alert', messageSubject: 'Alert', messageBody: 'Body' },
      { componentId: 'notification' },
    )
    expect(ntf.requiresConfirmation).toBe(true)
    expect(ntf.riskProfile).not.toBe('read-only')

    // Native BSFN & Report & Message SREQs
    const bsfn = classifyExecutionRisk({
      name: 'SREQ_Bsfn',
      serviceRequestSteps: [{ objectName: 'B4100120', functionName: 'F41021Update' }],
    })
    expect(bsfn.riskProfile).toBe('mutates-jde')
    expect(bsfn.requiresConfirmation).toBe(true)

    const report = classifyExecutionRisk({
      name: 'SREQ_Ube',
      serviceRequestSteps: [
        { launchUBERequest: { reportName: 'R42565', reportVersion: 'ZJDE0001' } },
      ],
    })
    expect(report.riskProfile).toBe('mutates-jde')

    const msg = classifyExecutionRisk({
      name: 'SREQ_Msg',
      serviceRequestSteps: [{ messageRequest: { messageDetails: { send_message_ext: {} } } }],
    })
    expect(msg.riskProfile).toBe('external-io')
  })

  it('fails closed on missing, failing-fetch, and cyclic sub-orchestration dependencies while allowing acyclic read-only DAGs', async () => {
    // Cyclic sub-orchestration: ORCH_A -> ORCH_B -> ORCH_A
    const orchAMeta: Record<string, unknown> = {
      name: 'ORCH_A',
      omwObjectName: 'ORCH_A',
      orchestrationSteps: [{ name: 'Call B', type: 'Orchestration', omwObjectName: 'ORCH_B' }],
    }
    const orchBMeta: Record<string, unknown> = {
      name: 'ORCH_B',
      omwObjectName: 'ORCH_B',
      orchestrationSteps: [{ name: 'Call A', type: 'Orchestration', omwObjectName: 'ORCH_A' }],
    }
    const docA = parseOrchestrationMetadata(orchAMeta, { omwObjectName: 'ORCH_A', name: 'ORCH_A' })
    const cyclicClient = makeStubReadClient({
      ORCH_B: {
        omwObjectName: 'ORCH_B',
        name: 'ORCH_B',
        udoType: 'ORCH',
        description: 'Cycle B',
        productCode: '55',
        lifecycle: 'shared',
        metaData: orchBMeta,
        rawEnvelope: {},
      },
    })
    const cyclicResult = await resolveExecutionRiskAsync(docA, { client: cyclicClient })
    expect(cyclicResult.hasCycle).toBe(true)
    expect(cyclicResult.riskLevel).toBe('unknown-unverified')
    expect(cyclicResult.requiresConfirmation).toBe(true)

    // Failing fetch on SREQ fails closed without throwing
    const docFail = parseOrchestrationMetadata(
      {
        name: 'ORCH_FailFetch',
        omwObjectName: 'ORCH_FAIL',
        orchestrationSteps: [
          { name: 'Denied SREQ', type: 'ServiceRequest', omwObjectName: 'SREQ_DENIED' },
        ],
      },
      { omwObjectName: 'ORCH_FAIL', name: 'ORCH_FailFetch' },
    )
    const failingClient = makeStubReadClient({}, new Set(['SREQ_DENIED']))
    const failedResult = await resolveExecutionRiskAsync(docFail, { client: failingClient })
    expect(failedResult.requiresConfirmation).toBe(true)
    expect(failedResult.unresolvedRefs).toEqual(['SREQ_DENIED'])

    // Diamond DAG referencing the same read-only Data Request twice is NOT a cycle
    const sharedDataMeta: Record<string, unknown> = {
      name: 'SREQ_SharedRead',
      serviceRequestSteps: [
        { type: 'dataRequest', dataRequest: { dataServiceType: 'BROWSE', formActions: [] } },
      ],
    }
    const docDiamond = parseOrchestrationMetadata(
      {
        name: 'ORCH_DiamondRead',
        omwObjectName: 'ORCH_DIAMOND',
        orchestrationSteps: [
          { name: 'Read 1', type: 'ServiceRequest', omwObjectName: 'SREQ_SHARED_READ' },
          { name: 'Read 2', type: 'ServiceRequest', omwObjectName: 'SREQ_SHARED_READ' },
        ],
      },
      { omwObjectName: 'ORCH_DIAMOND', name: 'ORCH_DiamondRead' },
    )
    const diamondResult = classifyExecutionRisk(docDiamond, {
      resolvedComponents: new Map([['SREQ_SHARED_READ', sharedDataMeta]]),
    })
    expect(diamondResult.hasCycle).toBe(false)
    expect(diamondResult.riskProfile).toBe('read-only')
    expect(diamondResult.requiresConfirmation).toBe(false)
  })
})

describe('P0-2 & P0-3: Unified Execution Safety Preflight & Live Test Suite Policy', () => {
  const mutatingDoc = parseOrchestrationMetadata(
    {
      name: 'ORCH_UpdateOrder',
      omwObjectName: 'ORCH_UPD_1',
      inputTypes: [{ name: 'OrderNumber', type: 'String', required: true }],
      orchestrationSteps: [
        {
          id: 's_rule',
          name: 'Rule Check',
          type: 'Rule',
          trueActions: [{ id: 's_form', name: 'Update P4210', type: 'FormRequest' }],
        },
      ],
    },
    { omwObjectName: 'ORCH_UPD_1', name: 'ORCH_UpdateOrder' },
  )

  const confirmedGuard: ExecutionTargetBinding = {
    omwObjectName: 'ORCH_UPD_1',
    orchestrationName: 'ORCH_UpdateOrder',
    environment: 'JDV920',
    catalogEnvironment: 'JDV920',
    hostOrigin: 'https://ais-dv.example.invalid:7077',
    catalogOrigin: 'https://ais-dv.example.invalid:7077',
    ambiguousName: false,
    metadataStale: false,
    hasUnsavedDraftEdits: false,
    confirmedDeployedVersionDespiteDraft: false,
    verifiedOmwIdentity: true,
    confirmedByOperator: true,
  }

  const route = {
    name: mutatingDoc.name,
    omwObjectName: mutatingDoc.omwObjectName,
    description: '',
    inputs: [],
    inputFormat: undefined,
  }
  const otherRoute = { ...route, omwObjectName: 'ORCH_OTHER' }
  const user = { userId: 'JDE', environment: 'JDV920' }
  const request = {
    doc: mutatingDoc,
    target: confirmedGuard,
    payload: { order: '001', quantity: 2 },
  }

  it('requires unique name routing to the reviewed ID on the executing connection and keeps local simulation available', async () => {
    for (const discovered of [[], [otherRoute], [route, otherRoute]]) {
      const fake = createFakeOrchestrationClient(async () => ({}), { discovered })
      const enterpriseOne = { client: fake.client, user }
      const admission = await admitLiveExecution({ enterpriseOne }, request)
      expect(admission.status).toBe('blocked')
      expect(fake.calls).toHaveLength(0)
    }
    const fake = createFakeOrchestrationClient(async () => ({}))
    const enterpriseOne = { client: fake.client, user }
    const ambiguous = { ...request, target: { ...confirmedGuard, ambiguousName: true } }
    expect((await admitLiveExecution({ enterpriseOne }, ambiguous)).status).toBe('blocked')
    expect(
      (
        await admitLiveExecution(
          { enterpriseOne, discoveredOrchestrations: [route, otherRoute] },
          request,
        )
      ).status,
    ).toBe('blocked')
    expect(
      (await admitLiveExecution({ enterpriseOne, discoveredOrchestrations: [route] }, ambiguous))
        .status,
    ).toBe('admitted')
    const dry = await runOrchestrationTestSuite({
      mode: 'dry-run',
      doc: mutatingDoc,
      cases: [{ id: 'local', name: 'Local', payload: {}, ruleOverrides: {}, assertions: [] }],
      stepKeyOf: () => undefined,
    })
    expect(dry.executedCount).toBe(1)
    expect(fake.calls).toHaveLength(0)
  })

  it.each([
    { metadataStale: true },
    { verifiedOmwIdentity: false },
    { hostOrigin: '' },
    { catalogOrigin: '' },
    { catalogOrigin: 'https://different.example.invalid' },
    { environment: '' },
    { catalogEnvironment: 'JPY920' },
    { omwObjectName: '' },
    { orchestrationName: 'Other' },
  ])('blocks incomplete, stale or mismatched live bindings %o', async (change) => {
    const fake = createFakeOrchestrationClient(async () => ({}), { discovered: [route] })
    const admission = await admitLiveExecution(
      { enterpriseOne: { client: fake.client, user } },
      { ...request, target: { ...confirmedGuard, ...change } },
    )
    expect(admission.status).toBe('blocked')
    expect(fake.calls).toHaveLength(0)
  })

  it('mints immutable single-use tickets bound to the definition, risk, connection and canonical payload', async () => {
    const fake = createFakeOrchestrationClient(async () => ({ jde__status: 'SUCCESS' }), {
      discovered: [route],
    })
    const enterpriseOne = {
      client: fake.client,
      user,
      targetIdentity: 'ais:' + confirmedGuard.hostOrigin,
    }
    const ports = { enterpriseOne }
    const first = await admitLiveExecution(ports, request)
    const reordered = { quantity: 2, order: '001' }
    const second = await admitLiveExecution(ports, { ...request, payload: reordered })
    if (first.status !== 'admitted' || second.status !== 'admitted') {
      throw new Error('Expected two independently admitted live runs')
    }
    expect(first.ticket).toMatchObject({
      invokeName: mutatingDoc.name,
      omwObjectName: mutatingDoc.omwObjectName,
      environment: user.environment,
      hostOrigin: confirmedGuard.hostOrigin,
      catalogOrigin: confirmedGuard.catalogOrigin,
      definitionFingerprint: mutatingDoc.sourceFingerprint,
      riskAssessment: classifyExecutionRisk(mutatingDoc),
      riskHash: expect.stringMatching(/.+/),
      payloadHash: second.ticket.payloadHash,
    })
    expect(first.ticket.nonce).not.toBe(second.ticket.nonce)
    expect(Object.isFrozen(first.ticket)).toBe(true)
    expect(Object.isFrozen(first.ticket.riskAssessment.findings)).toBe(true)
    expect(
      first.matches(enterpriseOne, {
        ...request,
        doc: { ...mutatingDoc, sourceFingerprint: 'changed' },
      }),
    ).toBe(false)
    const options = {
      isTicketStillValid: () => true,
      journalStore: createStrictStudioJournalStore(),
    }
    expect(
      (await executeLiveOrchestration(enterpriseOne, first.ticket, { order: '002' }, options))
        .status,
    ).toBe('blocked')
    expect(
      (await executeLiveOrchestration(enterpriseOne, { ...second.ticket }, reordered, options))
        .status,
    ).toBe('blocked')
    expect(fake.calls).toHaveLength(0)
    expect(
      (await executeLiveOrchestration(enterpriseOne, second.ticket, request.payload, options))
        .status,
    ).toBe('sent')
    expect(
      (await executeLiveOrchestration(enterpriseOne, second.ticket, request.payload, options))
        .status,
    ).toBe('blocked')
    expect(fake.calls).toHaveLength(1)
  })

  it('revokes a ticket during transport preparation before any wire call', async () => {
    let current = true
    let wireCalls = 0
    let attempts = 0
    const client = {
      supportsDispatchBarrier: true as const,
      async invoke(
        _name: string,
        _payload: unknown,
        options?: { readonly beforeSend?: (() => void) | undefined },
      ) {
        attempts++
        current = false
        options?.beforeSend?.()
        wireCalls++
        return { jde__status: 'SUCCESS' }
      },
    }
    const enterpriseOne = { client, user }
    const admission = await admitLiveExecution({ enterpriseOne }, request)
    if (admission.status !== 'admitted') {
      throw new Error('Expected to reach transport preparation')
    }
    const result = await executeLiveOrchestration(
      enterpriseOne,
      admission.ticket,
      request.payload,
      { isTicketStillValid: () => current, journalStore: createStrictStudioJournalStore() },
    )
    expect(result.status).toBe('blocked')
    expect(attempts).toBe(1)
    expect(wireCalls).toBe(0)
  })

  it.each(['expired', 'failure', 'ambiguous', 'unconfirmed'])(
    'halts the remaining live suite after %s without another invoke',
    async (reason) => {
      let valid = true
      const discovered = [route]
      const fake = createFakeOrchestrationClient(
        async () => {
          if (reason === 'expired') {
            valid = false
          } else if (reason === 'ambiguous') {
            discovered.push(otherRoute)
          }
          if (reason === 'unconfirmed') {
            return { ok: true }
          }
          return { jde__status: reason === 'failure' ? 'ERROR' : 'SUCCESS' }
        },
        { discovered },
      )
      const enterpriseOne = { client: fake.client, user }
      const cases = ['one', 'two', 'three'].map((id) => ({
        id,
        name: id,
        ruleOverrides: {},
        payload: { id },
        assertions: [],
      }))
      const admission = await admitLiveExecution(
        { enterpriseOne },
        { doc: mutatingDoc, target: confirmedGuard, cases },
      )
      if (admission.status !== 'admitted') {
        throw new Error('Expected the first case to be admitted')
      }
      const report = await runOrchestrationTestSuite({
        mode: 'live',
        doc: mutatingDoc,
        cases,
        enterpriseOne,
        ticket: admission.ticket,
        isTicketStillValid: () => valid,
        journalStore: createStrictStudioJournalStore(),
      })
      expect(fake.calls).toHaveLength(1)
      expect(report.executedCount).toBe(1)
      expect(report.skippedCount).toBe(2)
      expect(report.haltedOnUncertainOutcome).toBe(reason === 'unconfirmed')
      expect(report.blocked).toBe(reason === 'expired' || reason === 'ambiguous')
      expect(report.results[1]?.skipped).toBe(true)
      expect(report.results[2]?.skipped).toBe(true)
    },
  )

  it('blocks live suite without confirmed execution guard for risky or unverified orchestrations', async () => {
    let invokeCount = 0
    const fake = createFakeOrchestrationClient(async () => {
      invokeCount += 1
      return { jde__status: 'SUCCESS' }
    })
    const cases: readonly OrchestrationTestCase[] = [
      {
        id: 'c1',
        name: 'Case 1',
        payload: { OrderNumber: '1001' },
        ruleOverrides: {},
        assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
      },
    ]

    // Omitting liveGuard MUST block risky orchestration with zero live invokes
    const report = await runOrchestrationTestSuite({
      mode: 'live',
      doc: mutatingDoc,
      cases,
      enterpriseOne: { client: fake.client, user: { userId: 'JDE', environment: 'JDV920' } },
    })
    expect(report.blocked).toBe(true)
    expect(report.executedCount).toBe(0)
    expect(report.results[0]?.blocked).toBe(true)
    expect(invokeCount).toBe(0)

    // Direct runTestSuiteLive also blocks with zero live invokes
    const directResults = await runTestSuiteLive(mutatingDoc, cases, {
      client: fake.client,
      user: { userId: 'JDE', environment: 'JDV920' },
    })
    expect(directResults[0]?.blocked).toBe(true)
    expect(invokeCount).toBe(0)
  })

  it('rejects cases with local ruleOverrides and deduplicates identical live payloads', async () => {
    const fake = createFakeOrchestrationClient(async () => ({ jde__status: 'SUCCESS' }))

    const cases: readonly OrchestrationTestCase[] = [
      {
        id: 'case_live_ok',
        name: 'Clean Live Payload',
        payload: { OrderNumber: '1001' },
        ruleOverrides: {},
        assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
      },
      {
        id: 'case_with_override',
        name: 'Local Rule Override Case',
        payload: { OrderNumber: '1001' },
        ruleOverrides: { s_rule: false },
        assertions: [{ kind: 'traceExcludesStep', stepId: 's_form' }],
      },
      {
        id: 'case_duplicate_payload',
        name: 'Duplicate Payload Without Override',
        payload: { OrderNumber: '1001' },
        ruleOverrides: {},
        assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
      },
    ]

    const report = await runOrchestrationTestSuite({
      mode: 'live',
      doc: mutatingDoc,
      cases,
      enterpriseOne: { client: fake.client, user: { userId: 'JDE', environment: 'JDV920' } },
      liveGuard: confirmedGuard,
      journalStore: createStrictStudioJournalStore(),
    })

    expect(report.blocked).toBe(false)
    expect(report.executedCount).toBe(1)
    expect(report.skippedCount).toBe(2)
    expect(fake.calls).toHaveLength(1)
    expect(report.results[0]?.passed).toBe(true)
    expect(report.results[1]?.skipped).toBe(true)
    expect(report.results[1]?.skipReason).toContain('Local rule overrides cannot be applied')
    expect(report.results[2]?.skipped).toBe(true)
    expect(report.results[2]?.skipReason).toContain('Duplicate live payload')
  })

  it('blocks mismatched catalog/host environments, ambiguous names without verified OMW ID, and unconfirmed unsaved draft edits', () => {
    const envMismatch = evaluateExecutionPreflight(mutatingDoc, {
      ...confirmedGuard,
      catalogEnvironment: 'JPY920',
      environment: 'JDV920',
    })
    expect(envMismatch.status).toBe('blocked')
    expect(envMismatch.allowed).toBe(false)

    const hostMismatch = evaluateExecutionPreflight(mutatingDoc, {
      ...confirmedGuard,
      catalogOrigin: 'https://studio-py.example.invalid:7077',
      hostOrigin: 'https://ais-dv.example.invalid:7077',
    })
    expect(hostMismatch.status).toBe('blocked')
    expect(hostMismatch.allowed).toBe(false)

    const ambiguous = evaluateExecutionPreflight(mutatingDoc, {
      ...confirmedGuard,
      ambiguousName: true,
      verifiedOmwIdentity: false,
    })
    expect(ambiguous.status).toBe('blocked')
    expect(ambiguous.allowed).toBe(false)

    const unsavedDraft = evaluateExecutionPreflight(mutatingDoc, {
      ...confirmedGuard,
      hasUnsavedDraftEdits: true,
      confirmedDeployedVersionDespiteDraft: false,
    })
    expect(unsavedDraft.status).toBe('needs-confirmation')
    expect(unsavedDraft.allowed).toBe(false)
    expect(unsavedDraft.warnings.length).toBeGreaterThan(0)

    const confirmedDraft = evaluateExecutionPreflight(mutatingDoc, {
      ...confirmedGuard,
      hasUnsavedDraftEdits: true,
      confirmedDeployedVersionDespiteDraft: true,
    })
    expect(confirmedDraft.status).toBe('allowed')
    expect(confirmedDraft.allowed).toBe(true)
  })

  it('halts immediately after an uncertain or network-error live outcome without executing remaining cases', async () => {
    let calls = 0
    const fakeError = createFakeOrchestrationClient(async () => {
      calls += 1
      throw new Error('Gateway 504 timeout after dispatch')
    })

    const cases: readonly OrchestrationTestCase[] = [
      {
        id: 'c1',
        name: 'First Mutation',
        payload: { OrderNumber: '2001' },
        ruleOverrides: {},
        assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
      },
      {
        id: 'c2',
        name: 'Second Mutation Must Not Fire',
        payload: { OrderNumber: '2002' },
        ruleOverrides: {},
        assertions: [{ kind: 'outcomeStatus', expected: 'success' }],
      },
    ]

    const report = await runOrchestrationTestSuite({
      mode: 'live',
      doc: mutatingDoc,
      cases,
      enterpriseOne: { client: fakeError.client, user: { userId: 'JDE', environment: 'JDV920' } },
      liveGuard: confirmedGuard,
      journalStore: createStrictStudioJournalStore(),
    })

    expect(calls).toBe(1)
    expect(report.haltedOnUncertainOutcome).toBe(true)
    expect(report.executedCount).toBe(1)
    expect(report.skippedCount).toBe(1)
    expect(report.results[0]?.liveOutcomeStatus).toBe('unknown')
    expect(report.results[1]?.skipped).toBe(true)
    expect(report.results[1]?.haltedAfterPreviousUncertain).toBe(true)
  })
})

describe('P0-7 & P1: Scoped Multi-Family Draft Workspace & Lifecycle Preservation', () => {
  it('isolates drafts across serverOrigin, environment, user, componentId, and omwObjectName', () => {
    const store = createMemoryStore()
    const baseScope: DraftScope = {
      serverOrigin: 'https://ais-dv.example.invalid:7077',
      environment: 'JDV920',
      user: 'JDE_ALICE',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_SHARED_ID',
    }
    const otherEnvScope: DraftScope = { ...baseScope, environment: 'JPY920' }
    const otherUserScope: DraftScope = { ...baseScope, user: 'JDE_BOB' }
    const otherServerScope: DraftScope = {
      ...baseScope,
      serverOrigin: 'https://ais-py.example.invalid:7077',
    }

    expect(buildDraftScopeKey(baseScope)).not.toBe(buildDraftScopeKey(otherEnvScope))
    expect(buildDraftScopeKey(baseScope)).not.toBe(buildDraftScopeKey(otherUserScope))
    expect(buildDraftScopeKey(baseScope)).not.toBe(buildDraftScopeKey(otherServerScope))

    const baseSnapshot = { name: 'ORCH_DV_Base', orchestrationSteps: [] }
    const baseFp = computeSourceFingerprint(baseSnapshot)
    saveScopedDraft(
      {
        scope: baseScope,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: baseFp,
        patches: [{ op: 'set', path: ['name'], value: 'ORCH_DV_Edit' }],
        lifecycle: 'reserved',
      },
      store,
    )

    // Stored under its own dedicated per-scope key (one key per scope)
    expect(store.getItem(buildScopedDraftStorageKey(baseScope))).not.toBeNull()
    expect(store.getItem(buildScopedDraftStorageKey(otherEnvScope))).toBeNull()

    expect(loadScopedDraft(baseScope, store)?.patches).toEqual([
      { op: 'set', path: ['name'], value: 'ORCH_DV_Edit' },
    ])
    expect(loadScopedDraft(otherEnvScope, store)).toBeUndefined()
    expect(loadScopedDraft(otherUserScope, store)).toBeUndefined()
    expect(loadScopedDraft(otherServerScope, store)).toBeUndefined()

    deleteScopedDraft(baseScope, store)
    expect(loadScopedDraft(baseScope, store)).toBeUndefined()
  })

  it('stores and restores non-ORCH component patch drafts intact without ORCH projection corruption', () => {
    const store = createMemoryStore()
    const formScope: DraftScope = {
      serverOrigin: 'https://ais-dv.example.invalid:7077',
      environment: 'JDV920',
      user: 'JDE_ALICE',
      componentId: 'form_request',
      omwObjectName: 'SREQ_12_FORM',
    }
    const rawSnapshot: Record<string, unknown> = {
      name: 'SREQ_P4113',
      omwObjectName: 'SREQ_12_FORM',
      serviceRequestSteps: [
        {
          type: 'formRequest',
          appOID: 'P4113_W4113A',
          formActions: [{ action: 'SetControlValue', controlID: '1[20]', value: 'M30' }],
        },
      ],
    }
    const fp = computeSourceFingerprint(rawSnapshot)
    saveScopedDraft(
      {
        scope: formScope,
        baselineSnapshot: rawSnapshot,
        baseFingerprint: fp,
        patches: [
          { op: 'set', path: ['shortDesc'], value: 'Edited Form Description' },
          { op: 'set', path: ['serviceRequestSteps', 0, 'formActions', 0, 'value'], value: 'M31' },
        ],
        lifecycle: 'reserved',
      },
      store,
    )

    const loaded = loadScopedDraft(formScope, store)
    expect(loaded?.scope.componentId).toBe('form_request')
    if (!loaded) {
      throw new Error('Expected component patch draft')
    }

    const hydrated = hydrateScopedPatchDraft(loaded, {
      snapshot: rawSnapshot,
      fingerprint: fp,
      lifecycle: 'reserved',
    })
    expect(hydrated.hasBaselineConflict).toBe(false)
    // Must NOT project through ORCH serializer (no inputTypes / outputs / orchestrationSteps added)
    expect(hydrated.snapshot['orchestrationSteps']).toBeUndefined()
    expect(hydrated.snapshot['inputTypes']).toBeUndefined()
    expect(hydrated.snapshot['outputs']).toBeUndefined()
    expect(hydrated.snapshot['shortDesc']).toBe('Edited Form Description')
    expect(hydrated.snapshot).toEqual({
      ...rawSnapshot,
      shortDesc: 'Edited Form Description',
      serviceRequestSteps: [
        {
          type: 'formRequest',
          appOID: 'P4113_W4113A',
          formActions: [{ action: 'SetControlValue', controlID: '1[20]', value: 'M31' }],
        },
      ],
    })

    const conflicted = hydrateScopedPatchDraft(loaded, {
      snapshot: rawSnapshot,
      fingerprint: `${fp}-server-v2`,
      lifecycle: 'shared',
    })
    expect(conflicted.hasBaselineConflict).toBe(true)
    expect(conflicted.baseFingerprint).toBe(fp)
    expect(conflicted.snapshot['shortDesc']).toBe('Edited Form Description')
  })

  it('preserves unsaved orchestration and component edits across Reserve and Publish without silently advancing baseFingerprint', () => {
    const store = createMemoryStore()
    const orchScope: DraftScope = {
      serverOrigin: 'https://ais-dv.example.invalid:7077',
      environment: 'JDV920',
      user: 'JDE_ALICE',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_LIFE_1',
    }
    const baseSnapshot = { name: 'ORCH_Lifecycle', orchestrationSteps: [] }
    const baseFp = computeSourceFingerprint(baseSnapshot)
    saveScopedDraft(
      {
        scope: orchScope,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: baseFp,
        patches: [{ op: 'set', path: ['description'], value: 'Unsaved local edit before Reserve' }],
        lifecycle: 'shared',
      },
      store,
    )

    const afterReserve = preserveDraftAcrossLifecycle(
      orchScope,
      { lifecycle: 'reserved', serverSourceFingerprint: baseFp },
      store,
    )
    expect(afterReserve?.hasBaselineConflict).toBe(false)
    expect(afterReserve?.draft.lifecycle).toBe('reserved')
    if (afterReserve) {
      const hydrated = hydrateScopedPatchDraft(afterReserve.draft, {
        snapshot: baseSnapshot,
        fingerprint: baseFp,
        lifecycle: 'reserved',
      })
      expect(hydrated.snapshot['description']).toBe('Unsaved local edit before Reserve')
      expect(hydrated.lifecycle).toBe('reserved')
    }

    // Component draft preserves edits across Publish AND flags baseline conflict if server moved
    const ruleScope: DraftScope = { ...orchScope, componentId: 'rule', omwObjectName: 'RULE_15' }
    saveScopedDraft(
      {
        scope: ruleScope,
        baselineSnapshot: { name: 'RULE_CheckQty', conditions: [] },
        baseFingerprint: 'fp-1',
        patches: [
          {
            op: 'insert',
            path: ['conditions'],
            index: 0,
            value: { operator: '>', value1: { value: 'Qty' }, value2: { value: '0' } },
          },
        ],
        lifecycle: 'reserved',
      },
      store,
    )
    const afterPublish = preserveDraftAcrossLifecycle(
      ruleScope,
      {
        lifecycle: 'pendingApproval',
        serverSourceFingerprint: 'fp-2-server-moved',
      },
      store,
    )
    expect(afterPublish?.draft.lifecycle).toBe('pendingApproval')
    expect(afterPublish?.draft.baseFingerprint).toBe('fp-1')
    expect(afterPublish?.hasBaselineConflict).toBe(true)
    if (afterPublish) {
      const hydrated = hydrateScopedPatchDraft(afterPublish.draft, {
        snapshot: { name: 'RULE_CheckQty', conditions: [], updateTime: '2026-12-15' },
        fingerprint: 'fp-2-server-moved',
        lifecycle: 'pendingApproval',
      })
      expect(hydrated.hasBaselineConflict).toBe(true)
      expect(hydrated.snapshot['conditions']).toHaveLength(1)
      expect(hydrated.snapshot['updateTime']).toBe('2026-12-15')
    }
  })
})
