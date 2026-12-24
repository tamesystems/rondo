// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, expect, it } from 'vite-plus/test'

import { createOfflineStudioClient, type StudioReadClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'

// happy-dom cannot parse the CSS layers inserted by Remix.
CSSStyleSheet.prototype.insertRule = () => 0
let root: ReturnType<typeof createRoot>
afterEach(() => {
  root.dispose()
  document.body.replaceChildren()
  localStorage.clear()
})

async function mount(studioClient: StudioReadClient = createOfflineStudioClient()) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={studioClient} />)
  root.flush()
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()
  }
  await settle()
  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  const buttons = () => Array.from(aside().querySelectorAll<HTMLButtonElement>('button'))
  return {
    container,
    aside,
    async press(el: HTMLElement | null | undefined) {
      expect(el).toBeTruthy()
      el!.click()
      await settle()
    },
    async select(kind: 'start' | 'end' | 'step', stepId = 'step_lookup_lot') {
      const el =
        kind === 'step'
          ? container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
          : container.querySelector<HTMLElement>(`[data-flow-node="${kind}"] button`)
      expect(el, kind).not.toBeNull()
      el!.click()
      await settle()
    },
    button: (text: string) => buttons().find((b) => b.textContent?.trim() === text),
    section: (title: string) =>
      buttons().find(
        (b) =>
          b.hasAttribute('aria-controls') &&
          Array.from(b.querySelectorAll('span')).some((span) => span.textContent === title),
      ),
    sectionHeaders: () =>
      buttons().filter((b) => b.getAttribute('aria-controls')?.endsWith('-body')),
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
    async filter(query: string) {
      const input = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
      input.value = query
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    },
    filterValue: () => container.querySelector<HTMLInputElement>('#orch-inspector-filter')!.value,
  }
}

function clientWith(overrides: Partial<StudioReadClient>): StudioReadClient {
  return { ...createOfflineStudioClient(), ...overrides }
}

function lifecycleClient(lifecycle: 'reserved' | 'personal' | 'draft' | 'rework') {
  const base = createOfflineStudioClient()
  return clientWith({
    async getSingleUdo(udoType, id) {
      return { ...(await base.getSingleUdo(udoType, id)), lifecycle }
    },
  })
}

function bareClient(): StudioReadClient {
  const base = createOfflineStudioClient()
  return clientWith({
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      const steps = (single.metaData['orchestrationSteps'] as Record<string, unknown>[]).map(
        (step) => (step['id'] === 'step_lookup_lot' ? { ...step, transformations: [] } : step),
      )
      return {
        ...single,
        metaData: { ...single.metaData, inputTypes: [], outputs: [], orchestrationSteps: steps },
      }
    },
  })
}

it('renders one header with glyph, title and Close inspector instead of the Step / UDO tab strip', async () => {
  const ui = await mount()
  for (const [kind, title] of [
    ['start', 'Start'],
    ['end', 'End'],
  ] as const) {
    await ui.select(kind)
    expect(ui.aside().querySelector('[role="tablist"]')).toBeNull()
    expect(ui.aside().textContent).not.toContain('UDO & Inputs')
    const heading = ui.aside().querySelector('header h2')
    expect(heading?.textContent).toBe(title)
    expect(ui.aside().querySelector('header svg')).not.toBeNull()
  }
  await ui.select('step')
  expect(ui.aside().querySelector('[role="tablist"]')).toBeNull()
  expect(ui.aside().querySelector('header h2')?.textContent).toBe('Check the lot')
  expect(ui.aside().querySelector('header')?.textContent).toContain('Data request')
  await ui.press(ui.aside().querySelector<HTMLElement>('header [aria-label="Close inspector"]'))
  expect(ui.aside().querySelector('header h2')).toBeNull()
  expect(
    ui.container.querySelector('[data-step-id="step_lookup_lot"] [aria-pressed="true"]'),
  ).toBeNull()
  expect(ui.aside().textContent).toContain('Identity')
})

it('auto-expands matching sections, announces the match count and clears an unmatched filter', async () => {
  const ui = await mount()
  await ui.select('start')
  expect(ui.section('System values')?.getAttribute('aria-expanded')).toBe('false')
  await ui.filter('User ID')
  expect(ui.section('System values')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.section('Inputs')).toBeUndefined()
  expect(ui.liveStatus()?.textContent).toBe('2 matches')
  await ui.filter('BranchPlant')
  expect(ui.section('Inputs')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.liveStatus()?.textContent).toBe('1 match')
  await ui.select('end')
  await ui.filter('DocumentNumber')
  expect(ui.section('Outputs')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.liveStatus()?.textContent).toBe('1 match')
  await ui.filter('zilch')
  expect(ui.liveStatus()?.textContent).toContain('No options match “zilch”')
  await ui.press(ui.button('Clear filter'))
  expect(ui.filterValue()).toBe('')
  expect(ui.liveStatus()?.textContent).toBe('')

  await ui.select('step')
  await ui.press(ui.button('Open component'))
  // A component has no inspector to filter: its identity sits in a strip above the editor.
  expect(ui.container.querySelector('#orch-inspector-filter')).toBeNull()
  expect(
    ui.container.querySelector('aside[aria-label="Step and Orchestration Inspector"]'),
  ).toBeNull()
  expect(
    ui.container.querySelector('[role="group"][aria-label="Identity"]')?.textContent,
  ).toContain('SREQ_260101010')
})

it('shows one reserve banner under the filter only when the orchestration is not editable', async () => {
  const reserve = 'Reserve this orchestration to make changes'
  const ui = await mount()
  await ui.select('start')
  const banners = ui.aside().textContent!.split(reserve).length - 1
  expect(banners).toBe(1)
  const input = ui.container.querySelector('#orch-inspector-filter')!
  const reserveButton = ui.button('Reserve')
  expect(
    input.compareDocumentPosition(reserveButton!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  await ui.select('step')
  expect(ui.aside().textContent).toContain(reserve)
  await ui.press(ui.button('Reserve'))
  expect(ui.container.textContent).toContain('Promotion checklist')
  root.dispose()

  const unknown = await mount(
    clientWith({
      getActionSecurity: () => Promise.reject(new Error('security unavailable')),
    }),
  )
  await unknown.select('start')
  expect(unknown.aside().textContent).toContain(reserve)
  expect(unknown.button('Reserve')).toBeUndefined()
  root.dispose()

  const denied = await mount(
    clientWith({
      async getActionSecurity(udoType) {
        return {
          udoType,
          objectTypeEnabled: true,
          createAuthority: false,
          reserveAuthority: false,
          publishAuthority: false,
        }
      },
    }),
  )
  await denied.select('start')
  expect(denied.aside().textContent).toContain('You can view this orchestration but not change it')
  expect(denied.aside().textContent).not.toContain(reserve)
  expect(denied.button('Reserve')).toBeUndefined()

  for (const lifecycle of ['reserved', 'personal', 'draft', 'rework'] as const) {
    root.dispose()
    const editable = await mount(lifecycleClient(lifecycle))
    await editable.select('start')
    expect(editable.section('Inputs'), lifecycle).toBeDefined()
    expect(editable.aside().textContent, lifecycle).not.toMatch(
      /Reserve this orchestration|You can view this orchestration/,
    )
  }
})

it('renders disclosure sections with non-zero summaries and remembers open sections per kind', async () => {
  const ui = await mount(bareClient())
  await ui.select('start')
  const startHeaders = ui.sectionHeaders()
  expect(startHeaders.length).toBeGreaterThanOrEqual(3)
  for (const header of startHeaders) {
    const body = ui.aside().querySelector(`#${header.getAttribute('aria-controls')}`)
    expect(body).not.toBeNull()
    expect(header.textContent).not.toMatch(/\b0 (inputs|outputs|mappings)\b/)
  }
  expect(ui.section('Inputs')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.section('System values')?.getAttribute('aria-expanded')).toBe('false')
  expect(ui.section('Values from steps')?.getAttribute('aria-expanded')).toBe('false')
  await ui.press(ui.section('System values'))
  expect(ui.section('System values')?.getAttribute('aria-expanded')).toBe('true')
  await ui.press(ui.section('Inputs'))
  expect(ui.section('Inputs')?.getAttribute('aria-expanded')).toBe('false')

  await ui.select('end')
  expect(ui.section('Outputs')?.getAttribute('aria-expanded')).toBe('true')
  await ui.press(ui.aside().querySelector<HTMLElement>('[aria-label="Close inspector"]'))
  expect(ui.section('Identity')?.getAttribute('aria-expanded')).toBe('true')
  await ui.select('start')
  expect(ui.section('System values')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.section('Inputs')?.getAttribute('aria-expanded')).toBe('false')
})

it('opens Step and Mappings for a step and shows identity without a selection', async () => {
  const ui = await mount(bareClient())
  await ui.select('step')
  expect(ui.section('Step')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.section('Mappings')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.section('Run behavior')?.getAttribute('aria-expanded')).toBe('false')
  expect(ui.section('If this step fails')?.getAttribute('aria-expanded')).toBe('false')
  for (const header of ui.sectionHeaders()) {
    expect(header.textContent).not.toMatch(/\b0 (inputs|outputs|mappings)\b/)
  }
  expect(ui.aside().textContent).not.toMatch(/\(0\)/)
  await ui.press(ui.aside().querySelector<HTMLElement>('[aria-label="Close inspector"]'))
  expect(ui.section('Identity')?.getAttribute('aria-expanded')).toBe('true')
  expect(ui.aside().textContent).toContain('ORCH_260101001')
})

it('summarises Start inputs and step mappings with non-zero counts', async () => {
  const ui = await mount()
  await ui.select('start')
  expect(ui.section('Inputs')?.textContent).toContain('6 inputs · 5 required')
  await ui.select('step')
  expect(ui.section('Mappings')?.textContent).toContain('4 mapped')
})
