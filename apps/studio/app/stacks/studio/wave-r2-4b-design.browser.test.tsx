import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { parseStackSpec, type StackSpec } from '@tamesystems/rondo-stacks'
import { color } from '@tamesystems/rondo-ui'

import { AiCopilotDrawer } from './AiCopilotDrawer.tsx'
import { renderFlowMapView } from './FlowMapView.tsx'
import { StudioTopBar } from './StudioTopBar.tsx'
import { TemplateField } from './TemplateField.tsx'
import { VisualStudio } from './VisualStudio.tsx'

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

async function waitUntil(predicate: () => boolean, maxAttempts = 40): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (predicate()) {
      return
    }
    await nextFrames(2)
  }
}

const LONG_KEY = 'warehouseTransferOrderConfirmationReferenceNumberForAudit'

/** Lot QA app whose first card runs the two-step `disposeLot` transaction that writes F4108. */
function lotSpec(extraCards = 0): StackSpec {
  const button = (id: string, label: string, actions: unknown[]) => ({
    id,
    label,
    variant: 'secondary',
    actions,
  })
  const parsed = parseStackSpec({
    version: 1,
    meta: { id: 'r2-4b-browser', title: 'Lot QA', targets: ['e1', 'ignition'] },
    initialCard: 'queue',
    initialState: { branch: 'M30', [LONG_KEY]: 'TO-2026-000451-AUDIT-REFERENCE-NUMBER' },
    tags: { holdLamp: { label: 'QA hold lamp', mode: 'write', dataType: 'boolean' } },
    orchestrations: {
      loadExpiringLots: {
        name: 'ORCH_GET_EXPIRING_LOTS',
        label: 'Load expiring lots',
        mode: 'query',
        inputFormat: 'inputs',
        dataService: { targetName: 'F4108', targetType: 'table', maxPageSize: 25 },
      },
      updateLotStatus: {
        name: 'ORCH_UPDATE_LOT_STATUS',
        label: 'Update Lot Status (P4108)',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmMessage: 'Post the new lot status to P4108?',
        reconcileBinding: { bindingKey: 'loadExpiringLots' },
      },
    },
    resources: { lots: { binding: 'loadExpiringLots', params: {} } },
    transactions: {
      disposeLot: {
        label: 'Update Lot Status & Record QA Audit Note',
        steps: [
          {
            id: 'updateStatus',
            label: 'Update Lot Status',
            kind: 'orchestration',
            binding: 'updateLotStatus',
            inputs: {},
          },
        ],
      },
    },
    cards: [
      {
        id: 'queue',
        title: 'Expiring Lots & CoA',
        blocks: [
          {
            kind: 'actions',
            id: 'act-queue',
            buttons: [
              button('open', 'Open lot', [{ type: 'navigate', cardId: 'detail' }]),
              button('dispose', 'Update lot and attach note', [
                { type: 'runTransaction', transactionId: 'disposeLot', confirm: true },
              ]),
              button('lamp', 'Light hold lamp', [
                { type: 'writeTag', tag: 'holdLamp', value: true },
              ]),
              button('label', 'Print hold label', [
                {
                  type: 'printLabel',
                  label: 'QA hold label',
                  format: 'zpl',
                  zplTemplate: '^XA^XZ',
                },
              ]),
            ],
          },
          {
            kind: 'table',
            id: 'tbl',
            title: 'Lot expiration dates',
            rowsPath: 'lots',
            selectStateKey: 'selectedLot',
            columns: [{ key: 'F4108_LOTN', label: 'Lot #' }],
          },
        ],
      },
      {
        id: 'detail',
        title: 'Custom Lot Status & Audit Note',
        blocks: [
          {
            kind: 'actions',
            id: 'act-detail',
            buttons: [button('back', 'Back to queue', [{ type: 'navigate', cardId: 'queue' }])],
          },
        ],
      },
      ...Array.from({ length: extraCards }, (_, index) => ({
        id: `extra-${index}`,
        title: `Extra card ${index + 1}`,
        blocks: [],
      })),
    ],
  })
  if (!parsed.ok) {
    throw new Error(`Invalid test fixture: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mount(node: RemixNode, width = '100vw') {
  document.body.style.margin = '0'
  const container = document.createElement('div')
  Object.assign(container.style, {
    width,
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  cleanups.push(() => {
    root.dispose()
    container.remove()
  })
  return { container, root }
}

/** Resolves a design token to the colour Chromium actually paints for it. */
function paintedColor(host: HTMLElement, token: string): string {
  const probe = document.createElement('span')
  probe.style.color = token
  host.append(probe)
  const painted = getComputedStyle(probe).color
  probe.remove()
  return painted
}

function textRect(node: Node | null | undefined): DOMRect {
  const range = document.createRange()
  range.selectNodeContents(node!)
  return range.getBoundingClientRect()
}

const shown = (el: Element) => (el as HTMLElement).getBoundingClientRect().width > 1

function mountStudio(options: {
  readonly viewport?: 'e1'
  readonly focus?: boolean
}): ReturnType<typeof mount> {
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = {
    client,
    user: { userId: 'ATLAS_BA', environment: 'JDV920', role: '*ALL' },
  }
  return mount(
    <VisualStudio
      spec={lotSpec()}
      enterpriseOne={enterpriseOne}
      initialViewport={options.viewport}
      initialFocusMode={options.focus}
      onChange={() => undefined}
    />,
  )
}

const stripSpan = (container: HTMLElement, matches: RegExp) =>
  [...container.querySelectorAll<HTMLElement>('[data-studio-scenario-bar] span')].find((el) =>
    matches.test(el.textContent ?? ''),
  )

describe('R2-4b AT3: Focus mode shows the true 1000px E1 frame under one strip of chrome', () => {
  const topBar = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[aria-label="Toggle structure outline"]')!.parentElement!
      .parentElement!
  const focusStage = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-studio-focus-mode="true"]')
  const frameOf = (stage: HTMLElement) => stage.children[1]!.firstElementChild as HTMLElement

  it('renders the E1 frame at exactly 1000px with no stage padding at a 1000px viewport', async () => {
    await page.viewport(1000, 800)
    const { container } = mountStudio({ viewport: 'e1', focus: true })
    await waitUntil(() => stripSpan(container, /1000px/) !== undefined)
    const stage = focusStage(container)!
    const frame = frameOf(stage)
    expect(frame.getBoundingClientRect().width).toBe(1000)
    expect(getComputedStyle(frame).width).toBe('1000px')
    expect(getComputedStyle(frame).flex).toBe('0 0 1000px')
    expect(getComputedStyle(stage).padding).toBe('0px')
    await waitUntil(() => stripSpan(container, /^1000px E1$/) !== undefined)
    expect(stripSpan(container, /^1000px E1$/)).toBeDefined()
    expect(stripSpan(container, / \/ 1000px$/)).toBeUndefined()
  })

  it('keeps the frame at 1000px and scrolls the stage when the window is narrower', async () => {
    await page.viewport(900, 800)
    const { container } = mountStudio({ viewport: 'e1', focus: true })
    await waitUntil(() => stripSpan(container, /^1000px E1$/) !== undefined)
    const stage = focusStage(container)!
    expect(frameOf(stage).getBoundingClientRect().width).toBe(1000)
    expect(stage.scrollWidth).toBeGreaterThan(stage.clientWidth)
    expect(stripSpan(container, /^1000px E1$/)).toBeDefined()
  })

  it('collapses the card-tab and status rows into one strip of about 40px', async () => {
    await page.viewport(1000, 800)
    const { container, root } = mountStudio({ viewport: 'e1', focus: true })
    await waitUntil(() => stripSpan(container, /1000px/) !== undefined)
    const bar = topBar(container)
    const barRect = bar.getBoundingClientRect()
    expect(barRect.height).toBeGreaterThanOrEqual(32)
    expect(barRect.height).toBeLessThanOrEqual(44)
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
    const visible = [...bar.querySelectorAll('button')]
      .filter((el) => el.closest('details:not([open])') === null)
      .filter(shown)
    expect(visible.length).toBeGreaterThanOrEqual(8)
    for (const el of visible) {
      const rect = el.getBoundingClientRect()
      expect(rect.top).toBeGreaterThanOrEqual(barRect.top)
      expect(rect.bottom).toBeLessThanOrEqual(barRect.bottom)
      expect(rect.right).toBeLessThanOrEqual(barRect.right + 1)
    }
    // Both cards and the write warning stay on the strip.
    expect(bar.querySelectorAll('[data-drag-id^="card:"]')).toHaveLength(2)
    const writes = bar.querySelector<HTMLElement>('span[title="Draft · writes F4108"]')!
    expect(textRect(writes.lastElementChild).right).toBeLessThanOrEqual(
      writes.getBoundingClientRect().right,
    )
    expect(writes.getBoundingClientRect().right).toBeLessThanOrEqual(barRect.right)

    // Leaving Focus brings the status row and the stage padding back.
    await userEvent.click(
      [...container.querySelectorAll('button')].find(
        (el) => el.getAttribute('aria-label') === 'Exit focus true-size mode',
      )!,
    )
    root.flush()
    await nextFrames()
    expect(focusStage(container)).toBeNull()
    expect(topBar(container).getBoundingClientRect().height).toBeGreaterThan(60)
    expect(topBar(container).textContent).toContain(
      'E1 session · JDV920 · ATLAS_BA · *ALL · sample data',
    )
    expect(
      getComputedStyle(
        container.querySelector<HTMLElement>('[data-studio-scenario-bar]')!.parentElement!,
      ).paddingLeft,
    ).toBe('16px')
  })

  it('spaces the off-target readout icon 4px from its text', async () => {
    await page.viewport(1100, 800)
    const { container } = mountStudio({ viewport: 'e1' })
    await waitUntil(() => stripSpan(container, /^\d+ \/ 1000px$/) !== undefined)
    const off = stripSpan(container, /^\d+ \/ 1000px$/)!
    const icon = off.querySelector('svg')!
    const gap = textRect(off.lastChild).left - icon.getBoundingClientRect().right
    expect(gap).toBeGreaterThan(3)
    expect(gap).toBeLessThan(5)
  })
})

describe('R2-4b AT1: the card flow in real Chromium', () => {
  function flowMap(spec: StackSpec) {
    return mount(
      renderFlowMapView({
        spec,
        activeCardId: 'queue',
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
    )
  }

  it('paints the runTransaction write edge in the warning tone and names F4108', async () => {
    const { container } = flowMap(lotSpec())
    await nextFrames()
    const edge = [...container.querySelectorAll<HTMLElement>('article button')].find((el) =>
      el.textContent?.startsWith('Update lot and attach note'),
    )!
    expect(edge.textContent).toBe(
      'Update lot and attach noteUpdate Lot Status & Record QA Audit NoteWriteWrites F4108',
    )
    const badge = edge.querySelector<HTMLElement>('span[title="Write"]')!
    expect(getComputedStyle(badge).color).toBe(paintedColor(container, color.warning))
    expect(badge.querySelector('svg')!.getBoundingClientRect().width).toBeGreaterThan(8)
    const chip = [...edge.querySelectorAll('span')].find((el) => el.textContent === 'Writes F4108')!
    expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(
      edge.getBoundingClientRect().right,
    )
    const plc = container.querySelector<HTMLElement>('span[title="PLC write"]')!
    expect(getComputedStyle(plc).color).toBe(paintedColor(container, color.warning))
    expect(container.querySelector('span[title="ZPL"]')).not.toBeNull()
    expect(container.textContent).toContain('Connections & JDE calls (4)')
  })

  it('draws 220px nodes with 13px titles and 12px labels in a 160px diagram', async () => {
    const { container } = flowMap(lotSpec())
    await nextFrames()
    const svg = container.querySelector<SVGSVGElement>('svg[role="img"]')!
    expect(svg.getBoundingClientRect().height).toBe(160)
    const rects = [...svg.querySelectorAll('rect')]
    expect(rects).toHaveLength(2)
    for (const rect of rects) {
      expect(Math.round(rect.getBoundingClientRect().width)).toBe(220)
    }
    const title = svg.querySelector('g > rect + text')!
    expect(getComputedStyle(title).fontSize).toBe('13px')
    expect(title.getBoundingClientRect().height).toBeGreaterThanOrEqual(13)
    const label = svg.querySelector('g > path + text')!
    expect(getComputedStyle(label).fontSize).toBe('12px')
    // Every node title stays inside its node.
    for (const rect of rects) {
      const text = rect.nextElementSibling!.getBoundingClientRect()
      expect(text.left).toBeGreaterThanOrEqual(rect.getBoundingClientRect().left)
      expect(text.right).toBeLessThanOrEqual(rect.getBoundingClientRect().right)
    }
  })

  it('scrolls a long flow instead of shrinking its nodes', async () => {
    const { container } = flowMap(lotSpec(4))
    await nextFrames()
    const svg = container.querySelector<SVGSVGElement>('svg[role="img"]')!
    const rects = [...svg.querySelectorAll('rect')]
    expect(rects).toHaveLength(6)
    expect(Math.round(rects[0]!.getBoundingClientRect().width)).toBe(220)
    expect(getComputedStyle(svg.querySelector('g > rect + text')!).fontSize).toBe('13px')
    const wrap = svg.parentElement!
    expect(wrap.scrollWidth).toBeGreaterThan(wrap.clientWidth)
  })
})

describe('R2-4b AT2: the + Add menu trigger in real Chromium', () => {
  it('shows + Add as a pill without the native disclosure triangle', async () => {
    await page.viewport(1000, 800)
    const spec = lotSpec()
    const { container } = mount(
      <StudioTopBar
        spec={spec}
        cards={spec.cards}
        activeCardId="queue"
        outlineOpen={false}
        canUndo={false}
        canRedo={false}
        findings={[]}
        preflightOpen={false}
        onToggleOutline={() => undefined}
        onSelectCard={() => undefined}
        onAddCard={() => undefined}
        onAddJdeData={() => undefined}
        onUndo={() => undefined}
        onRedo={() => undefined}
        onTogglePreflight={() => undefined}
        onJumpFinding={() => undefined}
        onClosePreflight={() => undefined}
      />,
    )
    await nextFrames()
    const summary = container.querySelector<HTMLElement>('details > summary')!
    const style = getComputedStyle(summary)
    expect(style.listStyleType).toBe('none')
    expect(Number.parseFloat(style.borderTopLeftRadius)).toBeGreaterThanOrEqual(12)
    const padding = Number.parseFloat(style.paddingLeft)
    expect(padding).toBeGreaterThanOrEqual(6)
    // The label starts right after the padding: no marker box sits in front of it.
    const inset = textRect(summary).left - summary.getBoundingClientRect().left
    expect(inset).toBeLessThanOrEqual(padding + 1)

    await userEvent.click(summary)
    expect(container.querySelector<HTMLDetailsElement>('details')!.open).toBe(true)
  })
})

describe('R2-4b AT4: the variable picker in a 360px container', () => {
  it('stacks each option in two lines, wraps the whole token and has one scrollbar', async () => {
    const spec = lotSpec()
    const { container } = mount(
      <TemplateField
        id="r2-4b-browser-tpl"
        label="Prompt"
        spec={spec}
        previewState={spec.initialState}
        value=""
        onChange={() => undefined}
      />,
      '360px',
    )
    await userEvent.click(
      [...container.querySelectorAll('button')].find((el) =>
        el.textContent?.includes('Variables'),
      )!,
    )
    await nextFrames()
    const list = container.querySelector<HTMLElement>('[role="listbox"]')!
    const popover = list.parentElement!
    const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options.length).toBeGreaterThanOrEqual(3)
    for (const option of options) {
      const head = option.firstElementChild as HTMLElement
      const token = option.querySelector('code')!
      expect(token.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        head.getBoundingClientRect().bottom - 1,
      )
      expect(token.scrollWidth).toBeLessThanOrEqual(token.clientWidth + 1)
      expect(getComputedStyle(token).overflowWrap).toBe('anywhere')
      expect(option.scrollWidth).toBeLessThanOrEqual(option.clientWidth)
      expect(token.getBoundingClientRect().right).toBeLessThanOrEqual(
        option.getBoundingClientRect().right,
      )
    }

    // A token wider than the picker wraps onto more lines instead of being cut off.
    const long = options.find((el) => el.textContent?.includes(`{{${LONG_KEY}}}`))!
    const longToken = long.querySelector('code')!
    expect(longToken.textContent).toBe(`{{${LONG_KEY}}}`)
    const lineHeight = options
      .find((el) => el.textContent?.includes('{{branch}}'))!
      .querySelector('code')!
      .getBoundingClientRect().height
    expect(longToken.getBoundingClientRect().height).toBeGreaterThan(lineHeight * 1.5)

    // The sample value sits on the label line, bare and capped at 140px.
    const preview = long.querySelector<HTMLElement>('span[title^="TO-2026"]')!
    expect(preview.textContent).toBe(preview.title)
    expect(preview.textContent?.startsWith('TO-2026-000451-AUDIT')).toBe(true)
    expect(getComputedStyle(preview).maxWidth).toBe('140px')
    expect(preview.getBoundingClientRect().width).toBeLessThanOrEqual(140)
    expect(preview.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      longToken.getBoundingClientRect().top + 1,
    )
    expect(list.textContent).not.toContain('Sample:')

    // A provenance badge shares the label line.
    const badge = [...list.querySelectorAll<HTMLElement>('[role="option"] span')].find(
      (el) => el.textContent === 'JDE' || el.textContent === 'Inferred',
    )!
    expect(badge.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      badge.closest('[role="option"]')!.querySelector('code')!.getBoundingClientRect().top + 1,
    )

    // One vertical scrollbar, on the list; nothing scrolls sideways.
    const popoverRect = popover.getBoundingClientRect()
    expect(popoverRect.left).toBeGreaterThanOrEqual(0)
    expect(popoverRect.right).toBeLessThanOrEqual(360)
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth)
    const scrollers = [popover, ...popover.querySelectorAll<HTMLElement>('*')].filter((el) => {
      const style = getComputedStyle(el)
      const scrollsY = /auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight
      const scrollsX = /auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth
      return scrollsY || scrollsX
    })
    expect(scrollers).toEqual([list])
    expect(getComputedStyle(list).scrollbarWidth).toBe('thin')
  })
})

describe('R2-4b AT5: Outline tools and Co-Pilot in real Chromium', () => {
  const footerOf = (container: HTMLElement) =>
    container.querySelector('aside[aria-label="Stack outline and resources"]')!
      .lastElementChild as HTMLElement

  it('collapses the outline tools to one row of 5 icon buttons at 820px tall and below', async () => {
    await page.viewport(1280, 820)
    const { container } = mountStudio({})
    await nextFrames()
    const footer = footerOf(container)
    const visible = [...footer.querySelectorAll<HTMLElement>('button')].filter(shown)
    expect(visible.map((el) => el.getAttribute('title'))).toEqual([
      'Stack settings & targets',
      'Publish to Rondo Player',
      'Check read-only calls',
      'Saved snapshots',
      'AI Co-Pilot',
    ])
    const tops = new Set(visible.map((el) => Math.round(el.getBoundingClientRect().top)))
    expect(tops.size).toBe(1)
    for (const el of visible) {
      const rect = el.getBoundingClientRect()
      expect(rect.width).toBeLessThanOrEqual(36)
      expect(rect.width).toBeGreaterThanOrEqual(24)
      expect(el.querySelector('svg')!.getBoundingClientRect().width).toBeGreaterThan(8)
      // The name stays in the accessibility tree while only the icon shows.
      expect(el.textContent).toBe(el.getAttribute('title'))
      expect(el.querySelector('span')!.getBoundingClientRect().width).toBeLessThanOrEqual(1)
    }
    expect(footer.getBoundingClientRect().height).toBeLessThanOrEqual(48)
    expect(shown(footer.firstElementChild!)).toBe(false)
  })

  it('lists every outline tool with its label above 820px tall', async () => {
    await page.viewport(1280, 821)
    const { container } = mountStudio({})
    await nextFrames()
    const footer = footerOf(container)
    expect(footer.firstElementChild!.textContent).toBe('App tools')
    expect(shown(footer.firstElementChild!)).toBe(true)
    const visible = [...footer.querySelectorAll<HTMLElement>('button')].filter(shown)
    expect(visible.map((el) => el.textContent)).toEqual([
      'Stack settings & targets',
      'Publish to Rondo Player',
      'Add JDE table / view',
      'Check read-only calls',
      'Saved snapshots',
      'AI Co-Pilot',
      'Copy prompt',
      'Paste AI changes',
    ])
    const check = visible[3]!
    expect(check.querySelector('span')!.getBoundingClientRect().width).toBeGreaterThan(80)
    expect(footer.getBoundingClientRect().height).toBeGreaterThan(150)
  })

  it('shows the Co-Pilot context as an inline chip, not a boxed strip', async () => {
    const spec = lotSpec()
    mount(
      <AiCopilotDrawer
        spec={spec}
        selection={{ kind: 'card', cardId: 'queue' }}
        onApplySpec={() => undefined}
        onInspectInPatchModal={() => undefined}
        onClose={() => undefined}
      />,
    )
    await nextFrames()
    const scope = document.body.querySelector<HTMLElement>('[data-copilot-scope="true"]')!
    const style = getComputedStyle(scope)
    expect(style.borderTopWidth).toBe('0px')
    expect(style.paddingLeft).toBe('0px')
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)')
    const chip = scope.firstElementChild as HTMLElement
    expect(chip.textContent).toBe('Card: Expiring Lots & CoA')
    expect(scope.getBoundingClientRect().height).toBe(chip.getBoundingClientRect().height)
  })
})
