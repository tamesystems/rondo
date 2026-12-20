// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { parseOrchestrationMetadata, type StepTransformation } from './graph-ir.ts'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import { WireMapper } from './WireMapper.tsx'

// happy-dom cannot parse `@layer` rules Remix inserts for `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function mountNode(node: RemixNode) {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const render = (next: RemixNode) => {
    root!.render(next)
    root!.flush()
  }
  render(node)
  return { container, rerender: render }
}

function buildFixture(
  transformations: readonly StepTransformation[],
  stepInputs: StepLiveSyncState['stepInputs'],
) {
  const doc = parseOrchestrationMetadata(
    {
      name: 'ORCH_WireMapperPaired',
      description: 'Fixture for OP1-A3d-3b-2 WireMapper paired tables',
      productCode: '41',
      inputTypes: [
        { name: 'OrderNumber', type: 'Numeric', required: true },
        { name: 'Branch', type: 'String' },
      ],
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
          falseActions: [],
        },
        {
          id: 'step_target',
          name: 'Post transfer',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          omwObjectName: 'SREQ_PostTransfer',
          transformations: transformations.map((t) => ({
            ...t.extra,
            input: t.source,
            output: t.target,
            ...(t.defaultValue !== undefined ? { defaultValue: t.defaultValue } : {}),
          })),
        },
      ],
    },
    { omwObjectName: 'ORCH_WireMapperPaired' },
  )
  const step = doc.steps[2]!
  const stepLiveSync: StepLiveSyncState = {
    key: { objectId: 'SREQ_PostTransfer', stepId: step.id, documentRevision: 1 },
    status: 'current',
    stepInputs,
    availableOutputs: [],
  }
  const samplePayload = {
    OrderNumber: 4471,
    Branch: 'M30',
    'step_prior.LotStatus': 'AVAILABLE',
  }
  return { doc, step, stepLiveSync, samplePayload }
}

const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

describe('OP1-A3d-3b-2 WireMapper right Step inputs table, keyboard/pointer wiring, paired highlight, and Map matching names', () => {
  it('AT1: renders Step inputs ScrollingTable with all §5.3 columns, StatusBadges, Remove mapping on removed input, and zero legacy target-card controls', () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture(
      [
        { source: 'OrderNumber', target: 'OrderNo', extra: {} },
        { source: '', target: 'Company', defaultValue: '00001', extra: {} },
        { source: 'Branch', target: 'BranchCode', extra: {} },
        { source: 'DeletedField', target: 'LegacyCode', extra: {} },
        { source: 'Branch', target: 'ObsoleteParam', extra: {} },
      ],
      [
        { name: 'OrderNo', type: 'Numeric', required: true },
        { name: 'Company', type: 'String', required: false },
        { name: 'LineType', type: 'String', required: true },
        { name: 'BranchCode', type: 'Numeric', required: false },
        { name: 'LegacyCode', type: 'String', required: false },
      ],
    )
    const onRemove = vi.fn()
    const { container, rerender } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={onRemove}
        onUpdateIterateOver={vi.fn()}
      />,
    )

    const inputsRegion = container.querySelector('[role="region"][aria-label*="Step inputs"]')
    expect(inputsRegion).not.toBeNull()

    const headers = Array.from(inputsRegion!.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim(),
    )
    expect(headers).toEqual(['Input', 'Type', 'From', 'Default', 'Status'])

    const row = (target: string) =>
      inputsRegion!.querySelector<HTMLTableRowElement>(`tr[data-wire-target="${target}"]`)

    expect(row('OrderNo')?.textContent).toContain('Mapped')
    expect(row('OrderNo')?.textContent).toContain('OrderNumber')
    expect(row('Company')?.textContent).toContain('Uses default')
    expect(row('Company')?.textContent).toContain('00001')
    expect(row('LineType')?.textContent).toContain('Required')
    expect(row('BranchCode')?.textContent).toContain('Type differs')
    expect(row('LegacyCode')?.textContent).toContain('Missing source')
    expect(row('ObsoleteParam')?.textContent).toContain('No longer in component')

    const removeBtn = Array.from(
      row('ObsoleteParam')!.querySelectorAll<HTMLButtonElement>('button'),
    ).find((b) => b.textContent?.trim() === 'Remove mapping')
    expect(removeBtn).toBeDefined()
    removeBtn!.click()
    root!.flush()
    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(onRemove).toHaveBeenCalledWith(4)

    // Zero legacy target-card text inputs or + Wire Input / Auto-Wire buttons
    expect(container.querySelectorAll('input').length).toBe(0)
    const buttonTexts = Array.from(container.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    )
    expect(buttonTexts.some((t) => t?.includes('+ Wire Input'))).toBe(false)
    expect(buttonTexts.some((t) => t?.includes('Auto-Wire'))).toBe(false)

    // readOnly hides Remove mapping
    rerender(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        readOnly={true}
        onUpsertTransformation={vi.fn()}
        onRemoveTransformation={onRemove}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    const roObsolete = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="ObsoleteParam"]',
    )!
    expect(roObsolete.querySelector('button')).toBeNull()
  })

  it('AT2: connects via keyboard Enter arm-and-target preserving defaultValue and extra, removes via Delete, and blocks both when readOnly', () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture(
      [
        { source: '', target: 'Company', defaultValue: '00001', extra: { preserveMe: 'yes' } },
        { source: 'Branch', target: 'BranchPlant', extra: {} },
      ],
      [
        { name: 'Company', type: 'String', required: false },
        { name: 'OrderNo', type: 'Numeric', required: true },
        { name: 'BranchPlant', type: 'String', required: false },
      ],
    )
    const onUpsert = vi.fn()
    const onRemove = vi.fn()
    const { container, rerender } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={onRemove}
        onUpdateIterateOver={vi.fn()}
      />,
    )

    // Focus value row -> Enter arms -> focus target input row with existing defaultValue/extra -> Enter connects
    const lotRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_prior.LotStatus"]',
    )!
    lotRow.focus()
    lotRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root!.flush()
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Choose a step input for step_prior.LotStatus',
    )

    const companyRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="Company"]',
    )!
    companyRow.focus()
    companyRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root!.flush()

    expect(onUpsert).toHaveBeenCalledTimes(1)
    expect(onUpsert).toHaveBeenCalledWith(0, {
      source: 'step_prior.LotStatus',
      target: 'Company',
      defaultValue: '00001',
      extra: { preserveMe: 'yes' },
    })
    expect(container.querySelector('[role="status"]')).toBeNull()

    // Connect an unmapped input with no existing transformation
    const orderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )!
    orderRow.focus()
    orderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root!.flush()

    const orderNoRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="OrderNo"]',
    )!
    orderNoRow.focus()
    orderNoRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root!.flush()

    expect(onUpsert).toHaveBeenCalledTimes(2)
    expect(onUpsert).toHaveBeenLastCalledWith(undefined, {
      source: 'OrderNumber',
      target: 'OrderNo',
      extra: {},
    })
    expect(container.querySelector('[role="status"]')).toBeNull()

    // Press Delete on a mapped input row -> calls onRemoveTransformation
    const branchPlantRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="BranchPlant"]',
    )!
    branchPlantRow.focus()
    branchPlantRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    root!.flush()
    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(onRemove).toHaveBeenCalledWith(1)

    // readOnly={true} blocks both connect and delete
    onUpsert.mockClear()
    onRemove.mockClear()
    rerender(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        readOnly={true}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={onRemove}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    const roOrderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )!
    const roOrderNoRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="OrderNo"]',
    )!
    const roBranchPlantRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="BranchPlant"]',
    )!
    roOrderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    roOrderNoRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    roBranchPlantRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    root!.flush()

    expect(onUpsert).not.toHaveBeenCalled()
    expect(onRemove).not.toHaveBeenCalled()
  })

  it('AT3: connects via pointer drag ignoring disabled/missing/readOnly, and synchronizes paired row and wire highlights on hover and focus', async () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture(
      [
        { source: 'OrderNumber', target: 'OrderNo', extra: {} },
        { source: 'Branch', target: 'BranchPlant', extra: {} },
        { source: 'DeletedField', target: 'LegacyCode', extra: {} },
      ],
      [
        { name: 'OrderNo', type: 'Numeric', required: true },
        { name: 'BranchPlant', type: 'String', required: false },
        { name: 'LegacyCode', type: 'String', required: false },
        { name: 'LineType', type: 'String', required: false },
      ],
    )
    const onUpsert = vi.fn()
    const { container, rerender } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )

    const srcOrder = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )!
    const srcBranch = container.querySelector<HTMLTableRowElement>('tr[data-wire-source="Branch"]')!
    const srcMissing = container.querySelector<HTMLTableRowElement>(
      'tr[data-missing-source][data-wire-source="DeletedField"]',
    )!
    const srcDisabled = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_true.TrueCode"]',
    )!
    const dstOrder = container.querySelector<HTMLTableRowElement>('tr[data-wire-target="OrderNo"]')!
    const dstBranch = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="BranchPlant"]',
    )!
    const dstLegacy = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="LegacyCode"]',
    )!
    const dstLineType = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="LineType"]',
    )!

    // Pointer drag from usable source to target connects
    srcOrder.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    dstLineType.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    root!.flush()
    expect(onUpsert).toHaveBeenCalledTimes(1)
    expect(onUpsert).toHaveBeenCalledWith(undefined, {
      source: 'OrderNumber',
      target: 'LineType',
      extra: {},
    })

    // Pointer drag from disabled or Missing source rows is ignored
    onUpsert.mockClear()
    srcDisabled.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    dstLineType.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    srcMissing.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    dstLineType.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    root!.flush()
    expect(onUpsert).not.toHaveBeenCalled()

    // Measure SVG overlay to test paired row + wire highlighting
    const mapperRoot = container.querySelector<HTMLElement>('[aria-label="Visual Wire Mapper"]')!
    const splitGrid = mapperRoot.lastElementChild as HTMLDivElement
    vi.spyOn(splitGrid, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 820, 420))
    vi.spyOn(srcMissing, 'getBoundingClientRect').mockReturnValue(makeRect(10, 40, 300, 24))
    vi.spyOn(srcOrder, 'getBoundingClientRect').mockReturnValue(makeRect(10, 100, 300, 24))
    vi.spyOn(srcBranch, 'getBoundingClientRect').mockReturnValue(makeRect(10, 160, 300, 24))
    vi.spyOn(dstOrder, 'getBoundingClientRect').mockReturnValue(makeRect(440, 80, 340, 24))
    vi.spyOn(dstBranch, 'getBoundingClientRect').mockReturnValue(makeRect(440, 140, 340, 24))
    vi.spyOn(dstLegacy, 'getBoundingClientRect').mockReturnValue(makeRect(440, 200, 340, 24))

    window.dispatchEvent(new Event('resize'))
    await Promise.resolve()
    root!.flush()

    const wireGroups = () =>
      Array.from(
        container.querySelectorAll<SVGGElement>(
          'svg[aria-label="Visual variable mapping wires (3 connected)"] g',
        ),
      )
    expect(wireGroups().length).toBe(3)
    expect(wireGroups().map((g) => g.style.opacity)).toEqual(['1', '1', '1'])

    // Hover left row OrderNumber -> highlights both rows and keeps OrderNumber wire opaque while dimming others
    srcOrder.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    root!.flush()
    expect(srcOrder.hasAttribute('data-highlighted')).toBe(true)
    expect(dstOrder.hasAttribute('data-highlighted')).toBe(true)
    expect(srcBranch.hasAttribute('data-highlighted')).toBe(false)
    expect(dstBranch.hasAttribute('data-highlighted')).toBe(false)
    expect(wireGroups().map((g) => g.style.opacity)).toEqual(['1', '0.22', '0.22'])

    srcOrder.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
    root!.flush()
    expect(wireGroups().map((g) => g.style.opacity)).toEqual(['1', '1', '1'])

    // Focus right row BranchPlant -> highlights both rows and keeps Branch wire opaque while dimming others
    dstBranch.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    root!.flush()
    expect(dstBranch.hasAttribute('data-highlighted')).toBe(true)
    expect(srcBranch.hasAttribute('data-highlighted')).toBe(true)
    expect(srcOrder.hasAttribute('data-highlighted')).toBe(false)
    expect(dstOrder.hasAttribute('data-highlighted')).toBe(false)
    expect(wireGroups().map((g) => g.style.opacity)).toEqual(['0.22', '1', '0.22'])

    dstBranch.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    root!.flush()
    expect(wireGroups().map((g) => g.style.opacity)).toEqual(['1', '1', '1'])

    // Hover right row LegacyCode (missing source) -> highlights both rows and keeps dashed wire opaque
    dstLegacy.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    root!.flush()
    expect(dstLegacy.hasAttribute('data-highlighted')).toBe(true)
    expect(srcMissing.hasAttribute('data-highlighted')).toBe(true)
    expect(wireGroups().map((g) => g.style.opacity)).toEqual(['0.22', '0.22', '1'])

    // readOnly={true} blocks pointer drag
    rerender(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        readOnly={true}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    container
      .querySelector<HTMLTableRowElement>('tr[data-wire-source="OrderNumber"]')!
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    container
      .querySelector<HTMLTableRowElement>('tr[data-wire-target="LineType"]')!
      .dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    root!.flush()
    expect(onUpsert).not.toHaveBeenCalled()
  })

  it('AT4: maps all matching names via Map N matching names toolbar button and omits it when 0 match or readOnly', () => {
    const { doc, step, stepLiveSync, samplePayload } = buildFixture(
      [],
      [
        { name: 'OrderNumber', type: 'Numeric', required: true },
        { name: 'Branch', type: 'String', required: false },
        { name: 'TrueCode', type: 'String', required: false },
        { name: 'UnmatchedInput', type: 'String', required: false },
      ],
    )
    const onUpsert = vi.fn()
    const { container, rerender } = mountNode(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )

    const findMatchBtn = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('matching name'),
      )

    const matchBtn = findMatchBtn()
    expect(matchBtn).toBeDefined()
    expect(matchBtn!.textContent?.trim()).toBe('Map 2 matching names')

    // Arm a source before clicking Map 2 matching names to verify arming clears
    container.querySelector<HTMLTableRowElement>('tr[data-wire-source="OrderNumber"]')!.click()
    root!.flush()
    expect(container.querySelector('[role="status"]')).not.toBeNull()

    matchBtn!.click()
    root!.flush()

    expect(onUpsert).toHaveBeenCalledTimes(2)
    expect(onUpsert).toHaveBeenNthCalledWith(1, undefined, {
      source: 'OrderNumber',
      target: 'OrderNumber',
      extra: {},
    })
    expect(onUpsert).toHaveBeenNthCalledWith(2, undefined, {
      source: 'Branch',
      target: 'Branch',
      extra: {},
    })
    expect(container.querySelector('[role="status"]')).toBeNull()

    // readOnly={true} omits Map N matching names
    rerender(
      <WireMapper
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        stepLiveSync={stepLiveSync}
        readOnly={true}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    expect(findMatchBtn()).toBeUndefined()

    // 0 matching inputs omits Map N matching names
    const mappedFixture = buildFixture(
      [
        { source: 'OrderNumber', target: 'OrderNumber', extra: {} },
        { source: 'Branch', target: 'Branch', extra: {} },
      ],
      stepLiveSync.stepInputs,
    )
    rerender(
      <WireMapper
        doc={mappedFixture.doc}
        step={mappedFixture.step}
        samplePayload={mappedFixture.samplePayload}
        stepLiveSync={mappedFixture.stepLiveSync}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={vi.fn()}
        onUpdateIterateOver={vi.fn()}
      />,
    )
    expect(findMatchBtn()).toBeUndefined()
  })
})
