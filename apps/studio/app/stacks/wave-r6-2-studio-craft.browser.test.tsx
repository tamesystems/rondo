import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import {
  HELD_ORDERS_STACK,
  LOT_TRANSFER_STACK,
  parseStackSpec,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { renderFlowMapView } from './studio/FlowMapView.tsx'
import { STACK_TEMPLATES } from './templates.ts'

const OFFLINE_NOTE =
  'Device is offline — this write queues locally and will not be sent to JD Edwards until you reconnect.'

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  localStorage.clear()
  await page.viewport(1280, 800)
})

function nextFrames(count = 6): Promise<void> {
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

function mount(node: RemixNode) {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.width = '100vw'
  document.body.append(host)
  const root = createRoot(host)
  root.render(node)
  root.flush()
  cleanups.push(() => {
    root.dispose()
    host.remove()
  })
  return { host, root }
}

function mountWorkbench(
  spec: StackSpec,
  props: Partial<Parameters<typeof StacksWorkbenchApp>[0]['props']>,
) {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({ version: 1, selectedId: spec.meta.id, catalog: [spec] }),
  )
  return mount(
    <StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('ATLAS_BA')} {...props} />,
  )
}

function templateSpec(titleIncludes: string): StackSpec {
  const spec = STACK_TEMPLATES.map((template) => template.build(new Set())).find((built) =>
    built.meta.title.includes(titleIncludes),
  )
  if (!spec) {
    throw new Error(`Template "${titleIncludes}" not found`)
  }
  return spec
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
  if (!found) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

function within(inner: DOMRect, outer: DOMRect): boolean {
  return (
    inner.left >= outer.left - 0.5 &&
    inner.right <= outer.right + 0.5 &&
    inner.top >= outer.top - 0.5 &&
    inner.bottom <= outer.bottom + 0.5
  )
}

function overlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

async function openHandheld() {
  await page.viewport(1000, 760)
  const view = mountWorkbench(LOT_TRANSFER_STACK, {
    initialMode: 'run',
    initialPreview: 'handheld',
  })
  await nextFrames()
  const device = view.host.querySelector<HTMLElement>('[data-e1-viewport="handheld"]')!
  const screen = device.parentElement!
  const bezel = screen.parentElement!.parentElement!
  const sidebar = view.host.querySelector<HTMLElement>(
    'aside[aria-label="Android handheld simulator controls"]',
  )!
  async function fillAndPost() {
    for (const [id, value] of [
      ['lot', 'LOT-2601'],
      ['item', 'ITEM-4012'],
      ['from', 'LOC-A01'],
      ['to', 'LOC-B02'],
      ['quantity', '5'],
    ] as const) {
      await userEvent.fill(device.querySelector<HTMLInputElement>(`#${id}`)!, value)
    }
    view.root.flush()
    await userEvent.click(buttonByText(device, 'Post transfer'))
    view.root.flush()
    await nextFrames()
    return screen.querySelector('dialog')!
  }
  return { ...view, device, screen, bezel, sidebar, fillAndPost }
}

describe('R6-2 AT1: the offline warning fits the handheld confirmation dialog', () => {
  it('shows the whole warning above the write details at handheld width', async () => {
    const run = await openHandheld()
    await userEvent.click(buttonByText(run.sidebar, 'Simulate Offline Queue'))
    run.root.flush()
    const dialog = await run.fillAndPost()
    const note = dialog.querySelector<HTMLElement>('section[aria-label="Offline status"]')
    expect(note?.textContent).toBe(OFFLINE_NOTE)
    expect(note!.checkVisibility()).toBe(true)
    expect(dialog.getBoundingClientRect().width).toBeLessThanOrEqual(340)
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth)
    expect(within(note!.getBoundingClientRect(), dialog.getBoundingClientRect())).toBe(true)
    expect(note!.scrollWidth).toBeLessThanOrEqual(note!.clientWidth)
    const context = dialog.querySelector('[aria-label="Target environment and user"]')!
    expect(note!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      context.getBoundingClientRect().top,
    )
    const confirm = buttonByText(dialog, 'Post transfer')
    expect(within(confirm.getBoundingClientRect(), dialog.getBoundingClientRect())).toBe(true)
  })
})

describe('R6-2 AT2: the handheld screen starts under its title, with Activity beside the device', () => {
  it('puts the notice, then the form, straight under the title and Activity in the simulator panel', async () => {
    const run = await openHandheld()
    const dialog = await run.fillAndPost()
    await userEvent.click(buttonByText(dialog, 'Post transfer'))
    await vi.waitFor(() => {
      run.root.flush()
      expect(run.device.querySelector('[role="status"]')?.textContent).toContain(
        'Post transfer succeeded',
      )
    })
    await nextFrames()

    const inBezel = [...run.bezel.querySelectorAll('button')].filter((el) =>
      el.textContent?.trim().startsWith('Activity ('),
    )
    expect(inBezel).toEqual([])
    const activity = buttonByText(run.sidebar, 'Activity (1)')
    expect(within(activity.getBoundingClientRect(), run.sidebar.getBoundingClientRect())).toBe(true)
    expect(overlap(activity.getBoundingClientRect(), run.bezel.getBoundingClientRect())).toBe(false)
    expect(activity.getBoundingClientRect().height).toBeGreaterThanOrEqual(24)

    // The screen draws at 90%: 16px here is under 18 CSS px between the title rule and the notice.
    const title = run.screen.firstElementChild!
    const notice = run.device.querySelector<HTMLElement>('[role="status"]')!
    const gapToNotice = notice.getBoundingClientRect().top - title.getBoundingClientRect().bottom
    expect(gapToNotice).toBeGreaterThanOrEqual(0)
    expect(gapToNotice).toBeLessThanOrEqual(16)

    await userEvent.click(buttonByText(notice, 'Dismiss'))
    run.root.flush()
    await nextFrames()
    const firstField = run.device.querySelector<HTMLElement>('label[for="lot"]')!
    const gapToForm = firstField.getBoundingClientRect().top - title.getBoundingClientRect().bottom
    expect(gapToForm).toBeGreaterThanOrEqual(0)
    expect(gapToForm).toBeLessThanOrEqual(16)

    await userEvent.click(activity)
    run.root.flush()
    await nextFrames()
    // The log opens on the device screen, inside the bezel.
    const log = run.screen.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Session activity log"]',
    )!
    expect(log.checkVisibility()).toBe(true)
    expect(log.textContent).toContain('ORCH_InventoryTransfer')
    expect(within(log.getBoundingClientRect(), run.bezel.getBoundingClientRect())).toBe(true)
  })
})

describe('R6-2 AT3: the app picker shows the whole P4108 app name at 1000px', () => {
  const BRIEF_SPEC: StackSpec = {
    ...LOT_TRANSFER_STACK,
    meta: { ...LOT_TRANSFER_STACK.meta, title: 'Lot / Serial Inventory (P4108)' },
  }

  for (const [name, spec] of [
    ['Lot / Serial Inventory (P4108)', () => BRIEF_SPEC],
    ['Lot Expiration & QA Hold Workbench (P4108)', () => templateSpec('(P4108)')],
  ] as const) {
    for (const mode of ['design', 'run'] as const) {
      it(`shows "${name}" whole on one toolbar row in ${mode} mode`, async () => {
        await page.viewport(1000, 760)
        const { host } = mountWorkbench(spec(), { initialMode: mode })
        await nextFrames()
        const picker = host.querySelector<HTMLSelectElement>('#stack-picker')!
        const shown = picker.querySelector<HTMLElement>('selectedcontent')!
        expect(shown.textContent).toBe(name)
        const text = document.createRange()
        text.selectNodeContents(shown)
        // The label is as wide as its own text needs: nothing is cut off, P4108 included.
        expect(text.getBoundingClientRect().width).toBeLessThanOrEqual(shown.clientWidth)
        expect(within(text.getBoundingClientRect(), picker.getBoundingClientRect())).toBe(true)

        const tabs = host.querySelector<HTMLElement>(
          '[role="tablist"][aria-label="Active Stack view"]',
        )!
        const toolbar = tabs.parentElement!
        const groups = [...toolbar.children] as HTMLElement[]
        const top = groups[0]!.getBoundingClientRect().top
        for (const group of groups) {
          expect(Math.abs(group.getBoundingClientRect().top - top)).toBeLessThan(8)
          expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth)
          expect(within(group.getBoundingClientRect(), toolbar.getBoundingClientRect())).toBe(true)
        }
        expect(toolbar.getBoundingClientRect().height).toBeLessThanOrEqual(48)
        const exportButton = buttonByText(toolbar, 'Export / Deploy')
        expect(exportButton.scrollWidth).toBeLessThanOrEqual(exportButton.clientWidth)
        expect(within(exportButton.getBoundingClientRect(), toolbar.getBoundingClientRect())).toBe(
          true,
        )
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1000)
      })
    }
  }
})

describe('R6-2 AT4: the flow diagram uses the canvas width and keeps every label clear', () => {
  async function flowDiagram(spec: StackSpec) {
    await page.viewport(1000, 760)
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
    await nextFrames()
    const svg = host.querySelector<SVGSVGElement>(
      'svg[aria-label="Card workflow transitions diagram"]',
    )!
    const nodes = [...svg.querySelectorAll<SVGRectElement>('g > rect')].map((rect) => ({
      box: rect.getBoundingClientRect(),
      title: rect.nextElementSibling as SVGTextElement,
    }))
    const edges = [...svg.querySelectorAll<SVGPathElement>('g > path[marker-end]')].map((path) => ({
      path,
      label: path.nextElementSibling as SVGTextElement,
      full: path.parentElement!.querySelector('title')!.textContent,
    }))
    return { host, svg, nodes, edges }
  }

  /** Points along a connector, in page coordinates. */
  function pointsAlong(path: SVGPathElement): DOMPoint[] {
    const matrix = path.getScreenCTM()!
    const length = path.getTotalLength()
    return Array.from({ length: 81 }, (_, step) =>
      path.getPointAtLength((length * step) / 80).matrixTransform(matrix),
    )
  }

  /** Every title whole inside its card, every label whole, inside the diagram and clear of the rest. */
  function expectWholeAndClear(spec: StackSpec, diagram: Awaited<ReturnType<typeof flowDiagram>>) {
    const { svg, nodes, edges } = diagram
    const frame = svg.getBoundingClientRect()
    expect(nodes).toHaveLength(spec.cards.length)
    expect(edges.length).toBeGreaterThan(0)
    // Drawn at its natural size: 13px titles and 12px labels, not a scaled-down picture.
    expect(getComputedStyle(nodes[0]!.title).fontSize).toBe('13px')
    expect(getComputedStyle(edges[0]!.label).fontSize).toBe('12px')
    expect(svg.getScreenCTM()!.a).toBeCloseTo(1, 3)

    for (const [index, node] of nodes.entries()) {
      const title = node.title.getBoundingClientRect()
      expect(node.title.textContent?.replaceAll(/\s+/g, ' ')).toBe(
        `${index + 1}. ${spec.cards[index]!.title}`,
      )
      expect(within(title, node.box)).toBe(true)
      // The title keeps clear air inside its box.
      expect(title.left - node.box.left).toBeGreaterThanOrEqual(8)
      expect(node.box.right - title.right).toBeGreaterThanOrEqual(8)
      expect(title.top - node.box.top).toBeGreaterThanOrEqual(6)
      expect(node.box.bottom - title.bottom).toBeGreaterThanOrEqual(6)
    }
    for (const edge of edges) {
      const label = edge.label.getBoundingClientRect()
      expect(edge.label.textContent).toBe(edge.full)
      expect(within(label, frame)).toBe(true)
      for (const node of nodes) {
        expect(overlap(label, node.box)).toBe(false)
      }
      for (const other of edges) {
        if (other === edge) {
          continue
        }
        expect(overlap(label, other.label.getBoundingClientRect())).toBe(false)
        // No other connector runs through this label.
        const crossing = pointsAlong(other.path).filter(
          (point) =>
            point.x > label.left + 1 &&
            point.x < label.right - 1 &&
            point.y > label.top + 2 &&
            point.y < label.bottom - 2,
        )
        expect(crossing).toEqual([])
      }
    }
  }

  for (const titleIncludes of ['(P4108)', 'Cycle Count Launch', 'Customer Onboarding']) {
    it(`draws the ${titleIncludes} flow with whole, separate labels and no sideways scroll`, async () => {
      const spec = templateSpec(titleIncludes)
      const diagram = await flowDiagram(spec)
      expectWholeAndClear(spec, diagram)
      const wrap = diagram.svg.parentElement!
      expect(wrap.scrollWidth).toBeLessThanOrEqual(wrap.clientWidth)
    })
  }

  it('wraps a long card title and gives a transition that skips a card its own lane', async () => {
    const navigate = (id: string, label: string, cardId: string) => ({
      id,
      label,
      variant: 'secondary',
      actions: [{ type: 'navigate', cardId }],
    })
    const parsed = parseStackSpec({
      version: 1,
      meta: { id: 'r6-2-skip', title: 'Supplier receiving' },
      initialCard: 'receive',
      initialState: {},
      orchestrations: {},
      cards: [
        {
          id: 'receive',
          title: 'Receive',
          blocks: [
            {
              kind: 'actions',
              id: 'act-receive',
              buttons: [
                navigate('open', 'Open the certificate review', 'review'),
                navigate('skip', 'Skip straight to the confirmation', 'confirm'),
              ],
            },
          ],
        },
        {
          id: 'review',
          title: 'Review the supplier certificate of analysis and the quality hold',
          blocks: [
            {
              kind: 'actions',
              id: 'act-review',
              buttons: [
                navigate('next', 'Continue', 'confirm'),
                navigate('back', 'Back to receiving', 'receive'),
              ],
            },
          ],
        },
        {
          id: 'confirm',
          title: 'Confirm',
          blocks: [
            {
              kind: 'actions',
              id: 'act-confirm',
              buttons: [
                navigate('restart', 'Start over', 'receive'),
                navigate('return', 'Back to review', 'review'),
              ],
            },
          ],
        },
      ],
    })
    if (!parsed.ok) {
      throw new Error(`Invalid test fixture: ${parsed.errors.join(', ')}`)
    }
    const diagram = await flowDiagram(parsed.spec)
    expectWholeAndClear(parsed.spec, diagram)

    // The long title takes two lines, and every card grows with it.
    expect(diagram.nodes[1]!.title.querySelectorAll('tspan')).toHaveLength(2)
    expect(diagram.nodes[1]!.title.getBoundingClientRect().height).toBeGreaterThan(26)
    for (const node of diagram.nodes) {
      expect(node.box.height).toBe(diagram.nodes[1]!.box.height)
      expect(node.box.height).toBeGreaterThan(44)
    }
    const labelBox = (full: string) =>
      diagram.edges.find((edge) => edge.full === full)!.label.getBoundingClientRect()
    // Neighbouring steps share the lane nearest the cards; the transitions that skip a card arc outside them.
    expect(labelBox('Open the certificate review').top).toBe(labelBox('Continue').top)
    expect(labelBox('Skip straight to the confirmation').bottom).toBeLessThanOrEqual(
      labelBox('Continue').top,
    )
    expect(labelBox('Back to receiving').top).toBe(labelBox('Back to review').top)
    expect(labelBox('Start over').top).toBeGreaterThanOrEqual(labelBox('Back to review').bottom)
    expect(labelBox('Start over').bottom).toBeLessThanOrEqual(
      diagram.svg.getBoundingClientRect().bottom,
    )
  })

  it('spreads a two-card flow over the canvas instead of a 490px island', async () => {
    const { svg, nodes } = await flowDiagram(templateSpec('(P4108)'))
    const frame = svg.getBoundingClientRect()
    expect(frame.width).toBeGreaterThanOrEqual(880)
    const used = nodes[1]!.box.right - nodes[0]!.box.left
    expect(used).toBeGreaterThanOrEqual(640)
    expect(used).toBeLessThanOrEqual(frame.width)
    expect(nodes[0]!.box.width).toBeGreaterThan(220)
    // The diagram sits centred in its panel.
    const left = nodes[0]!.box.left - frame.left
    const right = frame.right - nodes[1]!.box.right
    expect(Math.abs(left - right)).toBeLessThanOrEqual(2)
  })

  it('wraps a card description without stranding its last word', async () => {
    await page.viewport(1000, 760)
    const { host } = mount(
      renderFlowMapView({
        spec: HELD_ORDERS_STACK,
        activeCardId: HELD_ORDERS_STACK.initialCard,
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
    )
    await nextFrames()
    const description = [...host.querySelectorAll<HTMLElement>('article p')].find((el) =>
      el.textContent?.startsWith('Verify the order details'),
    )!
    const textNode = description.firstChild as Text
    const whole = document.createRange()
    whole.selectNodeContents(description)
    description.style.whiteSpace = 'nowrap'
    const oneLine = whole.getBoundingClientRect().width
    description.style.whiteSpace = ''
    // 8px too narrow for one line: a greedy break would leave "Edwards." alone on the second.
    description.style.width = `${oneLine - 8}px`
    await nextFrames()
    const words = [...textNode.data.matchAll(/\S+/g)]
    const lineTop = (word: RegExpMatchArray) => {
      const range = document.createRange()
      const start = word.index ?? 0
      range.setStart(textNode, start)
      range.setEnd(textNode, start + word[0].length)
      return Math.round(range.getBoundingClientRect().top)
    }
    const tops = words.map(lineTop)
    expect(new Set(tops).size).toBe(2)
    expect(tops.at(-2)).toBe(tops.at(-1))
  })
})
