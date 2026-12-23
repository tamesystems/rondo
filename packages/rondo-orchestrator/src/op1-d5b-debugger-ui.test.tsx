// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'

import * as gateway from '@tamesystems/rondo-stacks/core'
import { installTestWebLocks } from './test/web-locks.ts'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  OrchestratorStudio,
} from './index.ts'
import { renderDebuggerControlsBar } from './OperationsAndDebugPanels.tsx'

CSSStyleSheet.prototype.insertRule = () => 0
const roots: { dispose(): void }[] = []
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
})
afterEach(() => {
  restoreLocks?.()
  restoreLocks = undefined
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mountRoot() {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return { root, host }
}

const entries = Array.from({ length: 6 }, (_, i) => ({ name: 'Key' + i, value: 'Value' + i }))
const groups = [
  { label: 'Before', entries },
  { label: 'After', entries: [{ name: 'Key0', value: 'Revised' }] },
]

it('shows all local inputs, native groups, duplicate names, last output and breakpoint refusals', () => {
  const { root, host } = mountRoot()
  const controls = {
    onStartDebug: vi.fn(),
    onStepNext: vi.fn(),
    onStop: vi.fn(),
    onContinue: vi.fn(),
    onModeChange: vi.fn(),
    liveAvailable: true,
    busy: false,
  }
  const idle = {
    mode: 'local' as const,
    status: 'idle' as const,
    currentStepIndex: -1,
    breakpoints: [],
    variableGroups: [],
    executedSteps: [],
    watchVariables: Object.fromEntries(entries.map(({ name, value }) => [name, value])),
  }
  root.render(renderDebuggerControlsBar({ ...controls, snapshot: idle }))
  root.flush()
  expect.soft(host.textContent).toContain('Value5')
  root.render(
    renderDebuggerControlsBar({
      ...controls,
      snapshot: {
        ...idle,
        mode: 'live',
        variableGroups: groups,
        lastStepOutput: { result: 42 },
        errorMessage: 'Breakpoint refused',
        watchVariables: {},
      },
    }),
  )
  root.flush()
  for (const text of [
    'Live Studio',
    'Before',
    'After',
    'Value0',
    'Value5',
    'Revised',
    'Last step output',
    '"result":42',
    'Breakpoint refused',
  ]) {
    expect.soft(host.textContent).toContain(text)
  }
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Breakpoint refused')
  expect(host.textContent?.match(/Key0/g)).toHaveLength(2)
})

async function mount(environment = 'SANDBOX', route = true, connected = true) {
  const { root, host } = mountRoot()
  const endpoint = 'https://ais.example.invalid'
  const session = { endpoint, environment, username: 'DEV_TEST', role: '*ALL', token: 'test' }
  const base = createOfflineStudioClient()
  const studioClient = {
    ...base,
    mode: 'live' as const,
    endpoint,
    environment,
    async getSingleUdo(type: Parameters<typeof base.getSingleUdo>[0], id: string) {
      return { ...(await base.getSingleUdo(type, id)), lifecycle: 'reserved' as const }
    },
  }
  const writer = createOfflineStudioWriteClient(environment)
  const invoke = vi.fn(async () => ({}))
  const enterpriseOne = {
    user: { userId: session.username, environment },
    client: {
      invoke,
      supportsDispatchBarrier: true as const,
      ...(!route && { discover: async () => [] }),
    },
    targetIdentity: 'ais:' + endpoint + '/jderest',
  }
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      jde__debugId: 'dbg-1',
      jde__debugNextStep: '0',
      jde__debugData: groups.map(({ label, entries }) => ({ [label]: entries })),
      jde__debugLastStepOutput: { result: 42 },
    }),
  )
  vi.stubGlobal('fetch', fetch)
  const flush = async () => {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()
  }
  const render = async (online: boolean) => {
    root.render(
      <OrchestratorStudio
        studioClient={studioClient}
        studioWriteClient={writer}
        enterpriseOne={enterpriseOne}
        studioDebugSession={online ? session : undefined}
      />,
    )
    root.flush()
    await flush()
  }
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  const click = async (label: string) => {
    const target = button(label)
    expect(target, label).toBeDefined()
    target!.click()
    await flush()
  }
  await render(connected)
  await click('Debugger')
  const start = async () => {
    await click('Live Studio')
    await click('Start live debug')
    expect(fetch).not.toHaveBeenCalled()
    await click('Run live now')
    expect(fetch).toHaveBeenCalledTimes(1)
  }
  return { host, button, click, start, render, fetch, invoke, session, flush }
}

it('confirms live debugging and sends all four controls through the durable Studio gateway', async () => {
  const compile = vi.spyOn(gateway, 'compileStudioDebugStepIntent')
  const run = vi.spyOn(gateway, 'runStudioDurableIntent')
  const { host, start, click, fetch, invoke } = await mount()
  expect(host.textContent).toContain('Local simulation')
  await start()
  expect(host.textContent).toContain('Live Studio · paused')
  expect(host.textContent).toContain('Revised')
  await click('Next step')
  await click('Continue')
  await click('Stop')
  expect(host.textContent).toContain('Live Studio · stopped')
  const actions = ['start', 'stepNext', 'continueToBreakpoint', 'stop']
  expect(compile.mock.calls.map(([intent]) => intent.action)).toEqual(actions)
  expect(
    run.mock.calls.map(([{ intent }]) => intent.kind === 'studioDebugStep' && intent.action),
  ).toEqual(actions)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    Array(4).fill('https://ais.example.invalid/jderest/studio/client/orchestrator/ORCH_260101001'),
  )
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body as string))).toMatchObject([
    { jde__debugInit: true },
    { jde__debugId: 'dbg-1', jde__debugStepInto: true },
    { jde__debugStepInto: false },
    { jde__debugStop: true },
  ])
  expect(invoke).not.toHaveBeenCalled()
  await click('Local simulation')
  await click('Start local debug')
  expect(host.textContent).toContain('Local simulation · paused')
  expect(fetch).toHaveBeenCalledTimes(4)
})

it('keeps debugging local without a Studio session', async () => {
  const { host, button, click, fetch } = await mount('SANDBOX', true, false)
  expect(button('Live Studio')).toBeUndefined()
  await click('Start local debug')
  expect(host.textContent).toContain('Local simulation · paused')
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['JPY920', 'JPD920', 'unverified'])('blocks live debugging for %s', async (target) => {
  const route = target !== 'unverified'
  const { click, button, fetch, host } = await mount(route ? target : 'SANDBOX', route)
  await click('Live Studio')
  await click('Start live debug')
  if (button('Run live now')) {
    await click('Run live now')
  }
  expect(host.textContent).toMatch(/blocked|could not verify/i)
  expect(fetch).not.toHaveBeenCalled()
})

it('refuses a changed draft and disconnected session before the next send', async () => {
  for (const edit of [false, true]) {
    const { host, start, click, render, fetch } = await mount()
    await start()
    if (edit) {
      await click('Add Step')
      await click('+ Connector')
    } else {
      await render(false)
    }
    await click('Next step')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('connection changed')
    expect(host.textContent).not.toContain('Revised')
  }
})

it('discards a delayed step reply when the Studio session ends', async () => {
  const { host, start, click, fetch, render, flush } = await mount()
  await start()
  const pending = Promise.withResolvers<Response>()
  fetch.mockReturnValueOnce(pending.promise)
  await click('Continue')
  expect(fetch).toHaveBeenCalledTimes(2)
  await render(false)
  pending.resolve(Response.json({ jde__debugLastStepOutput: 'stale-result' }))
  await flush()
  expect(host.textContent).not.toContain('stale-result')
  expect(host.textContent).toMatch(/changed|expired|disconnected/i)
})

it('blocks a changed Studio identity before starting and cancels an unconfirmed review', async () => {
  const { host, click, fetch, session } = await mount()
  await click('Live Studio')
  await click('Start live debug')
  await click('Cancel')
  expect(fetch).not.toHaveBeenCalled()
  await click('Start live debug')
  session.username = 'ANOTHER_USER'
  await click('Run live now')
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/changed|expired/)
  expect(fetch).not.toHaveBeenCalled()
})

it('rechecks the session at gateway handoff and never sends a step with a rotated token', async () => {
  const { host, start, click, fetch, session } = await mount()
  await start()
  const run = gateway.runStudioDurableIntent
  const dispatch = vi.spyOn(gateway, 'runStudioDurableIntent').mockImplementationOnce((options) => {
    session.token = 'changed'
    return run(options)
  })
  await click('Next step')
  expect(dispatch).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('connection changed')
})

it('surfaces Studio debug errors without replaying the request', async () => {
  const { host, start, click, fetch } = await mount()
  await start()
  fetch.mockResolvedValueOnce(Response.json({ jde__debugError: 'Quantity rejected' }))
  await click('Next step')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Quantity rejected')
  expect(fetch).toHaveBeenCalledTimes(2)
})
