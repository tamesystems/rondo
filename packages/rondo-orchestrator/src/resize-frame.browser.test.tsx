import { ScrollingTable } from '@tamesystems/rondo-ui'
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { ConnectorEditor } from './connector-editor.tsx'
import { viewOrchestrationDraft } from './core.ts'
import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { openTestOrchestration } from './testing.ts'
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

async function waitUntil(predicate: () => boolean, maxAttempts = 30): Promise<void> {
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
  localStorage.clear()
  await page.viewport(1280, 800)
})

function mountBox(widthPx: number, heightPx = 560): HTMLDivElement {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  Object.assign(host.style, {
    width: `${widthPx}px`,
    height: `${heightPx}px`,
    boxSizing: 'border-box',
  })
  document.body.append(host)
  cleanups.push(() => host.remove())
  return host
}

describe('Orchestrator real ResizeObserver frames and split-pane dock layout in Chromium', () => {
  it('re-measures WireMapper SVG bezier wires and switches narrow source pickers via real ResizeObserver', async () => {
    const opened = openTestOrchestration({
      name: 'ORCH_RealWireResize',
      inputTypes: [
        { name: 'LotNumber', type: 'String' },
        { name: 'BranchPlant', type: 'String' },
      ],
      orchestrationSteps: [
        {
          id: 'step-form',
          name: 'Update Lot',
          type: 'FormRequest',
          transformations: [
            { input: 'LotNumber', output: 'LOTN' },
            { input: 'BranchPlant', output: 'MCU' },
          ],
        },
      ],
    })
    const doc = viewOrchestrationDraft(opened)
    const step = doc.steps[0]!
    const host = mountBox(760, 520)
    const root = createRoot(host)
    cleanups.push(() => root.dispose())

    root.render(
      <WireMapper
        doc={doc}
        step={step}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    root.flush()

    // Wide (>= 680px): real ResizeObserver measures DOM coordinates and draws 2 real SVG bezier wires.
    await waitUntil(() => {
      const svg = host.querySelector<SVGSVGElement>('svg[role="img"]')
      return svg !== null && svg.querySelectorAll('path').length === 2
    })

    const wideSvg = host.querySelector<SVGSVGElement>('svg[role="img"]')!
    expect(wideSvg.getAttribute('aria-label')).toContain('2 connected')
    const wideViewBox = wideSvg.getAttribute('viewBox') ?? ''
    const wideWidth = Number.parseFloat(wideViewBox.split(/\s+/)[2] ?? '0')
    expect(wideWidth).toBeGreaterThan(680)
    expect(host.querySelectorAll('select')).toHaveLength(0)

    // Shrink container below 680px: real ResizeObserver fires next frame and enables per-row source pickers.
    host.style.width = '540px'
    await waitUntil(() => host.querySelectorAll('select').length >= 2)
    expect(host.querySelectorAll('select').length).toBeGreaterThanOrEqual(2)

    // Widen back to 820px: real ResizeObserver removes inline pickers and updates SVG viewBox width.
    host.style.width = '820px'
    await waitUntil(() => {
      if (host.querySelectorAll('select').length !== 0) {
        return false
      }
      const svg = host.querySelector<SVGSVGElement>('svg[role="img"]')
      const vbWidth = Number.parseFloat((svg?.getAttribute('viewBox') ?? '').split(/\s+/)[2] ?? '0')
      return svg !== null && svg.querySelectorAll('path').length === 2 && vbWidth > wideWidth
    })

    const widenedSvg = host.querySelector<SVGSVGElement>('svg[role="img"]')!
    const widenedWidth = Number.parseFloat(
      (widenedSvg.getAttribute('viewBox') ?? '').split(/\s+/)[2] ?? '0',
    )
    expect(widenedWidth).toBeGreaterThan(wideWidth)
    expect(widenedSvg.querySelectorAll('path')).toHaveLength(2)
  })

  it('adapts ConnectorEditor mode bar (< 520px) and ScrollingTable overflow controls via real ResizeObserver', async () => {
    // 1. ConnectorEditor crosses its 520px ResizeObserver threshold cleanly.
    const connHost = mountBox(640, 480)
    const connRoot = createRoot(connHost)
    cleanups.push(() => connRoot.dispose())
    connRoot.render(<ConnectorEditor rawSnapshot={{}} onPatchWire={vi.fn()} />)
    connRoot.flush()

    await waitUntil(() => connHost.querySelector('div[aria-label="This connector calls"]') !== null)
    expect(connHost.querySelector('select#conn-mode')).toBeNull()

    connHost.style.width = '440px'
    await waitUntil(() => connHost.querySelector('select#conn-mode') !== null)
    const compactSelect = connHost.querySelector<HTMLSelectElement>('select#conn-mode')!
    expect(compactSelect).not.toBeNull()
    expect(compactSelect.getBoundingClientRect().width).toBeGreaterThan(100)
    expect(compactSelect.getBoundingClientRect().right).toBeLessThanOrEqual(
      connHost.getBoundingClientRect().right + 1,
    )

    connHost.style.width = '640px'
    await waitUntil(() => connHost.querySelector('div[aria-label="This connector calls"]') !== null)
    expect(connHost.querySelector('select#conn-mode')).toBeNull()

    // 2. ScrollingTable detects real horizontal overflow, pages right on click, and clears on widen.
    const tableHost = mountBox(420, 320)
    const tableRoot = createRoot(tableHost)
    cleanups.push(() => tableRoot.dispose())
    tableRoot.render(
      <ScrollingTable label="Wide results" summary="2 rows · 8 columns" rowCount={2}>
        <table style={{ width: '760px', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {Array.from({ length: 8 }, (_, idx) => (
                <th key={idx} style={{ width: '95px', textAlign: 'left', padding: '6px' }}>
                  Col {idx + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {Array.from({ length: 8 }, (_, idx) => (
                <td key={idx} style={{ padding: '6px' }}>
                  Val {idx + 1}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </ScrollingTable>,
    )
    tableRoot.flush()

    await waitUntil(
      () => tableHost.querySelector('button[aria-label="Scroll table right"]') !== null,
    )
    const region = tableHost.querySelector<HTMLElement>('[role="region"]')!
    const leftBtn = tableHost.querySelector<HTMLButtonElement>(
      'button[aria-label="Scroll table left"]',
    )!
    const rightBtn = tableHost.querySelector<HTMLButtonElement>(
      'button[aria-label="Scroll table right"]',
    )!
    expect(region.tabIndex).toBe(0)
    expect(leftBtn.disabled).toBe(true)
    expect(rightBtn.disabled).toBe(false)

    // Programmatic horizontal scroll triggers real scroll event & updates pager button disabled state.
    region.scrollLeft = 180
    region.dispatchEvent(new Event('scroll'))
    await waitUntil(
      () =>
        tableHost.querySelector<HTMLButtonElement>('button[aria-label="Scroll table left"]')
          ?.disabled === false,
    )
    expect(
      tableHost.querySelector<HTMLButtonElement>('button[aria-label="Scroll table left"]')
        ?.disabled,
    ).toBe(false)

    // Widening container past table width removes overflow hint via real ResizeObserver.
    tableHost.style.width = '840px'
    await waitUntil(
      () => tableHost.querySelector('button[aria-label="Scroll table right"]') === null,
    )
    expect(tableHost.textContent).not.toContain('Scroll to see more')
  })

  it('enforces real split-pane dock widths, responsive min/max clamping, and overlay catalog drawer across viewports', async () => {
    await page.viewport(1440, 800)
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
    cleanups.push(() => {
      root.dispose()
      container.remove()
    })
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()

    const aside = () =>
      container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')
    const main = () => container.querySelector<HTMLElement>('main')
    const catalog = () => container.querySelector<HTMLElement>('#orch-catalog-sidebar')

    await waitUntil(() => aside()?.querySelector('header h2')?.textContent === 'Start')
    await nextFrames(3)

    // 1. At 1440px: 248px catalog + main canvas (>= 320px) + 400px inspector dock.
    expect(catalog()).not.toBeNull()
    expect(catalog()!.getBoundingClientRect().width).toBeCloseTo(248, 0)
    expect(aside()!.getBoundingClientRect().width).toBeCloseTo(400, 0)
    expect(main()!.getBoundingClientRect().width).toBeGreaterThanOrEqual(320)

    // Widen inspector -> real computed width jumps from 400px to 640px while canvas keeps >= 320px.
    const widenBtn = aside()!.querySelector<HTMLButtonElement>('[aria-label="Widen inspector"]')!
    expect(widenBtn).not.toBeNull()
    await userEvent.click(widenBtn)
    await waitUntil(() => aside()?.querySelector('[aria-label="Narrow inspector"]') !== null)
    await nextFrames(2)

    expect(aside()!.getBoundingClientRect().width).toBeCloseTo(640, 0)
    expect(main()!.getBoundingClientRect().width).toBeGreaterThanOrEqual(320)

    // 2. Shrink real viewport to 920px while widened -> clamps inspector back to 400px and hides widen toggle.
    await page.viewport(920, 800)
    await waitUntil(() => aside()?.querySelector('[aria-label="Narrow inspector"]') === null)
    await nextFrames(3)

    expect(aside()!.querySelector('[aria-label="Widen inspector"]')).toBeNull()
    expect(aside()!.getBoundingClientRect().width).toBeCloseTo(400, 0)
    expect(main()!.getBoundingClientRect().width).toBeGreaterThanOrEqual(320)

    // 3. At 1000px Classic Page width: catalog stays collapsed, remembered wide preference
    //    restores 640px dock (leaving 360px >= 320px canvas), and opening Catalog overlays it
    //    with position: absolute without stealing grid columns, collapsing the inspector so
    //    the two never collide.
    await page.viewport(1000, 800)
    await waitUntil(() => aside()?.querySelector('[aria-label="Narrow inspector"]') !== null)
    await nextFrames(2)
    expect(catalog()).toBeNull()
    expect(aside()!.getBoundingClientRect().width).toBeCloseTo(640, 0)
    expect(main()!.getBoundingClientRect().width).toBeGreaterThanOrEqual(320)

    const showCatalogBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.includes('Show Catalog'),
    )!
    expect(showCatalogBtn).toBeDefined()
    await userEvent.click(showCatalogBtn)
    await waitUntil(() => catalog() !== null)
    await nextFrames(2)

    expect(getComputedStyle(catalog()!).position).toBe('absolute')
    expect(aside()).toBeNull()
    expect(main()!.getBoundingClientRect().width).toBeCloseTo(
      main()!.parentElement!.getBoundingClientRect().width,
      0,
    )

    // Closing the catalog and reopening the inspector restores the remembered 640px dock.
    const paneToggle = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    await userEvent.click(paneToggle('Hide Catalog'))
    await waitUntil(() => catalog() === null)
    await userEvent.click(paneToggle('Show Inspector'))
    await waitUntil(() => aside()?.querySelector('[aria-label="Narrow inspector"]') !== null)
    await nextFrames(2)
    expect(aside()!.getBoundingClientRect().width).toBeCloseTo(640, 0)
    expect(main()!.getBoundingClientRect().width).toBeGreaterThanOrEqual(320)

    // Narrowing returns the inspector dock to 400px at 1000px viewport.
    await userEvent.click(
      aside()!.querySelector<HTMLButtonElement>('[aria-label="Narrow inspector"]')!,
    )
    await waitUntil(() => aside()?.querySelector('[aria-label="Widen inspector"]') !== null)
    await nextFrames(2)
    expect(aside()!.getBoundingClientRect().width).toBeCloseTo(400, 0)

    // 4. Below 900px (760px): collapses cleanly to single column with no horizontal page overflow.
    await page.viewport(760, 800)
    await waitUntil(() => aside() === null)
    await nextFrames(2)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1)
  })

  it('handles keyboard / filter focus and layered Escape focus return in OrchestratorStudio', async () => {
    await page.viewport(1440, 800)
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
    cleanups.push(() => {
      root.dispose()
      container.remove()
    })
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()

    const aside = () =>
      container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')
    await waitUntil(() => aside()?.querySelector('header h2')?.textContent === 'Start')
    await nextFrames(2)

    const closeBtn = aside()!.querySelector<HTMLButtonElement>('[aria-label="Close inspector"]')!
    const filter = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
    const startNode = container.querySelector<HTMLElement>('[data-flow-node="start"]')!
    expect(closeBtn).not.toBeNull()
    expect(filter).not.toBeNull()
    expect(startNode).not.toBeNull()

    // Pressing / outside a text input focuses the inspector filter.
    closeBtn.focus()
    expect(document.activeElement).toBe(closeBtn)
    await userEvent.keyboard('/')
    await nextFrames(2)
    expect(document.activeElement).toBe(filter)

    // Type a filter query, then walk the 3 Escape layers:
    // 1) clears filter while keeping Start selected and focus in inspector
    // 2) returns focus to selected Start node while Start remains selected
    // 3) clears selection to none
    await userEvent.type(filter, 'Lot')
    await nextFrames(2)
    expect(filter.value).toBe('Lot')

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(container.querySelector<HTMLInputElement>('#orch-inspector-filter')!.value).toBe('')
    expect(aside()?.contains(document.activeElement)).toBe(true)
    expect(startNode.querySelector('[aria-pressed="true"]')).not.toBeNull()

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(document.activeElement).toBe(startNode)
    expect(startNode.querySelector('[aria-pressed="true"]')).not.toBeNull()

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(startNode.querySelector('[aria-pressed="true"]')).toBeNull()
    expect(aside()?.querySelector('header h2')).toBeNull()
  })
})
