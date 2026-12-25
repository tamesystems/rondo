// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { LOT_TRANSFER_STACK, type StackSpec } from '@tamesystems/rondo-stacks'

import { installFakeIndexedDb } from './__tests__/testing.ts'
import { StacksWorkbenchApp, type StagePreviewMode } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { connectStandaloneAis, DirectAisConnectModal } from './DirectAisConnectModal.tsx'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import {
  defaultSimulatorConfig,
  RunSimulatorBar,
  type SimulatorCallTrace,
} from './RunSimulatorBar.tsx'
import { renderFlowMapView } from './studio/FlowMapView.tsx'
import { STACK_TEMPLATES } from './templates.ts'

// happy-dom can't parse the `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const originalInsertRule = Reflect.get(CSSStyleSheet.prototype, 'insertRule') as (
  rule: string,
  index?: number,
) => number
CSSStyleSheet.prototype.insertRule = function safeInsertRule(rule: string, index?: number) {
  try {
    return originalInsertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

const OFFLINE_NOTE =
  'Device is offline — this write queues locally and will not be sent to JD Edwards until you reconnect.'
const SECOND_APP: StackSpec = {
  ...LOT_TRANSFER_STACK,
  meta: { ...LOT_TRANSFER_STACK.meta, id: 'lot-transfer-second', title: 'Second lot transfer' },
}

let restoreIndexedDb: (() => void) | undefined
const roots: ReturnType<typeof createRoot>[] = []

beforeEach(() => {
  restoreIndexedDb = installFakeIndexedDb()
  localStorage.clear()
})
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  restoreIndexedDb?.()
  restoreIndexedDb = undefined
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  localStorage.clear()
})

function mount(node: RemixNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return { host, root }
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
  if (found === undefined) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

function buttonTexts(scope: ParentNode): string[] {
  return [...scope.querySelectorAll('button')].map((el) => el.textContent?.trim() ?? '')
}

function type(input: HTMLInputElement | null | undefined, value: string): void {
  if (!input) {
    throw new Error('Input not found')
  }
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function mountRun(preview: StagePreviewMode) {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      selectedId: LOT_TRANSFER_STACK.meta.id,
      catalog: [LOT_TRANSFER_STACK, SECOND_APP],
    }),
  )
  const view = mount(
    <StacksWorkbenchApp
      enterpriseOne={createOfflineEnterpriseOne('ATLAS_BA')}
      initialMode="run"
      initialPreview={preview}
    />,
  )
  const device = () => view.host.querySelector<HTMLElement>('[data-e1-viewport]')!
  const sidebar = () =>
    view.host.querySelector<HTMLElement>('aside[aria-label="Android handheld simulator controls"]')!
  const activityButtons = (scope: ParentNode) =>
    buttonTexts(scope).filter((text) => text.startsWith('Activity ('))
  /** Fills the transfer and presses Post transfer, leaving the confirmation dialog open. */
  function openConfirm(): HTMLDialogElement {
    type(device().querySelector<HTMLInputElement>('#lot'), 'LOT-2601')
    type(device().querySelector<HTMLInputElement>('#item'), 'ITEM-4012')
    type(device().querySelector<HTMLInputElement>('#from'), 'LOC-A01')
    type(device().querySelector<HTMLInputElement>('#to'), 'LOC-B02')
    type(device().querySelector<HTMLInputElement>('#quantity'), '5')
    view.root.flush()
    buttonByText(device(), 'Post transfer').click()
    view.root.flush()
    const dialog = view.host.querySelector('dialog')
    expect(dialog?.textContent).toContain('Post this transfer?')
    return dialog!
  }
  /** Posts and confirms one transfer, so the session log holds one entry. */
  async function postTransfer() {
    buttonByText(openConfirm(), 'Post transfer').click()
    await vi.waitFor(() => {
      view.root.flush()
      expect(view.host.querySelector('dialog')).toBeNull()
      expect(view.host.textContent).toContain('Post transfer succeeded')
    })
  }
  return { ...view, device, sidebar, activityButtons, openConfirm, postTransfer }
}

describe('R6-2 AT1: the handheld confirmation says the device is offline before the write', () => {
  it('warns in the confirmation dialog while the handheld simulates offline', () => {
    const run = mountRun('handheld')
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    const dialog = run.openConfirm()
    const note = dialog.querySelector('section[aria-label="Offline status"]')
    expect(note?.textContent).toBe(OFFLINE_NOTE)
    // The warning comes before the confirm button the operator is about to press.
    const confirm = buttonByText(dialog, 'Post transfer')
    expect(note!.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('gives no offline warning while the handheld is online', () => {
    const run = mountRun('handheld')
    const dialog = run.openConfirm()
    expect(dialog.querySelector('section[aria-label="Offline status"]')).toBeNull()
    expect(dialog.textContent).not.toContain('Device is offline')
  })

  it('drops the warning once the offline simulation is switched back off', () => {
    const run = mountRun('handheld')
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    buttonByText(run.host, 'Offline Queue Active').click()
    run.root.flush()
    expect(run.openConfirm().textContent).not.toContain('Device is offline')
  })

  it('gives no offline warning on the Classic Page preview, which never queues', () => {
    const run = mountRun('handheld')
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    buttonByText(run.host, 'Classic Page').click()
    run.root.flush()
    expect(run.openConfirm().textContent).not.toContain('Device is offline')
  })
})

describe('R6-2 AT2: the handheld Activity button sits in the simulator panel, not the bezel', () => {
  it('offers Activity beside the device once the session has logged a call', async () => {
    const run = mountRun('handheld')
    expect(run.activityButtons(run.host)).toEqual([])
    await run.postTransfer()

    const bezel = run.device().parentElement!.parentElement!.parentElement!
    expect(bezel.contains(run.device())).toBe(true)
    expect(run.activityButtons(bezel)).toEqual([])
    expect(run.activityButtons(run.sidebar())).toEqual(['Activity (1)'])
    expect(bezel.contains(run.sidebar())).toBe(false)

    expect(run.host.textContent).not.toContain('Session activity log')
    buttonByText(run.sidebar(), 'Activity (1)').click()
    run.root.flush()
    // The log itself opens on the device, where the app would show it.
    expect(run.host.textContent).toContain('Session activity log')
    expect(run.host.textContent).toContain('ORCH_InventoryTransfer')
  })

  it('takes the Activity button away again when the log is cleared', async () => {
    const run = mountRun('handheld')
    await run.postTransfer()
    buttonByText(run.sidebar(), 'Activity (1)').click()
    run.root.flush()
    buttonByText(run.host, 'Clear log').click()
    run.root.flush()
    expect(run.activityButtons(run.host)).toEqual([])
  })

  it('leaves the Classic Page preview its own Activity button', async () => {
    const run = mountRun('desktop')
    await run.postTransfer()
    expect(run.activityButtons(run.device())).toEqual(['Activity (1)'])
    expect(run.activityButtons(run.host)).toEqual(['Activity (1)'])
  })

  it('does not carry one app’s Activity button over to the next app', async () => {
    const run = mountRun('handheld')
    await run.postTransfer()
    expect(run.activityButtons(run.sidebar())).toEqual(['Activity (1)'])
    const picker = run.host.querySelector<HTMLSelectElement>('#stack-picker')!
    picker.value = SECOND_APP.meta.id
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    run.root.flush()
    expect(picker.value).toBe(SECOND_APP.meta.id)
    expect(run.activityButtons(run.host)).toEqual([])
  })
})

describe('R6-2 AT4: the flow diagram writes card titles and transition labels out in full', () => {
  function diagramTexts(titleIncludes: string) {
    const spec = STACK_TEMPLATES.map((template) => template.build(new Set())).find((built) =>
      built.meta.title.includes(titleIncludes),
    )!
    const { host } = mount(
      renderFlowMapView({
        spec,
        activeCardId: spec.initialCard,
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
    )
    const svg = host.querySelector('svg[aria-label="Card workflow transitions diagram"]')!
    const read = (selector: string) =>
      [...svg.querySelectorAll(selector)].map((el) => el.textContent?.replaceAll(/\s+/g, ' '))
    return { nodes: read('g > rect + text'), labels: read('g > path + text') }
  }

  it('names both Lot QA cards and the drawer transition whole', () => {
    const { nodes, labels } = diagramTexts('(P4108)')
    expect(nodes).toEqual(['1. Expiring Lots & CoA', '2. Custom Lot Status & Audit Note'])
    expect(labels).toEqual(['Custom Lot Status & Audit Note', 'Back to Lot Queue'])
  })

  it('names every Cycle Count transition whole', () => {
    const { nodes, labels } = diagramTexts('Cycle Count Launch')
    expect(nodes).toEqual(['1. Launch & Variance Queue', '2. Variance Approval'])
    expect(labels).toEqual([
      'Review Variance',
      'Approve & Post Adjustment (on success)',
      'Request Recount (on success)',
      'Back to Queue',
    ])
  })
})

describe('R6-2 AT5: connection and simulator chrome speak without developer jargon', () => {
  it('hints the AIS URL field in plain words', () => {
    const { host } = mount(
      <DirectAisConnectModal
        initialEndpoint="https://ais.example.com"
        onConnected={() => undefined}
        onClose={() => undefined}
      />,
    )
    const url = host.querySelector<HTMLInputElement>('#direct-ais-url')!
    const hint = document.getElementById(url.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toBe('Must use HTTPS (use your AIS server URL).')
    expect(host.textContent).not.toContain('dev prox')
  })

  it('still accepts a localhost HTTP URL and refuses any other HTTP URL', async () => {
    const requested: string[] = []
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      requested.push(input instanceof Request ? input.url : input.toString())
      throw new TypeError('Failed to fetch')
    }
    const attempt = (baseUrl: string) =>
      connectStandaloneAis({
        mode: 'token',
        baseUrl,
        username: 'ATLAS_BA',
        password: 'secret',
        fetch: fetchImpl,
      })
    // The localhost URL passes validation and gets as far as the network call.
    await expect(attempt('http://localhost:7070')).rejects.toThrow()
    expect(requested).toHaveLength(1)
    expect(requested[0]).toContain('http://localhost:7070')
    // Any other plain-HTTP URL is refused before a request is made.
    await expect(attempt('http://ais.example.com')).rejects.toThrow(/https/i)
    expect(requested).toHaveLength(1)
  })

  function mountSimulatorBar(traces: readonly SimulatorCallTrace[]) {
    const base: EnterpriseOne = { user: { userId: 'BA' }, client: { invoke: vi.fn() } }
    return mount(
      <RunSimulatorBar
        base={base}
        config={defaultSimulatorConfig(base)}
        spec={LOT_TRANSFER_STACK}
        traces={traces}
        onChange={() => undefined}
        onReset={() => undefined}
      />,
    )
  }

  function trace(id: string): SimulatorCallTrace {
    return {
      id,
      time: '10:00:00',
      orchestration: 'ORCH_InventoryTransfer',
      mode: 'write',
      status: 'ok',
      durationMs: 12,
      inputs: {},
    }
  }

  it('names the simulator toggle Trace & state', () => {
    const { host, root } = mountSimulatorBar([])
    expect(buttonTexts(host)).toContain('Trace & state')
    expect(host.textContent).not.toMatch(/dev tools/i)
    buttonByText(host, 'Trace & state').click()
    root.flush()
    expect(buttonTexts(host)).toContain('Hide trace & state')
    expect(buttonTexts(host)).toContain('Live state')
    expect(host.textContent).not.toMatch(/dev tools/i)
  })

  it('counts recorded calls on the closed toggle', () => {
    const { host } = mountSimulatorBar([trace('t1'), trace('t2')])
    expect(buttonTexts(host)).toContain('Trace & state (2)')
  })
})
