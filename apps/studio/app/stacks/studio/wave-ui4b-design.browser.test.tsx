import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { parseStackSpec, type StackSpec } from '@tamesystems/rondo-stacks'
import { color } from '@tamesystems/rondo-ui'

import { renderFlowMapView } from './FlowMapView.tsx'
import { SnapshotsModal } from './SnapshotsModal.tsx'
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

function makeSpec(): StackSpec {
  const navigate = (id: string, label: string, cardId: string) => ({
    id,
    label,
    variant: 'secondary',
    actions: [{ type: 'navigate', cardId }],
  })
  const parsed = parseStackSpec({
    version: 1,
    meta: { id: 'ui4b-browser', title: 'Lot desk' },
    initialCard: 'a',
    initialState: Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`value${String(index).padStart(2, '0')}`, 'M30']),
    ),
    orchestrations: {},
    cards: [
      {
        id: 'a',
        title: 'A',
        blocks: [{ kind: 'actions', id: 'act-a', buttons: [navigate('go', 'Open detail', 'b')] }],
      },
      {
        id: 'b',
        title: 'B',
        blocks: [
          { kind: 'actions', id: 'act-b', buttons: [navigate('back', 'Back to list', 'a')] },
        ],
      },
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

function mount(node: RemixNode) {
  document.body.style.margin = '0'
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: '100vw',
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

function buttonByText(container: ParentNode, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (el) => el.textContent?.trim() === text,
  )
  if (!found) {
    throw new Error(`Button "${text}" not found`)
  }
  return found
}

/** Resolves a design token to the colour Chromium actually paints for it. */
function paintedColor(host: HTMLElement, token: string, property: 'color' | 'backgroundColor') {
  const probe = document.createElement('span')
  probe.style[property] = token
  host.append(probe)
  const painted = getComputedStyle(probe)[property]
  probe.remove()
  return painted
}

describe('Wave UI-4b Studio design in real Chromium', () => {
  function mountTopBar(onAddCard = vi.fn(), onAddJdeData = vi.fn()) {
    const spec = makeSpec()
    const view = mount(
      <StudioTopBar
        spec={spec}
        cards={spec.cards}
        activeCardId="a"
        outlineOpen={false}
        canUndo={false}
        canRedo={false}
        findings={[]}
        preflightOpen={false}
        onToggleOutline={() => undefined}
        onSelectCard={() => undefined}
        onAddCard={onAddCard}
        onAddJdeData={onAddJdeData}
        onUndo={() => undefined}
        onRedo={() => undefined}
        onTogglePreflight={() => undefined}
        onJumpFinding={() => undefined}
        onClosePreflight={() => undefined}
      />,
    )
    return { ...view, onAddCard, onAddJdeData }
  }
  const shown = (el: Element) => getComputedStyle(el).display !== 'none'

  it('keeps one-letter card pills at least 120px wide', async () => {
    await page.viewport(1400, 800)
    const { container } = mountTopBar()
    await nextFrames()
    const pills = [...container.querySelectorAll<HTMLElement>('[data-drag-id^="card:"]')]
    expect(pills).toHaveLength(2)
    for (const pill of pills) {
      expect(pill.getBoundingClientRect().width).toBeGreaterThanOrEqual(120)
    }
  })

  it('collapses + Card and + JDE data into + Add at 1180px and below', async () => {
    await page.viewport(1181, 800)
    const { container, onAddCard, onAddJdeData } = mountTopBar()
    await nextFrames()
    const details = container.querySelector<HTMLDetailsElement>('details')!
    expect(shown(buttonByText(container, '+ Card'))).toBe(true)
    expect(shown(buttonByText(container, '+ JDE data'))).toBe(true)
    expect(shown(details)).toBe(false)

    await page.viewport(1180, 800)
    await nextFrames()
    expect(shown(buttonByText(container, '+ Card'))).toBe(false)
    expect(shown(buttonByText(container, '+ JDE data'))).toBe(false)
    expect(shown(details)).toBe(true)
    expect(details.open).toBe(false)

    await userEvent.click(details.querySelector('summary')!)
    expect(details.open).toBe(true)
    const menu = details.querySelector<HTMLElement>('[role="group"]')!
    const menuRect = menu.getBoundingClientRect()
    expect(menuRect.height).toBeGreaterThan(40)
    expect(menuRect.left).toBeGreaterThanOrEqual(0)
    expect(menuRect.right).toBeLessThanOrEqual(window.innerWidth)
    // The open menu floats over the page instead of stretching the bar.
    expect(menuRect.top).toBeGreaterThanOrEqual(
      details.querySelector('summary')!.getBoundingClientRect().bottom - 1,
    )
    expect(getComputedStyle(menu).position).toBe('absolute')

    await userEvent.click(buttonByText(menu, 'JDE data'))
    expect(onAddJdeData).toHaveBeenCalledTimes(1)
    expect(onAddCard).not.toHaveBeenCalled()
    expect(details.open).toBe(false)
  })

  it('keeps the connection chip visible down to a 640px bar', async () => {
    await page.viewport(640, 800)
    const { container } = mountTopBar()
    await nextFrames()
    const chip = container.querySelector<HTMLElement>('span[title="E1 session · sample data"]')!
    const rect = chip.getBoundingClientRect()
    expect(shown(chip)).toBe(true)
    expect(rect.width).toBeGreaterThan(120)
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(window.innerWidth)
  })

  it('draws the backward transition label inside the flow diagram and styles + Drawer as a ghost button', async () => {
    const { container } = mount(
      renderFlowMapView({
        spec: makeSpec(),
        activeCardId: 'a',
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onConnectCards: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
    )
    await nextFrames()
    const svg = container.querySelector('svg[role="img"]')!
    const label = [...svg.querySelectorAll('g > text')].find(
      (el) => el.textContent === 'Back to list',
    )!
    expect(label.getBoundingClientRect().height).toBeGreaterThan(0)
    expect(label.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      svg.getBoundingClientRect().bottom,
    )

    const drawer = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.startsWith('+ Drawer'),
    )!
    const style = getComputedStyle(drawer)
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(style.borderTopColor).toBe('rgba(0, 0, 0, 0)')
    expect(style.borderTopStyle).toBe('solid')
  })

  it('caps the variable picker at min(420px, 50vh) and shows sample values', async () => {
    const spec = makeSpec()
    const openPicker = async (viewportHeight: number) => {
      await page.viewport(1280, viewportHeight)
      const view = mount(
        <TemplateField
          id="ui4b-browser-tpl"
          label="Prompt"
          spec={spec}
          previewState={spec.initialState}
          value=""
          onChange={() => undefined}
        />,
      )
      await userEvent.click(
        [...view.container.querySelectorAll('button')].find((el) =>
          el.textContent?.includes('Variables'),
        )!,
      )
      await nextFrames()
      return view.container.querySelector<HTMLElement>('[role="listbox"]')!
    }

    const short = await openPicker(800)
    expect(short.querySelectorAll('[role="option"]').length).toBeGreaterThanOrEqual(30)
    expect(short.scrollHeight).toBeGreaterThan(420)
    expect(getComputedStyle(short).maxHeight).toBe('400px')
    expect(short.clientHeight).toBeGreaterThan(390)
    expect(short.querySelector('span[title="M30"]')?.textContent).toBe('M30')

    const tall = await openPicker(1000)
    expect(getComputedStyle(tall).maxHeight).toBe('420px')
    expect(tall.clientHeight).toBeGreaterThan(410)
  })

  function mountStudio(initialViewport: 'cafeone' | 'e1') {
    const { client } = createFakeOrchestrationClient(() => ({}))
    const enterpriseOne: EnterpriseOne = {
      client,
      user: { userId: 'UI4B_BROWSER', environment: 'JDV920' },
    }
    return mount(
      <VisualStudio
        spec={makeSpec()}
        enterpriseOne={enterpriseOne}
        initialViewport={initialViewport}
        onChange={() => undefined}
      />,
    )
  }
  const stripSpan = (container: HTMLElement, matches: RegExp) =>
    [...container.querySelectorAll<HTMLElement>('[data-studio-scenario-bar] span')].find((el) =>
      matches.test(el.textContent ?? ''),
    )

  it('paints an off-target frame size in the warning tone and an on-target one in the brand tone', async () => {
    await page.viewport(1100, 800)
    const { container } = mountStudio('e1')
    await waitUntil(() => stripSpan(container, /^\d+ \/ 1000px$/) !== undefined)
    const off = stripSpan(container, /^\d+ \/ 1000px$/)!
    expect(getComputedStyle(off).color).toBe(paintedColor(container, color.warning, 'color'))
    expect(getComputedStyle(off).backgroundColor).toBe(
      paintedColor(container, color.warningTint, 'backgroundColor'),
    )
    expect(off.querySelector('svg')).not.toBeNull()

    await page.viewport(1700, 800)
    await waitUntil(() => stripSpan(container, /^1000px E1$/) !== undefined)
    const on = stripSpan(container, /^1000px E1$/)!
    expect(getComputedStyle(on).color).toBe(paintedColor(container, color.brandHover, 'color'))
    expect(on.querySelector('svg')).toBeNull()
  })

  it('fits a too-narrow CaféOne frame with one click', async () => {
    await page.viewport(860, 800)
    const { container, root } = mountStudio('cafeone')
    const warning = 'CaféOne is narrower than 640px'
    // The inspector starts closed at this width; opening it squeezes the frame below 640px.
    container.querySelector<HTMLButtonElement>('[data-studio-inspector-toggle="true"]')!.click()
    root.flush()
    await waitUntil(() => (container.textContent ?? '').includes(warning))
    expect(container.textContent).toContain(warning)

    await userEvent.click(buttonByText(container, 'Fit'))
    await waitUntil(() => !(container.textContent ?? '').includes(warning))
    expect(container.textContent).not.toContain(warning)
    expect(container.textContent).toContain('640px CaféOne')
    expect(
      container
        .querySelector('[data-studio-inspector-toggle="true"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false')
  })

  it('marks an off-target E1 frame size with a warning icon and keeps the on-target readout plain', async () => {
    const findReadout = (container: HTMLElement, text: string) =>
      [...container.querySelectorAll<HTMLElement>('[data-studio-scenario-bar] span')].find(
        (el) => el.textContent === text,
      )

    // Narrow viewport forces the 1000px E1 frame below target width
    await page.viewport(860, 800)
    const { container } = mountStudio('e1')
    await waitUntil(() =>
      [...container.querySelectorAll<HTMLElement>('[data-studio-scenario-bar] span')].some(
        (el) => el.getAttribute('title') === 'Frame is not at the 1000px E1 target',
      ),
    )
    const offTarget = [
      ...container.querySelectorAll<HTMLElement>('[data-studio-scenario-bar] span'),
    ].find((el) => el.getAttribute('title') === 'Frame is not at the 1000px E1 target')
    expect(offTarget).toBeDefined()
    expect(offTarget?.textContent).toMatch(/^\d+\s*\/\s*1000px$/)
    expect(offTarget?.querySelector('svg')).not.toBeNull()

    // Widen viewport so the 1000px E1 frame reaches its full target width
    await page.viewport(1600, 800)
    await waitUntil(() => findReadout(container, '1000px E1') !== undefined)
    const onTarget = findReadout(container, '1000px E1')
    expect(onTarget).toBeDefined()
    expect(onTarget?.querySelector('svg')).toBeNull()
    expect(onTarget?.getAttribute('title')).toBeNull()
  })
})

describe('Wave R2-5b in real Chromium: SnapshotsModal', () => {
  it('sets Save snapshot at the 36px height of the name input, on the same line', async () => {
    await page.viewport(1000, 800)
    const { container } = mount(
      <SnapshotsModal spec={makeSpec()} onRestore={() => undefined} onClose={() => undefined} />,
    )
    const input = container
      .querySelector<HTMLElement>('#snapshot-name-input')!
      .getBoundingClientRect()
    const save = buttonByText(container, 'Save snapshot').getBoundingClientRect()
    expect(input.height).toBe(36)
    expect(save.height).toBe(36)
    expect(save.top).toBe(input.top)
    expect(save.bottom).toBe(input.bottom)
  })
})
