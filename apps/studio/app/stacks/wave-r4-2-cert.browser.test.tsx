import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import {
  HELD_ORDERS_STACK,
  LINE_STAGING_STACK,
  LOT_TRANSFER_STACK,
  parseStackSpec,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { color } from '@tamesystems/rondo-ui'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'
import { renderFlowMapView } from './studio/FlowMapView.tsx'
import { StudioTopBar } from './studio/StudioTopBar.tsx'

const SESSION = 'E1 session · JDV920 · ATLAS_BA · *ALL · sample data'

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

function mount(node: RemixNode, width = '100vw') {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.width = width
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

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
  if (!found) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

function buttonByLabel(scope: ParentNode, label: string): HTMLButtonElement {
  const found = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!found) {
    throw new Error(`Button labelled "${label}" not found`)
  }
  return found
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

const topBar = (host: HTMLElement) =>
  buttonByLabel(host, 'Toggle structure outline').parentElement!.parentElement!
const inspectorToggle = (bar: HTMLElement) =>
  bar.querySelector<HTMLButtonElement>('button[data-studio-inspector-toggle="true"]')!
const centerY = (el: Element) => {
  const rect = el.getBoundingClientRect()
  return (rect.top + rect.bottom) / 2
}
const rightOf = (el: Element) => el.getBoundingClientRect().right

describe('R4-2 AT1: the Design sub-bar keeps Inspector on the controls row at 1000×760', () => {
  it('fits the session chip, history controls, preflight and Inspector on one row under 25% chrome', async () => {
    await page.viewport(1000, 760)
    const { host } = mountWorkbench(HELD_ORDERS_STACK, { initialMode: 'design' })
    await nextFrames()
    const bar = topBar(host)
    const inspector = inspectorToggle(bar)
    expect(inspector.textContent).toBe('Inspector')
    const controls = [
      bar.querySelector<HTMLElement>(`span[title="${SESSION}"]`)!,
      buttonByLabel(bar, 'Undo last change'),
      buttonByLabel(bar, 'Redo change'),
      bar.querySelector<HTMLElement>('button[aria-label^="Safety preflight"]')!,
    ]
    for (const control of controls) {
      expect(
        Math.abs(centerY(control) - centerY(inspector)),
        control.textContent,
      ).toBeLessThanOrEqual(6)
    }
    // Two rows: the cards, then every control. A third wrapped row would pass 100px.
    expect(bar.getBoundingClientRect().height).toBeGreaterThan(60)
    expect(bar.getBoundingClientRect().height).toBeLessThan(90)
    // Site header, workbench toolbar and this bar together stay under a quarter of the window.
    expect(bar.getBoundingClientRect().bottom).toBeLessThan(760 * 0.25)
    expect(rightOf(inspector)).toBeLessThanOrEqual(rightOf(bar))

    // The chip still says the whole session, including the sample-data qualifier.
    const chip = controls[0]!
    expect(chip.textContent).toBe(SESSION)
    const label = chip.lastElementChild as HTMLElement
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
    expect(host.querySelector('[data-studio-draft-status]')?.textContent).toBe(
      'Draft · saved in this browser',
    )
  })

  it('shortens a long session chip, keeping its title, before Inspector wraps', async () => {
    await page.viewport(1000, 760)
    const spec = HELD_ORDERS_STACK
    const { host } = mount(
      <StudioTopBar
        spec={spec}
        cards={spec.cards}
        activeCardId={spec.initialCard}
        outlineOpen={false}
        canUndo={false}
        canRedo={false}
        findings={[]}
        preflightOpen={false}
        connection={{
          userId: 'WAREHOUSE_SUPERVISOR_NORTH_01',
          environment: 'JPD920_PRODUCTION',
          role: 'WHSE_SUPERVISOR',
        }}
        draftStatusLabel="Draft · saved in this browser"
        inspectorOpen
        onToggleInspector={() => undefined}
        onOpenCommandPalette={() => undefined}
        onToggleOutline={() => undefined}
        onSelectCard={() => undefined}
        onAddCard={() => undefined}
        onUndo={() => undefined}
        onRedo={() => undefined}
        onTogglePreflight={() => undefined}
        onJumpFinding={() => undefined}
        onClosePreflight={() => undefined}
      />,
    )
    await nextFrames()
    const bar = topBar(host)
    const inspector = inspectorToggle(bar)
    const full =
      'E1 session · JPD920_PRODUCTION · WAREHOUSE_SUPERVISOR_NORTH_01 · WHSE_SUPERVISOR · sample data'
    const chip = bar.querySelector<HTMLElement>(`span[title="${full}"]`)!
    expect(chip.textContent).toBe(full)
    expect(Math.abs(centerY(chip) - centerY(inspector))).toBeLessThanOrEqual(6)
    expect(
      Math.abs(centerY(buttonByLabel(bar, 'Undo last change')) - centerY(inspector)),
    ).toBeLessThanOrEqual(6)
    expect(rightOf(inspector)).toBeLessThanOrEqual(rightOf(bar))
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
    // The chip gives way with an ellipsis; it never shrinks to nothing.
    const label = chip.lastElementChild as HTMLElement
    expect(label.scrollWidth).toBeGreaterThan(label.clientWidth)
    expect(chip.getBoundingClientRect().width).toBeGreaterThan(120)
  })
})

describe('R4-2 AT2: Focus mode at 1000×760 has no sideways overflow', () => {
  async function focusE1(): Promise<{ host: HTMLElement; stage: HTMLElement }> {
    await page.viewport(1000, 760)
    const { host } = mountWorkbench(HELD_ORDERS_STACK, { initialMode: 'design' })
    await nextFrames()
    await userEvent.click(buttonByText(host, 'E1 1000'))
    await userEvent.click(buttonByLabel(host, 'Focus true-size canvas mode'))
    await nextFrames()
    return { host, stage: host.querySelector<HTMLElement>('[data-studio-focus-mode="true"]')! }
  }

  it('keeps the 1000px frame and the selected card clear of the scrollbar gutter', async () => {
    const { stage } = await focusE1()
    expect(stage.scrollHeight).toBeGreaterThan(stage.clientHeight)
    // Headless Chromium hides scrollbars. A stable gutter claims the 15px that a classic
    // scrollbar takes on Windows and Linux whenever the stage scrolls down.
    stage.style.scrollbarGutter = 'stable'
    await nextFrames(2)
    expect(stage.clientWidth).toBe(1000)
    expect(stage.scrollWidth).toBeLessThanOrEqual(stage.clientWidth)
    const card = buttonByLabel(stage, 'Select card Held Orders')
    await userEvent.click(card)
    await nextFrames(2)
    expect(getComputedStyle(card).borderRightWidth).toBe('2px')
    expect(getComputedStyle(card).borderRightColor).toBe(paintedColor(stage, color.brandHover))
    const visibleRight = stage.getBoundingClientRect().left + stage.clientLeft + stage.clientWidth
    expect(rightOf(card)).toBeLessThanOrEqual(visibleRight)
    expect(rightOf(card)).toBeGreaterThan(900)
  })

  it('keeps Inspector whole on the one-strip bar', async () => {
    const { host } = await focusE1()
    const bar = topBar(host)
    const inspector = inspectorToggle(bar)
    expect(bar.getBoundingClientRect().height).toBeLessThanOrEqual(44)
    expect(rightOf(inspector)).toBeLessThanOrEqual(rightOf(bar))
    expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
    // Both cards stay on the strip; their labels shorten instead.
    expect(bar.querySelectorAll('[data-drag-id^="card:"]')).toHaveLength(2)
  })
})

describe('R4-2 AT3: Run mode is honest about sample data and offline in real Chromium', () => {
  const strip = (host: HTMLElement) =>
    host.querySelector<HTMLElement>('[aria-label="Run-mode simulator"]')!

  it.each([
    ['desktop', 1280, LOT_TRANSFER_STACK],
    ['handheld', 1280, LOT_TRANSFER_STACK],
    ['ignition', 1280, LINE_STAGING_STACK],
    ['handheld', 760, LOT_TRANSFER_STACK],
  ] as const)(
    'shows sample data without a green dot in the %s preview at %ipx wide',
    async (preview, width, spec) => {
      await page.viewport(width, 800)
      const { host } = mountWorkbench(spec, { initialMode: 'run', initialPreview: preview })
      await nextFrames()
      const title = [...strip(host).querySelectorAll<HTMLElement>('span')].find(
        (el) => el.textContent === 'E1 session · sample data',
      )!
      expect(title).toBeDefined()
      expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth)
      const dot = title.previousElementSibling as HTMLElement
      expect(dot.getAttribute('aria-hidden')).toBe('true')
      expect(getComputedStyle(dot).backgroundColor).not.toBe(paintedColor(host, color.successText))
      expect(strip(host).textContent).not.toContain('Live AIS')
    },
  )

  it('keeps Post transfer above the fold of the 360×640 frame with the offline notice on', async () => {
    const { host, root } = mountWorkbench(LOT_TRANSFER_STACK, {
      initialMode: 'run',
      initialPreview: 'handheld',
    })
    await nextFrames()
    const toggle = buttonByText(host, 'Simulate Offline Queue')
    const idleFill = getComputedStyle(toggle).backgroundColor
    await userEvent.click(toggle)
    root.flush()
    await nextFrames()

    // The active toggle is filled, but never in the danger colour.
    const active = buttonByText(host, 'Offline Queue Active')
    const fill = getComputedStyle(active).backgroundColor
    expect(fill).not.toBe(idleFill)
    expect(fill).not.toBe(getComputedStyle(buttonByText(host, 'Simulate Wi-Fi Drop')).color)
    expect(fill).not.toBe(paintedColor(host, color.danger))
    expect(fill).not.toBe(paintedColor(host, color.dangerText))

    const notice = host.querySelector<HTMLElement>('[data-handheld-offline-sim="true"]')!
    expect(notice.textContent).toBe('Offline · 0 queued')
    // The notice shares the title row at the top of the device screen.
    expect(notice.parentElement!.firstChild!.textContent).toBe('Lot transfer')
    expect(notice.getBoundingClientRect().top).toBeLessThan(
      notice.parentElement!.getBoundingClientRect().bottom,
    )
    const screen = notice.parentElement!.parentElement!
    expect(getComputedStyle(screen).width).toBe('360px')
    expect(getComputedStyle(screen).height).toBe('640px')
    // One line: the frame is drawn at 90%, so 36px on screen is a 40px notice.
    expect(notice.getBoundingClientRect().height).toBeLessThanOrEqual(36)

    const post = buttonByText(screen, 'Post transfer')
    const cue = [...screen.querySelectorAll('p')].find(
      (el) => el.textContent === 'Writes F4111 · you confirm',
    )!
    expect(cue).toBeDefined()
    const fold = screen.getBoundingClientRect().bottom
    expect(post.getBoundingClientRect().bottom).toBeLessThanOrEqual(fold)
    expect(cue.getBoundingClientRect().bottom).toBeLessThanOrEqual(fold)
    expect(screen.scrollHeight).toBeLessThanOrEqual(screen.clientHeight)
  })
})

describe('R4-2 AT4: flow map write chips stay on one line', () => {
  /** A write through form P4108 that reads back F4108; `throughForm` adds the form to the chip. */
  function writeSpec(throughForm: boolean): StackSpec {
    const parsed = parseStackSpec({
      version: 1,
      meta: { id: 'r4-2-flow', title: 'Lot QA' },
      initialCard: 'queue',
      initialState: {},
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
          label: 'Update Lot Status and Record the QA Disposition Audit Note (P4108)',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Post the new lot status?',
          reconcileBinding: { bindingKey: 'loadExpiringLots' },
          ...(throughForm
            ? {
                formService: {
                  formName: 'P4108_W4108A',
                  formServiceAction: 'U',
                  submitControlId: '12',
                },
              }
            : {}),
        },
      },
      cards: [
        {
          id: 'queue',
          title: 'Expiring Lots',
          blocks: [
            {
              kind: 'actions',
              id: 'act',
              buttons: [
                {
                  id: 'dispose',
                  label: 'Update lot status and attach the QA audit note',
                  variant: 'secondary',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'updateLotStatus',
                      inputs: {},
                      confirm: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
        { id: 'detail', title: 'Detail', blocks: [] },
      ],
    })
    if (!parsed.ok) {
      throw new Error(`Invalid test fixture: ${parsed.errors.join(', ')}`)
    }
    return parsed.spec
  }

  it.each([
    ['Writes F4108', false],
    ['Writes P4108 · F4108', true],
  ] as const)('keeps "%s" whole on a narrow card', async (text, throughForm) => {
    const { host } = mount(
      renderFlowMapView({
        spec: writeSpec(throughForm),
        activeCardId: 'queue',
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
      '400px',
    )
    await nextFrames()
    const chip = [...host.querySelectorAll<HTMLElement>('article button span')].find(
      (el) => el.textContent === text,
    )!
    expect(chip).toBeDefined()
    const range = document.createRange()
    range.selectNodeContents(chip)
    expect(range.getClientRects()).toHaveLength(1)
    expect(getComputedStyle(chip).whiteSpace).toBe('nowrap')
    const edge = chip.closest('button')!
    expect(rightOf(chip)).toBeLessThanOrEqual(rightOf(edge))
    expect(edge.scrollWidth).toBeLessThanOrEqual(edge.clientWidth)
  })
})
