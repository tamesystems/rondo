// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import * as golden from './golden-trace.ts'
import * as impact from './impact.ts'
import { createOfflineStudioClient, OrchestratorStudio } from './index.ts'
import { checkRunRecordFreshness, executeLocalDryRun, stampRun } from './run-record.ts'
import { openWorkbenchDoc } from './workbench-doc.ts'

CSSStyleSheet.prototype.insertRule = () => 0
const roots: { dispose(): void }[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
  globalThis.localStorage?.clear()
  vi.restoreAllMocks()
})

async function mount(editable = false) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  const flush = async () => {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()
  }
  const click = async (label: string, index = 0) => {
    const buttons = Array.from(container.querySelectorAll('button'))
    const button = buttons.filter((b) => b.textContent?.trim() === label)[index]
    expect(button, label).toBeDefined()
    button!.click()
    await flush()
  }
  const select = async (selector: string) => {
    const el = container.querySelector<HTMLElement>(selector)
    expect(el, selector).not.toBeNull()
    el!.click()
    await flush()
  }
  const payload = () => container.querySelector<HTMLTextAreaElement>('#orch-contract-payload')!
  const edit = async (value: string) => {
    payload().value = value
    payload().dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }
  const base = createOfflineStudioClient()
  const studioClient = editable
    ? {
        ...base,
        async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], id: string) {
          return { ...(await base.getSingleUdo(udoType, id)), lifecycle: 'reserved' as const }
        },
      }
    : base
  root.render(<OrchestratorStudio studioClient={studioClient} />)
  root.flush()
  await flush()
  return { container, click, select, payload, edit, flush }
}

it('reports validation errors for a nonnumeric quantity', async () => {
  const { container, click, edit } = await mount()
  await click('Test')
  await click('Raw JSON')
  await edit('{"Quantity": "many"}')
  await click('Start dry run')
  expect(container.querySelector('[title="Local dry-run failed"]')?.textContent).toBe(
    'Local dry-run failed',
  )
})

it('marks a dry run stale on payload and rule edits and restores matching inputs', async () => {
  const { container, click, select, payload, edit } = await mount()
  await click('Test')
  await click('Raw JSON')
  const original = payload().value
  await click('Start dry run')
  expect(container.textContent).toContain('Local dry-run passed')
  await edit('{"Quantity": 777}')
  const stale = () => container.textContent?.includes('Dry run is out of date')
  expect(stale()).toBe(true)
  await edit('{')
  expect(stale()).toBe(true)
  await edit(JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(original)).reverse())))
  expect(stale()).toBe(false)
  await select('[id^="rule-sim-"][role="switch"]')
  expect(stale()).toBe(true)
  await click('Flow')
  expect(container.textContent).not.toMatch(/\d+ms/)
})

it('stales dry runs and suite results on a mapping edit and restores them on undo', async () => {
  const { container, click, select, flush } = await mount(true)
  await click('Test')
  await click('Start dry run')
  await click('Run all tests locally')
  expect(container.textContent).toMatch(/\d+\/\d+ passed/)
  await click('Flow')
  if (container.textContent?.includes('Show Inspector')) {
    await click('Show Inspector')
  }
  await select('[data-step-id="step_lookup_lot"]')
  await select('[data-mapping-target="F41021.MCU"] button')
  const defInput = container.querySelector<HTMLInputElement>('#map-step_lookup_lot-F41021_MCU-d')
  expect(defInput).not.toBeNull()
  defInput!.value = 'M40'
  defInput!.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
  await click('Test')
  expect.soft(container.textContent?.includes('Test results are out of date')).toBe(true)
  expect.soft(container.textContent?.includes('Dry run is out of date')).toBe(true)
  await click('Flow')
  await click('Undo')
  await click('Test')
  expect(container.textContent).not.toContain('out of date')
  await click('Flow')
  await click('Add Step')
  await click('+ Connector')
  await click('Test')
  expect(container.textContent?.includes('Dry run is out of date')).toBe(true)
})

it('simulates only once per dry run and once per replay including debugger startup', async () => {
  const { click } = await mount()
  await click('Test')
  const simulate = vi.spyOn(impact, 'validateAndSimulateContract')
  const resimulate = vi.spyOn(golden, 'captureGoldenTrace')
  await click('Start dry run')
  expect.soft(simulate.mock.calls.length + resimulate.mock.calls.length).toBe(1)
  expect(simulate).toHaveBeenCalledTimes(1)
  await click('Ops')
  simulate.mockClear()
  resimulate.mockClear()
  await click('Replay recorded payload (no JDE call)', 1)
  expect(simulate.mock.calls.length + resimulate.mock.calls.length).toBe(1)
  expect(simulate).toHaveBeenCalledTimes(1)
})

it('refuses a different service replay without disturbing Ops, payload, trace or debugger', async () => {
  const { container, click, payload } = await mount()
  await click('Debugger')
  await click('Start local debug')
  await click('Test')
  await click('Raw JSON')
  const original = payload().value
  await click('Start dry run')
  await click('Ops')
  await click('Replay recorded payload (no JDE call)', 2)
  expect(container.textContent?.includes('Open ORCH_CustomerLookup to replay this run.')).toBe(true)
  expect(container.textContent).toContain('Failed runs (')
  await click('Test')
  expect(payload().value).toBe(original)
  expect(container.textContent).toContain('Local dry-run passed')
  await click('Flow')
  expect(container.querySelector('[data-step-id="step_lookup_lot"]')?.textContent).toContain(
    'Paused here',
  )
})

it('replays the failed payload on the default branch in both Flow and the debugger', async () => {
  const { container, click, select, payload, edit } = await mount()
  await click('Test')
  await select('[id^="rule-sim-"][role="switch"]')
  await click('Start dry run')
  expect(container.textContent).toContain('Rule evaluated to FALSE')
  await click('Ops')
  await click('Replay recorded payload (no JDE call)', 1)
  const transfer = () =>
    container.querySelector('[data-step-id="step_p4113_transfer"]')?.textContent
  expect(transfer()).toMatch(/\d+ms/)
  expect(transfer()).toContain('Paused here')
  expect(container.querySelector('[data-step-id="step_notify_hold"]')?.textContent).not.toMatch(
    /\d+ms/,
  )
  await click('Test')
  await click('Raw JSON')
  const original = payload().value
  expect(JSON.parse(original).Quantity).toBe(9999)
  expect(container.textContent).toContain('Rule evaluated to TRUE')
  await edit('{"Quantity": "many"}')
  await click('Flow')
  expect(container.textContent).not.toContain('Paused here')
  expect(container.textContent).not.toContain('Paused at')
  expect(transfer()).not.toMatch(/\d+ms/)
  await click('Test')
  await edit(original)
  await click('Flow')
  expect(transfer()).toContain('Paused here')
})

function fixture(required = true, omwObjectName = 'ORCH_260101001') {
  const doc = openWorkbenchDoc({
    family: 'orchestration',
    single: {
      omwObjectName,
      udoType: 'ORCH',
      name: 'ORCH_InventoryTransfer',
      description: 'Run test',
      productCode: '41',
      lifecycle: 'personal',
      metaData: {
        name: 'ORCH_InventoryTransfer',
        inputTypes: [{ name: 'Lot', type: 'String', required }],
        orchestrationSteps: [
          {
            id: 'first',
            name: 'First',
            type: 'Rule',
            trueActions: [{ id: 'dup', name: 'One', type: 'Notification' }],
            falseActions: [{ id: 'dup', name: 'Two', type: 'Message' }],
          },
          { id: 'end', name: 'Last', type: 'Connector' },
        ],
      },
      rawEnvelope: {},
    },
  })
  if (doc.family !== 'orchestration') {
    throw new Error('Expected orchestration')
  }
  const ticket = {
    family: doc.family,
    sessionId: 1,
    docLoadId: 2,
    revision: doc.revision,
    omwObjectName,
  }
  return { doc, ticket }
}

it('binds a suite to the input contract, test cases, document load and session', () => {
  const { doc, ticket } = fixture()
  const tc = { id: 'a', name: 'Lot', payload: { Lot: '42' }, ruleOverrides: {}, assertions: [] }
  const cases = [tc]
  const stamp = stampRun(doc, ticket, cases)
  expect(checkRunRecordFreshness(doc, stamp, cases, ticket)).toBe('current')
  expect(checkRunRecordFreshness(fixture(false).doc, stamp, cases, ticket)).toBe('out-of-date')
  expect(checkRunRecordFreshness(doc, stamp, [{ ...tc, payload: {} }], ticket)).toBe('out-of-date')
  expect(checkRunRecordFreshness(doc, stamp, [], { ...ticket, sessionId: 2 })).toBe(
    'different-document',
  )
  expect(checkRunRecordFreshness(doc, stamp, [], { ...ticket, docLoadId: 3 })).toBe(
    'different-document',
  )
  const other = fixture(true, 'ORCH_260101003').doc
  expect(checkRunRecordFreshness(other, stamp, cases, ticket)).toBe('different-document')
})

it('uses keyed timings for the simulated path and skips ambiguous or unreachable failures', () => {
  const { doc, ticket } = fixture()
  const inputs = { payload: { Lot: '42' }, ruleOverrides: {} }
  const dry = executeLocalDryRun(doc, ticket, inputs, 'dry-run')
  expect([...dry.stepTimings.values()]).toEqual([
    { durationMs: 6, status: 'ok', bottleneck: false },
    { durationMs: 65, status: 'ok', bottleneck: false },
    { durationMs: 620, status: 'ok', bottleneck: true },
  ])
  const replay = (failure: string) =>
    executeLocalDryRun(doc, ticket, inputs, 'failed-run-replay', failure)
  const [first, second, third] = dry.stepKeys
  const timed = replay(second!)
  expect(timed.stepTimings.get(first!)).toMatchObject({ status: 'ok' })
  expect(timed.stepTimings.get(second!)).toEqual({
    durationMs: 65,
    status: 'error',
    bottleneck: true,
  })
  expect(timed.stepTimings.get(third!)).toEqual({
    durationMs: 0,
    status: 'skipped',
    bottleneck: false,
  })
  for (const id of ['dup', 'missing']) {
    expect([...replay(id).stepTimings.values()]).toEqual(
      Array(3).fill({ durationMs: 0, status: 'skipped', bottleneck: false }),
    )
  }
})
