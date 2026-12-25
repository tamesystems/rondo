import { color, darkThemeScope, font } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { parseOrchestrationMetadata } from './graph-ir.ts'
import { buildImpactMap } from './impact-map.ts'
import { renderImpactMap } from './ImpactMapView.tsx'
import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  openWorkbenchDoc,
} from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import type { StepKey } from './step-index.ts'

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

function mount(node: RemixNode, style: Partial<CSSStyleDeclaration> = {}) {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  Object.assign(host.style, style)
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => root.dispose())
  root.render(node)
  root.flush()
  return { host, root }
}

async function waitFor<T>(read: () => T | null | undefined): Promise<T> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const value = read()
    if (value) {
      return value
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error('Timed out waiting for the page')
}

const buttonNamed = (host: Element, label: string) =>
  [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)
const shown = (node: Element) => node.getBoundingClientRect().width > 0
/** The colour a token resolves to where `scope` sits, so light and dark are both checked. */
function resolved(scope: Element, token: string) {
  const probe = document.createElement('span')
  probe.style.color = token
  scope.append(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  return value
}

function receiptMap(focusKey?: string) {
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
        {
          id: 'read',
          name: 'Read item',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          description: 'Reads V4101A.',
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
    focusKey: focusKey as StepKey | undefined,
  })!
}

describe('AT3 impact map in Chromium', () => {
  for (const [name, width, dark] of [
    ['1440px', 1440, false],
    ['1000px', 1000, false],
    ['dark mode', 1000, true],
  ] as const) {
    it(`marks write nodes with a 3px warning edge and a 12px icon at ${name}`, async () => {
      await page.viewport(width, 800)
      const map = renderImpactMap({ map: receiptMap(), onSelectStep: () => {} })
      const { host } = mount(dark ? <div mix={darkThemeScope}>{map}</div> : map)
      const nodes = [...host.querySelectorAll('ul[aria-label="JD Edwards objects"] > li')]
      const write = nodes.find((node) => node.textContent?.includes('F43121') && shown(node))!
      const read = nodes.find((node) => node.textContent?.includes('V4101A') && shown(node))!
      const edge = getComputedStyle(write)
      expect(edge.borderLeftWidth).toBe('3px')
      expect(edge.borderLeftColor).toBe(resolved(write, color.warning))
      expect(edge.borderLeftColor).not.toBe(getComputedStyle(read).borderLeftColor)
      expect(getComputedStyle(read).borderLeftWidth).toBe('1px')
      const icon = write.querySelector('svg')!.getBoundingClientRect()
      expect([icon.width, icon.height]).toEqual([12, 12])
      expect(icon.left).toBeGreaterThanOrEqual(write.getBoundingClientRect().left)
      const swatches = [...host.querySelectorAll('ul[aria-label="Legend"] > li')].map(
        (entry) => getComputedStyle(entry.firstElementChild!).borderLeftWidth,
      )
      expect(swatches).toEqual(['1px', '3px', '1px'])
    })
  }

  it('keeps the Outside callers label whole in its node at 1000px', async () => {
    await page.viewport(1000, 800)
    const { host } = mount(renderImpactMap({ map: receiptMap(), onSelectStep: () => {} }))
    const label = [...host.querySelectorAll('ul[aria-label="Used by"] strong')].find(
      (node) => node.textContent === 'Outside callers',
    )!
    expect(shown(label)).toBe(true)
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
  })

  for (const width of [1000, 1440]) {
    it(`fits the Studio impact header in 72px on two columns at ${width}px`, async () => {
      await page.viewport(width, 900)
      const { host } = mount(<OrchestratorStudio studioClient={createOfflineStudioClient()} />, {
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
      })
      // The Impact tab carries a count after its name.
      const tab = (name: string) =>
        waitFor(() =>
          [...host.querySelectorAll('button')].find((button) =>
            new RegExp(`^${name}\\d*$`).test(button.textContent?.trim() ?? ''),
          ),
        )
      for (const focus of [false, true]) {
        ;(await tab(focus ? 'Flow' : 'Impact')).click()
        if (focus) {
          ;(await waitFor(() => host.querySelector<HTMLElement>('[data-step-id]'))).click()
          ;(await tab('Impact')).click()
        }
        const wanted = focus ? 'What breaks if I change this?' : 'What this orchestration touches'
        const head = (
          await waitFor(() =>
            [...host.querySelectorAll('#impact-map-question')].find(
              (heading) => heading.textContent === wanted,
            ),
          )
        ).parentElement!.parentElement!
        const style = getComputedStyle(head)
        expect(style.padding, wanted).toBe('12px')
        expect(style.gridTemplateColumns.split(' '), wanted).toHaveLength(2)
        expect(head.getBoundingClientRect().height, wanted).toBeLessThanOrEqual(72)
      }
    })
  }
})

async function openLifecycle(tab: string) {
  const id = 'ORCH_260101001'
  const readClient = createOfflineStudioClient()
  const doc = openWorkbenchDoc({
    family: 'orchestration',
    single: await readClient.getSingleUdo('ORCH', id),
  })
  const ticket = { sessionId: 1, docLoadId: 1, revision: 0, family: doc.family, omwObjectName: id }
  const { host } = mount(
    <LifecycleModal
      canvasAttention={[]}
      doc={doc}
      readClient={readClient}
      writeClient={createOfflineStudioWriteClient()}
      dependencies={await readClient.getDependencies('ORCH', id)}
      usages={[]}
      captureTicket={() => ticket}
      isDocumentTicketCurrent={() => true}
      onAppliedWrite={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  ;(await waitFor(() => buttonNamed(host, tab))).click()
  return host
}

describe('AT4 Studio ZIP cards in Chromium', () => {
  it('fills the dialog width with two equal cards', async () => {
    await page.viewport(1280, 800)
    const host = await openLifecycle('Studio ZIP')
    const cards = await waitFor(() => {
      const found = [...host.querySelectorAll<HTMLElement>('dialog section')].filter((section) =>
        /^(Export from|Import into) /.test(section.querySelector('h3')?.textContent ?? ''),
      )
      return found.length === 2 ? found : null
    })
    const grid = cards[0]!.parentElement!
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ')).toHaveLength(2)
    const [left, right] = cards.map((card) => card.getBoundingClientRect())
    const box = grid.getBoundingClientRect()
    expect(Math.abs(left!.left - box.left)).toBeLessThan(1)
    expect(Math.abs(right!.right - box.right)).toBeLessThan(1)
    expect(Math.abs(left!.width - right!.width)).toBeLessThan(1)
  })
})

describe('AT2 environment compare in Chromium', () => {
  it('puts the status on the name row above a full-width 18/41/41 table and a one-row report header', async () => {
    await page.viewport(1280, 800)
    const host = await openLifecycle('Compare environments')
    ;(await waitFor(() => buttonNamed(host, 'Compare with JPY920'))).click()
    const row = await waitFor(() =>
      [...host.querySelectorAll('ul[aria-label="Compared objects"] > li')].find((item) =>
        item.querySelector('table'),
      ),
    )
    const badge = row.querySelector('span[title="Modified"]')!.getBoundingClientRect()
    const name = row.querySelector('strong')!.getBoundingClientRect()
    const table = row.querySelector('table')!.getBoundingClientRect()
    expect(Math.abs((badge.top + badge.bottom) / 2 - (name.top + name.bottom) / 2)).toBeLessThan(4)
    expect(badge.bottom).toBeLessThanOrEqual(table.top)
    expect(Math.abs(table.width - row.getBoundingClientRect().width)).toBeLessThan(1)
    const shares = [...row.querySelectorAll('th')].map((th) =>
      Math.round((th.getBoundingClientRect().width / table.width) * 100),
    )
    expect(shares).toEqual([18, 41, 41])
    // One row of status and action: the sample header used to stack two lines above this row.
    const header = host.querySelector('header[aria-label="Comparison report"]')!
    expect(header.getBoundingClientRect().height).toBeLessThanOrEqual(32)
  })
})

describe('AT5 operations in Chromium', () => {
  it('shows the unconfirmed run above the fold with its two error actions on one row', async () => {
    await page.viewport(1440, 900)
    const { host } = mount(<OrchestratorStudio studioClient={createOfflineStudioClient()} />, {
      width: '100vw',
      height: '100vh',
      display: 'flex',
      flexDirection: 'column',
    })
    ;(await waitFor(() => buttonNamed(host, 'Ops'))).click()
    const headline = await waitFor(() =>
      [...host.querySelectorAll('div')].find(
        (node) =>
          node.childElementCount === 0 &&
          node.textContent === 'Outcome unconfirmed — check JD Edwards before retrying',
      ),
    )
    const error = headline.parentElement!
    const copy = buttonNamed(error, 'Copy error')!.getBoundingClientRect()
    const show = buttonNamed(error, 'Show raw error')!.getBoundingClientRect()
    expect(headline.getBoundingClientRect().top).toBeGreaterThan(0)
    expect(show.bottom).toBeLessThanOrEqual(900)
    expect(Math.abs(copy.top - show.top)).toBeLessThan(1)
    expect(Math.round(show.left - copy.right)).toBe(8)

    const sla = await waitFor(() =>
      [...host.querySelectorAll('[data-metric="p95"] span')].find((node) =>
        node.textContent?.includes('SLA exceeded'),
      ),
    )
    expect(getComputedStyle(sla).fontFamily).not.toContain('monospace')
    expect(getComputedStyle(sla).fontFamily).toBe(resolvedFont(sla))
  })
})

function resolvedFont(scope: Element) {
  const probe = document.createElement('span')
  probe.style.fontFamily = font.family
  scope.append(probe)
  const value = getComputedStyle(probe).fontFamily
  probe.remove()
  return value
}
