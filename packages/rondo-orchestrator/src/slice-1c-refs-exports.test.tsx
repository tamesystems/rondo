// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import {
  buildScopedDraftStorageKey,
  createOfflineStudioClient,
  type StudioReadClient,
} from './index.ts'
import { OrchestratorStudio, type OrchestratorStudioProps } from './OrchestratorStudio.tsx'

// happy-dom cannot parse the CSS layers inserted by Remix.
CSSStyleSheet.prototype.insertRule = () => 0
let root: ReturnType<typeof createRoot>
afterEach(() => {
  root.dispose()
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

async function mount(props: OrchestratorStudioProps = {}) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} {...props} />)
  root.flush()
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()
  }
  await settle()
  container.querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]')?.click()
  await settle()
  return {
    container,
    notices: () =>
      Array.from(container.querySelectorAll('[role="status"]'), (n) => n.textContent).join(' '),
    identity: () => container.querySelector('[role="group"][aria-label="Identity"]')?.textContent,
    async selectStart() {
      container.querySelector<HTMLElement>('[data-flow-node="start"] button')!.click()
      await settle()
    },
    async click(label: string) {
      const button = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label),
      )
      expect(button, label).toBeDefined()
      button!.click()
      await settle()
    },
    async filter(query: string) {
      const input = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
      input.value = query
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
      return container.querySelector<HTMLElement>(
        'aside[aria-label="Step and Orchestration Inspector"]',
      )!
    },
  }
}

function referenceClient(target: string, type = 'ServiceRequest'): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      const step = {
        name: 'Reference',
        type,
        omwObjectName: target,
        subType: type === 'Rule' ? 'RULE' : 'DATA_REQUEST',
      }
      return { ...single, metaData: { ...single.metaData, orchestrationSteps: [step] } }
    },
    async listComponentTree(family) {
      const items = await base.listComponentTree(family)
      if (family !== 'data_request') {
        return items
      }
      return [
        ...items,
        { ...items[0]!, omwObjectName: 'SREQ_MISSING_999_copy', name: 'SREQ_F41021_Availability' },
      ]
    },
  }
}

it.each([
  ['ServiceRequest', 'SREQ_MISSING_999', 'SREQ', 'not found'],
  ['Rule', 'SREQ_260101010', 'RULE', 'not found'],
  ['ServiceRequest', 'SREQ_F41021_Availability', 'SREQ', 'ambiguous'],
])(
  'refuses a %s reference to %s without a unique typed match',
  async (type, target, expected, reason) => {
    const ui = await mount({ studioClient: referenceClient(target, type) })
    await ui.click('Open component')
    expect(ui.notices()).toMatch(new RegExp(expected + '.*' + target + '.*' + reason, 'i'))
    expect(ui.container.textContent).not.toContain('← Back')
    expect(ui.container.textContent).toContain('ORCH_InventoryTransfer')
  },
)

it('prefers an exact catalog ID over a dependency display name', async () => {
  const base = referenceClient('SREQ_260101010')
  const ui = await mount({
    studioClient: {
      ...base,
      async getDependencies() {
        return [
          {
            direction: 'uses',
            udoType: 'SREQ',
            udoSubtype: 'FORM_REQUEST',
            omwObjectName: 'SREQ_260101012',
            name: 'SREQ_260101010',
          },
        ]
      },
    },
  })
  await ui.click('Open component')
  expect(ui.identity()).toContain('SREQ_260101010')
})

it('keeps the orchestration open if a matching catalog fails to load', async () => {
  const base = referenceClient('SREQ_F41021_Availability')
  const ui = await mount({
    studioClient: {
      ...base,
      async listComponentTree(family) {
        if (family === 'data_request') {
          throw new Error('unavailable')
        }
        return base.listComponentTree(family)
      },
    },
  })
  await ui.click('Open component')
  expect(ui.notices()).toContain('Could not look up SREQ "SREQ_F41021_Availability"')
  expect(ui.container.textContent).not.toContain('← Back')
})

it('filters step fields and mappings and reveals matching advanced options', async () => {
  const ui = await mount()
  expect((await ui.filter('')).textContent).toContain('Step name')
  const err = await ui.filter('  CoNtInUe ')
  expect(err.textContent).toContain('Continue to the next step')
  expect(err.textContent).not.toMatch(/Step name|Repeat for each row in|Input mappings/)
  const iterate = await ui.filter('iterate')
  expect(iterate.textContent).toContain('Repeat for each row in')
  expect(iterate.textContent).not.toContain('Continue to the next step')
  for (const query of ['ItemNumber', 'F41021.LITM']) {
    const mappings = await ui.filter(query)
    expect(mappings.textContent).toContain('ItemNumber')
    expect(mappings.textContent).not.toMatch(/BranchPlant|Description/)
  }
  await ui.click('ItemNumber')
  expect(ui.container.querySelector('[id^="map-"][id$="-f"]')?.id).toBe(
    'map-step_lookup_lot-F41021_LITM-f',
  )
  expect((await ui.filter('zilch')).textContent).toContain('No options match “zilch”')
  expect((await ui.filter(' ')).textContent).not.toContain('Continue to the next step')
})

it('filters UDO inputs, outputs and identity separately', async () => {
  const ui = await mount()
  await ui.selectStart()
  const inputs = await ui.filter('BranchPlant')
  expect(inputs.textContent).toContain('BranchPlant')
  expect(inputs.textContent).not.toMatch(/ItemNumber|Identity|DocumentNumber/)
  ui.container.querySelector<HTMLElement>('[data-flow-node="end"] button')!.click()
  const outputs = await ui.filter('DocumentNumber')
  expect(outputs.textContent).toContain('DocumentNumber')
  expect(outputs.textContent).not.toMatch(/BranchPlant|Status/)
  ui.container
    .querySelector<HTMLElement>(
      'aside[aria-label="Step and Orchestration Inspector"] [aria-label="Close inspector"]',
    )!
    .click()
  expect((await ui.filter('Identity')).textContent).toContain('ORCH_260101001')
  expect((await ui.filter('zilch')).textContent).toContain('No options match “zilch”')
})

it('shows the identity strip and no inspector filter after opening a unique display name', async () => {
  const ui = await mount()
  await ui.click('Open component')
  expect(ui.identity()).toContain('SREQ_260101010')
  expect(ui.container.querySelector('#orch-inspector-filter')).toBeNull()
})

function preserveDraft() {
  const scope = {
    serverOrigin: 'offline://studio-sandbox',
    environment: 'SANDBOX',
    user: 'local',
    componentId: 'orchestration',
    omwObjectName: 'ORCH_260101001',
  } as const
  localStorage.setItem(
    buildScopedDraftStorageKey(scope),
    JSON.stringify({
      schemaVersion: 3,
      scope,
      baseFingerprint: 'stale',
      savedAt: '2026-12-15T00:00:00Z',
      patches: [{ op: 'set', path: ['description'], value: 'Saved edit' }],
    }),
  )
}

it.each(['Export Git review bundle', 'Export saved draft'])(
  'warns if %s cannot start a download',
  async (label) => {
    preserveDraft()
    const ui = await mount()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      throw new Error('blocked')
    })
    if (label === 'Export Git review bundle') {
      await ui.click('More')
    }
    await ui.click(label)
    expect(ui.notices()).toContain('Could not export')
    expect(ui.notices()).not.toMatch(/Exported|Started/)
  },
)

it('removes the link and reports a failed download click', async () => {
  const ui = await mount()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
    throw new Error('blocked')
  })
  await ui.click('More')
  await ui.click('Export Git review bundle')
  expect(ui.notices()).toContain('Could not export')
  expect(document.querySelector('a[download]')).toBeNull()
})

it('reports export callback failures for both actions', async () => {
  preserveDraft()
  const save = vi
    .fn()
    .mockReturnValueOnce(false)
    .mockReturnValueOnce({ ok: false, detail: 'Storage full' })
    .mockImplementationOnce(() => {
      throw new Error('blocked')
    })
  const ui = await mount({ onExportGitBundle: save })
  await ui.click('More')
  await ui.click('Export Git review bundle')
  expect(ui.notices()).toContain('Could not export Git review bundle')
  await ui.click('Export saved draft')
  expect(ui.notices()).toContain('Could not export saved draft')
  expect(ui.notices()).toContain('Storage full')
  await ui.click('More')
  await ui.click('Export Git review bundle')
  expect(ui.notices()).toContain('Could not export Git review bundle')
})

it('describes the actual files for orchestration and component exports', async () => {
  const ui = await mount({ onExportGitBundle: () => true })
  await ui.click('More')
  await ui.click('Export Git review bundle')
  expect(ui.notices()).toContain(
    'metadata, Mermaid flowchart, XState v6 JSON, dependencies, and lint report',
  )
  await ui.click('Open component')
  await ui.click('More')
  await ui.click('Export Git review bundle')
  expect(ui.notices()).toContain('native metadata, manifest, dependencies, and wire diffs')
  expect(ui.notices()).not.toMatch(/Mermaid|XState|lint report/)
})

it('filters individual settings kept as saved by their visible words', async () => {
  const base = createOfflineStudioClient()
  const ui = await mount({
    studioClient: {
      ...base,
      async getSingleUdo(type, id) {
        const item = await base.getSingleUdo(type, id)
        return {
          ...item,
          metaData: { ...item.metaData, customOption: 'keep me', unrelatedOption: 'hide me' },
        }
      },
    },
  })
  await ui.selectStart()
  const panel = await ui.filter('custom option')
  expect(panel.textContent).toContain(
    "Can't be changed in Rondo. Saved to JD Edwards as it is.1 setting",
  )
  panel
    .querySelector<HTMLButtonElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."] button',
    )!
    .click()
  root.flush()
  expect(panel.textContent).toContain('keep me')
  expect(panel.textContent).not.toContain('hide me')
})

it('reports a rejected component export', async () => {
  const ui = await mount({
    onExportGitBundle: async () => {
      throw new Error('rejected')
    },
  })
  await ui.click('Open component')
  await ui.click('More')
  await ui.click('Export Git review bundle')
  expect(ui.notices()).toContain('Could not export Git review bundle')
  expect(ui.notices()).not.toContain('Exported')
})

it('reports browser download startup and removes the temporary anchor', async () => {
  const ui = await mount()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await ui.click('More')
  await ui.click('Export Git review bundle')
  expect(click).toHaveBeenCalledOnce()
  expect(ui.notices()).toContain('Started download of Git review bundle')
  expect(document.querySelector('a[download]')).toBeNull()
})
