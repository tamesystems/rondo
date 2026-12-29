import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import * as scheduler from './debugger-scheduler.ts'
import * as runs from './run-record.ts'
import * as suites from './test-suites.ts'
import {
  buildLiveTicketValidator,
  createDebugLifecycle,
  handleExportGoldenFixture,
  dispatchAdmittedLiveRequest,
  executeConfirmedLiveAction,
  requestLiveExecution,
  runConfirmedLiveSuite,
  runLiveOrchestrationCall,
  startLiveDebug,
  type LiveActionHost,
  type LiveDispatchPort,
} from './live-dispatch.ts'

afterEach(() => vi.restoreAllMocks())

const doc = { name: 'Orders', omwObjectName: 'ORD' } as LiveDispatchPort['doc']
const fixture: suites.SanitizedGoldenFixture = {
  schemaVersion: 1,
  orchestration: doc.name,
  omwObjectName: doc.omwObjectName,
  capturedAt: '2026-01-01T00:00:00Z',
  environment: 'JDV920',
  request: {},
  response: { total: 42 },
  expectedStatus: 'success',
}

it('refuses missing or mismatched recorded responses', () => {
  const save = vi.fn()
  const render = vi.fn()
  for (const lastLiveRun of [
    undefined,
    { ...fixture, orchestration: 'Other' },
    { ...fixture, omwObjectName: 'OTHER' },
  ]) {
    const st = { lastLiveRun } as LiveDispatchPort['st']
    handleExportGoldenFixture(st, doc, { onCaptureGoldenFixture: save }, render)
    expect(st.notice).toMatchObject({
      tone: 'warning',
      headline: 'No recorded live response to export',
    })
  }
  expect(save).not.toHaveBeenCalled()
  expect(render).toHaveBeenCalledTimes(3)
})

it('exports the recorded fixture and reports provenance or capture failure', () => {
  const st = { lastLiveRun: fixture } as LiveDispatchPort['st']
  const save = vi.fn(() => true)
  const render = vi.fn()
  handleExportGoldenFixture(st, doc, { onCaptureGoldenFixture: save }, render)
  expect(save).toHaveBeenCalledWith(fixture, {
    filename: 'ord.golden-fixture.json',
    bytes: new TextEncoder().encode(JSON.stringify(fixture, null, 2) + '\n'),
  })
  expect(st.notice).toEqual({
    tone: 'success',
    headline: 'Exported sanitized golden fixture for Orders',
    detail: 'Recorded from the live JDV920 response at 2026-01-01T00:00:00Z.',
  })
  save.mockReturnValue(false)
  handleExportGoldenFixture(st, doc, { onCaptureGoldenFixture: save }, render)
  expect(st.notice).toMatchObject({
    tone: 'warning',
    headline: 'Could not export golden fixture for Orders',
  })
  expect(render).toHaveBeenCalledTimes(2)
})

function dispatch() {
  const session = {}
  return {
    doc,
    st: {
      doc: { family: 'orchestration', stepIdentity: { forest: [], namespace: 'orders' } },
      debugSession: () => session,
      debugController: { getSnapshot: () => ({ breakpoints: ['first', 'second'] }) },
    },
    isTicketStillValid: () => true,
    enterpriseOne: {},
    ticket: {},
  } as unknown as LiveDispatchPort
}

it('blocks debug startup without a session or current ticket', async () => {
  const guard = vi.spyOn(suites, 'createLiveDebugTicketGuard')
  for (const override of [
    { st: { ...dispatch().st, debugSession: () => undefined } },
    { isTicketStillValid: () => false },
  ]) {
    const port = { ...dispatch(), ...override }
    await startLiveDebug(port, {})
    expect(port.st.notice).toMatchObject({
      tone: 'danger',
      headline: 'Live execution blocked by safety preflight',
    })
    expect(port.st.debugSnapshot).toBeUndefined()
  }
  expect(guard).not.toHaveBeenCalled()
})

it('forwards breakpoints and discards debug replies after ticket invalidation', async () => {
  vi.spyOn(suites, 'createLiveDebugTicketGuard').mockReturnValue({} as suites.LiveDebugTicketGuard)
  for (const stale of [true, false]) {
    const initial = { status: 'idle' }
    const paused = { status: 'paused' }
    const start = vi.fn(async () => paused)
    const toggleBreakpoint = vi.fn(() => initial)
    vi.spyOn(scheduler, 'createDurableLiveDebugController').mockReturnValue({
      start,
      toggleBreakpoint,
      getSnapshot: () => initial,
    } as unknown as scheduler.OrchestrationDebugController)
    let valid = true
    const port = { ...dispatch(), isTicketStillValid: () => valid }
    const pending = startLiveDebug(port, { order: 42 })
    valid = !stale
    await pending
    expect(toggleBreakpoint.mock.calls).toEqual([['first'], ['second']])
    expect(start).toHaveBeenCalledWith({ order: 42 })
    expect(port.st.debugSnapshot).toBe(stale ? initial : paused)
  }
})

it('tracks debug progress, ignores invalid events and resets on stop or invalidation', () => {
  const machine = createDebugLifecycle()
  let state = machine.initialState
  function send(type: Parameters<typeof machine.transition>[1]['type']) {
    ;[state] = machine.transition(state, { type })
    return state.value
  }
  expect(send('STEP')).toBe('idle')
  for (const reset of ['STOP', 'INVALIDATE'] as const) {
    expect(send('START')).toBe('starting')
    expect(send('PAUSED')).toBe('paused')
    expect(send('START')).toBe('paused')
    expect(send('STEP')).toBe('running')
    expect(send('PAUSED')).toBe('paused')
    expect(send(reset)).toBe('idle')
    expect(send('PAUSED')).toBe('idle')
  }
  send('START')
  expect(send('FAIL')).toBe('error')
  send('START')
  send('PAUSED')
  expect(send('CONTINUE')).toBe('running')
  expect(send('COMPLETE')).toBe('completed')
  expect(send('FAIL')).toBe('completed')
})

const STUDIO_MODULES = [
  './OrchestratorStudio.tsx',
  './studio-workbench-types.ts',
  './studio-workbench-core.ts',
  './studio-catalog.tsx',
  './studio-tabs.tsx',
  './studio-chrome.tsx',
  './studio-inspector-overlays.tsx',
] as const

function readStudioSources(): { readonly combined: string; readonly imported: string } {
  const sources = STUDIO_MODULES.map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8'))
  const imported = sources
    .map((src) => /import \{([^}]*)\} from '\.\/live-dispatch\.ts'/.exec(src)?.[1] ?? '')
    .join('\n')
  return { combined: sources.join('\n'), imported }
}

it('keeps the live call, suite, validator and dispatch helpers out of the Studio component', () => {
  const { combined: studio, imported } = readStudioSources()
  for (const name of [
    'runLiveOrchestrationCall',
    'runConfirmedLiveSuite',
    'buildLiveTicketValidator',
    'dispatchAdmittedLiveRequest',
  ]) {
    expect(studio).not.toContain(`function ${name}`)
  }
  expect(imported).toContain('requestLiveExecution')
  const caller = readFileSync(new URL('./live-dispatch.ts', import.meta.url), 'utf8')
  expect(caller).toContain('= buildLiveTicketValidator({')
  expect(caller).toContain('await dispatchAdmittedLiveRequest(')
})

function livePort(isDocumentCurrent: () => boolean = () => true) {
  const enterpriseOne = {}
  return {
    doc,
    run: {},
    enterpriseOne,
    ticket: { invokeName: 'Orders', environment: 'JDV920' },
    isDocumentCurrent,
    isTicketStillValid: () => true,
    st: { liveConnection: () => enterpriseOne },
  } as unknown as LiveDispatchPort
}

it('blocks a refused live call and discards a reply for a stale document', async () => {
  const execute = vi
    .spyOn(suites, 'executeLiveOrchestration')
    .mockResolvedValue({ status: 'blocked', reason: 'Review again.' })
  const blocked = livePort()
  await runLiveOrchestrationCall(blocked, {})
  expect(blocked.st.notice).toMatchObject({ tone: 'danger', detail: 'Review again.' })
  expect(blocked.st.liveResult).toBeUndefined()
  expect(blocked.st.lastLiveRun).toBeUndefined()

  execute.mockResolvedValue({
    status: 'sent',
    response: { total: 1 },
    outcome: { status: 'success', message: 'ok', rawBody: '' },
  } as unknown as suites.LiveExecutionResult)
  const stale = livePort(() => false)
  await runLiveOrchestrationCall(stale, {})
  expect(stale.st.liveResult).toBeUndefined()
  expect(stale.st.lastLiveRun).toBeUndefined()
  expect(stale.st.notice).toBeUndefined()
})

it('warns after an uncertain suite and rejects a stale document or changed connection', async () => {
  vi.spyOn(suites, 'runOrchestrationTestSuite').mockResolvedValue({
    results: [],
    blocked: false,
    haltedOnUncertainOutcome: true,
  } as unknown as suites.TestSuiteRunReport)
  const port = livePort()
  await runConfirmedLiveSuite(port, [])
  expect(port.st.notice).toEqual({
    tone: 'warning',
    headline: 'EnterpriseOne did not confirm the last run of Orders',
    detail: 'Check the result in EnterpriseOne before running any remaining cases.',
  })

  let current = true
  let connection = port.enterpriseOne
  const request = { doc } as suites.LiveExecutionRequest
  const valid = buildLiveTicketValidator({
    st: { liveConnection: () => connection },
    isDocumentCurrent: () => current,
    readCurrentRequest: () => request,
    request,
    enterpriseOne: port.enterpriseOne,
    admission: { status: 'admitted', ticket: port.ticket, matches: () => true },
  })
  expect(valid()).toBe(true)
  current = false
  expect(valid()).toBe(false)
  current = true
  connection = {} as typeof connection
  expect(valid()).toBe(false)
})

it('clears the recorded response before dispatching the admitted request', async () => {
  vi.spyOn(suites, 'executeLiveOrchestration').mockResolvedValue({
    status: 'blocked',
    reason: 'no',
  })
  const port = livePort()
  port.st.lastLiveRun = fixture
  await dispatchAdmittedLiveRequest(
    port,
    { doc, payload: {} } as suites.LiveExecutionRequest,
    'single',
  )
  expect(port.st.lastLiveRun).toBeUndefined()
  expect(port.st.notice).toMatchObject({ detail: 'no' })
})

it('keeps live admission and execution out of the Studio component', () => {
  const { combined: studio, imported } = readStudioSources()
  for (const name of [
    'evaluateLiveAdmission',
    'executeConfirmedLiveAction',
    'requestLiveExecution',
  ]) {
    expect(studio).not.toContain(`function ${name}`)
  }
  expect(imported).toContain('executeConfirmedLiveAction')
  expect(imported).toContain('requestLiveExecution')
})

function liveAction() {
  const enterpriseOne = {}
  const ticket = { family: 'orchestration', revision: 0 }
  let current = true
  const st = {
    doc: {
      family: 'orchestration',
      server: { omwObjectName: 'ORD' },
      stepIdentity: { forest: [], namespace: 'orders' },
      revision: 0,
    },
    testCases: [],
    payloadText: '{}',
    liveBusy: false,
    liveConnection: () => enterpriseOne,
    debugSession: () => undefined,
    isAlive: () => true,
  } as unknown as LiveDispatchPort['st'] & Parameters<typeof executeConfirmedLiveAction>[1]
  const host: LiveActionHost = {
    captureDocumentTicket: () => ticket as ReturnType<LiveActionHost['captureDocumentTicket']>,
    isDocumentTicketCurrent: () => current,
    currentLiveRequest: () => ({ doc, payload: {} }) as suites.LiveExecutionRequest,
    parseJsonPayloadObject: () => ({ ok: false, error: 'Bad JSON' }),
    dispatchChrome: vi.fn(),
  }
  vi.spyOn(runs, 'stampRun').mockReturnValue({} as runs.RunRecordStamp)
  return { st, host, goStale: () => (current = false) }
}

const needsConfirmation = {
  status: 'needs-confirmation',
  matches: () => true,
} as unknown as suites.LiveExecutionAdmission

it('blocks a refused admission and clears the busy flag', async () => {
  vi.spyOn(suites, 'admitLiveExecution').mockResolvedValue({
    status: 'blocked',
    reasons: ['Draft differs.', 'Review again.'],
  } as unknown as suites.LiveExecutionAdmission)
  const { st, host } = liveAction()
  const render = vi.fn()
  await executeConfirmedLiveAction(host, st, 'single', render)
  expect(st.notice).toMatchObject({ tone: 'danger', detail: 'Draft differs. Review again.' })
  expect(st.liveBusy).toBe(false)
  expect(st.pendingLiveAction).toBeUndefined()
  expect(render).toHaveBeenCalledTimes(2)
})

it('opens confirmation when admission needs it and nothing is pending', async () => {
  vi.spyOn(suites, 'admitLiveExecution').mockResolvedValue(needsConfirmation)
  const execute = vi.spyOn(suites, 'executeLiveOrchestration')
  const { st, host } = liveAction()
  await executeConfirmedLiveAction(host, st, 'single', vi.fn())
  expect(st.pendingLiveAction).toMatchObject({ action: 'single', review: needsConfirmation })
  expect(host.dispatchChrome).toHaveBeenCalledWith(st, { type: 'OPEN_LIVE_RUN_CONFIRM' })
  expect(st.notice).toBeUndefined()
  expect(st.liveBusy).toBe(false)
  expect(execute).not.toHaveBeenCalled()
})

it('leaves the busy flag and result alone when the document ticket goes stale', async () => {
  for (const reply of ['resolve', 'reject'] as const) {
    const { st, host, goStale } = liveAction()
    vi.spyOn(suites, 'admitLiveExecution').mockImplementation(async () => {
      goStale()
      st.liveResult = { tone: 'success', summary: 'newer', detail: '' }
      if (reply === 'reject') {
        throw new Error('offline')
      }
      return needsConfirmation
    })
    await executeConfirmedLiveAction(host, st, 'single', vi.fn())
    expect(st.liveBusy).toBe(true)
    expect(st.liveResult).toMatchObject({ summary: 'newer' })
    expect(st.notice).toBeUndefined()
    expect(st.pendingLiveAction).toBeUndefined()
  }
})

it('reports an unparseable payload without starting a run', () => {
  const admit = vi.spyOn(suites, 'admitLiveExecution')
  const { st, host } = liveAction()
  const render = vi.fn()
  requestLiveExecution(host, st, 'single', render)
  expect(st.payloadParseError).toBe('Bad JSON')
  expect(st.liveBusy).toBe(false)
  expect(render).toHaveBeenCalledOnce()
  expect(admit).not.toHaveBeenCalled()
})
