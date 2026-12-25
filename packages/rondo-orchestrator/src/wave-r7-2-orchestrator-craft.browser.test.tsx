import { font } from '@tamesystems/rondo-ui'
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  viewOrchestrationDraft,
  type StudioReadClient,
} from './core.ts'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import { buildImpactMap } from './impact-map.ts'
import { renderImpactMap } from './ImpactMapView.tsx'
import { KeptAsSavedSection } from './KeptAsSavedSection.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import type { StepKey } from './step-index.ts'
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

/** A live JDV920 session whose every object is Shared, so each one asks to be reserved. */
function sharedClient(): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    mode: 'live',
    environment: 'JDV920',
    async getSingleUdo(udoType, id) {
      return { ...(await base.getSingleUdo(udoType, id)), lifecycle: 'shared' }
    },
  }
}

async function mountStudio(width: number, height: number, live = false) {
  await page.viewport(width, height)
  const { host: container, root } = mountHost({
    width: '100vw',
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  root.render(
    live ? (
      <OrchestratorStudio
        studioClient={sharedClient()}
        studioWriteClient={createOfflineStudioWriteClient('JDV920')}
      />
    ) : (
      <OrchestratorStudio studioClient={createOfflineStudioClient()} />
    ),
  )
  root.flush()
  const all = <T extends HTMLElement = HTMLElement>(selector: string) =>
    Array.from(container.querySelectorAll<T>(selector))
  const header = () => container.querySelector<HTMLElement>('section > header')!
  const button = (label: string) =>
    all<HTMLButtonElement>('button').find((node) => node.textContent?.trim() === label)
  const inspector = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')
  const showCatalog = async () => {
    if (container.querySelector('#orch-component-type') === null) {
      await userEvent.click(button('Show Catalog')!)
      await waitUntil(() => container.querySelector('#orch-component-type') !== null)
    }
  }
  /** Opens the first sample of a component type; the type list sits in the catalog. */
  const openType = async (type: string) => {
    await showCatalog()
    const before = header().querySelector('h2')?.textContent
    await userEvent.selectOptions(container.querySelector('#orch-component-type')!, type)
    await waitUntil(
      () =>
        header().querySelector('h2')?.textContent !== before &&
        container.querySelector('[data-component-editor-surface]') !== null,
    )
    await nextFrames(8)
  }
  await waitUntil(() => container.querySelector('[data-flow-node="start"]') !== null)
  await nextFrames(6)
  return { container, all, header, button, inspector, showCatalog, openType }
}

type Studio = Awaited<ReturnType<typeof mountStudio>>

const shown = (node: Element): boolean => {
  const box = node.getBoundingClientRect()
  return box.width > 0 && box.height > 0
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

describe('AT1 the Reserve banner of a component editor keeps its spacing in Chromium', () => {
  const FAMILIES = [
    'form_request',
    'data_request',
    'custom_request',
    'logic_extension',
    'connection',
    'notification',
    'workflow',
  ] as const

  function reserveGaps(ui: Studio) {
    const strip = ui.container.querySelector<HTMLElement>(
      'main [role="group"][aria-label="Identity"]',
    )!
    const notices = ui
      .all('main [role="status"]')
      .filter((node) => node.textContent?.includes('Reserve this component to make changes'))
    expect(notices, 'one Reserve banner').toHaveLength(1)
    const banner = notices[0]!
    // The banner's own row in the tab panel, and the first thing with a box under it.
    const row = [...strip.parentElement!.children].find((child) => child.contains(banner))!
    const after = [...strip.parentElement!.children]
    const below = after.slice(after.indexOf(row) + 1).find(shown)!
    expect(below, 'something under the banner').toBeDefined()
    const box = banner.getBoundingClientRect()
    return {
      above: box.top - strip.getBoundingClientRect().bottom,
      below: below.getBoundingClientRect().top - box.bottom,
    }
  }

  it.each([
    [1440, 900],
    [1000, 760],
  ] as const)(
    'keeps 8px between the Identity strip, the banner and the editor under it at %i×%i',
    async (width, height) => {
      const ui = await mountStudio(width, height)
      for (const family of FAMILIES) {
        await ui.openType(family)
        const gaps = reserveGaps(ui)
        expect(gaps.above, `${family}: Identity strip to banner`).toBeGreaterThanOrEqual(8)
        expect(gaps.below, `${family}: banner to editor`).toBeGreaterThanOrEqual(8)
        // The rhythm is the pane's own: no gap grows past the 10px between its other rows.
        expect(gaps.above, `${family}: Identity strip to banner`).toBeLessThanOrEqual(12)
        expect(gaps.below, `${family}: banner to editor`).toBeLessThanOrEqual(12)
      }
    },
  )
})

describe('AT2 an empty lane keeps its drop hint under the Rule card during a drag in Chromium', () => {
  async function mountBranchFlow() {
    await page.viewport(1280, 800)
    const doc = openTestOrchestration(
      {
        name: 'ORCH_EmptyLane',
        shortName: 'ORCH_EmptyLane',
        description: 'Empty lane',
        productCode: '41',
        orchestrationSteps: [
          {
            id: 'rule-1',
            name: 'Route Order',
            type: 'Rule',
            trueActions: [],
            falseActions: [
              { id: 'step-f1', name: 'Reject', type: 'Notification' },
              { id: 'step-f2', name: 'Escalate', type: 'Notification' },
            ],
          },
        ],
      },
      'ORCH_EmptyLane',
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

  it('lifts False (2) above the dragged card and leaves True (0) and its hint 6px under the Rule card', async () => {
    const host = await mountBranchFlow()
    const label = (arm: 'true' | 'false') =>
      host.querySelector<HTMLElement>(`[data-lane-label="${arm}"]`)!
    const pill = (arm: 'true' | 'false') =>
      label(arm).querySelector<HTMLElement>('[data-branch-pill="true"]')!
    const hint = () => pill('true').nextElementSibling as HTMLElement
    const card = (id: string) => host.querySelector<HTMLElement>(`[data-step-id="${id}"]`)!
    const rule = () => card('rule-1').getBoundingClientRect()
    expect(pill('true').textContent).toBe('True (0)')
    expect(pill('false').textContent).toBe('False (2)')
    const rest = {
      true: pill('true').getBoundingClientRect(),
      false: pill('false').getBoundingClientRect(),
    }
    // At rest the empty lane's label already sits clear under the Rule card.
    expect(rest.true.top).toBeGreaterThanOrEqual(rule().bottom + 6)
    const from = card('step-f2').getBoundingClientRect()
    const over = card('step-f1').getBoundingClientRect()
    const grab = { x: from.left + from.width / 2, y: from.top + from.height / 2 }
    const floating = () => document.querySelector<HTMLElement>('[data-drag-floating="true"]')

    // The card's top edge is put well above the False label's foot, just above it, then 1px under its top.
    for (const top of [rest.false.bottom - 40, rest.false.bottom - 6, rest.false.top + 1]) {
      const offset = Math.round(top - rest.false.bottom)
      card('step-f2').dispatchEvent(pointerEvent('pointerdown', grab.x, grab.y))
      // Held over the False lane's own column, then far enough left to reach across the True lane's box.
      for (const x of [over.left + over.width / 2, over.left + 24]) {
        window.dispatchEvent(pointerEvent('pointermove', x, top + from.height / 2))
        await nextFrames(8)
        const dragged = floating()!.getBoundingClientRect()
        // False (2) rides just above the card that covers where it rests.
        const lifted = pill('false').getBoundingClientRect()
        expect(dragged.top, `offset ${offset}`).toBeLessThan(rest.false.bottom)
        expect(dragged.left, `offset ${offset}`).toBeLessThan(rest.false.left)
        expect(lifted.bottom, `offset ${offset}`).toBeLessThanOrEqual(dragged.top - 4)
        expect(dragged.top - lifted.bottom, `offset ${offset}`).toBeLessThanOrEqual(8)
        // True (0) and its hint stay under the Rule card: neither crosses its bottom border.
        expect(pill('true').textContent).toBe('True (0)')
        expect(hint().textContent).toBe('Drop here · True branch is empty')
        expect(shown(hint()), `offset ${offset}`).toBe(true)
        const ruleFloor = rule().bottom
        expect(pill('true').getBoundingClientRect().top, `offset ${offset}`).toBeGreaterThanOrEqual(
          ruleFloor + 6,
        )
        expect(hint().getBoundingClientRect().top, `offset ${offset}`).toBeGreaterThanOrEqual(
          ruleFloor + 6,
        )
        expect(pill('true').getBoundingClientRect().top, `offset ${offset}`).toBeCloseTo(
          rest.true.top,
          0,
        )
      }
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
      await nextFrames(16)
      expect(floating()).toBeNull()
      expect(pill('false').getBoundingClientRect().top).toBeCloseTo(rest.false.top, 0)
    }
  })
})

describe('AT3 zoom buttons and catalog filter chips are 24px targets in Chromium', () => {
  const zoomButtons = (ui: Studio) => [
    ...ui.all<HTMLButtonElement>('[aria-label="Flow canvas zoom"] button'),
    ui.button('Fit')!,
  ]

  it('gives 85%, 100%, 115%, Fit and every catalog filter chip a 24px height at 1440×900', async () => {
    const ui = await mountStudio(1440, 900)
    await ui.showCatalog()
    const zoom = zoomButtons(ui)
    expect(zoom.map((node) => node.textContent?.trim())).toEqual(['85%', '100%', '115%', 'Fit'])
    const chips = ui.all<HTMLButtonElement>(
      '[aria-label="Filter by lifecycle"] button, [aria-label="Filter by JDE product code"] button',
    )
    const groups = new Set(chips.map((chip) => chip.parentElement!.getAttribute('aria-label')))
    expect(groups).toEqual(new Set(['Filter by lifecycle', 'Filter by JDE product code']))
    for (const node of [...zoom, ...chips]) {
      expect(shown(node), node.textContent ?? '').toBe(true)
      expect(node.getBoundingClientRect().height, node.textContent ?? '').toBeGreaterThanOrEqual(24)
    }
    // The taller zoom targets still share the one toolbar row with the step count.
    const strip = zoom[0]!.closest<HTMLElement>('[aria-label="Flow canvas zoom"]')!.parentElement!
      .parentElement!
    expect(strip.getBoundingClientRect().height).toBeLessThanOrEqual(26)
  })

  it('keeps the toolbar on one row at 1000×760 with 24px zoom targets', async () => {
    const ui = await mountStudio(1000, 760)
    const zoom = zoomButtons(ui)
    for (const node of zoom) {
      expect(node.getBoundingClientRect().height, node.textContent ?? '').toBeGreaterThanOrEqual(24)
    }
    const tops = zoom.map((node) => Math.round(node.getBoundingClientRect().top))
    expect(new Set(tops).size).toBe(1)
    const find = ui.container.querySelector<HTMLElement>('input[aria-label="Find a step"]')!
    const [a, b] = [find.getBoundingClientRect(), zoom[0]!.getBoundingClientRect()]
    expect(Math.max(a.top, b.top)).toBeLessThan(Math.min(a.bottom, b.bottom))
    expect(b.left).toBeGreaterThanOrEqual(a.right)
  })
})

describe('AT4 the single-form strip and the Notification toggles in Chromium', () => {
  /** The horizontal rules a node draws: its top and bottom borders, each as a label and a height. */
  function rulesOf(node: HTMLElement): readonly (readonly [string, number])[] {
    const box = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    const name = node.getAttribute('aria-label') ?? node.textContent?.slice(0, 24) ?? ''
    const edges = [
      ['top', box.top],
      ['bottom', box.bottom],
    ] as const
    return edges
      .filter(([edge]) => Number.parseFloat(style.getPropertyValue(`border-${edge}-width`)) > 0)
      .filter(([edge]) => style.getPropertyValue(`border-${edge}-style`) !== 'none')
      .map(([edge, y]) => [`${edge} of ${name}`, y] as const)
  }

  it('draws one rule between the Forms strip and the form and its controls', async () => {
    const ui = await mountStudio(1440, 900)
    await ui.openType('form_request')
    expect(ui.all('[data-form-step-index]')).toHaveLength(1)
    const work = ui.container.querySelector<HTMLElement>('[data-editor-master-detail]')!
    const master = work.querySelector<HTMLElement>('[aria-label="Forms"]')!
    const detail = work.querySelector<HTMLElement>('[aria-label="Selected form"]')!
    const controls = work.querySelector<HTMLElement>('[aria-label="Form controls"]')!
    // From inside the strip down to 48px into the panes under it.
    const from = master.getBoundingClientRect().top + 4
    const to =
      Math.min(detail.getBoundingClientRect().top, controls.getBoundingClientRect().top) + 48
    const rules = [work, ...work.querySelectorAll<HTMLElement>('*')]
      .filter((node) => shown(node) && node.getBoundingClientRect().width >= 120)
      .flatMap(rulesOf)
      .filter(([, y]) => y >= from && y <= to)
      .map(([name]) => name)
    // The strip's own rule is the only one: the form's first section adds no second 16px under it.
    expect(rules).toEqual(['bottom of Forms'])
    expect(work.querySelectorAll('hr')).toHaveLength(0)
  })

  it('lines the Notification toggles up with the Type control, not its label', async () => {
    const ui = await mountStudio(1440, 900)
    await ui.openType('notification')
    const type = ui.container.querySelector<HTMLElement>('#ntf-type')!.getBoundingClientRect()
    const centre = (box: DOMRect) => (box.top + box.bottom) / 2
    for (const id of ['ntf-once-per-subscriber', 'ntf-allow-overrides']) {
      const toggle = ui.container.querySelector<HTMLElement>(`#${id}`)!.getBoundingClientRect()
      const word = ui.container.querySelector<HTMLElement>(`label[for="${id}"]`)!
      // Same row as Type, and centred on its control: the toggle's words sit inside the control's height.
      expect(toggle.left, id).toBeGreaterThan(type.right)
      expect(Math.abs(centre(toggle) - centre(type)), id).toBeLessThanOrEqual(2)
      expect(word.getBoundingClientRect().top, id).toBeGreaterThanOrEqual(type.top)
      expect(word.getBoundingClientRect().bottom, id).toBeLessThanOrEqual(type.bottom)
    }
  })
})

describe('AT5 Impact legend keys and the 1000px Reserve toolbar notice in Chromium', () => {
  function mountNode(node: RemixNode, width: number) {
    const { host, root } = mountHost({ width: `${width}px` })
    root.render(node)
    root.flush()
    return host
  }

  function receiptMap(focus: boolean) {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Receipt',
        orchestrationSteps: [
          {
            id: 'check',
            name: 'Check item',
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
            description: 'Reads V4101A.',
          },
          {
            id: 'post',
            name: 'Post receipt',
            type: 'ServiceRequest',
            subType: 'FORM_REQUEST',
            description: 'Submits P4312, which writes F43121.',
          },
        ],
      },
      { omwObjectName: 'ORCH_1' },
    )
    return buildImpactMap({
      doc,
      dependencies: [],
      usages: [],
      stepKeyOf: (step) => step.id as StepKey,
      focusKey: focus ? ('check' as StepKey) : undefined,
    })!
  }

  it.each([
    ['at rest', false, ['Can’t trace', 'Writes', 'Reads']],
    ['with a step chosen', true, ['Changed', 'Affected', 'Can’t trace', 'Writes', 'Reads']],
  ] as const)('draws every legend key as a short bar %s', async (_name, focus, words) => {
    await page.viewport(1440, 800)
    const host = mountNode(
      renderImpactMap({ map: receiptMap(focus), onSelectStep: () => {} }),
      1200,
    )
    const entries = [...host.querySelectorAll<HTMLElement>('ul[aria-label="Legend"] > li')]
    expect(entries.map((entry) => entry.textContent)).toEqual(words)
    for (const entry of entries) {
      const key = entry.firstElementChild!.getBoundingClientRect()
      const name = entry.textContent ?? ''
      expect(key.width, name).toBeGreaterThanOrEqual(14)
      expect(key.height, name).toBeLessThanOrEqual(6)
      expect(key.height, name).toBeGreaterThanOrEqual(3)
      // Far wider than tall: a line, never an unchecked checkbox.
      expect(key.width, name).toBeGreaterThanOrEqual(key.height * 2.5)
      // The key is centred on its word.
      const word = document.createRange()
      word.selectNodeContents(entry.lastChild!)
      const text = word.getBoundingClientRect()
      expect(
        Math.abs((key.top + key.bottom) / 2 - (text.top + text.bottom) / 2),
        name,
      ).toBeLessThanOrEqual(1.5)
    }
  })

  it('keeps the Reserve toolbar notice clear of Find a step and the zoom control at 1000×760', async () => {
    const ui = await mountStudio(1000, 760, true)
    await waitUntil(() => ui.container.querySelector('[data-env-mode="authoring"]') !== null)
    await userEvent.click(ui.button('Hide Inspector')!)
    await waitUntil(() => ui.inspector() === null)
    await nextFrames(4)
    const notice = ui
      .all('main [role="status"]')
      .find((node) => node.textContent?.includes('Reserve this orchestration to make changes'))!
    expect(notice).toBeDefined()
    const find = ui.container.querySelector<HTMLElement>('input[aria-label="Find a step"]')!
    const zoom = ui.container.querySelector<HTMLElement>('[aria-label="Flow canvas zoom"]')!
    const strip = zoom.parentElement!.parentElement!.getBoundingClientRect()
    const words = [...notice.querySelectorAll<HTMLElement>('strong, strong + span')].map((node) =>
      node.getBoundingClientRect(),
    )
    expect(words).toHaveLength(2)
    const reserve = [...notice.querySelectorAll('button')]
      .find((node) => node.textContent?.trim() === 'Reserve')!
      .getBoundingClientRect()
    // Find a step ends 16px before the notice's words start, and Reserve 16px before the zoom control.
    const findBox = find.getBoundingClientRect()
    expect(Math.min(...words.map((word) => word.left)) - findBox.right).toBeGreaterThanOrEqual(16)
    expect(zoom.getBoundingClientRect().left - reserve.right).toBeGreaterThanOrEqual(16)
    // Its two lines sit inside the toolbar row, off the row's top and bottom edges.
    expect(Math.min(...words.map((word) => word.top)) - strip.top).toBeGreaterThanOrEqual(1)
    expect(strip.bottom - Math.max(...words.map((word) => word.bottom))).toBeGreaterThanOrEqual(1)
    expect(notice.scrollWidth).toBeLessThanOrEqual(notice.clientWidth)
    expect(notice.getBoundingClientRect().height).toBeLessThanOrEqual(40)
  })

  it('links P31114, F4801, and Connector cards in ImpactMap while keeping Trail stops here inert', async () => {
    const ui = await mountStudio(1440, 900, false)
    await ui.showCatalog()
    const woBtn = () =>
      ui
        .all<HTMLButtonElement>('#orch-catalog-sidebar button')
        .find((b) => b.textContent?.includes('ORCH_WorkOrderCompletion'))
    await waitUntil(() => woBtn() !== undefined)
    await userEvent.click(woBtn()!)
    await waitUntil(
      () => ui.container.textContent?.includes('Complete Work Order (P31114)') === true,
    )

    const impactTab = ui
      .all<HTMLButtonElement>('button[role="tab"]')
      .find((b) => b.textContent?.trim().startsWith('Impact'))
    expect(impactTab).toBeDefined()
    await userEvent.click(impactTab!)
    await waitUntil(
      () => ui.container.querySelector('ul[aria-label="JD Edwards objects"]') !== null,
    )

    const objectsList = ui.container.querySelector<HTMLElement>(
      'ul[aria-label="JD Edwards objects"]',
    )!
    const p31114Btn = objectsList.querySelector<HTMLButtonElement>('button[aria-label*="P31114"]')!
    const f4801Btn = objectsList.querySelector<HTMLButtonElement>('button[aria-label*="F4801"]')!
    const connectorBtn = objectsList.querySelector<HTMLButtonElement>(
      'button[aria-label*="SREQ_PlantLabelConnector"]',
    )!
    expect(p31114Btn).not.toBeNull()
    expect(f4801Btn).not.toBeNull()
    expect(connectorBtn).not.toBeNull()

    // Dashed "Trail stops here" cards stay non-interactive.
    const trailStops = [...objectsList.querySelectorAll<HTMLElement>(':scope > li')].filter((li) =>
      li.textContent?.includes('Trail stops here'),
    )
    expect(trailStops.length).toBeGreaterThanOrEqual(2)
    for (const stop of trailStops) {
      expect(stop.querySelector('button')).toBeNull()
    }

    // Clicking P31114 opens the live JDE schema peek right beneath the Impact Map.
    await userEvent.click(p31114Btn)
    await waitUntil(
      () =>
        ui.container
          .querySelector('[aria-label="JD Edwards schema for P31114"]')
          ?.textContent?.includes('P31114_W31114A') === true,
    )
    expect(
      objectsList
        .querySelector<HTMLButtonElement>('button[aria-label*="P31114"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true')

    // Clicking F4801 switches the schema peek to table F4801 columns.
    await userEvent.click(f4801Btn)
    await waitUntil(
      () =>
        ui.container
          .querySelector('[aria-label="JD Edwards schema for F4801"]')
          ?.textContent?.includes('DOCO') === true,
    )

    // Clicking SREQ_PlantLabelConnector drills into the Connector editor.
    await userEvent.click(connectorBtn)
    await waitUntil(
      () =>
        ui.container.textContent?.includes('SREQ_PlantLabelConnector') === true &&
        ui.container.querySelector('ul[aria-label="JD Edwards objects"]') === null,
    )
  })

  it('wraps the read-only KeptAsSaved disclosure header cleanly inside a 300px inspector', async () => {
    await page.viewport(1280, 800)
    const host = mountNode(
      <KeptAsSavedSection
        entries={[
          {
            key: 'customFlag',
            path: 'customFlag',
            value: true,
            reason: 'unverified-wire-spelling',
          },
          {
            key: 'retryDelayMs',
            path: 'retryDelayMs',
            value: 5000,
            reason: 'unverified-wire-spelling',
          },
        ]}
        variant="inspector"
      />,
      300,
    )
    await nextFrames(3)
    const button = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(button).not.toBeNull()
    expect(button.textContent).toContain("Can't be changed in Rondo. Saved to JD Edwards as it is.")
    expect(button.textContent).toContain('2 settings')
    expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1)
    const hostRect = host.getBoundingClientRect()
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(hostRect.right + 1)
    for (const child of button.children) {
      expect(child.getBoundingClientRect().right).toBeLessThanOrEqual(hostRect.right + 1)
    }
  })

  it('lays out End inspector Missing sources rows cleanly at 300px width without clipping', async () => {
    const ui = await mountStudio(1440, 900, false)
    await ui.showCatalog()
    const woBtn = () =>
      ui
        .all<HTMLButtonElement>('#orch-catalog-sidebar button')
        .find((b) => b.textContent?.includes('ORCH_WorkOrderCompletion'))
    await waitUntil(() => woBtn() !== undefined)
    await userEvent.click(woBtn()!)
    await waitUntil(() => ui.container.querySelector('[data-flow-node="end"]') !== null)
    const hideCatalog = ui.button('Hide Catalog')
    if (hideCatalog) {
      await userEvent.click(hideCatalog)
      await nextFrames(3)
    }
    await userEvent.click(ui.container.querySelector<HTMLElement>('[data-flow-node="end"]')!)
    if (ui.inspector() === null && ui.button('Show Inspector')) {
      await userEvent.click(ui.button('Show Inspector')!)
    }
    await waitUntil(() => ui.inspector()?.textContent?.includes('Missing sources') === true)

    const inspector = ui.inspector()!
    const inspectorRect = inspector.getBoundingClientRect()
    const removeBtn = [...inspector.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Remove from outputs',
    )!
    expect(removeBtn).toBeDefined()
    expect(removeBtn.getBoundingClientRect().right).toBeLessThanOrEqual(inspectorRect.right + 1)
    const row = removeBtn.parentElement!
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1)
    expect(Number.parseFloat(getComputedStyle(row).paddingTop)).toBeGreaterThanOrEqual(6)
    expect(Number.parseFloat(getComputedStyle(row).paddingBottom)).toBeGreaterThanOrEqual(6)
  })
})
