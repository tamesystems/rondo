// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { LOT_TRANSFER_STACK } from '@tamesystems/rondo-stacks'

import { installFakeIndexedDb } from './__tests__/testing.ts'
import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DirectAisConnectModal } from './DirectAisConnectModal.tsx'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { AddOrchestrationModal } from './studio/AddOrchestrationModal.tsx'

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

const CNC_GUIDANCE =
  'Studio could not reach the AIS server. Ask your CNC or IT team to add this Studio origin to the AIS CORS allowlist and to confirm the AIS server presents a TLS certificate this browser trusts.'
const OFFLINE_STATEMENT = 'Device offline — writes queue locally until reconnected'
const QUEUED_REPLY = 'Queued on this simulated device. Nothing was sent to JD Edwards.'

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

function hasButton(scope: ParentNode, text: string): boolean {
  return [...scope.querySelectorAll('button')].some((el) => el.textContent?.trim() === text)
}

function type(input: HTMLInputElement | null | undefined, value: string): void {
  if (!input) {
    throw new Error('Input not found')
  }
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('R5-3 AT1: a failed AIS connection speaks CNC language', () => {
  async function failToConnect(fetchImpl: typeof globalThis.fetch, password = 'secret') {
    vi.stubGlobal('fetch', fetchImpl)
    const view = mount(
      <DirectAisConnectModal
        initialEndpoint="https://ais.example.com"
        onConnected={() => undefined}
        onClose={() => undefined}
      />,
    )
    type(view.host.querySelector<HTMLInputElement>('#direct-ais-user'), 'ATLAS_BA')
    type(view.host.querySelector<HTMLInputElement>('#direct-ais-password'), password)
    view.root.flush()
    buttonByText(view.host, 'Connect to AIS').click()
    await vi.waitFor(() => {
      view.root.flush()
      expect(view.host.querySelector('[role="alert"]')).not.toBeNull()
    })
    return view.host.querySelector<HTMLElement>('[role="alert"]')!
  }

  it('gives CORS allowlist and TLS certificate guidance without developer jargon', async () => {
    const alert = await failToConnect(async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(alert.textContent).toContain('Connection failed')
    expect(alert.textContent).toContain(CNC_GUIDANCE)
    expect(alert.textContent).not.toContain('Vite dev proxy')
    expect(alert.textContent).not.toContain('.env.local')
    expect(alert.textContent).not.toContain('self-signed')
  })

  it('keeps the raw error behind a closed Technical details disclosure', async () => {
    const alert = await failToConnect(async () => {
      throw new TypeError('Failed to fetch')
    })
    const details = alert.querySelector('details')
    expect(details?.querySelector('summary')?.textContent).toBe('Technical details')
    expect(details?.open).toBe(false)
    expect(details?.querySelector('code')?.textContent).toBe(
      'Could not reach the EnterpriseOne AIS server. (TypeError: Failed to fetch)',
    )
    // The raw text lives only in the disclosure, never in the plain guidance line.
    const guidance = [...alert.querySelectorAll('div')].find(
      (el) => el.children.length === 0 && el.textContent === CNC_GUIDANCE,
    )
    expect(guidance).toBeDefined()
  })

  it('shows a refusal that is not a network failure as it is, with no disclosure', async () => {
    const alert = await failToConnect(async () => {
      throw new TypeError('Failed to fetch')
    }, '')
    expect(alert.textContent).toContain('Enter both a JD Edwards user ID and password.')
    expect(alert.textContent).not.toContain(CNC_GUIDANCE)
    expect(alert.querySelector('details')).toBeNull()
  })
})

describe('R5-3 AT2: the handheld preview queues writes while it simulates offline', () => {
  function mountHandheld() {
    localStorage.setItem(
      DRAFT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        selectedId: LOT_TRANSFER_STACK.meta.id,
        catalog: [LOT_TRANSFER_STACK],
      }),
    )
    const enterpriseOne = createOfflineEnterpriseOne('ATLAS_BA')
    const invoke = vi.spyOn(enterpriseOne.client, 'invoke')
    const view = mount(
      <StacksWorkbenchApp
        enterpriseOne={enterpriseOne}
        initialMode="run"
        initialPreview="handheld"
      />,
    )
    const device = () => view.host.querySelector<HTMLElement>('[data-e1-viewport]')!
    const sidebar = () =>
      view.host.querySelector<HTMLElement>(
        'aside[aria-label="Android handheld simulator controls"]',
      )!
    const badge = () =>
      view.host.querySelector<HTMLElement>('[data-handheld-offline-sim]')?.textContent
    const transfersSent = () =>
      invoke.mock.calls.filter(([name]) => name === 'ORCH_InventoryTransfer').length
    /** Posts and confirms a transfer, then waits until `settled` holds. */
    async function postTransfer(lot: string, settled: () => void) {
      type(device().querySelector<HTMLInputElement>('#lot'), lot)
      type(device().querySelector<HTMLInputElement>('#item'), 'ITEM-4012')
      type(device().querySelector<HTMLInputElement>('#from'), 'LOC-A01')
      type(device().querySelector<HTMLInputElement>('#to'), 'LOC-B02')
      type(device().querySelector<HTMLInputElement>('#quantity'), '5')
      view.root.flush()
      buttonByText(device(), 'Post transfer').click()
      view.root.flush()
      const dialog = view.host.querySelector('dialog')
      expect(dialog?.textContent).toContain('Post this transfer?')
      buttonByText(dialog!, 'Post transfer').click()
      await vi.waitFor(() => {
        view.root.flush()
        expect(view.host.querySelector('dialog')).toBeNull()
        settled()
      })
    }
    return { ...view, device, sidebar, badge, transfersSent, postTransfer }
  }

  it('queues a confirmed transfer on the device instead of sending it to JD Edwards', async () => {
    const run = mountHandheld()
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    expect(run.badge()).toBe('Offline · 0 queued')
    expect(hasButton(run.sidebar(), 'Flush queued (0)')).toBe(false)

    await run.postTransfer('LOT-2601', () => expect(run.badge()).toBe('Offline · 1 queued'))
    expect(run.transfersSent()).toBe(0)
    await vi.waitFor(() => {
      run.root.flush()
      expect(run.device().textContent).toContain(QUEUED_REPLY)
    })
    expect(run.device().textContent).not.toContain('Completed ORCH_InventoryTransfer.')

    await run.postTransfer('LOT-2602', () => expect(run.badge()).toBe('Offline · 2 queued'))
    expect(run.transfersSent()).toBe(0)
    expect(hasButton(run.sidebar(), 'Flush queued (1)')).toBe(false)

    buttonByText(run.sidebar(), 'Flush queued (2)').click()
    run.root.flush()
    expect(run.badge()).toBe('Offline · 0 queued')
    expect(hasButton(run.sidebar(), 'Flush queued (2)')).toBe(false)
    // Flushing empties the simulated queue; it still sends nothing.
    expect(run.transfersSent()).toBe(0)
  })

  it('sends the transfer to the session when the device is not simulating offline', async () => {
    const run = mountHandheld()
    await run.postTransfer('LOT-2601', () =>
      expect(run.device().textContent).toContain('Completed ORCH_InventoryTransfer.'),
    )
    expect(run.transfersSent()).toBe(1)
    expect(run.device().textContent).not.toContain(QUEUED_REPLY)
    expect(run.host.querySelector('[data-handheld-offline-sim]')).toBeNull()
    expect(run.sidebar().textContent).not.toContain('Flush queued')
  })

  it('queues nothing once the preview leaves the handheld', async () => {
    const run = mountHandheld()
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    buttonByText(run.host, 'Classic Page').click()
    run.root.flush()
    expect(run.host.textContent).not.toContain(OFFLINE_STATEMENT)
    await run.postTransfer('LOT-2601', () =>
      expect(run.device().textContent).toContain('Completed ORCH_InventoryTransfer.'),
    )
    expect(run.transfersSent()).toBe(1)
    expect(run.device().textContent).not.toContain(QUEUED_REPLY)
  })

  it('starts each offline run with an empty queue', async () => {
    const run = mountHandheld()
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    await run.postTransfer('LOT-2601', () => expect(run.badge()).toBe('Offline · 1 queued'))

    buttonByText(run.host, 'Offline Queue Active').click()
    run.root.flush()
    expect(run.sidebar().textContent).not.toContain('Flush queued')
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    expect(run.badge()).toBe('Offline · 0 queued')
  })

  it('states that the device is offline on the bezel only while the simulation is on', () => {
    const run = mountHandheld()
    expect(run.host.textContent).not.toContain(OFFLINE_STATEMENT)
    buttonByText(run.host, 'Simulate Offline Queue').click()
    run.root.flush()
    const statement = [...run.host.querySelectorAll('p')].filter(
      (el) => el.textContent === OFFLINE_STATEMENT,
    )
    expect(statement).toHaveLength(1)
    // On the bezel, outside the 360×640 screen the app renders into.
    expect(run.device().contains(statement[0]!)).toBe(false)
    expect(run.host.querySelector('[data-handheld-offline-sim]')?.contains(statement[0]!)).toBe(
      false,
    )
    buttonByText(run.host, 'Offline Queue Active').click()
    run.root.flush()
    expect(run.host.textContent).not.toContain(OFFLINE_STATEMENT)
  })
})

describe('R5-3 AT4: the picked sample orchestration stays marked', () => {
  function openModal() {
    const view = mount(
      <AddOrchestrationModal
        client={{ invoke: async () => ({}) }}
        existingKeys={[]}
        onAdd={() => undefined}
        onClose={() => undefined}
      />,
    )
    const samples = () => [
      ...view.host.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Sample orchestrations"] button',
      ),
    ]
    const pressed = () => samples().map((el) => el.getAttribute('aria-pressed'))
    return { ...view, samples, pressed }
  }

  it('presses only the sample that was clicked', () => {
    const { root, samples, pressed } = openModal()
    expect(pressed()).toEqual(['false', 'false', 'false'])
    samples()[1]?.click()
    root.flush()
    expect(pressed()).toEqual(['false', 'true', 'false'])
    samples()[2]?.click()
    root.flush()
    expect(pressed()).toEqual(['false', 'false', 'true'])
  })

  it('releases the sample once the name is typed over', () => {
    const { host, root, samples, pressed } = openModal()
    samples()[0]?.click()
    root.flush()
    expect(pressed()).toEqual(['true', 'false', 'false'])
    type(host.querySelector<HTMLInputElement>('#add-orch-name'), 'ORCH_MY_OWN')
    root.flush()
    expect(pressed()).toEqual(['false', 'false', 'false'])
  })
})
