import { color, font } from '@tamesystems/rondo-ui'
import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  viewOrchestrationDraft,
  type StudioReadClient,
  type StudioWriteClient,
} from './core.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { openTestOrchestration, testTicket } from './testing.ts'

function nextFrames(count = 3): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

async function waitUntil(predicate: () => boolean, maxAttempts = 80): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (predicate()) {
      return
    }
    await nextFrames(2)
  }
}

const cleanups: (() => void)[] = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  document.body.style.fontFamily = ''
  localStorage.clear()
  await page.viewport(1280, 800)
})

function mountHost(style: Partial<CSSStyleDeclaration>) {
  document.body.style.margin = '0'
  // The Studio app sets this family on the page; text is narrower in the browser's default serif.
  document.body.style.fontFamily = font.family
  const host = document.createElement('div')
  Object.assign(host.style, style)
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => root.dispose())
  return { host, root }
}

type MetaData = Readonly<Record<string, unknown>>

/** The sandbox with one component's definition replaced, so a test can open a shape the samples lack. */
function clientWith(omwObjectName: string, change: (metaData: MetaData) => MetaData) {
  const base = createOfflineStudioClient()
  const client: StudioReadClient = {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      return single.omwObjectName === omwObjectName
        ? { ...single, metaData: change(single.metaData) }
        : single
    },
  }
  return client
}

async function mountStudio(
  width: number,
  height: number,
  client = createOfflineStudioClient(),
  writeClient?: StudioWriteClient,
) {
  await page.viewport(width, height)
  const { host: container, root } = mountHost({
    width: '100vw',
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  root.render(<OrchestratorStudio studioClient={client} studioWriteClient={writeClient} />)
  root.flush()
  const all = <T extends HTMLElement = HTMLElement>(selector: string) =>
    Array.from(container.querySelectorAll<T>(selector))
  const header = () => container.querySelector<HTMLElement>('section > header')!
  const button = (label: string) =>
    all<HTMLButtonElement>('button').find((node) => node.textContent?.trim() === label)
  const chips = () =>
    all<HTMLButtonElement>('section > header button')
      .filter((node) => /^(Writes|Reads|Calls)/.test(node.textContent ?? ''))
      .map((chip) => Array.from(chip.children, (part) => part.textContent ?? '').join(' '))
  const inspector = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  /** Opens the first sample of a component type; the type list sits in the catalog. */
  const openType = async (type: string, title: string) => {
    if (container.querySelector('#orch-component-type') === null) {
      await userEvent.click(button('Show Catalog')!)
      await waitUntil(() => container.querySelector('#orch-component-type') !== null)
    }
    await userEvent.selectOptions(container.querySelector('#orch-component-type')!, type)
    await waitUntil(() => header().querySelector('h2')?.textContent === title)
    await nextFrames(8)
    expect(header().querySelector('h2')?.textContent).toBe(title)
  }
  await waitUntil(() => container.querySelector('[data-flow-node="start"]') !== null)
  await nextFrames(6)
  return { container, all, header, button, chips, inspector, openType }
}

function resolvedColor(scope: Element, token: string): string {
  const probe = document.createElement('span')
  probe.style.color = token
  scope.append(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  return value
}

/** WCAG relative luminance of a computed `rgb()` or `rgba()` colour. */
function luminance(rgb: string): number {
  const [r = 0, g = 0, b = 0] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => {
    const channel = Number(part) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

function pointerEvent(type: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

describe('AT1 the canvas dot grid fills the pane in Chromium', () => {
  /** InventoryTransfer cut to its first step: a flow far shorter than the pane. */
  const shortFlow = () =>
    clientWith('ORCH_260101001', (metaData) => ({
      ...metaData,
      orchestrationSteps: (metaData['orchestrationSteps'] as readonly unknown[]).slice(0, 1),
    }))

  it.each([
    [1440, 900],
    [1000, 760],
  ] as const)(
    'runs the dotted stage to the bottom of the pane under a short flow at %i×%i',
    async (width, height) => {
      const ui = await mountStudio(width, height, shortFlow())
      expect(ui.all('[data-step-id]')).toHaveLength(1)
      const stage = ui.container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
      const pane = stage.closest('main')!
      const paneBox = pane.getBoundingClientRect()
      const paneFloor = paneBox.bottom - Number.parseFloat(getComputedStyle(pane).paddingBottom)
      // The flow is short: it ends well above the bottom of the pane.
      const flow = stage.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
      expect(flow.getBoundingClientRect().bottom).toBeLessThan(paneFloor - 120)
      // The stage is the dotted surface, and no flat band is left between it and the pane's floor.
      expect(getComputedStyle(stage).backgroundImage).toContain('radial-gradient')
      expect(Math.abs(stage.getBoundingClientRect().bottom - paneFloor)).toBeLessThanOrEqual(1)
      expect(stage.clientHeight).toBeGreaterThan(flow.getBoundingClientRect().height + 120)
      // Filling the pane adds nothing to scroll.
      expect(pane.scrollHeight).toBeLessThanOrEqual(pane.clientHeight)
    },
  )

  it('keeps a flow taller than the pane scrolling, with the stage ending at the flow', async () => {
    const ui = await mountStudio(1000, 760)
    const stage = ui.container.querySelector<HTMLElement>('[data-flow-stage-scroll="true"]')!
    const pane = stage.closest('main')!
    expect(pane.scrollHeight).toBeGreaterThan(pane.clientHeight)
    const flow = stage.querySelector<HTMLElement>('[data-flow-stage-world="true"]')!
    const gap = stage.getBoundingClientRect().bottom - flow.getBoundingClientRect().bottom
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThan(40)
  })
})

describe('AT1 lane labels keep clear of the dragged card in Chromium', () => {
  async function mountBranchFlow() {
    await page.viewport(1280, 800)
    const doc = openTestOrchestration(
      {
        name: 'ORCH_LaneClearance',
        shortName: 'ORCH_LaneClearance',
        description: 'Lane clearance',
        productCode: '41',
        orchestrationSteps: [
          {
            id: 'rule-1',
            name: 'Route Order',
            type: 'Rule',
            trueActions: [{ id: 'step-t', name: 'Approve', type: 'Notification' }],
            falseActions: [{ id: 'step-f', name: 'Reject', type: 'Notification' }],
          },
        ],
      },
      'ORCH_LaneClearance',
    )
    function Host(_handle: Handle) {
      return () => {
        const draft = viewOrchestrationDraft(doc)
        return (
          <FlowCanvas
            doc={draft}
            analysis={analyzeOrchestrationGraph(draft)}
            selection={{ kind: 'none' }}
            stepIndex={doc.stepIndex}
            stepUnmappedCounts={new Map()}
            captureDocumentTicket={() => testTicket(doc)}
            dispatch={() => undefined}
          />
        )
      }
    }
    const { host, root } = mountHost({ width: '1040px', height: '760px', overflow: 'auto' })
    root.render(<Host />)
    root.flush()
    await waitUntil(() => host.querySelectorAll('svg polyline').length > 0)
    await nextFrames(6)
    return host
  }

  it('lifts False (N) above the card dragged over its lane and puts it back afterwards', async () => {
    const host = await mountBranchFlow()
    const label = (arm: 'true' | 'false') =>
      host.querySelector<HTMLElement>(`[data-lane-label="${arm}"]`)!
    const pill = (arm: 'true' | 'false') =>
      label(arm).querySelector<HTMLElement>('[data-branch-pill="true"]')!
    const card = (id: string) => host.querySelector<HTMLElement>(`[data-step-id="${id}"]`)!
    const rest = {
      true: pill('true').getBoundingClientRect(),
      false: pill('false').getBoundingClientRect(),
    }
    const from = card('step-t').getBoundingClientRect()
    const over = card('step-f').getBoundingClientRect()
    const grab = { x: from.left + from.width / 2, y: from.top + from.height / 2 }
    const floating = () => document.querySelector<HTMLElement>('[data-drag-floating="true"]')

    // The card's top edge is put well above the label's foot, just above it, then 1px under its top.
    for (const top of [rest.false.bottom - 40, rest.false.bottom - 6, rest.false.top + 1]) {
      const offset = Math.round(top - rest.false.bottom)
      card('step-t').dispatchEvent(pointerEvent('pointerdown', grab.x, grab.y))
      // The pointer holds the card by its middle.
      window.dispatchEvent(
        pointerEvent('pointermove', over.left + over.width / 2, top + from.height / 2),
      )
      await nextFrames(8)
      const dragged = floating()!.getBoundingClientRect()
      expect(pill('false').textContent, `offset ${offset}`).toBe('False (2)')
      // The card covers where the label rests, so the label rides just above the card's top edge.
      expect(dragged.top, `offset ${offset}`).toBeLessThan(rest.false.bottom)
      expect(dragged.bottom, `offset ${offset}`).toBeGreaterThan(rest.false.top)
      const lifted = pill('false').getBoundingClientRect()
      expect(lifted.bottom, `offset ${offset}`).toBeLessThanOrEqual(dragged.top - 4)
      expect(dragged.top - lifted.bottom, `offset ${offset}`).toBeLessThanOrEqual(8)
      expect(lifted.left, `offset ${offset}`).toBeCloseTo(rest.false.left, 0)
      // It stays painted over the card's layer, and the other lane's label does not move.
      expect(Number(getComputedStyle(label('false')).zIndex)).toBeGreaterThan(
        Number(getComputedStyle(floating()!).zIndex),
      )
      expect(pill('true').getBoundingClientRect().top).toBeCloseTo(rest.true.top, 0)

      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
      await nextFrames(16)
      expect(floating()).toBeNull()
      expect(pill('false').getBoundingClientRect().top).toBeCloseTo(rest.false.top, 0)
    }
  })

  it('leaves the label where it rests while the dragged card is below it', async () => {
    const host = await mountBranchFlow()
    const pill = host.querySelector<HTMLElement>('[data-lane-label="false"] [data-branch-pill]')!
    const rest = pill.getBoundingClientRect()
    const from = host.querySelector<HTMLElement>('[data-step-id="step-t"]')!
    const fromBox = from.getBoundingClientRect()
    const over = host.querySelector<HTMLElement>('[data-step-id="step-f"]')!.getBoundingClientRect()
    from.dispatchEvent(
      pointerEvent(
        'pointerdown',
        fromBox.left + fromBox.width / 2,
        fromBox.top + fromBox.height / 2,
      ),
    )
    window.dispatchEvent(
      pointerEvent('pointermove', over.left + over.width / 2, over.top + over.height),
    )
    await nextFrames(8)
    const dragged = document
      .querySelector<HTMLElement>('[data-drag-floating="true"]')!
      .getBoundingClientRect()
    expect(dragged.top).toBeGreaterThan(rest.bottom + 8)
    expect(pill.getBoundingClientRect().top).toBeCloseTo(rest.top, 0)
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await nextFrames(16)
  })
})

describe('AT2 sub-bar object chips on Workflow and external components in Chromium', () => {
  const badge = (ui: Awaited<ReturnType<typeof mountStudio>>) =>
    ui.header().querySelector('h2')!.parentElement!.parentElement!.textContent

  it('names the workflow process a Workflow changes, and counts it on Impact', async () => {
    const ui = await mountStudio(1440, 900)
    await ui.openType('workflow', 'WF_CreditApproval')
    expect(badge(ui)).toContain('Changes JD Edwards data')
    expect(ui.chips()).toEqual(['Writes K03BCRED'])
    const impact = ui.all('[role="tab"]').find((tab) => tab.textContent?.startsWith('Impact'))!
    expect(impact.textContent).toBe('Impact1')
    expect(impact.getAttribute('title')).toContain('1 JD Edwards object used')
    // The chip opens the object on Impact, as every other chip does.
    await userEvent.click(
      ui.all('section > header button').find((node) => node.textContent === 'WritesK03BCRED')!,
    )
    await waitUntil(() => impact.getAttribute('aria-selected') === 'true')
    expect(impact.getAttribute('aria-selected')).toBe('true')
    expect(ui.container.textContent).toContain('K03BCRED is a workflow touchpoint')
  })

  it('names the endpoint a Connector calls and the object a Notification names', async () => {
    const ui = await mountStudio(1440, 900)
    await ui.openType('connector', 'SREQ_PlantLabelConnector')
    expect(badge(ui)).toContain('Calls external systems')
    expect(ui.chips()).toEqual(['Calls CONN_PlantPrintGateway'])
    await ui.openType('notification', 'NTF_InventoryShortage')
    expect(badge(ui)).toContain('Calls external systems')
    expect(ui.chips()).toEqual(['Reads F41021'])
  })

  it('shows the Workflow chip at 1000px, where at most 2 chips fit', async () => {
    const ui = await mountStudio(1000, 760)
    expect(ui.chips()).toEqual(['Writes P4113', 'Writes F4111'])
    await ui.openType('workflow', 'WF_CreditApproval')
    expect(ui.chips()).toEqual(['Writes K03BCRED'])
    const subBar = ui.header().children[1]!
    expect(subBar.scrollWidth).toBeLessThanOrEqual(subBar.clientWidth)
  })
})

describe('AT3 Logic Extension statement rows in Chromium', () => {
  async function openLex() {
    const ui = await mountStudio(1440, 900)
    await ui.openType('logic_extension', 'LEX_CreditExposure')
    await waitUntil(() => ui.container.querySelector('[data-lex-stmt-row]') !== null)
    return ui
  }

  it('gives ↑, ↓, Actions and × a 28px target and a border that stands out 3:1', async () => {
    const ui = await openLex()
    const list = ui.container.querySelector<HTMLElement>('[data-lex-host="true"]')!
    expect(list.querySelectorAll('[data-lex-card]').length).toBeGreaterThan(3)
    const actions = [...list.querySelectorAll<HTMLButtonElement>('[data-lex-card-header] button')]
      .filter((node) => !node.hasAttribute('aria-expanded') || node.hasAttribute('aria-haspopup'))
      .filter((node) => node.closest('[data-lex-card-header]')!.lastElementChild!.contains(node))
    expect(new Set(actions.map((node) => node.textContent))).toEqual(
      new Set(['↑', '↓', 'Actions', '×']),
    )
    const strong = resolvedColor(list, color.borderStrong)
    for (const node of actions) {
      const name = `${node.getAttribute('aria-label')} (${node.textContent})`
      const box = node.getBoundingClientRect()
      expect(box.width, name).toBeGreaterThanOrEqual(28)
      expect(box.height, name).toBeGreaterThanOrEqual(28)
      const style = getComputedStyle(node)
      expect(style.borderTopWidth, name).toBe('1px')
      expect(style.borderTopColor, name).toBe(strong)
      expect(contrast(style.borderTopColor, style.backgroundColor), name).toBeGreaterThanOrEqual(3)
    }
    // The targets of one row keep apart and stay inside their card.
    const first = actions.slice(0, 4).map((node) => node.getBoundingClientRect())
    const cardBox = actions[0]!.closest('[data-lex-card]')!.getBoundingClientRect()
    for (const [index, box] of first.entries()) {
      expect(box.right).toBeLessThanOrEqual(cardBox.right)
      if (index > 0) {
        expect(box.left).toBeGreaterThanOrEqual(first[index - 1]!.right)
      }
    }
  })
})

describe('AT4 Form Request forms rail in Chromium', () => {
  const panes = (ui: Awaited<ReturnType<typeof mountStudio>>) => {
    const box = (selector: string) =>
      ui.container.querySelector<HTMLElement>(selector)!.getBoundingClientRect()
    return {
      work: box('[data-editor-master-detail]'),
      master: box('[aria-label="Forms"]'),
      detail: box('[aria-label="Selected form"]'),
      controls: box('[aria-label="Form controls"]'),
    }
  }

  it('lays one form out as a single-row strip above the form and its controls', async () => {
    const ui = await mountStudio(1440, 900)
    await ui.openType('form_request', 'SREQ_P4113_Transfer')
    expect(ui.all('[data-form-step-index]')).toHaveLength(1)
    const { work, master, detail, controls } = panes(ui)
    // The strip spans the workspace: no rail takes a column of its own.
    expect(master.width).toBeGreaterThanOrEqual(work.width - 1)
    expect(detail.left).toBeCloseTo(work.left, 0)
    // One row: the title, the form and its ID share a line.
    const strip = ui.container.querySelector<HTMLElement>('[data-form-request-master]')!
    const parts = [...strip.querySelectorAll<HTMLElement>('span, code')]
      .filter((node) => node.childElementCount === 0 && node.textContent !== '')
      .map((node) => node.getBoundingClientRect())
    expect(parts.length).toBeGreaterThanOrEqual(4)
    expect(Math.max(...parts.map((part) => part.top))).toBeLessThan(
      Math.min(...parts.map((part) => part.bottom)),
    )
    expect(master.height).toBeLessThanOrEqual(56)
    // Below it the form takes the wide column and its controls the narrow one.
    expect(detail.top).toBeGreaterThanOrEqual(master.bottom)
    expect(controls.top).toBeCloseTo(detail.top, 0)
    expect(controls.left).toBeGreaterThanOrEqual(detail.right - 1)
    expect(controls.right).toBeLessThanOrEqual(work.right + 1)
    expect(detail.width).toBeGreaterThan(controls.width * 2)
    // One rule ends the strip; the form's row adds no second one above it.
    const row = ui.container.querySelector<HTMLElement>('[data-form-step-index]')!
    expect(getComputedStyle(row).borderBottomStyle).toBe('none')
    expect(getComputedStyle(strip.parentElement!).borderBottomStyle).toBe('solid')
  })

  it('keeps the forms rail beside the form when a request has several forms', async () => {
    const forms = ['P4113_W4113A', 'P4113_W4113B'].map((appOID, index) => ({
      type: 'formRequest',
      appOID,
      formTitle: index === 0 ? 'Inventory Transfers' : 'Transfer Details',
      formActions: [{ action: 'DoAction', controlID: '12' }],
    }))
    const client = clientWith('SREQ_260101012', (metaData) => ({
      name: metaData['name'],
      serviceRequestSteps: forms,
    }))
    const ui = await mountStudio(1440, 900, client)
    await ui.openType('form_request', 'SREQ_P4113_Transfer')
    expect(ui.all('[data-form-step-index]')).toHaveLength(2)
    const { work, master, detail, controls } = panes(ui)
    expect(master.left).toBeCloseTo(work.left, 0)
    expect(master.width).toBeLessThanOrEqual(320)
    expect(detail.top).toBeCloseTo(master.top, 0)
    expect(detail.left).toBeGreaterThanOrEqual(master.right - 1)
    expect(controls.left).toBeGreaterThanOrEqual(detail.right - 1)
    const rows = ui.all('[data-form-step-index]').map((row) => row.getBoundingClientRect())
    expect(rows[1]!.top).toBeGreaterThanOrEqual(rows[0]!.bottom)
  })
})

describe('AT4 the sticky Find an option bar at the top of the inspector in Chromium', () => {
  it('draws one rule under the bar: the first section adds none 8px below it', async () => {
    // A reserved live orchestration is editable, so no Reserve banner sits between bar and sections.
    const base = createOfflineStudioClient()
    const live: StudioReadClient = {
      ...base,
      mode: 'live',
      environment: 'JDV920',
      async getSingleUdo(udoType, id) {
        return { ...(await base.getSingleUdo(udoType, id)), lifecycle: 'reserved' }
      },
    }
    const ui = await mountStudio(1440, 900, live, createOfflineStudioWriteClient('JDV920'))
    const title = ui
      .all('[data-step-id] span[title]')
      .find((node) => node.textContent === 'Enough quantity?')!
    await userEvent.click(title)
    await waitUntil(() => ui.inspector().querySelector('h2')?.textContent === 'Enough quantity?')
    const aside = ui.inspector()
    expect(aside.scrollTop).toBe(0)
    let bar = aside.querySelector<HTMLElement>('[data-inspector-filter]')!
    while (getComputedStyle(bar).position !== 'sticky') {
      bar = bar.parentElement!
    }
    expect(getComputedStyle(bar).borderBottomWidth).toBe('1px')
    expect(getComputedStyle(bar).borderBottomStyle).toBe('solid')
    // The sections follow the bar directly, each one a disclosure button over its body.
    const sections = [...bar.nextElementSibling!.children] as HTMLElement[]
    expect(sections.length).toBeGreaterThan(2)
    for (const section of sections) {
      expect(section.querySelector(':scope > button[aria-controls]')).not.toBeNull()
    }
    // The first section starts 8px under the bar's rule and draws no rule of its own there.
    const gap = sections[0]!.getBoundingClientRect().top - bar.getBoundingClientRect().bottom
    expect(gap).toBe(8)
    expect(getComputedStyle(sections[0]!).borderTopStyle).toBe('none')
    // The sections after it keep the rule that divides them.
    for (const section of sections.slice(1)) {
      expect(getComputedStyle(section).borderTopStyle).toBe('solid')
      expect(getComputedStyle(section).borderTopWidth).toBe('1px')
    }
  })
})
