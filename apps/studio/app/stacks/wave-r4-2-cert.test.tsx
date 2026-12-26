// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  LINE_STAGING_STACK,
  LOT_TRANSFER_STACK,
  type OrchestrationBinding,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { installFakeIndexedDb } from './__tests__/testing.ts'
import { resolveRunConnectionLabel, StacksWorkbenchApp, type StagePreviewMode } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { PromotionWizardModal } from './PromotionWizardModal.tsx'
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

function mountRun(spec: StackSpec, preview: StagePreviewMode) {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({ version: 1, selectedId: spec.meta.id, catalog: [spec] }),
  )
  return mount(
    <StacksWorkbenchApp
      enterpriseOne={createOfflineEnterpriseOne('ATLAS_BA')}
      initialMode="run"
      initialPreview={preview}
    />,
  )
}

const sessionStrip = (host: HTMLElement) =>
  host.querySelector<HTMLElement>('[aria-label="Run-mode simulator"]')

describe('R4-2 AT3 / GC-1.4: the Run session strip matches active effectMode truthfully', () => {
  it('says sample data only for the offline mock and labels embedded E1 runs as live', () => {
    expect(resolveRunConnectionLabel(false, true)).toBe('Live AIS')
    expect(resolveRunConnectionLabel(false, false)).toBe('Live E1 session')
    expect(resolveRunConnectionLabel(true, false)).toBe('Offline Sandbox · sample data')
    // The offline mock is never live, whatever the toolbar holds.
    expect(resolveRunConnectionLabel(true, true)).toBe('Offline Sandbox · sample data')
  })

  it.each([
    ['desktop', LOT_TRANSFER_STACK],
    ['handheld', LOT_TRANSFER_STACK],
    ['ignition', LINE_STAGING_STACK],
  ] as const)(
    'labels the %s preview truthfully as Live E1 session when effectMode is live',
    (preview, spec) => {
      const { host } = mountRun(spec, preview)
      expect(buttonByText(host, 'Connect AIS')).toBeDefined()
      const strip = sessionStrip(host)
      expect(strip?.textContent).toContain('Live E1 session')
      expect(strip?.textContent).not.toContain('sample data')
    },
  )

  it('shows a one-line offline notice with the queued count and no outbox jargon', () => {
    const { host, root } = mountRun(LOT_TRANSFER_STACK, 'handheld')
    expect(host.querySelector('[data-handheld-offline-sim]')).toBeNull()
    buttonByText(host, 'Simulate Offline Queue').click()
    root.flush()
    const notice = host.querySelector<HTMLElement>('[data-handheld-offline-sim]')
    expect(notice?.textContent).toBe('Offline · 0 queued')
    expect(notice?.getAttribute('role')).toBe('status')
    expect(host.textContent).not.toContain('FIFO')
    expect(host.textContent).not.toContain('Offline mode — queuing writes locally')
    buttonByText(host, 'Offline Queue Active').click()
    root.flush()
    expect(host.querySelector('[data-handheld-offline-sim]')).toBeNull()
  })
})

describe('R4-2 AT4: Add a JDE orchestration offers samples when discovery is unavailable', () => {
  function openModal(client: EnterpriseOne['client']) {
    const added: OrchestrationBinding[] = []
    const view = mount(
      <AddOrchestrationModal
        client={client}
        existingKeys={[]}
        onAdd={(_, binding) => added.push(binding)}
        onClose={() => undefined}
      />,
    )
    const samples = () => [
      ...view.host.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Sample orchestrations"] button',
      ),
    ]
    return { ...view, added, samples }
  }
  const nameInput = (host: HTMLElement) => host.querySelector<HTMLInputElement>('#add-orch-name')

  it('fills the name from a picked sample and enables Add orchestration', () => {
    const { host, root, added, samples } = openModal({ invoke: async () => ({}) })
    expect(buttonByText(host, 'Add orchestration').disabled).toBe(true)
    expect(host.textContent).toContain(
      "This session can't list orchestrations. Pick a sample, or type a name below.",
    )
    expect(samples().map((el) => el.querySelector('strong')?.textContent)).toEqual([
      'ORCH_GET_ITEM_AVAILABILITY',
      'ORCH_GET_OPEN_PO_LINES',
      'ORCH_GET_CYCLE_COUNT_LINES',
    ])
    expect(nameInput(host)?.value).toBe('')

    samples()[1]?.click()
    root.flush()
    expect(nameInput(host)?.value).toBe('ORCH_GET_OPEN_PO_LINES')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('')
    const add = buttonByText(host, 'Add orchestration')
    expect(add.disabled).toBe(false)
    add.click()
    expect(added).toEqual([
      expect.objectContaining({ name: 'ORCH_GET_OPEN_PO_LINES', mode: 'query' }),
    ])
  })

  it('keeps the live catalog, not the samples, when the session can discover', () => {
    const { samples, host } = openModal({ invoke: async () => ({}), discover: async () => [] })
    expect(samples()).toEqual([])
    expect(buttonByText(host, 'Discover')).toBeDefined()
    expect(host.textContent).not.toContain("This session can't list orchestrations.")
  })
})

describe('R4-2 AT5: the Rollback card agrees with the live app the plan found', () => {
  const SPEC: StackSpec = {
    version: 1,
    meta: { id: 'gov-stack', title: 'Governed Stack' },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }

  /** A JPY920 catalog: `media` holds published app text by id, `rows` the version each id lists. */
  function createBackend() {
    const media = new Map<string, string>()
    const rows = new Map<string, string>()
    const { client } = createFakeOrchestrationClient((call) => {
      const payload = call.payload as
        | { readonly inputs?: readonly { readonly name: string; readonly value: string }[] }
        | undefined
      const input = (name: string) =>
        payload?.inputs?.find((entry) => entry.name === name)?.value ?? ''
      if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
        return { text: media.get(input('NAME')) ?? '' }
      }
      if (call.orchestration !== DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
        return {}
      }
      const rowset = [...rows.entries()].map(([id, version]) => ({
        F55STACKS_KY: id,
        F55STACKS_OBNM: `${id}_v${version}`,
        F55STACKS_VER: version,
        F55STACKS_STAT: 'PUBLISHED',
      }))
      return {
        ServiceRequest1: {
          [DEFAULT_STACK_CATALOG_CONFIG.stackListForm]: { data: { gridData: { rowset } } },
        },
      }
    })
    return { media, rows, client }
  }

  function mountWizard(client: EnterpriseOne['client']) {
    const e1: EnterpriseOne = { user: { userId: 'CNC_ADMIN', environment: 'JPY920' }, client }
    const view = mount(
      <PromotionWizardModal enterpriseOne={e1} spec={SPEC} onClose={() => undefined} />,
    )
    const liveLine = () =>
      [...view.host.querySelectorAll('span')].find((el) =>
        el.textContent?.startsWith('Currently live:'),
      )?.textContent
    const evaluate = async (expected: string) => {
      buttonByText(view.host, 'Evaluate plan').click()
      await vi.waitFor(() => {
        view.root.flush()
        expect(liveLine()).toBe(expected)
      })
    }
    return { ...view, liveLine, evaluate }
  }

  function setInput(host: HTMLElement, selector: string, value: string): void {
    const el = host.querySelector<HTMLInputElement>(selector)
    if (el === null) {
      throw new Error(`Input ${selector} not found`)
    }
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }

  it('says published (unversioned) for a live app the catalog lists without a version', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const { host, root, liveLine, evaluate } = mountWizard(backend.client)
    expect(liveLine()).toBe('Currently live: not read yet')
    await evaluate('Currently live: published (unversioned)')
    expect(host.textContent).toContain('Comparing with the published version of "Governed Stack"')
    setInput(host, '#promo-rollback-version', '1.0.0')
    root.flush()
    expect(liveLine()).toBe('Currently live: published (unversioned) → restores v1.0.0')
    expect(host.textContent).not.toContain('no published version')
  })

  it('still says no published version when no live app exists', async () => {
    const { liveLine, evaluate } = mountWizard(createBackend().client)
    await evaluate('Currently live: no published version')
    expect(liveLine()).not.toContain('unversioned')
  })

  it('names the version when the catalog lists one', async () => {
    const backend = createBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    backend.rows.set(SPEC.meta.id, '2.0.0')
    const { evaluate } = mountWizard(backend.client)
    await evaluate('Currently live: v2.0.0')
  })
})
