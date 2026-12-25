import { color, font } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { cdp, page, userEvent } from 'vite-plus/test/browser'

import { parseOrchestrationMetadata } from './graph-ir.ts'
import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import { WireMapper } from './WireMapper.tsx'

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

function mount(node: RemixNode, style: Partial<CSSStyleDeclaration>): HTMLElement {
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

/** The sample session, which opens ORCH_InventoryTransfer: Writes P4113, Writes F4111, Reads F41021. */
async function mountStudio(width: number, height: number) {
  await page.viewport(width, height)
  const container = mount(<OrchestratorStudio studioClient={createOfflineStudioClient()} />, {
    width: '100vw',
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  const all = <T extends HTMLElement = HTMLElement>(selector: string) =>
    Array.from(container.querySelectorAll<T>(selector))
  const subBar = () => container.querySelector<HTMLElement>('section > header')!.children[1]!
  const button = (label: string) =>
    all<HTMLButtonElement>('button').find((node) => node.textContent?.trim() === label)
  const chips = () =>
    all<HTMLButtonElement>('section > header button').filter((node) =>
      /^(Writes|Reads|Calls)/.test(node.textContent ?? ''),
    )
  const overflowChip = () =>
    all<HTMLButtonElement>('section > header button').find((node) =>
      /^\+\d+$/.test(node.textContent?.trim() ?? ''),
    )
  const inspector = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  await waitUntil(
    () =>
      container.querySelector('[data-flow-node="start"], [data-component-editor-surface]') !== null,
  )
  await nextFrames(6)
  return { container, all, subBar, button, chips, overflowChip, inspector }
}

type Studio = Awaited<ReturnType<typeof mountStudio>>

function resolvedColor(scope: Element, token: string): string {
  const probe = document.createElement('span')
  probe.style.color = token
  scope.append(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  return value
}

const FOOTPRINT = ['WritesP4113', 'WritesF4111', 'ReadsF41021'] as const

/** Every shown chip shows its object ID whole, and the chips shown plus the +N count are all three. */
function expectWholeChips(ui: Studio, label: string): number {
  const chips = ui.chips()
  expect(chips.length, `${label}: at least one object chip`).toBeGreaterThan(0)
  expect(
    chips.map((chip) => chip.textContent),
    label,
  ).toEqual(FOOTPRINT.slice(0, chips.length))
  for (const chip of chips) {
    const code = chip.querySelector<HTMLElement>('code')!
    expect(code.scrollWidth, `${label}: ${chip.textContent}`).toBeLessThanOrEqual(code.clientWidth)
    const box = chip.getBoundingClientRect()
    const bar = ui.subBar().getBoundingClientRect()
    expect(box.left, `${label}: ${chip.textContent}`).toBeGreaterThanOrEqual(bar.left)
    expect(box.right, `${label}: ${chip.textContent}`).toBeLessThanOrEqual(bar.right)
  }
  const hidden = FOOTPRINT.length - chips.length
  expect(ui.overflowChip()?.textContent, label).toBe(hidden > 0 ? `+${hidden}` : undefined)
  // Undo and Redo keep their place: nothing is scrolled out of the sub-bar.
  const bar = ui.subBar().getBoundingClientRect()
  expect(ui.subBar().scrollWidth, label).toBeLessThanOrEqual(ui.subBar().clientWidth)
  for (const name of ['Undo', 'Redo']) {
    const control = ui.button(name)!.getBoundingClientRect()
    expect(control.right, `${label}: ${name}`).toBeLessThanOrEqual(bar.right)
    expect(control.width, `${label}: ${name}`).toBeGreaterThan(20)
  }
  return chips.length
}

/**
 * Width that crowds the three chips by 40px without entering dense chrome (<=1200px), so
 * FootprintChips' post-layout measurement folds at least one chip regardless of OS font metrics.
 */
function crowdedWideSubBarWidth(ui: Studio): number {
  const bar = ui.subBar().getBoundingClientRect()
  const tabs = ui.subBar().children[0]!.getBoundingClientRect()
  const tools = ui.subBar().children[1]!.getBoundingClientRect()
  const slack = Math.max(0, tools.left - tabs.right - 8)
  return Math.floor(bar.width - slack - 40)
}

async function setStudioWidth(ui: Studio, width: number, height = 800): Promise<void> {
  if (width > 1200) {
    ui.container.style.width = '100vw'
    await page.viewport(width, height)
  } else {
    // Keep window.innerWidth > 1200 so isDenseChrome stays false and folding is driven by measurement.
    await page.viewport(1440, height)
    ui.container.style.width = `${width}px`
  }
  await nextFrames(6)
}

describe('AT1 sub-bar object chips never cut an object ID short in Chromium', () => {
  it('shows every chip whole at 1280×800 and folds the rest into +N', async () => {
    const ui = await mountStudio(1280, 800)
    expectWholeChips(ui, '1280')

    await setStudioWidth(ui, 1440, 900)
    expect(expectWholeChips(ui, '1440')).toBe(3)
    const narrow = crowdedWideSubBarWidth(ui)
    await setStudioWidth(ui, narrow)
    expect(expectWholeChips(ui, `crowded at ${narrow}`)).toBeLessThan(3)
  })

  it('shows every chip whole at 1280×800 in forced colours', async () => {
    const session = cdp()
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'forced-colors', value: 'active' }],
    })
    try {
      expect(matchMedia('(forced-colors: active)').matches).toBe(true)
      const ui = await mountStudio(1280, 800)
      expectWholeChips(ui, '1280 forced colours')
    } finally {
      await session.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'forced-colors', value: 'none' }],
      })
    }
  })

  it.each([1201, 1240, 1320])('shows every chip whole at %ipx', async (width) => {
    const ui = await mountStudio(width, 800)
    expectWholeChips(ui, `${width}`)
  })

  it('keeps all three chips at 1440px, where they fit', async () => {
    const ui = await mountStudio(1440, 900)
    expect(expectWholeChips(ui, '1440')).toBe(3)
  })

  it('folds a chip when the window narrows and shows it again when it widens', async () => {
    const ui = await mountStudio(1440, 900)
    expect(expectWholeChips(ui, '1440')).toBe(3)
    const narrow = crowdedWideSubBarWidth(ui)
    await setStudioWidth(ui, narrow)
    expect(expectWholeChips(ui, `narrowed to ${narrow}`)).toBeLessThan(3)
    await setStudioWidth(ui, 1440, 900)
    expect(expectWholeChips(ui, 'widened to 1440')).toBe(3)
  })

  it('opens Impact from the +N chip', async () => {
    const ui = await mountStudio(1440, 900)
    expect(expectWholeChips(ui, '1440')).toBe(3)
    await setStudioWidth(ui, crowdedWideSubBarWidth(ui))
    const more = ui.overflowChip()
    expect(more, '+N chip').toBeDefined()
    await userEvent.click(more!)
    await waitUntil(() => ui.container.querySelector('#impact-map-question') !== null)
    expect(ui.container.querySelector('#impact-map-question')).not.toBeNull()
  })
})

describe('AT4 the sticky Find an option bar in Chromium', () => {
  it('covers what scrolls under it with an opaque surface that ends in a hairline', async () => {
    const ui = await mountStudio(1440, 900)
    const title = ui
      .all('[data-step-id] span[title]')
      .find((node) => node.textContent === 'Enough quantity?')!
    await userEvent.click(title)
    await waitUntil(() => ui.inspector().querySelector('h2')?.textContent === 'Enough quantity?')
    const aside = ui.inspector()
    // Open every section, so the inspector is tall enough to scroll.
    for (const toggle of aside.querySelectorAll<HTMLElement>('button[aria-expanded="false"]')) {
      toggle.click()
    }
    await nextFrames(4)
    expect(aside.scrollHeight).toBeGreaterThan(aside.clientHeight + 200)
    const filter = aside.querySelector<HTMLElement>('[data-inspector-filter]')!
    expect(filter.getAttribute('aria-label')).toBe('Find an option')
    let bar: HTMLElement = filter
    while (getComputedStyle(bar).position !== 'sticky') {
      bar = bar.parentElement!
    }
    const label = [...aside.querySelectorAll<HTMLElement>('label')].find(
      (node) => node.textContent === 'Component',
    )!
    expect(label, 'the Component field label').toBeDefined()
    // Scroll until the bar's lower edge crosses the middle of the Component label.
    const overlap = label.getBoundingClientRect().height / 2
    aside.scrollTop +=
      label.getBoundingClientRect().top - bar.getBoundingClientRect().bottom + overlap
    await nextFrames(3)
    const barBox = bar.getBoundingClientRect()
    const labelBox = label.getBoundingClientRect()
    expect(barBox.top).toBe(aside.getBoundingClientRect().top)
    expect(labelBox.top).toBeLessThan(barBox.bottom)
    expect(labelBox.bottom).toBeGreaterThan(barBox.bottom)

    const style = getComputedStyle(bar)
    expect(style.backgroundColor).toBe(resolvedColor(bar, color.surface))
    expect(style.backgroundColor).toMatch(/^rgb\(/)
    expect(style.borderBottomStyle).toBe('solid')
    expect(style.borderBottomWidth).toBe('1px')
    expect(style.borderBottomColor).toBe(resolvedColor(bar, color.border))
    // The hidden half of the label is under the bar, which spans the label's full width.
    expect(barBox.left).toBeLessThanOrEqual(labelBox.left)
    expect(barBox.right).toBeGreaterThanOrEqual(labelBox.right)
    const covered = document.elementFromPoint(labelBox.left + 4, barBox.bottom - 2)
    expect(bar.contains(covered), 'the bar is on top of the label').toBe(true)
    // The field keeps clear of the hairline.
    expect(barBox.bottom - filter.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(8)
  })
})

describe('AT4 WireMapper docked at 1440px in Chromium', () => {
  const inputs = ['BranchPlant', 'WarehouseCode', 'LegacyLotRef']

  /** The mapper is 740px wide docked at 1440px. One input is mapped, one unmapped, one has lost its source. */
  function dockedMapper(width = 740) {
    const doc = parseOrchestrationMetadata(
      {
        inputTypes: [{ name: 'BranchPlant', type: 'String' }],
        orchestrationSteps: [
          {
            id: 'target',
            name: 'Check the lot',
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
            omwObjectName: 'SREQ_Lot',
            transformations: [
              { input: 'BranchPlant', output: 'BranchPlant' },
              { input: 'DeletedUpstreamField', output: 'LegacyLotRef' },
            ],
          },
        ],
      },
      { omwObjectName: 'ORCH_WireCert' },
    )
    const step = doc.steps[0]!
    const stepLiveSync: StepLiveSyncState = {
      key: { objectId: 'SREQ_Lot', stepId: step.id, documentRevision: 1 },
      status: 'current',
      stepInputs: inputs.map((name) => ({
        name,
        type: 'String',
        required: name !== 'LegacyLotRef',
      })),
      availableOutputs: [],
    }
    return mount(
      <WireMapper
        doc={doc}
        step={step}
        stepLiveSync={stepLiveSync}
        readOnly
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
      { width: `${width}px` },
    )
  }

  it('shows BranchPlant whole in From while every Status badge still fits', async () => {
    await page.viewport(1440, 900)
    const host = dockedMapper()
    await nextFrames(3)
    const rows = [...host.querySelectorAll<HTMLElement>('tr[data-wire-target]')]
    expect(rows.map((row) => row.dataset['wireTarget'])).toEqual(inputs)
    const from = rows[0]!.querySelector<HTMLElement>('td:nth-child(3) span[title="BranchPlant"]')!
    expect(from.textContent).toBe('BranchPlant')
    expect(from.scrollWidth).toBeLessThanOrEqual(from.clientWidth)

    const region = rows[0]!.closest<HTMLElement>('[role="region"]')!
    expect(region.scrollWidth).toBeLessThanOrEqual(region.clientWidth)
    const statuses = rows.map((row) => row.querySelector<HTMLElement>('td:last-child')!)
    expect(statuses.map((cell) => cell.textContent)).toEqual([
      'Mapped',
      'Required · not mapped',
      'Missing source',
    ])
    for (const cell of statuses) {
      const badge = cell.querySelector<HTMLElement>('span[title]')!
      expect(badge.scrollWidth, cell.textContent!).toBeLessThanOrEqual(badge.clientWidth)
      expect(badge.getBoundingClientRect().right, cell.textContent!).toBeLessThanOrEqual(
        region.getBoundingClientRect().right,
      )
      // The badge keeps a margin from the From value beside it.
      const value = cell.closest('tr')!.querySelector<HTMLElement>('td:nth-child(3) span[title]')
      if (value) {
        expect(badge.getBoundingClientRect().left, cell.textContent!).toBeGreaterThanOrEqual(
          value.getBoundingClientRect().right + 4,
        )
      }
    }
    // The room comes from the scope glyph, which a lane this narrow leaves out of From.
    const glyph = rows[0]!.querySelector<SVGElement>('td:nth-child(3) > span > svg')!
    expect(getComputedStyle(glyph).display).toBe('none')
    // The input names still show whole beside the wider From column.
    for (const row of rows) {
      const name = row.querySelector<HTMLElement>(
        `td:first-child [title="${row.dataset['wireTarget']}"]`,
      )!
      expect(name.scrollWidth, name.textContent!).toBeLessThanOrEqual(name.clientWidth)
    }
  })

  it('keeps the scope glyph in From where the lane has room for it', async () => {
    await page.viewport(1440, 900)
    const host = dockedMapper(960)
    await nextFrames(3)
    const cell = host.querySelector<HTMLElement>('tr[data-wire-target] td:nth-child(3)')!
    expect(getComputedStyle(cell.querySelector('span > svg')!).display).not.toBe('none')
    const from = cell.querySelector<HTMLElement>('span[title="BranchPlant"]')!
    expect(from.scrollWidth).toBeLessThanOrEqual(from.clientWidth)
  })
})

describe('AT4 Logic Extension outline at 1440px in Chromium', () => {
  it('shows "Read from F03012" whole on the active row beside its three row actions', async () => {
    const ui = await mountStudio(1440, 900)
    await userEvent.selectOptions(
      ui.container.querySelector('#orch-component-type')!,
      'logic_extension',
    )
    await waitUntil(() => ui.container.querySelector('[data-lex-stmt-row]') !== null)
    await nextFrames(4)
    const rows = ui.all('[data-lex-stmt-row]')
    const active = rows.filter((row) => row.querySelector('button[aria-pressed="true"]') !== null)
    expect(active).toHaveLength(1)
    const row = active[0]!
    /** The statement name: the second text-only span, after the line number. */
    const name = [...row.querySelectorAll<HTMLElement>('button[aria-pressed] span')].filter(
      (span) => span.childElementCount === 0,
    )[1]!
    expect(name.textContent).toBe('Read from F03012')
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth)

    const actions = row.querySelector<HTMLElement>('[data-lex-row-actions]')!
    expect(getComputedStyle(actions).display).not.toBe('none')
    const buttons = [...actions.querySelectorAll<HTMLElement>('button')]
    expect(buttons.map((node) => node.getAttribute('aria-label'))).toEqual([
      'Move up',
      'Move down',
      'Remove statement',
    ])
    const rowBox = row.getBoundingClientRect()
    let previousRight = name.getBoundingClientRect().right
    for (const node of buttons) {
      const box = node.getBoundingClientRect()
      const label = node.getAttribute('aria-label')!
      expect(box.width, label).toBeGreaterThanOrEqual(24)
      expect(box.height, label).toBeGreaterThanOrEqual(24)
      expect(box.left, label).toBeGreaterThanOrEqual(previousRight)
      expect(box.right, label).toBeLessThanOrEqual(rowBox.right)
      previousRight = box.right
    }
    // The other table read shows whole too once it is the active row.
    const second = rows.find((candidate) => candidate.textContent?.includes('Read from F4201'))!
    await userEvent.click(second.querySelector('button[aria-pressed]')!)
    await nextFrames(3)
    const secondName = [
      ...second.querySelectorAll<HTMLElement>('button[aria-pressed] span'),
    ].filter((span) => span.childElementCount === 0)[1]!
    expect(second.querySelector('button[aria-pressed="true"]')).not.toBeNull()
    expect(secondName.scrollWidth).toBeLessThanOrEqual(secondName.clientWidth)
  })
})
