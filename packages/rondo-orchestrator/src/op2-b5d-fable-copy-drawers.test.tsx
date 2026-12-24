// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { SAMPLE_STACKS } from '@tamesystems/rondo-stacks/core'

import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import type { StudioReadClient } from './studio-client.ts'
import { openWorkbenchDoc, pushWorkbenchPatches } from './workbench-doc.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; swallow them cleanly for tests.
CSSStyleSheet.prototype.insertRule = () => 0

const roots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
})

function mount(node: RemixNode) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(node)
  root.flush()
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()
  }
  const press = async (el: Element | null | undefined) => {
    expect(el).toBeTruthy()
    ;(el as HTMLElement).click()
    await settle()
  }
  const button = (label: string) =>
    Array.from(container.querySelectorAll('button')).find(
      (node) => node.textContent?.trim() === label,
    )
  return { container, settle, press, button }
}

async function studio(overrides: Partial<StudioReadClient> = {}) {
  const base = createOfflineStudioClient()
  const client: StudioReadClient = {
    ...base,
    async getSingleUdo(udoType, id) {
      return { ...(await base.getSingleUdo(udoType, id)), lifecycle: 'reserved' }
    },
    ...overrides,
  }
  const ui = mount(<OrchestratorStudio studioClient={client} stacks={SAMPLE_STACKS} />)
  await ui.settle()
  return ui
}

describe('step inputs failure banner', () => {
  it('gives plain guidance, hides the raw error until asked, and is dropped for the selected step', async () => {
    const base = createOfflineStudioClient()
    let failing = ''
    const ui = await studio({
      async getStepInputs(request) {
        failing ||= request.omwObjectName
        if (request.omwObjectName === failing) {
          throw new Error('Server returned HTTP 500 for Studio read')
        }
        return base.getStepInputs(request)
      },
    })
    const text = () => ui.container.textContent ?? ''
    expect(text()).toMatch(
      /Couldn't load inputs for [^.]+ from JD Edwards\. Unmapped counts may be missing\./,
    )
    expect(text()).not.toContain('HTTP 500')
    expect(text()).not.toContain(`inputs for ${failing}`)

    await ui.press(ui.button('Show error details'))
    expect(text()).toContain('Server returned HTTP 500 for Studio read')
    await ui.press(ui.button('Hide error details'))
    expect(text()).not.toContain('HTTP 500')

    const name = /Couldn't load inputs for (.+?) from JD Edwards/.exec(text())![1]!
    const card = Array.from(ui.container.querySelectorAll('[data-step-id]')).find((node) =>
      node.textContent?.includes(name),
    )
    await ui.press(card)
    expect(text()).not.toContain('Unmapped counts may be missing')
  })
})

describe('outgoing wire diff copy', () => {
  it('leads with plain labels and keeps the fingerprint under technical details', () => {
    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: {
        omwObjectName: 'ORC_ID',
        name: 'Order intake',
        description: 'Fixture',
        udoType: 'ORCH',
        productCode: '41',
        lifecycle: 'personal',
        metaData: {
          orchestrationSteps: [{ id: 's1', name: 'Old', type: 'DataRequest' }],
          inputTypes: [{ name: 'a', required: false }],
          vendorBlob: { a: 1 },
        },
        rawEnvelope: {},
      },
    })
    const doc = pushWorkbenchPatches(opened, [
      { op: 'set', path: ['orchestrationSteps', 0, 'name'], value: 'New' },
    ])
    const { container } = mount(<OutgoingWireDiffDrawer doc={doc} open onClose={() => {}} />)
    const row = container.querySelector('[data-wire-path="orchestrationSteps[0].name"]')
    expect(row?.querySelector('strong')?.textContent).toBe('Step 1 name')
    expect(row?.textContent).not.toContain('orchestrationSteps')
    const details = container.querySelector('details')
    expect(details?.open).toBe(false)
    expect(details?.textContent).toContain('Base fingerprint')
    expect(details?.textContent).toContain('orchestrationSteps[0].name')
    details?.remove()
    const text = container.textContent ?? ''
    expect(text).not.toContain('Base fingerprint')
    expect(text).toContain('1 unsaved change')
    expect(text).not.toContain('summary entr')
    expect(text).toMatch(/\d+ other settings? unchanged/)
  })
})

describe('studio chrome copy', () => {
  it('counts plainly and drops UDO and OMW jargon from primary labels', async () => {
    const ui = await studio()
    await ui.press(ui.container.querySelector('[data-step-id="step_lookup_lot"]'))
    const name = ui.container.querySelector<HTMLInputElement>('#insp-step-name-step_lookup_lot')!
    name.value = 'Verify the lot'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await ui.settle()
    const text = () => ui.container.textContent ?? ''
    expect(text()).toContain('Review changes (1)')
    expect(text()).not.toContain('Local Change')

    const impact = Array.from(ui.container.querySelectorAll('[role="tab"]')).find((tab) =>
      tab.textContent?.startsWith('Impact'),
    )!
    expect(impact.textContent).toMatch(/^Impact\d+$/)
    const total = Number(impact.textContent!.slice('Impact'.length))
    const [, objects, deps, stacks] =
      /^(\d+) JD Edwards objects? used, (\d+) dependenc\w+, (\d+) Rondo app usage/.exec(
        impact.getAttribute('title') ?? '',
      )!
    expect(Number(objects)).toBe(total)
    expect(Number(deps)).toBeGreaterThan(0)
    expect(Number(stacks)).toBeGreaterThan(0)

    await ui.press(ui.button('Lifecycle and publishing'))
    const modal = ui.container.querySelector('dialog')!.textContent ?? ''
    expect(modal).toContain('Lifecycle and publishing — ')
    expect(modal).toContain('Save as a new copy')
    expect(modal).toContain('New name')
    expect(ui.button('Reserve')).toBeDefined()
    expect(ui.button('Save as a copy')).toBeDefined()
    expect(text()).not.toContain('UDO Identity')
  })

  it('titles the no-selection inspector section Identity', async () => {
    const ui = await studio()
    await ui.press(ui.container.querySelector('aside [aria-label="Close inspector"]'))
    const aside = ui.container.querySelector('aside[aria-label*="Inspector"]')?.textContent ?? ''
    expect(aside).toContain('Identity')
    expect(aside).not.toContain('UDO Identity')
  })
})
