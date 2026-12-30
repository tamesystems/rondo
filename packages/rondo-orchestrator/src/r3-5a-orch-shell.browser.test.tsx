import { color, font } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import {
  analyzeOrchestrationGraph,
  createOfflineStudioWriteClient,
  viewOrchestrationDraft,
} from './core.ts'
import { FlowCanvas } from './FlowCanvas.tsx'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import { buildImpactMap } from './impact-map.ts'
import { renderImpactMap } from './ImpactMapView.tsx'
import { createOfflineStudioClient, openWorkbenchDoc } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import type { StepKey } from './step-index.ts'
import type { StudioReadClient } from './studio-client.ts'
import { openTestOrchestration, testTicket } from './testing.ts'
import { pushWorkbenchPatches } from './workbench-doc.ts'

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

async function waitUntil(predicate: () => boolean, maxAttempts = 60): Promise<void> {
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

function mount(node: RemixNode, style: Partial<CSSStyleDeclaration> = {}): HTMLElement {
  document.body.style.margin = '0'
  // The Studio app sets this family on the page; text is narrower in the browser's default serif.
  document.body.style.fontFamily = font.family
  const host = document.createElement('div')
  Object.assign(host.style, style)
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => root.dispose())
  root.render(node)
  root.flush()
  return host
}

type Lifecycle = Awaited<ReturnType<StudioReadClient['getSingleUdo']>>['lifecycle']

const STEP_TYPES = ['Connector', 'Notification', 'FormRequest', 'DataRequest'] as const
const STEP_UDOS = ['CONN_SyntheticHook', 'NTF_SyntheticStep', 'SREQ_SyntheticForm'] as const

/** A live JDV920 session whose orchestrations call long-named components and carry lint warnings. */
function busyClient(lifecycle: Lifecycle, stepCount: number): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    mode: 'live',
    environment: 'JDV920',
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      return {
        ...single,
        lifecycle,
        description: 'Synthetic branched flow.',
        metaData: {
          name: single.name,
          description: 'Synthetic branched flow.',
          orchestrationSteps: Array.from({ length: stepCount }, (_, index) => ({
            id: `s${index}`,
            name: `Synthetic step ${index + 1}`,
            type: STEP_TYPES[index % STEP_TYPES.length],
            omwObjectName: `${STEP_UDOS[index % STEP_UDOS.length]}_s15-r${index}`,
            description: `Synthetic step ${index + 1}.`,
            transformations: [],
          })),
        },
      }
    },
    // Draft dependencies raise one lint warning each, which widens the Diff & Source tab.
    async getDependencies(...args) {
      const dependencies = await base.getDependencies(...args)
      return dependencies.map((dependency, index) => ({
        ...dependency,
        lifecycle: 'draft' as const,
        name: `${STEP_UDOS[index % STEP_UDOS.length]}_s15-r${index}`,
        description: 'Synthetic component.',
      }))
    },
  }
}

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

/** The Studio app's own header and mode bar above the Orchestrator at 1000×760, and its 9px side inset. */
const APP_CHROME = { top: 106, inset: 9 } as const

interface MountOptions {
  readonly client?: StudioReadClient
  readonly live?: boolean
  readonly appChrome?: boolean
}

async function mountStudio(width: number, height: number, options: MountOptions = {}) {
  await page.viewport(width, height)
  const top = options.appChrome === true ? APP_CHROME.top : 0
  const inset = options.appChrome === true ? APP_CHROME.inset : 0
  const container = mount(
    options.live === true ? (
      <OrchestratorStudio
        studioClient={options.client ?? sharedClient()}
        studioWriteClient={createOfflineStudioWriteClient('JDV920')}
      />
    ) : (
      <OrchestratorStudio studioClient={options.client ?? createOfflineStudioClient()} />
    ),
    {
      width: `calc(100vw - ${inset * 2}px)`,
      height: `calc(100vh - ${top}px)`,
      margin: `${top}px ${inset}px 0`,
      display: 'flex',
      flexDirection: 'column',
      boxSizing: 'border-box',
    },
  )
  const all = <T extends HTMLElement = HTMLElement>(selector: string) =>
    Array.from(container.querySelectorAll<T>(selector))
  const subBar = () => container.querySelector<HTMLElement>('section > header')!.children[1]!
  const button = (label: string) =>
    all<HTMLButtonElement>('button').find(
      (node) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label,
    )
  const inspector = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')
  const chips = () =>
    all<HTMLButtonElement>('section > header button').filter((node) =>
      /^(Writes|Reads|Calls)/.test(node.textContent ?? ''),
    )
  const overflowChip = () =>
    all<HTMLButtonElement>('section > header button').find((node) =>
      /^\+\d+$/.test(node.textContent?.trim() ?? ''),
    )
  await waitUntil(
    () =>
      container.querySelector('[data-flow-node="start"], [data-component-editor-surface]') !== null,
  )
  await nextFrames(4)
  return { container, all, subBar, button, inspector, chips, overflowChip }
}

type Studio = Awaited<ReturnType<typeof mountStudio>>

/** Undo and Redo sit whole inside the visible sub-bar, which has nothing scrolled out of view. */
function expectUndoRedoVisible(ui: Studio): void {
  const bar = ui.subBar()
  const box = bar.getBoundingClientRect()
  expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
  for (const label of ['Undo', 'Redo']) {
    const control = ui.button(label)!
    expect(control, label).toBeDefined()
    const rect = control.getBoundingClientRect()
    expect(rect.width, label).toBeGreaterThan(20)
    expect(rect.left, label).toBeGreaterThanOrEqual(box.left)
    expect(rect.right, label).toBeLessThanOrEqual(box.right + 0.5)
    const hit = document.elementFromPoint(rect.right - 3, rect.top + rect.height / 2)
    expect(control.contains(hit), `${label} is hit-testable at its right edge`).toBe(true)
  }
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
}

function resolvedColor(scope: Element, token: string): string {
  const probe = document.createElement('span')
  probe.style.color = token
  scope.append(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  return value
}

describe('AT1 Undo and Redo stay on screen in a crowded sub-bar in Chromium', () => {
  it('keeps Undo and Redo whole at 1000px with warnings and long Calls chips, as icons', async () => {
    const ui = await mountStudio(1000, 760, {
      client: busyClient('reserved', 15),
      live: true,
      appChrome: true,
    })
    expect(ui.subBar().textContent).toMatch(/\d+ warnings/)
    expectUndoRedoVisible(ui)
    // Dense chrome drops the Undo and Redo words and keeps their names for assistive tech.
    for (const label of ['Undo', 'Redo']) {
      const control = ui.button(label)!
      expect(control.getAttribute('aria-label')).toBe(label)
      expect(control.getBoundingClientRect().width, label).toBeLessThan(36)
    }
    // Two 16-character names do not fit beside the warnings badge, so one shows and the rest fold into +N.
    expect(ui.chips().map((chip) => chip.textContent)).toEqual(['CallsCONN_SyntheticHook_s15-r0'])
    expect(ui.overflowChip()!.textContent).toBe('+3')
  })

  it('keeps Undo and Redo whole at 1440px with long Calls objects and Walkthrough (20)', async () => {
    const ui = await mountStudio(1440, 900, {
      client: busyClient('reserved', 20),
      live: true,
      appChrome: true,
    })
    expect(ui.button('Walkthrough (20)')).toBeDefined()
    expectUndoRedoVisible(ui)
    expect(ui.button('Undo')!.textContent).toBe('Undo')
    expect(ui.chips().map((chip) => chip.textContent)).toEqual([
      'CallsCONN_SyntheticHook_s15-r0',
      'CallsCONN_SyntheticHook_s15-r12',
    ])
    expect(ui.overflowChip()!.textContent).toBe('+3')
  })

  it('keeps three short chips at 1440px, where they fit', async () => {
    const ui = await mountStudio(1440, 900, { appChrome: true })
    expect(ui.chips().map((chip) => chip.textContent)).toEqual([
      'WritesP4113',
      'WritesF4111',
      'ReadsF41021',
    ])
    expect(ui.overflowChip()).toBeUndefined()
    expectUndoRedoVisible(ui)
  })

  it('greys a disabled Undo and shows the not-allowed cursor', async () => {
    const ui = await mountStudio(1440, 900)
    const undo = ui.button('Undo')!
    expect(undo.disabled).toBe(true)
    const style = getComputedStyle(undo)
    expect(style.color).toBe(resolvedColor(undo, color.textSecondary))
    expect(style.color).not.toBe(resolvedColor(undo, color.text))
    expect(style.cursor).toBe('not-allowed')
    await userEvent.hover(undo)
    await nextFrames(2)
    expect(getComputedStyle(undo).color).toBe(resolvedColor(undo, color.textSecondary))
  })

  it('shows a long object name in full on a 1440px component editor row', async () => {
    const ui = await mountStudio(1440, 900)
    await userEvent.selectOptions(ui.container.querySelector('#orch-component-type')!, 'connector')
    await waitUntil(() => ui.container.querySelector('[data-component-editor-surface]') !== null)
    await waitUntil(() => ui.chips().some((chip) => chip.textContent?.startsWith('Calls')))
    await nextFrames(3)
    const code = ui
      .chips()
      .map((chip) => chip.querySelector<HTMLElement>('code')!)
      .find((node) => (node.textContent ?? '').length > 16)!
    expect(code, 'a chip whose object name is longer than 16 characters').toBeDefined()
    expect(code.scrollWidth).toBeLessThanOrEqual(code.clientWidth)
    expect(getComputedStyle(code).maxWidth).toBe('none')
    expect(ui.subBar().scrollWidth).toBeLessThanOrEqual(ui.subBar().clientWidth)
  })

  it('keeps Undo and Redo visible and hit-testable and every visible header action named with content at 640px', async () => {
    for (const options of [
      { appChrome: true },
      { client: busyClient('reserved', 15), live: true, appChrome: true },
    ]) {
      const ui = await mountStudio(640, 760, options)
      expectUndoRedoVisible(ui)
      const headerButtons = ui.all<HTMLButtonElement>('section > header button').filter((btn) => {
        const rect = btn.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && getComputedStyle(btn).visibility !== 'hidden'
      })
      const headerRect = ui.container
        .querySelector<HTMLElement>('section > header')!
        .getBoundingClientRect()
      expect(headerButtons.length).toBeGreaterThan(0)
      for (const btn of headerButtons) {
        const rect = btn.getBoundingClientRect()
        expect(rect.left, `header button left bound: ${btn.outerHTML}`).toBeGreaterThanOrEqual(
          headerRect.left - 0.5,
        )
        expect(rect.right, `header button right bound: ${btn.outerHTML}`).toBeLessThanOrEqual(
          headerRect.right + 0.5,
        )
        const ariaLabel = btn.getAttribute('aria-label')?.trim() ?? ''
        const visibleText = Array.from(btn.childNodes)
          .filter((node) => {
            if (node.nodeType === Node.TEXT_NODE) {
              return (node.textContent?.trim() ?? '') !== ''
            }
            if (node instanceof HTMLElement) {
              return !node.hidden && getComputedStyle(node).display !== 'none'
            }
            return false
          })
          .map((node) => node.textContent?.trim() ?? '')
          .join(' ')
          .trim()
        const accessibleName = ariaLabel || visibleText
        expect(accessibleName, `header button accessible name: ${btn.outerHTML}`).not.toBe('')
        const icon = btn.querySelector('svg')
        const iconRect = icon?.getBoundingClientRect()
        const hasVisibleIcon = iconRect !== undefined && iconRect.width > 0 && iconRect.height > 0
        expect(
          visibleText.length > 0 || hasVisibleIcon,
          `header button "${accessibleName}" must not collapse to an empty square`,
        ).toBe(true)
        if (visibleText.length === 0) {
          expect(ariaLabel, `icon-only button requires aria-label`).not.toBe('')
          expect(hasVisibleIcon, `icon-only button "${ariaLabel}" requires visible icon`).toBe(true)
        }
      }
      // Clean up between sub-cases inside the same test.
      for (const fn of cleanups.splice(0)) {
        fn()
      }
      document.body.innerHTML = ''
    }
  })
})

describe('AT2 Reserve cues in read-only Shared state in Chromium', () => {
  it('folds the Reserve notice into the canvas toolbar so the first node starts within 32% at 1000×760', async () => {
    const ui = await mountStudio(1000, 760, { live: true, appChrome: true })
    await waitUntil(() => ui.container.querySelector('[data-env-mode="authoring"]') !== null)
    const inspectorCue = ui.inspector()!.textContent ?? ''
    await userEvent.click(ui.button('Hide Inspector')!)
    await waitUntil(() => ui.inspector() === null)
    await nextFrames(3)

    const start = ui.container.querySelector<HTMLElement>('[data-flow-node="start"]')!
    expect(start.getBoundingClientRect().top / window.innerHeight).toBeLessThanOrEqual(0.32)
    // Open, the inspector carried the cue and said the same thing about edits.
    expect(inspectorCue).toContain('Reserve this orchestration to make changes')
    expect(inspectorCue).toContain('Edits stay in a local draft')

    const notice = ui
      .all('main [role="status"]')
      .find((node) => node.textContent?.includes('Reserve this orchestration to make changes'))!
    expect(notice).toBeDefined()
    // The notice says what editing does meanwhile, so a live-looking Add Step is not a surprise.
    expect(notice.textContent).toContain('Edits stay in a local draft')
    expect(notice.scrollWidth).toBeLessThanOrEqual(notice.clientWidth)
    const reserve = Array.from(notice.querySelectorAll('button')).find(
      (node) => node.textContent?.trim() === 'Reserve',
    )!
    expect(reserve.getBoundingClientRect().right).toBeLessThanOrEqual(
      window.innerWidth - APP_CHROME.inset,
    )

    // One toolbar row: the notice shares the line with the step count and the zoom control.
    const zoom = ui.container.querySelector<HTMLElement>('[aria-label="Flow canvas zoom"]')!
    const [a, b] = [notice.getBoundingClientRect(), zoom.getBoundingClientRect()]
    expect(Math.max(a.top, b.top)).toBeLessThan(Math.min(a.bottom, b.bottom))

    await userEvent.click(reserve)
    await waitUntil(() => ui.container.querySelector('dialog, [role="dialog"]') !== null)
    expect(ui.container.querySelector('dialog, [role="dialog"]')?.textContent).toContain('Reserve')
  })

  it.each(['form_request', 'data_request', 'connection', 'workflow'])(
    'shows "Reserve this component to make changes" with Reserve under the Identity strip of a Shared %s',
    async (family) => {
      const ui = await mountStudio(1440, 900)
      await userEvent.selectOptions(ui.container.querySelector('#orch-component-type')!, family)
      await waitUntil(() => ui.container.querySelector('[data-component-editor-surface]') !== null)
      await nextFrames(3)
      const strip = ui.container.querySelector<HTMLElement>(
        'main [role="group"][aria-label="Identity"]',
      )!
      expect(strip.textContent).toContain('Shared')
      const notices = ui
        .all('main [role="status"]')
        .filter((node) => node.textContent?.includes('Reserve this component to make changes'))
      expect(notices, 'one Reserve notice').toHaveLength(1)
      const notice = notices[0]!
      const editor = ui.container.querySelector<HTMLElement>('[data-component-editor-surface]')!
      const box = notice.getBoundingClientRect()
      expect(box.top).toBeGreaterThanOrEqual(strip.getBoundingClientRect().bottom)
      expect(box.bottom).toBeLessThanOrEqual(editor.getBoundingClientRect().top)
      expect(box.height).toBeLessThanOrEqual(40)
      const reserve = Array.from(notice.querySelectorAll('button')).find(
        (node) => node.textContent?.trim() === 'Reserve',
      )!
      expect(reserve).toBeDefined()
      await userEvent.click(reserve)
      await waitUntil(() => ui.container.querySelector('dialog, [role="dialog"]') !== null)
      expect(ui.container.querySelector('dialog, [role="dialog"]')?.textContent).toContain(
        'Reserve',
      )
    },
  )
})

describe('AT3 inspector pane and narrow drawer in Chromium', () => {
  it.each(['start', 'end'])(
    'shows no horizontal scrollbar in the %s inspector when it scrolls vertically at 1440px',
    async (terminal) => {
      const ui = await mountStudio(1440, 620)
      ui.container.querySelector<HTMLElement>(`[data-flow-node="${terminal}"]`)!.click()
      await nextFrames(4)
      const pane = ui.inspector()!
      // The pane scrolls down here. This browser hides scrollbars, so the check is on what could show one:
      // a pane that cannot overflow sideways has no horizontal scrollbar whatever a child does.
      expect(pane.scrollHeight).toBeGreaterThan(pane.clientHeight)
      expect(getComputedStyle(pane).overflowX).toBe('hidden')
      expect(getComputedStyle(pane).overflowY).toBe('auto')
      expect(getComputedStyle(pane).minWidth).toBe('0px')
    },
  )

  it('names Start once in the 640px drawer', async () => {
    const ui = await mountStudio(640, 760)
    ui.container.querySelector<HTMLElement>('[data-flow-node="start"]')!.click()
    await nextFrames(3)
    await userEvent.click(ui.button('Show Inspector')!)
    await waitUntil(() => ui.inspector() !== null)
    const drawer = ui.inspector()!.closest<HTMLElement>('[role="dialog"]')!
    const headings = Array.from(drawer.querySelectorAll('h1, h2, h3')).filter(
      (heading) => heading.textContent?.trim() === 'Start',
    )
    expect(headings.map((heading) => heading.tagName)).toEqual(['H3'])
    expect(drawer.querySelector('aside header')).toBeNull()
    // The filter stays the first thing under the drawer title.
    expect(drawer.querySelector('aside input[type="search"], aside input')).not.toBeNull()
  })
})

describe('AT4 canvas toolbar in a narrow docked column in Chromium', () => {
  async function mountCanvas(width: number) {
    const doc = openTestOrchestration(
      {
        name: 'ORCH_Narrow',
        productCode: '41',
        inputs: Array.from({ length: 6 }, (_, index) => ({
          name: `Input${index}`,
          type: 'String',
        })),
        orchestrationSteps: [
          {
            id: 'rule',
            name: 'Route',
            type: 'Rule',
            trueActions: [{ id: 'a', name: 'Read', type: 'DataRequest', omwObjectName: 'SREQ_A' }],
            falseActions: [{ id: 'b', name: 'Post', type: 'FormRequest', omwObjectName: 'SREQ_B' }],
          },
        ],
      },
      'ORCH_Narrow',
    )
    const draft = viewOrchestrationDraft(doc)
    const host = mount(
      <FlowCanvas
        doc={draft}
        analysis={analyzeOrchestrationGraph(draft)}
        stepIndex={doc.stepIndex}
        captureDocumentTicket={() => testTicket(doc)}
      />,
      { width: `${width}px`, boxSizing: 'border-box' },
    )
    await nextFrames(4)
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Find a step"]')!
    const stats = Array.from(host.querySelectorAll<HTMLElement>('span[title^="Steps:"]'))[0]!
    const inputs = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((node) =>
      /^Inputs \(\d+\)$/.test(node.textContent?.trim() ?? ''),
    )!
    const zoom = host.querySelector<HTMLElement>('[aria-label="Flow canvas zoom"]')!
    const strip = zoom.parentElement!.parentElement!
    return { host, search, stats, inputs, zoom, strip }
  }

  const lineCount = (el: HTMLElement) => {
    const tops = new Set(Array.from(el.getClientRects(), (rect) => Math.round(rect.top)))
    return tops.size
  }

  it('keeps the stats and Inputs on one line each and a 96px search field at 300px', async () => {
    const ui = await mountCanvas(300)
    expect(ui.stats.textContent).toBe('3 steps · 2 paths')
    expect(lineCount(ui.stats)).toBe(1)
    expect(ui.stats.getBoundingClientRect().height).toBeLessThanOrEqual(20)
    expect(getComputedStyle(ui.stats).whiteSpace).toBe('nowrap')
    expect(getComputedStyle(ui.inputs).whiteSpace).toBe('nowrap')
    expect(ui.inputs.getBoundingClientRect().height).toBeLessThanOrEqual(26)
    expect(ui.search.getBoundingClientRect().width).toBeGreaterThanOrEqual(96)

    // Everything wraps inside the strip: nothing is clipped at its right edge.
    const box = ui.strip.getBoundingClientRect()
    expect(ui.strip.scrollWidth).toBeLessThanOrEqual(ui.strip.clientWidth)
    for (const control of [ui.stats, ui.inputs, ui.search, ui.zoom]) {
      const rect = control.getBoundingClientRect()
      expect(rect.left).toBeGreaterThanOrEqual(box.left)
      expect(rect.right).toBeLessThanOrEqual(box.right + 0.5)
    }
    // The zoom control drops to its own row below the stats.
    expect(ui.zoom.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      ui.stats.getBoundingClientRect().bottom,
    )
  })

  it('keeps one 26px toolbar row when the column is wide', async () => {
    const ui = await mountCanvas(900)
    const [stats, zoom] = [ui.stats.getBoundingClientRect(), ui.zoom.getBoundingClientRect()]
    expect(Math.max(stats.top, zoom.top)).toBeLessThan(Math.min(stats.bottom, zoom.bottom))
    expect(ui.strip.getBoundingClientRect().height).toBeLessThanOrEqual(28)
    expect(ui.search.getBoundingClientRect().width).toBeGreaterThanOrEqual(96)
  })
})

describe('AT5 impact write icon and Technical details disclosure in Chromium', () => {
  it('centres the write icon on its kind label', async () => {
    await page.viewport(1440, 800)
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Receipt',
        orchestrationSteps: [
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
    const map = buildImpactMap({
      doc,
      dependencies: [],
      usages: [],
      stepKeyOf: (step) => step.id as StepKey,
      focusKey: undefined,
    })!
    const host = mount(renderImpactMap({ map, onSelectStep: () => {} }))
    const nodes = Array.from(
      host.querySelectorAll<HTMLElement>('ul[aria-label="JD Edwards objects"] > li'),
    ).filter((node) => node.getBoundingClientRect().width > 0 && node.querySelector('svg'))
    expect(nodes.length).toBeGreaterThan(0)
    for (const node of nodes) {
      const icon = node.querySelector('svg')!.getBoundingClientRect()
      const kind = node.querySelector('svg')!.closest('span')!.parentElement!
      const label = document.createRange()
      label.selectNodeContents(kind.lastChild!)
      const text = label.getBoundingClientRect()
      // A grid item's inline-flex computes to flex.
      expect(getComputedStyle(kind).display).toBe('flex')
      expect(getComputedStyle(kind).alignItems).toBe('center')
      expect(
        Math.abs((icon.top + icon.bottom) / 2 - (text.top + text.bottom) / 2),
      ).toBeLessThanOrEqual(1)
    }
  })

  it('draws a chevron that turns when Technical details opens, with no native marker', async () => {
    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: {
        omwObjectName: 'ORC_ID',
        name: 'Order intake',
        description: 'Fixture',
        udoType: 'ORCH',
        productCode: '41',
        lifecycle: 'personal',
        metaData: { shortDesc: 'Old text', steps: [] },
        rawEnvelope: {},
      },
    })
    const doc = pushWorkbenchPatches(opened, [
      { op: 'set', path: ['shortDesc'], value: 'New text' },
    ])
    const host = mount(<OutgoingWireDiffDrawer doc={doc} open onClose={() => {}} />)
    await nextFrames(3)
    const summary = host.querySelector<HTMLElement>('details > summary')!
    expect(getComputedStyle(summary).display).not.toBe('list-item')
    const chevron = summary.querySelector<SVGElement>('svg')!
    expect(chevron).not.toBeNull()
    expect(getComputedStyle(chevron).transform).toBe('none')
    await userEvent.click(summary)
    await nextFrames(2)
    expect(summary.parentElement!.hasAttribute('open')).toBe(true)
    expect(getComputedStyle(chevron).transform).toBe('matrix(0, 1, -1, 0, 0, 0)')
  })
})
