import { expect, it } from 'vite-plus/test'

import { createCanvasFixtureStudioClient, loadCanvasFixture } from './canvas-work.test-support.ts'
import * as studio from './core.ts'

const job = {
  jobName: 'Night shift',
  serviceName: 'Restock',
  omwObjectName: 'ORCH_0001',
  scheduleName: 'Nightly',
  intervalLabel: 'Every 24 hours',
  status: 'scheduled',
  autoStart: true,
  lastRun: '2026-12-21 23:00',
  nextRun: '2026-12-22 23:00',
} as const
const failed = {
  ...job,
  jobName: 'Retry',
  status: 'error',
  autoStart: false,
  lastException: 'Locked',
} as const
const snapshot = {
  provenance: 'live',
  engineStatus: 'running',
  autoStartScheduler: false,
  services: [job, failed],
} as const
const payload = {
  schedulerRunning: true,
  autoStartScheduler: false,
  scheduledServices: [job, { ...failed, status: 'ERROR' }],
}

it('posts through the Studio read client and keeps failed jobs in a successful scheduler read', async () => {
  const requests: unknown[] = []
  const client = studio.createStudioReadClient({
    session: {
      endpoint: 'https://ais.example.com/jderest',
      token: 'test',
      username: 'JDE',
      environment: 'JDV920',
      role: '*ALL',
    },
    fetch: async (url, init) => {
      requests.push([init?.method, url, init?.body])
      return Response.json(requests.length === 1 ? payload : { ...payload, success: false })
    },
  })
  await expect(client.getSchedulerData()).resolves.toEqual(snapshot)
  expect(requests).toEqual([
    ['POST', 'https://ais.example.com/jderest/studio/scheduler/getSchedulerData', '{}'],
  ])
  await expect(client.getSchedulerData()).rejects.toThrow(
    'JD Edwards did not return valid scheduler data.',
  )
})

it('normalizes scheduler flags and service lists without inventing missing telemetry', () => {
  const parse = studio.parseStudioSchedulerData
  expect(parse(payload)).toEqual(snapshot)
  expect(parse({ status: 'STOPPED', autoStartScheduler: 'true', scheduledJobs: [job] })).toEqual({
    ...snapshot,
    engineStatus: 'stopped',
    autoStartScheduler: true,
    services: [job],
  })
  expect(parse({ running: false, jobs: [] })).toEqual({
    provenance: 'live',
    engineStatus: 'stopped',
    autoStartScheduler: undefined,
    services: [],
  })
  const row = {
    omwScheduleLongName: 'Daily',
    serviceLongEndpoint: 'Inventory',
    omwServiceObjectName: 'ORCH_0002',
    scheduleIntervalMinutes: 5,
    autoStart: 'false',
    status: 'PAUSED',
  }
  expect(parse({ services: [row, { name: 'Lookup' }] })).toMatchObject({
    engineStatus: 'unknown',
    services: [
      {
        jobName: 'Daily',
        scheduleName: 'Daily',
        serviceName: 'Inventory',
        omwObjectName: 'ORCH_0002',
        intervalLabel: 'Every 5 min',
        autoStart: false,
        status: 'paused',
      },
      { jobName: 'Lookup', status: 'unknown', autoStart: undefined },
    ],
  })
  expect(parse({ status: 'running', jobs: [] }).engineStatus).toBe('running')
  expect(
    parse({
      f980059Available: true,
      scheduler: { isStarted: true, isResilient: true, isSchedulerServer: true },
      services: [
        {
          jobEndpointRequested: 'NTF_1712150002JDE',
          omwServiceObjectName: 'NTF_1712150002JDE',
          serviceLongEndpoint: 'JDE_NOTIFY_15_AmortizationSchedulesMissing',
          omwScheduleLongName: 'JDE_Schedule_8_AM',
          scheduleCronString: '0 0 8 1/1 * ? *',
          autoStartJob: false,
        },
      ],
    }),
  ).toMatchObject({
    provenance: 'live',
    engineStatus: 'running',
    services: [
      {
        jobName: 'NTF_1712150002JDE',
        serviceName: 'JDE_NOTIFY_15_AmortizationSchedulesMissing',
        scheduleName: 'JDE_Schedule_8_AM',
        intervalLabel: '0 0 8 1/1 * ? *',
        autoStart: false,
        status: 'unknown',
      },
    ],
  })
})

it('rejects malformed scheduler data and failure envelopes even alongside valid jobs', () => {
  for (const bad of [
    null,
    'error',
    [],
    {},
    { services: {} },
    { jobs: [null] },
    { jobs: [{}] },
    { ...snapshot, provenance: 'sample' },
    { ...payload, success: false },
    { ...payload, error: 'Denied' },
    { ...payload, errorMessage: 'Denied' },
    { ...payload, status: 'FAILED' },
    { ...payload, jde__status: 'ERROR' },
  ]) {
    expect(() => studio.parseStudioSchedulerData(bad)).toThrow(
      'JD Edwards did not return valid scheduler data.',
    )
  }
})

it('returns deterministic sample services in offline Studio and the canvas fixture', async () => {
  const client = studio.createOfflineStudioClient()
  const data = await client.getSchedulerData()
  expect(data.provenance).toBe('sample')
  expect(data.services.map((row) => row.autoStart)).toEqual(expect.arrayContaining([true, false]))
  await expect(client.getSchedulerData()).resolves.toEqual(data)
  const canvas = createCanvasFixtureStudioClient(loadCanvasFixture('steps-15'))
  await expect(canvas.getSchedulerData()).resolves.toEqual(data)
})

const live = {
  clientMode: 'live',
  samplePreview: false,
  capabilityAvailable: true,
  readOnlyEnv: undefined,
  loadState: 'loaded',
  checkedAt: '13:45',
  data: snapshot,
} as const

it('shows only confirmed live scheduler state and gates pause by environment and job status', () => {
  const state = studio.buildSchedulerViewState(live)
  expect(state).toMatchObject({
    provenance: 'live',
    isSampleData: false,
    statusLine: 'Matches JD Edwards as of 13:45',
    engineBadge: { label: 'Running', icon: 'play', tone: 'success' },
    autoStartScheduler: false,
    jobs: [
      { ...job, canPause: true },
      { ...failed, canPause: false },
    ],
  })
  expect(state.errorBanner).toBeUndefined()
  expect(state.sampleBadgeLabel).toBeUndefined()
  const stopped = studio.buildSchedulerViewState({
    ...live,
    readOnlyEnv: 'JPD920',
    data: { ...snapshot, engineStatus: 'stopped' },
  })
  expect(stopped.engineBadge.label).toBe('Stopped')
  expect(stopped.jobs.map((row) => row.canPause)).toEqual([false, false])
})

it('clears stale scheduler rows and engine state while checking or when live evidence is missing', () => {
  const sample = { ...snapshot, provenance: 'sample' } as const
  const empty = {
    provenance: 'live',
    isSampleData: false,
    jobs: [],
    engineBadge: { label: 'Unknown' },
    autoStartScheduler: undefined,
  }
  const checking = studio.buildSchedulerViewState({ ...live, data: sample, loadState: 'checking' })
  expect(checking).toMatchObject({ ...empty, statusLine: 'Checking against JD Edwards…' })
  expect(checking.errorBanner).toBeUndefined()
  for (const overrides of [
    { loadState: 'failed' },
    { capabilityAvailable: false },
    { data: sample },
    { data: undefined },
    { checkedAt: undefined },
  ] as const) {
    const state = studio.buildSchedulerViewState({ ...live, ...overrides })
    expect(state).toMatchObject(empty)
    expect(state.errorBanner).toMatch(/JD Edwards/)
    expect(state.statusLine).not.toContain('Matches')
  }
})

it('marks offline and explicit preview rows as samples and never relabels a live snapshot', () => {
  for (const mode of [{ clientMode: 'offline' }, { samplePreview: true }] as const) {
    const state = studio.buildSchedulerViewState({
      ...live,
      ...mode,
      capabilityAvailable: false,
      data: { ...snapshot, provenance: 'sample' },
    })
    expect(state).toMatchObject({
      provenance: 'sample',
      sampleBadgeLabel: 'Sample data',
      isSampleData: true,
      jobs: [job, failed],
    })
    expect(state.statusLine).not.toContain('JD Edwards')
    expect(studio.buildSchedulerViewState({ ...live, ...mode }).jobs).toEqual([])
  }
})
