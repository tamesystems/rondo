import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { color } from '@tamesystems/rondo-ui'

import { parseOrchestrationMetadata, type StepTransformation } from './graph-ir.ts'
import { AVAILABLE_VALUE_GROUPS, type StepLiveSyncState } from './step-mappings-model.ts'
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

let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function mountNode(node: RemixNode, widthPx = 920) {
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: `${widthPx}px`,
    boxSizing: 'border-box',
  })
  document.body.append(container)
  root = createRoot(container)
  const render = (next: RemixNode) => {
    root!.render(next)
    root!.flush()
  }
  render(node)
  return { container, rerender: render }
}

function buildFixture(transformations: readonly StepTransformation[]) {
  const doc = parseOrchestrationMetadata(
    {
      name: 'ORCH_WireMapperLeft',
      description: 'Fixture for OP1-A3d-3b-1 WireMapper left pane and overlay',
      productCode: '41',
      inputTypes: [
        { name: 'OrderNumber', type: 'Numeric', required: true },
        { name: 'Branch', type: 'String' },
        {
          name: 'OrderLines',
          type: 'Array',
          array: [{ name: 'LineNumber', type: 'Numeric' }],
        },
      ],
      variableTypes: [{ name: 'ApprovalNote', type: 'String', defaultValue: 'Pending' }],
      orchestrationSteps: [
        {
          id: 'step_prior',
          name: 'Get lines',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_GetLines',
          outputMappings: {
            outputMappings: [{ id: 'LotStatus', name: 'LotStatus', type: 'String' }],
          },
        },
        {
          id: 'step_rule',
          name: 'Branch check',
          type: 'Rule',
          omwObjectName: 'RULE_Branch',
          trueActions: [
            {
              id: 'step_true',
              name: 'Approve path',
              type: 'ServiceRequest',
              subType: 'FORM_REQUEST',
              omwObjectName: 'SREQ_Approve',
              outputMappings: {
                outputMappings: [{ id: 'TrueCode', name: 'TrueCode', type: 'String' }],
              },
            },
          ],
          falseActions: [
            {
              id: 'step_false',
              name: 'Hold path',
              type: 'ServiceRequest',
              subType: 'FORM_REQUEST',
              omwObjectName: 'SREQ_Hold',
              outputMappings: {
                outputMappings: [{ id: 'FalseCode', name: 'FalseCode', type: 'String' }],
              },
            },
          ],
        },
        {
          id: 'step_target',
          name: 'Post transfer',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_PostTransfer',
          iterateOver: 'OrderLines',
          transformations: transformations.map((t) => ({
            input: t.source,
            output: t.target,
            ...(t.defaultValue !== undefined ? { defaultValue: t.defaultValue } : {}),
          })),
        },
        {
          id: 'step_later',
          name: 'Notify buyer',
          type: 'Notification',
          omwObjectName: 'NTF_Buyer',
          outputMappings: {
            outputMappings: [{ id: 'NoticeId', name: 'NoticeId', type: 'String' }],
          },
        },
      ],
    },
    { omwObjectName: 'ORCH_WireMapperLeft' },
  )
  const step = doc.steps[2]!
  const stepLiveSync: StepLiveSyncState = {
    key: { objectId: 'SREQ_PostTransfer', stepId: step.id, documentRevision: 1 },
    status: 'current',
    stepInputs: [
      { name: 'OrderNo', type: 'Numeric', required: true },
      { name: 'LegacyCode', type: 'String', required: false },
    ],
    availableOutputs: [
      { name: 'Lines', type: 'Array', isArray: true, stepId: 'step_prior', stepName: 'Get lines' },
    ],
  }
  const samplePayload = {
    OrderNumber: 4471,
    Branch: 'M30',
    OrderLines: [{ LineNumber: 10 }],
    'step_prior.LotStatus': 'AVAILABLE',
  }
  return { doc, step, stepLiveSync, samplePayload }
}

function parseBezierEndpoints(d: string): { x1: number; y1: number; x2: number; y2: number } {
  const match =
    /^M\s+([\d.-]+)\s+([\d.-]+)\s+C\s+[\d.-]+\s+[\d.-]+,\s+[\d.-]+\s+[\d.-]+,\s+([\d.-]+)\s+([\d.-]+)$/.exec(
      d.trim(),
    )
  expect(match).not.toBeNull()
  return {
    x1: Number(match![1]),
    y1: Number(match![2]),
    x2: Number(match![3]),
    y2: Number(match![4]),
  }
}

describe('OP1-A3d-3b-1 WireMapper left Available values, Banner, container query, and dashed missing-source overlay', () => {
  it('labels the repeat choices with the current single-run behavior', () => {
    const { doc, step } = buildFixture([])
    const { container } = mountNode(
      <WireMapper
        doc={doc}
        step={{ ...step, iterateOver: undefined }}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    expect(container.textContent).toContain('Runs once. To repeat per row, pick a list:')
  })

  it('AT1: renders Available values ScrollingTable with collapsible §1.6 groups, disabled Where usable rows, and pinned Missing source row', () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture([
      { source: 'OrderNumber', target: 'OrderNo', extra: {} },
      { source: 'DeletedField', target: 'LegacyCode', extra: {} },
    ])
    const { container } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )

    // Left pane is the Available values ScrollingTable region
    const availRegion = container.querySelector('[role="region"][aria-label*="Available values"]')
    expect(availRegion).not.toBeNull()
    expect(container.textContent).not.toContain('Upstream Outputs')

    // Pinned Missing source row sits at the very top of tbody data rows
    const dataRows = Array.from(
      availRegion!.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]'),
    )
    expect(dataRows.length).toBeGreaterThan(0)
    expect(dataRows[0]!.dataset.wireSource).toBe('DeletedField')
    expect(dataRows[0]!.hasAttribute('data-missing-source')).toBe(true)
    expect(dataRows[0]!.textContent).toContain('Missing source')

    // All 5 §1.6 groups render in exact order and collapse/expand on click
    const groupButtons = Array.from(
      availRegion!.querySelectorAll<HTMLButtonElement>('tbody button[aria-expanded]'),
    )
    const groupTitles = groupButtons.map((btn) =>
      AVAILABLE_VALUE_GROUPS.find((g) => btn.textContent?.includes(g)),
    )
    expect(groupTitles).toEqual([...AVAILABLE_VALUE_GROUPS])

    const varsBtn = groupButtons.find((b) => b.textContent?.includes('Variables'))!
    expect(varsBtn.getAttribute('aria-expanded')).toBe('true')
    expect(availRegion!.querySelector('tr[data-wire-source="ApprovalNote"]')).not.toBeNull()
    varsBtn.click()
    root!.flush()
    expect(
      Array.from(availRegion!.querySelectorAll<HTMLButtonElement>('tbody button[aria-expanded]'))
        .find((b) => b.textContent?.includes('Variables'))
        ?.getAttribute('aria-expanded'),
    ).toBe('false')
    expect(availRegion!.querySelector('tr[data-wire-source="ApprovalNote"]')).toBeNull()

    // Disabled Where usable rows for True branch only, False branch only, and Set by a later step
    const trueRow = availRegion!.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_true.TrueCode"]',
    )
    expect(trueRow?.getAttribute('aria-disabled')).toBe('true')
    expect(trueRow?.textContent).toContain('True branch only')

    const falseRow = availRegion!.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_false.FalseCode"]',
    )
    expect(falseRow?.getAttribute('aria-disabled')).toBe('true')
    expect(falseRow?.textContent).toContain('False branch only')

    const laterRow = availRegion!.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_later.NoticeId"]',
    )
    expect(laterRow?.getAttribute('aria-disabled')).toBe('true')
    expect(laterRow?.textContent).toContain('Set by a later step')
  })

  it('AT2: arms usable value via click or Enter with info Banner, cancels on Cancel or Escape without propagating, and blocks arming when readOnly', () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture([
      { source: '', target: 'OrderNo', extra: {} },
    ])
    const outerKeydown = vi.fn()
    const { container, rerender } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    container.addEventListener('keydown', outerKeydown)

    // Click usable value row -> info Banner with Choose a step input for <value> and Cancel button
    const orderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )
    expect(orderRow).not.toBeNull()
    orderRow!.click()
    root!.flush()

    const banner = container.querySelector<HTMLElement>('[role="status"]')
    expect(banner).not.toBeNull()
    expect(banner!.textContent).toContain('Choose a step input for OrderNumber')
    const cancelBtn = Array.from(banner!.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Cancel',
    )
    expect(cancelBtn).toBeDefined()
    cancelBtn!.click()
    root!.flush()
    expect(container.querySelector('[role="status"]')).toBeNull()

    // Press Enter on usable value row -> Banner appears; Escape cancels without propagating to outer container
    const lotRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_prior.LotStatus"]',
    )
    expect(lotRow).not.toBeNull()
    lotRow!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root!.flush()
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Choose a step input for step_prior.LotStatus',
    )
    outerKeydown.mockClear()

    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    lotRow!.dispatchEvent(escEvent)
    root!.flush()
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(escEvent.defaultPrevented).toBe(true)
    expect(outerKeydown).not.toHaveBeenCalled()

    // Pressing Escape when nothing is armed propagates normally
    lotRow!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    expect(outerKeydown).toHaveBeenCalledTimes(1)

    // readOnly={true} prevents arming via click or Enter
    rerender(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        readOnly={true}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    const roOrderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )!
    roOrderRow.click()
    roOrderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root!.flush()
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('AT3: draws missing-source wires dashed in color.danger from the pinned row, valid wires solid in color.brand, and uses @container (min-width: 720px)', async () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture([
      { source: 'OrderNumber', target: 'OrderNo', extra: {} },
      { source: 'DeletedField', target: 'LegacyCode', extra: {} },
    ])
    const { container } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
      920,
    )

    // Wait for real ResizeObserver measurement in Chromium so measured SVG overlay renders
    await waitUntil(() => {
      const svg = container.querySelector<SVGSVGElement>(
        'svg[aria-label="Visual variable mapping wires (2 connected)"]',
      )
      if (!svg) {
        return false
      }
      const width = Number.parseFloat((svg.getAttribute('viewBox') ?? '').split(/\s+/)[2] ?? '0')
      return width > 200 && svg.querySelectorAll('path').length === 2
    })

    const measuredSvg = container.querySelector<SVGSVGElement>(
      'svg[aria-label="Visual variable mapping wires (2 connected)"]',
    )!
    const paths = Array.from(measuredSvg.querySelectorAll<SVGPathElement>('path'))
    expect(paths.length).toBe(2)

    const measuredMissing = measuredSvg.querySelector<SVGPathElement>(
      'path[data-missing-wire="true"]',
    )!
    expect(measuredMissing).not.toBeNull()
    expect(measuredMissing.getAttribute('stroke')).toBe(color.danger)
    expect(measuredMissing.getAttribute('stroke-dasharray')).toBe('4 4')
    const missingGroup = measuredMissing.closest('g')!
    expect(missingGroup.getAttribute('data-missing-wire')).toBe('true')
    const missingCircles = Array.from(missingGroup.querySelectorAll('circle'))
    expect(missingCircles.length).toBe(2)
    expect(missingCircles.every((c) => c.getAttribute('fill') === color.danger)).toBe(true)

    const measuredValid = paths.find((p) => p !== measuredMissing)!
    expect(measuredValid.getAttribute('stroke')).toBe(color.brand)
    expect(measuredValid.getAttribute('stroke-dasharray')).toBeNull()
    const validCircles = Array.from(measuredValid.closest('g')!.querySelectorAll('circle'))
    expect(validCircles.length).toBe(2)
    expect(validCircles.every((c) => c.getAttribute('fill') === color.brand)).toBe(true)

    // Verify measured SVG endpoints anchor directly to real DOM row midpoints in Chromium
    const mapperRoot = container.querySelector<HTMLElement>('[aria-label="Visual Wire Mapper"]')!
    const splitGrid = mapperRoot.lastElementChild as HTMLDivElement
    const missingRow = container.querySelector<HTMLElement>(
      'tr[data-missing-source][data-wire-source="DeletedField"]',
    )!
    const validRow = container.querySelector<HTMLElement>('tr[data-wire-source="OrderNumber"]')!
    const dst0 = container.querySelector<HTMLElement>('tr[data-wire-target="OrderNo"]')!
    const dst1 = container.querySelector<HTMLElement>('tr[data-wire-target="LegacyCode"]')!

    const gridRect = splitGrid.getBoundingClientRect()
    const missingRect = missingRow.getBoundingClientRect()
    const validRect = validRow.getBoundingClientRect()
    const dst0Rect = dst0.getBoundingClientRect()
    const dst1Rect = dst1.getBoundingClientRect()

    const missingPts = parseBezierEndpoints(measuredMissing.getAttribute('d') ?? '')
    expect(Math.abs(missingPts.x1 - (missingRect.right - gridRect.left))).toBeLessThanOrEqual(2)
    expect(
      Math.abs(missingPts.y1 - (missingRect.top + missingRect.height / 2 - gridRect.top)),
    ).toBeLessThanOrEqual(2)
    expect(Math.abs(missingPts.x2 - (dst1Rect.left - gridRect.left))).toBeLessThanOrEqual(2)
    expect(
      Math.abs(missingPts.y2 - (dst1Rect.top + dst1Rect.height / 2 - gridRect.top)),
    ).toBeLessThanOrEqual(2)

    const validPts = parseBezierEndpoints(measuredValid.getAttribute('d') ?? '')
    expect(Math.abs(validPts.x1 - (validRect.right - gridRect.left))).toBeLessThanOrEqual(2)
    expect(
      Math.abs(validPts.y1 - (validRect.top + validRect.height / 2 - gridRect.top)),
    ).toBeLessThanOrEqual(2)
    expect(Math.abs(validPts.x2 - (dst0Rect.left - gridRect.left))).toBeLessThanOrEqual(2)
    expect(
      Math.abs(validPts.y2 - (dst0Rect.top + dst0Rect.height / 2 - gridRect.top)),
    ).toBeLessThanOrEqual(2)

    // Real Chromium @container (min-width: 720px): wide shows side-by-side overlay, narrow hides overlay
    expect(getComputedStyle(mapperRoot).containerType).toBe('inline-size')
    expect(getComputedStyle(measuredSvg).display).not.toBe('none')
    expect(dst0Rect.left).toBeGreaterThan(validRect.right)

    container.style.width = '640px'
    await waitUntil(() => getComputedStyle(measuredSvg).display === 'none')
    expect(getComputedStyle(measuredSvg).display).toBe('none')
  })

  it('AT4: renders zero transform select controls and connects armed source as raw path without transform wrapper', async () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture([
      { source: 'trim(DeletedField)', target: 'LegacyCode', extra: {} },
    ])
    const onUpsert = vi.fn()
    const { container } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
      920,
    )
    await nextFrames(2)

    // Zero TRANSFORM_OPTIONS <select> controls exist in the DOM at wide width
    expect(container.querySelectorAll('select').length).toBe(0)

    // Arm a usable source and wire it to the target that previously held trim(DeletedField)
    const orderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )!
    expect(orderRow).not.toBeNull()
    orderRow.click()
    root!.flush()

    const targetRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="LegacyCode"]',
    )
    expect(targetRow).not.toBeNull()
    targetRow!.click()
    root!.flush()

    expect(onUpsert).toHaveBeenCalledTimes(1)
    expect(onUpsert).toHaveBeenCalledWith(0, {
      source: 'OrderNumber',
      target: 'LegacyCode',
      extra: {},
    })
    expect(container.querySelector('[role="status"]')).toBeNull()
  })
})
