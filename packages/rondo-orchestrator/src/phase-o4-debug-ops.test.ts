import { describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { resolveStudioDurableJournalStore, type JournalStore } from '@tamesystems/rondo-stacks/core'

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

import {
  buildSampleContractPayload,
  buildSanitizedGoldenFixture,
  admitLiveExecution,
  createLiveDebugTicketGuard,
  createLiveStudioDebugController,
  createLocalDebugController,
  createOfflineSchedulerJobs,
  createOfflineStudioClient,
  createStepBaseline,
  fetchSchedulerJobHealth,
  foldStepIdentity,
  generateDefaultTestSuite,
  parseOrchestrationMetadata,
  runTestSuiteDryRun,
  stepNodeKeyMap,
  runTestSuiteLive,
  searchAcrossStudioCatalog,
  summarizeOrchestrationNarrative,
} from './core.ts'

describe('Orchestrator Studio Phase O-4: narrative explorer, test suites, step debugger & scheduler health', () => {
  it('generates plain-English narratives and searches across all 19 Studio UDO families', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const deps = await client.getDependencies('ORCH', 'ORCH_260101001')
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
      lifecycle: single.lifecycle,
    })

    const narrative = summarizeOrchestrationNarrative(doc, deps, [])
    expect(narrative.riskProfile).toBe('mutates-jde')
    expect(narrative.headline).toContain('6 inputs')
    expect(narrative.plainSteps.some((s) => s.includes('If TRUE:'))).toBe(true)
    expect(narrative.plainSteps.some((s) => s.includes('If FALSE:'))).toBe(true)

    const hits = await searchAcrossStudioCatalog(client, 'F41021')
    expect(hits.some((h) => h.omwObjectName === 'SREQ_260101010')).toBe(true)
    const allHits = await searchAcrossStudioCatalog(client, '')
    expect(allHits.length).toBeGreaterThanOrEqual(8)

    // Standalone Form Request component must classify as mutates-jde (never false read-only)
    const formReqSingle = await client.getSingleUdo('SREQ', 'SREQ_260101012')
    const formReqDoc = parseOrchestrationMetadata(formReqSingle.metaData, {
      omwObjectName: formReqSingle.omwObjectName,
      name: formReqSingle.name,
      lifecycle: formReqSingle.lifecycle,
    })
    expect(summarizeOrchestrationNarrative(formReqDoc, [], [], 'form_request').riskProfile).toBe(
      'mutates-jde',
    )
    // Even without explicit componentId, rawSnapshot formName classifies as mutates-jde
    expect(summarizeOrchestrationNarrative(formReqDoc).riskProfile).toBe('mutates-jde')

    // Standalone mutating Logic Extension classifies as mutates-jde; read-only fetchSingle stays read-only
    const lexWriteDoc = parseOrchestrationMetadata(
      {
        name: 'LEX_UpdateLot',
        statements: [{ kind: 'table_io', table: 'F4108', operation: 'update' }],
      },
      { omwObjectName: 'LEX_W1', name: 'LEX_UpdateLot', lifecycle: 'draft' },
    )
    expect(
      summarizeOrchestrationNarrative(lexWriteDoc, [], [], 'logic_extension').riskProfile,
    ).toBe('mutates-jde')
    const lexReadDoc = parseOrchestrationMetadata(
      {
        name: 'LEX_ReadLot',
        statements: [{ kind: 'table_io', table: 'F4108', operation: 'fetchSingle' }],
      },
      { omwObjectName: 'LEX_R1', name: 'LEX_ReadLot', lifecycle: 'draft' },
    )
    expect(summarizeOrchestrationNarrative(lexReadDoc, [], [], 'logic_extension').riskProfile).toBe(
      'read-only',
    )
  })

  it('auto-generates contract test suites, runs dry & live assertions, and captures sanitized golden fixtures', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
      lifecycle: single.lifecycle,
    })

    const stepIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'phase-o4', snapshot: doc.rawSnapshot }),
      [],
    ).index
    const keyMap = stepNodeKeyMap(doc, stepIndex)
    const suite = generateDefaultTestSuite(doc, (step) => keyMap.get(step) as never)
    expect(suite.length).toBeGreaterThanOrEqual(3)

    const dryResults = runTestSuiteDryRun(doc, suite, (step) => keyMap.get(step))
    expect(dryResults.every((r) => r.passed)).toBe(true)

    const fakeClient = createFakeOrchestrationClient(async () => ({
      jde__status: 'SUCCESS',
      DocumentNumber: '900123',
      token: 'SHOULD_BE_REDACTED',
      link: 'https://internal.jde.corp:7077/jderest/file?token=SECRET123&deviceName=DEV1',
    }))
    const liveCase = {
      id: 'live_1',
      name: 'Live Doc Check',
      payload: buildSampleContractPayload(doc),
      ruleOverrides: {},
      assertions: [
        { kind: 'outcomeStatus' as const, expected: 'success' as const },
        { kind: 'outputFieldPresent' as const, field: 'DocumentNumber' },
      ],
    }

    // Calling runTestSuiteLive on a mutating orchestration without liveGuard MUST block safely
    const blockedResults = await runTestSuiteLive(doc, [liveCase], {
      client: fakeClient.client,
      user: { userId: 'JDE', environment: 'JDV920' },
    })
    expect(blockedResults[0]?.blocked).toBe(true)
    expect(blockedResults[0]?.passed).toBe(false)
    expect(fakeClient.calls).toHaveLength(0)

    const liveResults = await runTestSuiteLive(
      doc,
      [liveCase],
      {
        client: fakeClient.client,
        targetIdentity: 'https://ais.test.local',
        user: { userId: 'JDE', environment: 'JDV920' },
      },
      {
        liveGuard: {
          omwObjectName: doc.omwObjectName,
          orchestrationName: doc.name,
          environment: 'JDV920',
          catalogEnvironment: 'JDV920',
          hostOrigin: 'https://ais.test.local',
          catalogOrigin: 'https://ais.test.local',
          ambiguousName: false,
          verifiedOmwIdentity: true,
          metadataStale: false,
          hasUnsavedDraftEdits: false,
          confirmedDeployedVersionDespiteDraft: false,
          confirmedByOperator: true,
        },
        journalStore: createStrictStudioJournalStore(),
      },
    )
    expect(liveResults[0]?.passed).toBe(true)

    const golden = buildSanitizedGoldenFixture({
      doc,
      environment: 'JDV920',
      payload: { BranchPlant: '   M30', token: 'RAW_TOK' },
      rawResponse: liveResults[0]?.rawResponse,
    })
    const serialized = JSON.stringify(golden)
    expect(golden.expectedStatus).toBe('success')
    expect(serialized).not.toContain('SHOULD_BE_REDACTED')
    expect(serialized).not.toContain('SECRET123')
    expect(serialized).not.toContain('internal.jde.corp')
    expect(serialized).not.toContain('RAW_TOK')
  })

  it('steps through local & live debug controllers with breakpoints and reads scheduler health', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('ORCH', 'ORCH_260101001')
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
      lifecycle: single.lifecycle,
    })

    const stepIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'phase-o4-debug', snapshot: doc.rawSnapshot }),
      [],
    ).index
    const keyByStepId = new Map<string, string>()
    for (const [step, key] of stepNodeKeyMap(doc, stepIndex)) {
      keyByStepId.set(step.id, key)
    }
    const localDbg = createLocalDebugController(() => ({ doc, stepIndex }))
    localDbg.toggleBreakpoint(keyByStepId.get('step_p4113_transfer') as never)
    const s0 = await localDbg.start(buildSampleContractPayload(doc), {
      [keyByStepId.get('step_rule_lot_ok') as string]: true,
    })
    expect(s0.status).toBe('paused')
    expect(s0.currentStepKey).toBe(keyByStepId.get('step_lookup_lot'))

    const sBp = await localDbg.continueToBreakpoint()
    expect(sBp.status).toBe('paused')
    expect(sBp.currentStepKey).toBe(keyByStepId.get('step_p4113_transfer'))

    const sDone = await localDbg.stepNext()
    expect(sDone.status).toBe('completed')

    // Live debugger blocks PD environments
    async function admitDebug(payload: Record<string, unknown>) {
      const { client } = createFakeOrchestrationClient(async () => ({}))
      const enterpriseOne = { client, user: { userId: 'JDE', environment: 'JDV920' } }
      const admission = await admitLiveExecution(
        { enterpriseOne },
        {
          doc,
          payload,
          target: {
            omwObjectName: doc.omwObjectName,
            orchestrationName: doc.name,
            environment: 'JDV920',
            catalogEnvironment: 'JDV920',
            hostOrigin: 'http://localhost:7077',
            catalogOrigin: 'http://localhost:7077',
            ambiguousName: false,
            verifiedOmwIdentity: true,
            metadataStale: false,
            hasUnsavedDraftEdits: false,
            confirmedDeployedVersionDespiteDraft: false,
            confirmedByOperator: true,
          },
        },
      )
      if (admission.status !== 'admitted') {
        throw new Error('Expected live debug admission')
      }
      return createLiveDebugTicketGuard(enterpriseOne, admission.ticket, {
        isTicketStillValid: () => true,
      })
    }
    const pdDbg = createLiveStudioDebugController(
      { doc, stepIndex },
      {
        ticketGuard: await admitDebug({}),
        allowInsecureHttp: true,
        session: {
          endpoint: 'http://localhost:7077',
          token: 'TOK',
          username: 'JDE',
          environment: 'JPD920',
          role: '*ALL',
        },
      },
    )
    await expect(pdDbg.start({})).rejects.toThrow(/blocked in "JPD920"/i)

    // Live debugger in DV sends jde__debugInit / jde__debugStepInto / jde__debugStop
    const seenControls: Record<string, unknown>[] = []
    let callCount = 0
    const dvDbg = createLiveStudioDebugController(
      { doc, stepIndex },
      {
        ticketGuard: await admitDebug({ ItemNumber: '210' }),
        allowInsecureHttp: true,
        session: {
          endpoint: 'http://localhost:7077',
          token: 'TOK',
          username: 'JDE',
          environment: 'JDV920',
          role: '*ALL',
        },
        fetch: async (_input, init) => {
          const rawBody = typeof init?.body === 'string' ? init.body : '{}'
          seenControls.push(JSON.parse(rawBody) as Record<string, unknown>)
          callCount += 1
          return new Response(
            JSON.stringify(
              callCount === 1
                ? { jde__debugNextStep: 'step_lookup_lot', PQOH: 50 }
                : { jde__debugTrace: '0', DocumentNumber: '777' },
            ),
            { status: 200 },
          )
        },
      },
    )
    const liveStart = await dvDbg.start({ ItemNumber: '210' })
    expect(liveStart.status).toBe('paused')
    expect(liveStart.currentStepId).toBe('step_lookup_lot')
    expect(seenControls[0]?.['jde__debugInit']).toBe(true)

    const liveNext = await dvDbg.stepNext()
    expect(liveNext.status).toBe('completed')
    expect(seenControls[1]?.['jde__debugStepInto']).toBe(true)

    // Scheduler health (offline + live parser)
    const offlineJobs = createOfflineSchedulerJobs()
    expect(offlineJobs.some((j) => j.status === 'error')).toBe(true)
    const liveJobs = await fetchSchedulerJobHealth({
      allowInsecureHttp: true,
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async () =>
        new Response(
          JSON.stringify({
            scheduledJobs: [
              {
                jobName: 'JOB_1',
                endpoint: 'ORCH_InventoryTransfer',
                status: 'RUNNING',
                interval: '15m',
                autoStart: true,
              },
            ],
          }),
          { status: 200 },
        ),
    })
    expect(liveJobs[0]?.status).toBe('running')
    expect(liveJobs[0]?.autoStart).toBe(true)
  })
})
