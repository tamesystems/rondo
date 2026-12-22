import { afterEach, expect, it, vi } from 'vite-plus/test'
import * as scheduler from './debugger-scheduler.ts'
import * as suites from './test-suites.ts'
import {
  createDebugLifecycle,
  handleExportGoldenFixture,
  startLiveDebug,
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
