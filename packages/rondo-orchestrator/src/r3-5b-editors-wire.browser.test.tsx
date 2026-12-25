import { color } from '@tamesystems/rondo-ui'
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { ConnectionEditor } from './connection-editor.tsx'
import { FormRequestEditor } from './form-request-editor.tsx'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import type { StudioUdoType } from './core.ts'
import { createOfflineStudioClient, createOfflineStudioWriteClient } from './index.ts'
import { renderLexOutlineMaster } from './lex-outline-detail.tsx'
import { LifecycleModal } from './LifecycleModal.tsx'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import { WireMapper } from './WireMapper.tsx'
import { openWorkbenchDoc } from './workbench-doc.ts'

const roots: ReturnType<typeof createRoot>[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
  await page.viewport(1280, 800)
})

function mount(node: RemixNode, width = '100%') {
  const host = document.createElement('div')
  host.style.width = width
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return host
}
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const rect = (el: Element) => el.getBoundingClientRect()
const sample = async (udoType: StudioUdoType, name: string) =>
  (await createOfflineStudioClient().getSingleUdo(udoType, name)).metaData as Record<
    string,
    unknown
  >

const missing = 'DeletedUpstreamField'
const inputs = ['BranchPlant', 'WarehouseCode', 'LegacyLotRef']

function wireFixture(width: number) {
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
            { input: missing, output: 'LegacyLotRef' },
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
    stepInputs: inputs.map((name) => ({ name, type: 'String', required: name !== 'LegacyLotRef' })),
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
    `${width}px`,
  )
}

/** The mapper is 740px wide docked at 1440px and 856px wide in the XL modal at 1000px. */
const MAPPER_WIDTHS = [
  ['docked at 1440px', 740],
  ['in the XL modal at 1000px', 856],
] as const

describe('AT1: WireMapper tables in Chromium', () => {
  it.each(MAPPER_WIDTHS)('fits both tables with no sideways scroll %s', async (_, width) => {
    const host = wireFixture(width)
    await frame()
    const regions = [...host.querySelectorAll<HTMLElement>('[data-wire-table] [role="region"]')]
    expect(regions).toHaveLength(2)
    for (const region of regions) {
      expect(region.scrollWidth, region.getAttribute('aria-label')!).toBeLessThanOrEqual(
        region.clientWidth,
      )
    }
    expect(host.textContent).not.toContain('Scroll table right')
    expect(host.querySelector('[aria-label="Scroll table right"]')).toBeNull()
  })

  it.each(MAPPER_WIDTHS)('ends a From value before the Status column %s', async (_, width) => {
    const host = wireFixture(width)
    await frame()
    const rows = [...host.querySelectorAll<HTMLElement>('tr[data-wire-target]')]
    expect(rows.map((row) => row.dataset['wireTarget'])).toEqual(inputs)
    const from = rows.flatMap((row) => [
      ...row.querySelectorAll<HTMLElement>('td:nth-child(3) span[title]'),
    ])
    expect(from.map((el) => el.title)).toEqual(['BranchPlant', missing])
    for (const el of from) {
      const status = el.closest('tr')!.querySelector('td:last-child')!
      const style = getComputedStyle(el)
      expect(rect(el).right, el.title).toBeLessThanOrEqual(rect(status).left + 0.5)
      expect([style.whiteSpace, style.textOverflow, style.overflowX]).toEqual([
        'nowrap',
        'ellipsis',
        'hidden',
      ])
      expect(el.clientWidth, el.title).toBeGreaterThan(40)
    }
  })

  it('stacks the Missing source pill under the value name in a 280px lane', async () => {
    const host = wireFixture(740)
    await frame()
    const lane = host.querySelector<HTMLElement>('[data-wire-table]')!
    expect(Math.round(rect(lane).width)).toBe(280)
    const row = lane.querySelector<HTMLElement>('tr[data-missing-source]')!
    const name = row.querySelector<HTMLElement>(`span[title="${missing}"]`)!
    const pill = [...row.querySelectorAll('span')].find(
      (el) => el.childElementCount === 0 && el.textContent === 'Missing source',
    )!.parentElement!
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth)
    expect(rect(pill).top).toBeGreaterThanOrEqual(rect(name).bottom)
    expect(rect(pill).right).toBeLessThanOrEqual(rect(lane).right)
    expect(rect(pill).left).toBeGreaterThanOrEqual(rect(lane).left)
  })

  it('keeps the Missing source pill beside the value name in a wider lane', async () => {
    const host = wireFixture(856)
    await frame()
    const row = host.querySelector<HTMLElement>('[data-wire-table] tr[data-missing-source]')!
    const name = row.querySelector<HTMLElement>(`span[title="${missing}"]`)!
    const pill = [...row.querySelectorAll('span')].find(
      (el) => el.childElementCount === 0 && el.textContent === 'Missing source',
    )!.parentElement!
    expect(rect(pill).left).toBeGreaterThanOrEqual(rect(name).right)
    expect(rect(pill).right).toBeLessThanOrEqual(rect(row).right)
  })
})

describe('AT2: Logic Extension outline rows in Chromium', () => {
  async function outline() {
    const rawSnapshot = await sample('LEX', 'LEX_CreditExposure')
    const host = mount(
      renderLexOutlineMaster({ rawSnapshot, readOnly: false, onPatchWire: vi.fn() }),
      '304px',
    )
    const rows = [...host.querySelectorAll<HTMLElement>('[data-lex-stmt-row]')]
    expect(rows.length).toBeGreaterThan(3)
    return rows
  }
  const actions = (row: Element) => row.querySelector<HTMLElement>('[data-lex-row-actions]')!
  const shown = (row: Element) => getComputedStyle(actions(row)).display !== 'none'
  /** The statement name: the second text-only span, after the line number. */
  const summary = (row: Element) =>
    [...row.querySelectorAll<HTMLElement>('button[aria-pressed] span')].filter(
      (span) => span.childElementCount === 0,
    )[1]!

  it('hides row actions until the row is hovered, focused or selected', async () => {
    const rows = await outline()
    expect(rows.map(shown)).toEqual(rows.map(() => false))
    await userEvent.hover(rows[1]!)
    expect(rows.map(shown)).toEqual(rows.map((_, i) => i === 1))
    await userEvent.unhover(rows[1]!)
    rows[2]!.querySelector<HTMLElement>('button[aria-pressed]')!.focus()
    expect(rows.map(shown)).toEqual(rows.map((_, i) => i === 2))
    await userEvent.click(rows[0]!.querySelector('button[aria-pressed]')!)
    await userEvent.unhover(rows[0]!)
    rows[3]!.querySelector<HTMLElement>('button[aria-pressed]')!.focus()
    expect(rows.map(shown)).toEqual(rows.map((_, i) => i === 0 || i === 3))
    expect(actions(rows[0]!).querySelectorAll('button')).toHaveLength(3)
  })

  it('gives a resting row the width its actions used, so short names show whole', async () => {
    const rows = await outline()
    const short = rows.filter((row) => summary(row).textContent!.length <= 26)
    expect(short.length).toBeGreaterThan(4)
    for (const row of short) {
      const name = summary(row)
      expect(name.scrollWidth, name.textContent!).toBeLessThanOrEqual(name.clientWidth)
    }
    // A name too long for the row gives up that width only while its actions show.
    const long = rows.find((row) => summary(row).scrollWidth > summary(row).clientWidth)!
    const resting = summary(long).clientWidth
    await userEvent.hover(long)
    expect(shown(long)).toBe(true)
    expect(resting - summary(long).clientWidth).toBeGreaterThan(80)
  })
})

describe('AT4: Form and Connection editors in Chromium', () => {
  it('gives each form control button a 28px or larger target', async () => {
    await page.viewport(1440, 900)
    const host = mount(
      <FormRequestEditor
        rawSnapshot={await sample('SREQ', 'SREQ_P4113_Transfer')}
        studioClient={createOfflineStudioClient()}
        readOnly={false}
        onPatchWire={vi.fn()}
      />,
      '1114px',
    )
    const controlButtons = () => [
      ...host.querySelectorAll<HTMLElement>(
        '[data-form-request-controls] [data-control-id] button',
      ),
    ]
    await expect.poll(() => controlButtons().length).toBe(12)
    for (const button of controlButtons()) {
      const label = button.getAttribute('aria-label')!
      expect(rect(button).width, label).toBeGreaterThanOrEqual(28)
      expect(rect(button).height, label).toBeGreaterThanOrEqual(28)
    }
  })

  it('spans the Endpoint URL across two columns and shows it whole', async () => {
    await page.viewport(1440, 900)
    const host = mount(
      <ConnectionEditor
        rawSnapshot={await sample('CONNECTIONS', 'CONN_PlantPrintGateway')}
        environment="JDV920"
        canWriteInEnvironment
        readOnly={false}
        onPatchWire={vi.fn()}
      />,
      '1114px',
    )
    const field = (id: string) => host.querySelector<HTMLInputElement>(`#cm-${id}`)!
    const [type, endpoint, env] = [field('connectionType'), field('endpoint'), field('environment')]
    expect(endpoint.value).toMatch(/^https:\/\//)
    expect(rect(endpoint).width).toBeCloseTo(rect(type).width * 2 + 8, 0)
    expect(rect(endpoint).top).toBe(rect(type).top)
    expect(rect(env).left).toBeGreaterThanOrEqual(rect(endpoint).right)
    expect(endpoint.scrollWidth).toBeLessThanOrEqual(endpoint.clientWidth)
  })

  it('keeps the Endpoint URL inside a one-column editor', async () => {
    const host = mount(
      <ConnectionEditor
        rawSnapshot={await sample('CONNECTIONS', 'CONN_PlantPrintGateway')}
        environment="JDV920"
        canWriteInEnvironment
        readOnly={false}
        onPatchWire={vi.fn()}
      />,
      '300px',
    )
    const endpoint = host.querySelector<HTMLInputElement>('#cm-endpoint')!
    expect(rect(endpoint).right).toBeLessThanOrEqual(rect(host).right)
    expect(rect(endpoint).width).toBeGreaterThan(200)
  })
})

describe('AT5: Studio ZIP cards in Chromium', () => {
  it('stretches both cards to one height and mutes the idle helper text', async () => {
    const id = 'ORCH_260101001'
    const readClient = createOfflineStudioClient()
    const doc = openWorkbenchDoc({
      family: 'orchestration',
      single: await readClient.getSingleUdo('ORCH', id),
    })
    const host = mount(
      <>
        <LifecycleModal
          canvasAttention={[]}
          doc={doc}
          readClient={readClient}
          writeClient={createOfflineStudioWriteClient()}
          security={await readClient.getActionSecurity('ORCH')}
          securityState="ready"
          dependencies={[]}
          usages={[]}
          captureTicket={() => ({
            sessionId: 1,
            docLoadId: 1,
            revision: 0,
            family: doc.family,
            omwObjectName: id,
          })}
          isDocumentTicketCurrent={() => true}
          onAppliedWrite={vi.fn()}
          onClose={vi.fn()}
        />
        <span data-reference="" style={{ color: color.textSecondary }} />
      </>,
    )
    await page.getByRole('button', { name: 'Studio ZIP', exact: true }).click()
    const cards = [...host.querySelectorAll<HTMLElement>('dialog section')].filter((s) =>
      /^(Export from|Import into) /.test(s.querySelector('h3')?.textContent ?? ''),
    )
    expect(cards).toHaveLength(2)
    const [exportCard, importCard] = cards.map(rect)
    expect(exportCard!.top).toBe(importCard!.top)
    expect(Math.abs(exportCard!.height - importCard!.height)).toBeLessThan(1)
    const helper = [...cards[1]!.querySelectorAll('*')].find(
      (el) => el.childElementCount === 0 && el.textContent === 'Upload a Studio ZIP archive first.',
    )!
    const reference = host.querySelector('[data-reference]')!
    expect(getComputedStyle(helper).color).toBe(getComputedStyle(reference).color)
    expect(getComputedStyle(helper).color).not.toBe(getComputedStyle(cards[1]!).color)
  })
})
