import { Button } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import { parseOrchestrationMetadata } from './graph-ir.ts'
import { buildImpactMap } from './impact-map.ts'
import { renderImpactMap } from './ImpactMapView.tsx'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import type { StepKey } from './step-index.ts'
import { openWorkbenchDoc, pushWorkbenchPatches } from './workbench-doc.ts'

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mount(node: RemixNode, widthPx: number): HTMLDivElement {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.width = `${widthPx}px`
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => root.dispose())
  root.render(node)
  root.flush()
  return host
}

function receiptMap() {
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
          name: 'Read receipt',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          description: 'Reads F43121.',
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
    focusKey: 'post' as StepKey,
  })!
}

const visible = (node: Element) => {
  const box = node.getBoundingClientRect()
  return box.width > 8 && box.height > 8 && getComputedStyle(node).clipPath === 'none'
}

/** The innermost elements whose whole text is `text`. */
const labelled = (host: Element, text: string) =>
  [...host.querySelectorAll('*')].filter(
    (node) => node.childElementCount === 0 && node.textContent === text,
  )

describe('Impact map markings in Chromium', () => {
  for (const [layout, width] of [
    ['wide', 1000],
    ['narrow', 520],
  ] as const) {
    it(`shows the word Affected on an affected step in the ${layout} layout`, () => {
      const host = mount(renderImpactMap({ map: receiptMap(), onSelectStep: () => {} }), width)
      // Both layouts are in the document; the container query shows one of them.
      const shown = [...host.querySelectorAll('ul[aria-label="Steps"] > li')].filter(
        (item) => item.textContent?.includes('Read receipt') && visible(item),
      )
      expect(shown).toHaveLength(1)
      const words = labelled(shown[0]!, 'Affected')
      expect(words).toHaveLength(1)
      expect(visible(words[0]!)).toBe(true)
      // The label sits inside its node without covering the step name.
      const node = shown[0]!.getBoundingClientRect()
      const name = shown[0]!.querySelector('strong')!.getBoundingClientRect()
      const word = words[0]!.getBoundingClientRect()
      expect(word.right).toBeLessThanOrEqual(node.right)
      expect(word.bottom <= name.top || word.left >= name.right).toBe(true)
    })
  }

  it('draws a legend swatch beside every legend word', () => {
    const host = mount(renderImpactMap({ map: receiptMap(), onSelectStep: () => {} }), 1000)
    const entries = [...host.querySelectorAll('ul[aria-label="Legend"] > li')]
    expect(entries.map((entry) => entry.textContent)).toEqual([
      'Changed',
      'Affected',
      'Can’t trace',
      'Writes',
      'Reads',
    ])
    for (const entry of entries) {
      expect(visible(entry)).toBe(true)
      expect(entry.firstElementChild!.getBoundingClientRect().width).toBeGreaterThanOrEqual(10)
    }
  })
})

describe('Outgoing wire diff drawer in Chromium', () => {
  function openDrawer(): HTMLElement {
    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: {
        omwObjectName: 'ORC_ID',
        name: 'Order intake',
        description: 'Fixture',
        udoType: 'ORCH',
        productCode: '41',
        lifecycle: 'personal',
        metaData: { shortDesc: 'Old text', vendorBlob: { a: 1 }, steps: [] },
        rawEnvelope: {},
      },
    })
    const doc = pushWorkbenchPatches(opened, [
      { op: 'set', path: ['shortDesc'], value: 'New text' },
    ])
    return mount(
      <>
        <Button size="sm" variant="secondary">
          Reference secondary
        </Button>
        <Button size="sm" variant="primary">
          Reference primary
        </Button>
        <OutgoingWireDiffDrawer
          doc={doc}
          open
          onClose={() => {}}
          onProceedToSave={() => {}}
          onOpenDiffAndSource={() => {}}
        />
      </>,
      1000,
    )
  }

  it('is 480px wide at a 1000px viewport', async () => {
    await page.viewport(1000, 760)
    const dialog = openDrawer().querySelector('[role="dialog"]')!
    expect(Math.round(dialog.getBoundingClientRect().width)).toBe(480)
  })

  it('stays inside a narrow viewport', async () => {
    await page.viewport(400, 760)
    const dialog = openDrawer().querySelector('[role="dialog"]')!
    expect(dialog.getBoundingClientRect().left).toBeGreaterThanOrEqual(0)
    expect(Math.round(dialog.getBoundingClientRect().width)).toBe(368)
  })

  it('uses the shared small button for every text action', async () => {
    await page.viewport(1000, 760)
    const host = openDrawer()
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === label)
    const metrics = (node: Element) => {
      const style = getComputedStyle(node)
      return [style.height, style.fontSize, style.paddingLeft, style.borderRadius].join(' ')
    }
    for (const [label, variant] of [
      ['Close', 'secondary'],
      ['Continue to lifecycle and save', 'primary'],
      ['Inspect in Diff & Source', 'secondary'],
    ] as const) {
      expect(button(label), label).toBeDefined()
      expect(button(label)!.closest('[role="dialog"]'), label).not.toBeNull()
      expect(metrics(button(label)!), label).toBe(metrics(button(`Reference ${variant}`)!))
    }
  })

  it('tints the before and after rows differently from the card', async () => {
    await page.viewport(1000, 760)
    const row = openDrawer().querySelector('[data-wire-path="shortDesc"]')!
    const tints = [...row.querySelectorAll('dl > div')].map(
      (side) => getComputedStyle(side).backgroundColor,
    )
    expect(tints).toHaveLength(2)
    expect(tints[0]).not.toBe(tints[1])
    for (const tint of tints) {
      expect(tint).not.toBe('rgba(0, 0, 0, 0)')
      expect(tint).not.toBe(getComputedStyle(row).backgroundColor)
    }
  })
})
