// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type {
  DiscoveredOrchestration,
  EnterpriseOne,
  OrchestrationClient,
} from '@tamesystems/rondo-host'
import {
  applyStackPatch,
  lintStackSpec,
  type OrchestrationBinding,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { DiscoverPanel } from './DiscoverPanel.tsx'
import { PromotionWizardModal } from './PromotionWizardModal.tsx'
import { AddOrchestrationModal } from './studio/AddOrchestrationModal.tsx'
import { StudioInspector } from './studio/StudioInspector.tsx'
import { installFakeIndexedDb } from './__tests__/testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function clickButton(container: HTMLElement, textIncludes: string): void {
  const btn = [...container.querySelectorAll('button')].find((el) =>
    el.textContent?.includes(textIncludes),
  )
  if (!btn) {
    throw new Error(`Button containing "${textIncludes}" not found`)
  }
  btn.click()
}

function setInput(container: HTMLElement, selector: string, value: string): void {
  const el = container.querySelector(selector) as HTMLInputElement | HTMLSelectElement | null
  if (!el) {
    throw new Error(`Input ${selector} not found`)
  }
  el.value = value
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}

const SAMPLE_DISCOVERED: DiscoveredOrchestration = {
  name: 'ORCH_PO_RECEIVE',
  description: 'Receive purchase order items',
  inputFormat: 'JDE Standard',
  inputs: [
    { name: 'LITM', type: 'String', required: true },
    { name: 'TRQT', type: 'Numeric', required: true },
    { name: 'LOCN', type: 'String', required: false },
  ],
  outputs: [{ name: 'DOCO', type: 'Numeric' }],
}

const BASE_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'phase16-test', title: 'Phase 16 Studio Test', targets: ['e1', 'android'] },
  initialCard: 'main',
  initialState: { scanCode: '', itemNumber: '', lotNumber: '', signOff: '', gpsLoc: '' },
  orchestrations: {
    browseItems: {
      name: 'FORMSERVICE_P4101_W4101E',
      label: 'Item Master Form',
      mode: 'query',
      inputFormat: 'inputs',
      formService: {
        formName: 'P4101_W4101E',
        version: 'ZJDE0001',
        formServiceAction: 'R',
      },
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Receiving',
      blocks: [
        {
          kind: 'form',
          id: 'frm-1',
          fields: [
            { id: 'fld-scan', label: 'Scan Pallet', kind: 'scan', stateKey: 'scanCode' },
            { id: 'fld-loc', label: 'Yard GPS', kind: 'location', stateKey: 'gpsLoc' },
            { id: 'fld-sig', label: 'Driver Sign-Off', kind: 'signature', stateKey: 'signOff' },
          ],
          actions: [
            {
              id: 'btn-go',
              label: 'Submit Receipt',
              variant: 'primary',
              actions: [{ type: 'setState', key: 'scanCode', value: '' }],
            },
          ],
        },
      ],
    },
  ],
}

describe('Phase 16 — Studio Visual Authoring Parity', () => {
  const containers: HTMLElement[] = []
  let restoreIndexedDb: (() => void) | undefined
  beforeEach(() => {
    restoreIndexedDb = installFakeIndexedDb()
  })

  afterEach(() => {
    restoreIndexedDb?.()
    restoreIndexedDb = undefined
    document.body.innerHTML = ''
    for (const el of containers.splice(0)) {
      el.remove()
    }
  })

  function mountHost(): HTMLElement {
    const container = document.createElement('div')
    document.body.appendChild(container)
    containers.push(container)
    return container
  }

  it('generates a lint-clean handheld Stack in 1 click from DiscoverPanel with live Jargon labels', async () => {
    const container = mountHost()
    const created: StackSpec[] = []
    const client: OrchestrationClient = {
      invoke: vi.fn(async () => ({})),
      discover: vi.fn(async () => [SAMPLE_DISCOVERED]),
      callAISService: vi.fn(async (service) => {
        if (service === '/jargonservice.ais') {
          return {
            requestedItems: [
              { szDict: 'LITM', colTitle: '2nd Item Number' },
              { szDict: 'TRQT', colTitle: 'Quantity' },
            ],
          }
        }
        return {}
      }),
    }

    const root = createRoot(container)
    root.render(<DiscoverPanel client={client} onCreateStack={(spec) => created.push(spec)} />)
    root.flush()

    clickButton(container, 'From JDE Data / Orchestration')
    root.flush()
    clickButton(container, 'Browse EnterpriseOne Orchestrations')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('ORCH_PO_RECEIVE')
      expect(container.textContent).toContain('Generate Card')
    })

    clickButton(container, 'Generate Card')
    await vi.waitFor(() => {
      expect(created).toHaveLength(1)
    })
    const generated = created[0]!
    expect(generated.meta.targets).toEqual(['e1', 'android'])
    expect(lintStackSpec(generated).filter((f) => f.severity === 'error')).toEqual([])
    const formBlock = generated.cards[0]?.blocks.find((b) => b.kind === 'form')
    expect(formBlock?.kind).toBe('form')
    if (formBlock?.kind === 'form') {
      expect(formBlock.fields.some((f) => f.label === '2nd Item Number' && f.kind === 'scan')).toBe(
        true,
      )
      expect(formBlock.fields.some((f) => f.label === 'Quantity' && f.kind === 'quantity')).toBe(
        true,
      )
    }
  })

  it('adds Direct AIS Form Service bindings and triggers 1-click Generate Card inside AddOrchestrationModal', async () => {
    const container = mountHost()
    const added: { key: string; binding: OrchestrationBinding }[] = []
    const generatedCalls: DiscoveredOrchestration[] = []
    const client: OrchestrationClient = {
      invoke: vi.fn(async () => ({})),
      discover: vi.fn(async () => [SAMPLE_DISCOVERED]),
    }

    const root = createRoot(container)
    root.render(
      <AddOrchestrationModal
        client={client}
        existingKeys={[]}
        onAdd={(key, binding) => added.push({ key, binding })}
        onGenerateCard={(orch) => generatedCalls.push(orch)}
        onClose={() => undefined}
      />,
    )
    root.flush()

    // 1. Discover -> pick -> Generate card
    clickButton(container, 'Discover')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('ORCH_PO_RECEIVE')
    })
    setInput(container, '#add-orch-filter', 'receive')
    root.flush()
    expect(container.querySelector('#add-orch-filter-hint')?.textContent).toBe(
      'Search by name or description.',
    )
    clickButton(container, 'ORCH_PO_RECEIVE')
    root.flush()
    expect(container.querySelector('#add-orch-name-hint')?.textContent).toBe(
      'For example ORCH_GET_ITEM_BALANCE.',
    )
    expect(container.querySelector('#add-orch-sample-json-hint')?.textContent).toContain(
      'detect the result path and columns',
    )
    clickButton(container, 'Generate card')
    expect(generatedCalls).toHaveLength(1)
    expect(generatedCalls[0]?.name).toBe('ORCH_PO_RECEIVE')

    // 2. Switch to Form Service -> pick preset -> Add form service
    setInput(container, '#add-orch-source-kind', 'formService')
    root.flush()
    setInput(container, '#add-fs-preset', 'P4113_W4113A')
    root.flush()
    clickButton(container, 'Add form service')
    expect(added).toHaveLength(1)
    expect(added[0]?.binding.formService?.formName).toBe('P4113_W4113A')
    expect(added[0]?.binding.formService?.formServiceAction).toBe('C')
    expect(added[0]?.binding.mode).toBe('mutation')
  })

  it('visually edits GS1-128 gs1Map, geofence location, and signature field inspectors', () => {
    const container = mountHost()
    let spec: StackSpec = structuredClone(BASE_SPEC)
    let selection: StackSelection = {
      kind: 'field',
      cardId: 'main',
      formId: 'frm-1',
      fieldId: 'fld-scan',
    }
    const root = createRoot(container)
    const rerender = () => {
      root.render(
        <StudioInspector
          spec={spec}
          activeCardId="main"
          selection={selection}
          onPatch={(patch) => {
            const res = applyStackPatch(spec, patch)
            if (!res.ok) {
              throw new Error(res.errors.join('; '))
            }
            spec = res.spec
            rerender()
          }}
          onSelect={(next) => {
            selection = next
            rerender()
          }}
        />,
      )
      root.flush()
    }
    rerender()

    clickButton(container, 'Add GS1 AI')
    setInput(container, '#insp-gs1-tester-fld-scan', '(01)00614141123452(10)LOT99')
    root.flush()
    expect(container.textContent).toContain('(01)')
    expect(container.textContent).toContain('LOT99')
    expect(container.textContent).toContain('(10): LOT99')
    expect(container.querySelector('#insp-gs1-tester-fld-scan-hint')?.textContent).toBe(
      'For example (01)00614141123452(10)LOT26A(17)261231.',
    )
    const scanForm = spec.cards[0]?.blocks[0]
    expect(scanForm?.kind === 'form' && scanForm.fields[0]?.gs1Map?.['01']).toBeTruthy()

    selection = { kind: 'field', cardId: 'main', formId: 'frm-1', fieldId: 'fld-loc' }
    rerender()
    const geoToggle = container.querySelector('#insp-loc-geo-on-fld-loc') as HTMLInputElement
    geoToggle.click()
    setInput(container, '#insp-loc-geo-rad-fld-loc', '150')
    const locForm = spec.cards[0]?.blocks[0]
    expect(locForm?.kind === 'form' && locForm.fields[1]?.geofence?.radiusMeters).toBe(150)

    selection = { kind: 'field', cardId: 'main', formId: 'frm-1', fieldId: 'fld-sig' }
    rerender()
    expect(container.textContent).toContain('Signature & Proof-of-Delivery Capture')
  })

  it('visually edits rugged keypad hotkeys, TTS speakOnEnter, Form Service controlMap, and iOS target', () => {
    const container = mountHost()
    let spec: StackSpec = structuredClone(BASE_SPEC)
    let selection: StackSelection = {
      kind: 'action',
      cardId: 'main',
      blockId: 'frm-1',
      buttonId: 'btn-go',
    }
    const root = createRoot(container)
    const rerender = () => {
      root.render(
        <StudioInspector
          spec={spec}
          activeCardId="main"
          selection={selection}
          onPatch={(patch) => {
            const res = applyStackPatch(spec, patch)
            if (!res.ok) {
              throw new Error(res.errors.join('; '))
            }
            spec = res.spec
            rerender()
          }}
          onSelect={(next) => {
            selection = next
            rerender()
          }}
        />,
      )
      root.flush()
    }
    rerender()

    setInput(container, '#insp-btn-hotkey-btn-go', 'F4')
    const btnForm = spec.cards[0]?.blocks[0]
    expect(btnForm?.kind === 'form' && btnForm.actions[0]?.hotkey).toBe('F4')

    selection = { kind: 'card', cardId: 'main' }
    rerender()
    setInput(container, '#insp-card-speak', 'Scan next pallet')
    expect(spec.cards[0]?.speakOnEnter).toBe('Scan next pallet')
    expect(container.textContent).toContain(
      'Scan bin {{selectedLot.F4108_MCU}} for {{user.userId}}',
    )

    selection = { kind: 'orchestration', key: 'browseItems' }
    rerender()
    clickButton(container, 'Add control mapping')
    expect(
      Object.keys(spec.orchestrations.browseItems?.formService?.controlMap ?? {}),
    ).toHaveLength(1)

    selection = { kind: 'stack' }
    rerender()
    const iosToggle = container.querySelector('#visual-target-ios') as HTMLInputElement
    iosToggle.click()
    expect(spec.meta.targets).toContain('ios')
  })

  it('connects PromotionWizardModal to a separate target AIS server, fetches live previousSpec diff, and publishes to target', async () => {
    const container = mountHost()
    const sourceInvoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const deployedOld: StackSpec = {
      version: 1,
      meta: { id: 'wh-promo', title: 'Warehouse Transfer' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Old Card', blocks: [] }],
    }
    const media = new Map<string, string>([['wh-promo', JSON.stringify(deployedOld)]])
    const targetInvoke = vi.fn(async (orchName: string, payload: unknown) => {
      const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const byName = Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
      if (orchName === 'E1STACKS_ORCH_GETSPEC') {
        return { text: media.get(byName.NAME ?? '') ?? '' }
      }
      if (orchName === 'E1STACKS_ORCH_PUBLISH') {
        const json = byName.SPEC_JSON ?? ''
        media.set(`${byName.STACK_ID}_v${byName.VERSION}`, json)
        media.set(byName.STACK_ID ?? '', json)
      }
      return { jde__status: 'SUCCESS' }
    })

    const sourceE1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: { invoke: sourceInvoke },
    }
    const targetE1: EnterpriseOne = {
      user: { userId: 'PY_ADMIN', environment: 'JPY920', role: '*ALL' },
      client: { invoke: targetInvoke },
    }
    const nextSpec: StackSpec = {
      version: 1,
      meta: { id: 'wh-promo', title: 'Warehouse Transfer' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {
        postTransfer: {
          name: 'ORCH_POST_TRANSFER',
          label: 'Post Transfer',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Post inventory transfer immediately?',
        },
      },
      cards: [{ id: 'main', title: 'Updated Card', blocks: [] }],
    }

    const factory = vi.fn(async (req: { aisBaseUrl: string }) => ({
      stage: 'PY' as const,
      aisBaseUrl: req.aisBaseUrl,
      enterpriseOne: targetE1,
      logout: vi.fn(async () => undefined),
    }))

    const root = createRoot(container)
    root.render(
      <PromotionWizardModal
        enterpriseOne={sourceE1}
        spec={nextSpec}
        targetClientFactory={factory}
        onClose={() => undefined}
      />,
    )
    root.flush()

    // Enter PY target AIS URL + credentials and connect for live diff
    setInput(container, '#promo-ais-url', 'https://py-ais.example.com')
    root.flush()
    setInput(container, '#promo-target-user', 'PY_ADMIN')
    setInput(container, '#promo-target-pass', 'secret')
    root.flush()

    clickButton(container, 'Connect & Fetch Live Diff')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Connected (PY_ADMIN)')
      expect(container.textContent).toContain('Post Transfer')
      expect(container.textContent).toContain('Risk: HIGH')
    })
    expect(factory).toHaveBeenCalledTimes(1)

    // Promote -> dispatches to target PY AIS client, never source DV client
    clickButton(container, 'Promote to PY')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('Promoted Warehouse Transfer v1.0.0')
      expect(container.textContent).toContain('direct https://py-ais.example.com')
    })
    expect(targetInvoke).toHaveBeenCalledWith('E1STACKS_ORCH_PUBLISH', expect.anything())
    expect(sourceInvoke).not.toHaveBeenCalled()
  })
})
