import { describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  admitLiveExecution,
  createLiveDebugTicketGuard,
  createLiveStudioDebugController,
  createOfflineStudioClient,
  createStepBaseline,
  createStudioReadClient,
  createStudioWriteClient,
  fetchSchedulerJobHealth,
  foldStepIdentity,
  normalizeLifecycleState,
  parseOrchestrationMetadata,
  parseSchedulerJobsResponse,
  parseStudioDependencies,
  parseStudioTreeList,
} from './core.ts'

function requestUrlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input
  }
  if (input instanceof URL) {
    return input.href
  }
  return input.url
}

describe('Oracle 9.2.26.2 Pass 2 live wire contracts', () => {
  it('normalizes numeric UDO group codes from udolist.js and dependencies', () => {
    expect(normalizeLifecycleState(0)).toBe('personal')
    expect(normalizeLifecycleState('1')).toBe('pendingApproval')
    expect(normalizeLifecycleState(2)).toBe('rework')
    expect(normalizeLifecycleState('3')).toBe('reserved')
    expect(normalizeLifecycleState(4)).toBe('shared')
  })

  it('strips status prefixes from getTreeList node ids and parses live reverse dependencies', () => {
    const items = parseStudioTreeList(
      [
        {
          attr: { id: '4', group: 'Shared', groupId: '4' },
          children: [
            {
              attr: {
                id: '4:ORC_2104140001JDE',
                name: 'Automated Package Build',
                group: 'Shared',
                prodCode: '99TS',
              },
            },
          ],
        },
      ],
      'orchestration',
    )
    expect(items[0]?.omwObjectName).toBe('ORC_2104140001JDE')
    expect(items[0]?.lifecycle).toBe('shared')

    const deps = parseStudioDependencies({
      dependencies: [
        {
          type: 'Orchestration',
          name: 'ZZ_RONDO_PROBE_ORCH',
          description: 'Probe orchestration',
          omwObjectName: 'ORC_EXAMPLE_0001',
          typeCode: 'ORCH',
          subType: null,
          subTypeLongValue: null,
          group: 0,
        },
      ],
    })
    expect(deps).toHaveLength(1)
    expect(deps[0]).toMatchObject({
      direction: 'usedBy',
      omwObjectName: 'ORC_EXAMPLE_0001',
      udoType: 'ORCH',
      lifecycle: 'personal',
    })
  })

  it('parses live fs_<formName> gridData.columnInfo from getFormSpecs with default formMode 1', async () => {
    let seenUrl = ''
    const client = createStudioReadClient({
      allowInsecureHttp: true,
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (input) => {
        seenUrl = requestUrlOf(input)
        return new Response(
          JSON.stringify({
            currentApp: 'P01012_W01012B_ZJDE0001',
            fs_P01012_W01012B: {
              title: 'Work With Addresses',
              data: {
                gridData: {
                  id: 1,
                  columnInfo: {
                    z_AN8_19: {
                      id: 19,
                      dataType: 9,
                      ddAlias: 'AN8',
                      title: 'Address Number',
                      qbeEnabled: true,
                    },
                  },
                },
              },
            },
          }),
          { status: 200 },
        )
      },
    })

    const controls = await client.getFormSpecs('P01012_W01012B', 'ZJDE0001')
    expect(seenUrl).toContain('/formrequest/getFormSpecs/P01012_W01012B/ZJDE0001/1/false/false')
    expect(controls).toEqual([
      { controlId: '1[19]', label: 'Address Number', dataType: 'Numeric', editable: true },
    ])
  })

  it('rejects HTTP 200 Studio validation errors and exports raw binary ZIP via form-urlencoded', async () => {
    const readClient = createOfflineStudioClient()
    const baseDoc = parseOrchestrationMetadata(
      { name: 'ZZ_NEW_ORCH', orchestrationSteps: [] },
      { omwObjectName: '', name: 'ZZ_NEW_ORCH', description: 'New', productCode: '55' },
    )

    const dupWrite = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient,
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
            error: 'The name is already in use, duplicate names are not allowed.',
          }),
          { status: 200 },
        ),
    })
    await expect(dupWrite.saveUdo('ORCH', baseDoc)).rejects.toThrow(/duplicate names/i)

    let exportContentType = ''
    let exportBody = ''
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    const exportClient = createStudioWriteClient({
      allowInsecureHttp: true,
      readClient,
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (_input, init) => {
        const hdrs = new Headers(init?.headers as HeadersInit | undefined)
        exportContentType = hdrs.get('Content-Type') ?? ''
        exportBody = typeof init?.body === 'string' ? init.body : ''
        return new Response(zipBytes, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      },
    })
    const out = await exportClient.exportUdoZip(['ORC_EXAMPLE_0001'], false)
    expect(exportContentType).toContain('application/x-www-form-urlencoded')
    expect(exportBody).toContain('omwObjectName=ORC_EXAMPLE_0001')
    expect(exportBody).toContain('type=ORCH')
    expect(Array.from(out.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04])
  })

  it('handles live 9.2.26.2 debugger init/pause/trace and scheduler /list + /discover payloads', async () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ZZ_PROBE',
        orchestrationSteps: [{ id: 'root_probe', name: 'Probe Root', type: 'Notification' }],
      },
      { omwObjectName: 'ORC_2612130004CUST', name: 'ZZ_PROBE', description: '', productCode: '55' },
    )
    const stepIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'pass2-live-debug', snapshot: doc.rawSnapshot }),
      [],
    ).index
    const rootKey = stepIndex.keys[0]
    expect(rootKey).toBeDefined()
    const sentBodies: Record<string, unknown>[] = []
    let step = 0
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
    const dbg = createLiveStudioDebugController(
      { doc, stepIndex },
      {
        ticketGuard: await admitDebug({ ProductCode: '00' }),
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
          sentBodies.push(JSON.parse(rawBody) as Record<string, unknown>)
          step += 1
          if (step === 1) {
            return new Response(
              JSON.stringify({
                jde__debugData: [
                  { 'Orchestration Inputs': [{ name: 'ProductCode', value: '00' }] },
                ],
              }),
              { status: 200 },
            )
          }
          return new Response(
            JSON.stringify({
              jde__debugNextStep: '1',
              jde__debugTrace: '0',
              jde__debugData: [],
              jde__status: 'SUCCESS',
            }),
            { status: 200 },
          )
        },
      },
    )

    if (rootKey !== undefined) {
      dbg.toggleBreakpoint(rootKey)
    }
    const initSnap = await dbg.start({ ProductCode: '00' })
    expect(initSnap.status).toBe('paused')
    expect(initSnap.currentStepId).toBe('0')
    expect(initSnap.currentStepKey).toBe(rootKey)
    expect(initSnap.watchVariables['ProductCode']).toBe('00')
    expect(sentBodies[0]?.['jde__debugBreakpoints']).toBe('0')

    const pauseSnap = await dbg.stepNext()
    expect(pauseSnap.status).toBe('paused')
    expect(pauseSnap.currentStepId).toBe('1')
    expect(pauseSnap.executedSteps[0]?.stepId).toBe('0')
    expect(pauseSnap.executedSteps[0]?.stepKey).toBe(rootKey)

    let schedUrl = ''
    await fetchSchedulerJobHealth({
      allowInsecureHttp: true,
      session: {
        endpoint: 'http://localhost:7077',
        token: 'TOK',
        username: 'JDE',
        environment: 'JDV920',
        role: '*ALL',
      },
      fetch: async (input) => {
        schedUrl = requestUrlOf(input)
        return new Response(JSON.stringify({ jobs: [] }), { status: 200 })
      },
    })
    expect(schedUrl).toContain('/jderest/v2/scheduler/list')

    const discovered = parseSchedulerJobsResponse({
      scheduledServices: [
        {
          omwScheduleLongName: 'JDE_Schedule_8_AM',
          serviceLongEndpoint: 'JDE_NOTIFY_15_AmortizationSchedulesMissing',
          scheduleCronString: '0 0 8 1/1 * ? *',
          scheduleIntervalMinutes: -1,
        },
      ],
    })
    expect(discovered[0]).toMatchObject({
      jobName: 'JDE_Schedule_8_AM',
      orchestrationName: 'JDE_NOTIFY_15_AmortizationSchedulesMissing',
      intervalLabel: '0 0 8 1/1 * ? *',
    })
  })
})
