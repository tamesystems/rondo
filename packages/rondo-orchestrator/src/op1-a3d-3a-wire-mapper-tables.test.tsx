// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { parseOrchestrationMetadata, type StepTransformation } from './graph-ir.ts'
import {
  AVAILABLE_VALUE_GROUPS,
  collectStepAvailableValues,
  mergeStepMappingRows,
  type AvailableValueItem,
  type StepMappingRow,
} from './step-mappings-model.ts'
import type { StudioAvailableOutputInfo, StudioStepInputInfo } from './studio-client.ts'
import {
  renderAvailableValuesTable,
  renderStepInputsTable,
  type AvailableValueGroup,
  type AvailableValuesTableProps,
  type StepInputsTableProps,
} from './wire-mapper-tables.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  vi.useRealTimers()
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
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

function buildFixture(transformations: readonly StepTransformation[] = []) {
  const doc = parseOrchestrationMetadata(
    {
      name: 'ORCH_WireTablesFixture',
      description: 'Fixture for OP1-A3d-3a wire mapper tables',
      productCode: '41',
      inputTypes: [
        { name: 'OrderNumber', type: 'Numeric', required: true },
        { name: 'Branch', type: 'String' },
        {
          name: 'OrderLines',
          type: 'Array',
          array: [
            { name: 'LineNumber', type: 'Numeric' },
            { name: 'ItemCode', type: 'String' },
          ],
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
          name: 'Enough quantity?',
          type: 'Rule',
          omwObjectName: 'RULE_Qty',
          trueActions: [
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
          ],
          falseActions: [
            {
              id: 'step_false',
              name: 'Create hold',
              type: 'ServiceRequest',
              subType: 'FORM_REQUEST',
              omwObjectName: 'SREQ_Hold',
              outputMappings: {
                outputMappings: [{ id: 'HoldCode', name: 'HoldCode', type: 'String' }],
              },
            },
          ],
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
    { omwObjectName: 'ORCH_WireTablesFixture' },
  )
  const step = doc.steps[1]!.trueActions[0]!
  const liveOutputs: readonly StudioAvailableOutputInfo[] = [
    { name: 'Lines', type: 'Array', isArray: true, stepId: 'step_prior', stepName: 'Get lines' },
  ]
  const samplePayload = {
    OrderNumber: 4471,
    Branch: 'M30-LONG-BRANCH-WAREHOUSE-DESCRIPTION-VALUE-987654321',
    OrderLines: [{ LineNumber: 10, ItemCode: 'ITEM-100' }],
    'step_prior.Lines': [{ a: 1 }, { a: 2 }],
    'step_prior.LotStatus': 'AVAILABLE',
  }
  const availableValues: readonly AvailableValueItem[] = collectStepAvailableValues(
    doc,
    step,
    liveOutputs,
    samplePayload,
  )
  return { doc, step, availableValues, samplePayload }
}

describe('OP1-A3d-3a paired Available values & Step inputs tables (§5.4)', () => {
  it('AT1: renders Available values in ScrollingTable with 5 columns, pinned Missing source row, §1.6 disclosure groups, disabled unavailable rows, and full sample Tooltip', () => {
    const { availableValues } = buildFixture()
    const props: AvailableValuesTableProps = {
      items: availableValues,
      missingSources: ['DeletedField'],
      onArmSource: vi.fn(),
      onToggleGroup: vi.fn(),
    }
    const { container } = mountNode(renderAvailableValuesTable(props))

    // Wrapped in ScrollingTable region
    const region = container.querySelector('[role="region"][aria-label*="Available values"]')
    expect(region).not.toBeNull()

    // Exact 5 columns: Value, Scope, Type, Sample, Where usable
    const headers = Array.from(container.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim(),
    )
    expect(headers).toEqual(['Value', 'Scope', 'Type', 'Sample', 'Where usable'])

    // Pinned Missing source row at the very top of tbody data rows with data-wire-source="DeletedField"
    const dataRows = Array.from(
      container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]'),
    )
    expect(dataRows.length).toBeGreaterThan(0)
    const firstRow = dataRows[0]!
    expect(firstRow.dataset.wireSource).toBe('DeletedField')
    expect(firstRow.textContent).toContain('DeletedField')
    expect(firstRow.textContent).toContain('Missing source')

    // Collapsible disclosure group headers in exact §1.6 order with aria-expanded="true"
    const groupButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('tbody button[aria-expanded]'),
    )
    expect(groupButtons.map((btn) => btn.getAttribute('aria-expanded'))).toEqual([
      'true',
      'true',
      'true',
      'true',
      'true',
    ])
    const groupTitles = groupButtons.map((btn) =>
      AVAILABLE_VALUE_GROUPS.find((g) => btn.textContent?.includes(g)),
    )
    expect(groupTitles).toEqual([...AVAILABLE_VALUE_GROUPS])

    // Dataset from earlier step reads "Rows"; array input reads "Array"
    const linesRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_prior.Lines"]',
    )
    expect(linesRow).not.toBeNull()
    expect(linesRow!.textContent).toContain('Get lines')
    expect(linesRow!.textContent).toContain('Rows')

    const arrayInputRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderLines"]',
    )
    expect(arrayInputRow).not.toBeNull()
    expect(arrayInputRow!.textContent).toContain('Array')

    // Unavailable row is disabled and shows its Where usable reason
    const falseBranchRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_false.HoldCode"]',
    )
    expect(falseBranchRow).not.toBeNull()
    expect(falseBranchRow!.getAttribute('aria-disabled')).toBe('true')
    expect(falseBranchRow!.textContent).toContain('False branch only')

    const laterStepRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_later.NoticeId"]',
    )
    expect(laterStepRow).not.toBeNull()
    expect(laterStepRow!.getAttribute('aria-disabled')).toBe('true')
    expect(laterStepRow!.textContent).toContain('Set by a later step')

    // Full sample value is shown in a Tooltip on focusin / hover
    const fullSample = 'M30-LONG-BRANCH-WAREHOUSE-DESCRIPTION-VALUE-987654321'
    const branchRow = container.querySelector<HTMLTableRowElement>('tr[data-wire-source="Branch"]')
    expect(branchRow).not.toBeNull()
    const sampleCell = branchRow!.querySelectorAll('td')[3]!
    const sampleTrigger = sampleCell.querySelector<HTMLElement>('[tabindex]') ?? sampleCell
    sampleTrigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    root!.flush()
    const tooltip = branchRow!.querySelector('[role="tooltip"]')
    expect(tooltip).not.toBeNull()
    expect(tooltip!.textContent).toContain(fullSample)

    // Collapsed group hides its rows and sets aria-expanded="false"
    const collapsed = new Set<AvailableValueGroup>(['Variables'])
    root!.render(renderAvailableValuesTable({ ...props, collapsedGroups: collapsed }))
    root!.flush()
    const varsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('tbody button[aria-expanded]'),
    ).find((b) => b.textContent?.includes('Variables'))
    expect(varsBtn?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('tr[data-wire-source="ApprovalNote"]')).toBeNull()

    // Empty table renders explicit empty copy with zero data rows
    root!.render(
      renderAvailableValuesTable({
        items: [],
        onArmSource: vi.fn(),
        onToggleGroup: vi.fn(),
      }),
    )
    root!.flush()
    expect(container.textContent).toContain('No available values')
    expect(container.querySelectorAll('tbody tr[data-row]').length).toBe(0)
  })

  it('AT2: arms usable values via Enter or click, ignores unavailable and missing rows, highlights on focus/hover, and toggles disclosure groups', () => {
    const { availableValues } = buildFixture()
    const onArmSource = vi.fn()
    const onToggleGroup = vi.fn()
    const onHighlightSource = vi.fn()

    const { container } = mountNode(
      renderAvailableValuesTable({
        items: availableValues,
        missingSources: ['DeletedField'],
        onArmSource,
        onToggleGroup,
        onHighlightSource,
      }),
    )

    // Usable row: Enter invokes onArmSource(item.path)
    const orderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )!
    expect(orderRow).not.toBeNull()
    orderRow.focus()
    orderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onArmSource).toHaveBeenCalledWith('OrderNumber')

    // Usable row: click invokes onArmSource(item.path)
    const lotRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_prior.LotStatus"]',
    )!
    lotRow.click()
    expect(onArmSource).toHaveBeenCalledWith('step_prior.LotStatus')
    expect(onArmSource).toHaveBeenCalledTimes(2)

    // Hover and focus call onHighlightSource
    lotRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    expect(onHighlightSource).toHaveBeenCalledWith('step_prior.LotStatus')
    lotRow.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
    expect(onHighlightSource).toHaveBeenLastCalledWith(undefined)

    // Unavailable row: click and Enter do NOT invoke onArmSource
    const falseBranchRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="step_false.HoldCode"]',
    )!
    falseBranchRow.click()
    falseBranchRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onArmSource).toHaveBeenCalledTimes(2)

    // Missing source row: click and Enter do NOT invoke onArmSource
    const missingRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="DeletedField"]',
    )!
    missingRow.click()
    missingRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onArmSource).toHaveBeenCalledTimes(2)

    // Toggling a group disclosure header calls onToggleGroup(group)
    const inputsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('tbody button[aria-expanded]'),
    ).find((b) => b.textContent?.includes('Inputs'))!
    inputsBtn.click()
    expect(onToggleGroup).toHaveBeenCalledWith('Inputs')

    // Read-only prevents arming via click or Enter, and armedSource marks data-armed
    root!.render(
      renderAvailableValuesTable({
        items: availableValues,
        armedSource: 'OrderNumber',
        readOnly: true,
        onArmSource,
        onToggleGroup,
        onHighlightSource,
      }),
    )
    root!.flush()
    const roOrderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-source="OrderNumber"]',
    )!
    expect(roOrderRow.hasAttribute('data-armed')).toBe(true)
    roOrderRow.click()
    roOrderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onArmSource).toHaveBeenCalledTimes(2)
  })

  it('AT3: renders Step inputs in ScrollingTable with 5 columns, §5.3 StatusBadges, verbatim transforms with zero select controls, Enter connect, Delete remove, and hover/focus highlight', () => {
    const transformations: readonly StepTransformation[] = [
      { source: 'OrderNumber', target: 'OrderNo', extra: {} },
      { source: '', target: 'Company', defaultValue: '00001', extra: {} },
      { source: 'trim(DeletedField)', target: 'TrimmedCode', extra: {} },
      { source: 'Branch', target: 'RemovedParam', extra: {} },
    ]
    const { availableValues } = buildFixture(transformations)
    const liveInputs: readonly StudioStepInputInfo[] = [
      { name: 'OrderNo', type: 'Numeric', required: true },
      { name: 'Company', type: 'String', required: false },
      { name: 'LineType', type: 'String', required: true },
      { name: 'TrimmedCode', type: 'String', required: false },
    ]
    const rows: readonly StepMappingRow[] = mergeStepMappingRows(
      transformations,
      liveInputs,
      availableValues,
    )

    const onConnectArmed = vi.fn()
    const onRemoveMapping = vi.fn()
    const onHighlightTarget = vi.fn()

    const props: StepInputsTableProps = {
      rows,
      armedSource: 'OrderNumber',
      onConnectArmed,
      onRemoveMapping,
      onHighlightTarget,
    }
    const { container } = mountNode(renderStepInputsTable(props))

    // Wrapped in ScrollingTable region
    const region = container.querySelector('[role="region"][aria-label*="Step inputs"]')
    expect(region).not.toBeNull()

    // Exact 5 columns: Input, Type, From, Default, Status
    const headers = Array.from(container.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim(),
    )
    expect(headers).toEqual(['Input', 'Type', 'From', 'Default', 'Status'])

    // Zero TRANSFORM_OPTIONS <select> controls anywhere
    expect(container.querySelectorAll('select').length).toBe(0)

    // Verify all 5 row statuses and content
    const orderRow = container.querySelector<HTMLTableRowElement>('tr[data-wire-target="OrderNo"]')!
    expect(orderRow).not.toBeNull()
    expect(orderRow.textContent).toContain('OrderNumber')
    expect(orderRow.textContent).toContain('Mapped')

    const companyRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="Company"]',
    )!
    expect(companyRow.textContent).toContain('00001')
    expect(companyRow.textContent).toContain('Uses default')

    const lineTypeRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="LineType"]',
    )!
    expect(lineTypeRow.textContent).toContain('Required')

    // Saved transform expression displays verbatim with Missing source badge
    const legacyRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="TrimmedCode"]',
    )!
    expect(legacyRow.textContent).toContain('trim(DeletedField)')
    expect(legacyRow.textContent).toContain('Missing source')

    const removedRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="RemovedParam"]',
    )!
    expect(removedRow.textContent).toContain('No longer in component')

    // Pressing Enter on an input row calls onConnectArmed(row)
    lineTypeRow.focus()
    lineTypeRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onConnectArmed).toHaveBeenCalledTimes(1)
    expect(onConnectArmed).toHaveBeenCalledWith(rows.find((r) => r.target === 'LineType'))

    // Pressing Delete on a mapped input row calls onRemoveMapping(row)
    orderRow.focus()
    orderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    expect(onRemoveMapping).toHaveBeenCalledTimes(1)
    expect(onRemoveMapping).toHaveBeenCalledWith(rows.find((r) => r.target === 'OrderNo'))

    // Pressing Delete on an unmapped required row does NOT call onRemoveMapping
    lineTypeRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    expect(onRemoveMapping).toHaveBeenCalledTimes(1)

    // Hovering and focusing a row calls onHighlightTarget(row)
    companyRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    expect(onHighlightTarget).toHaveBeenCalledWith(rows.find((r) => r.target === 'Company'))
    companyRow.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
    expect(onHighlightTarget).toHaveBeenLastCalledWith(undefined)

    removedRow.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(onHighlightTarget).toHaveBeenLastCalledWith(
      rows.find((r) => r.target === 'RemovedParam'),
    )
    removedRow.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    expect(onHighlightTarget).toHaveBeenLastCalledWith(undefined)

    // Clicking Remove mapping button invokes onRemoveMapping without triggering onConnectArmed
    const removeBtn = Array.from(removedRow.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Remove mapping',
    )!
    expect(removeBtn).toBeDefined()
    removeBtn.click()
    expect(onRemoveMapping).toHaveBeenCalledTimes(2)
    expect(onRemoveMapping).toHaveBeenLastCalledWith(rows.find((r) => r.target === 'RemovedParam'))
    expect(onConnectArmed).toHaveBeenCalledTimes(1)

    // Clicking a row while armed connects it
    companyRow.click()
    expect(onConnectArmed).toHaveBeenCalledTimes(2)
    expect(onConnectArmed).toHaveBeenLastCalledWith(rows.find((r) => r.target === 'Company'))

    // Read-only hides Remove mapping and disables Enter/Delete
    root!.render(renderStepInputsTable({ ...props, readOnly: true }))
    root!.flush()
    expect(container.querySelectorAll('button').length).toBe(0)
    const roOrderRow = container.querySelector<HTMLTableRowElement>(
      'tr[data-wire-target="OrderNo"]',
    )!
    roOrderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    roOrderRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    expect(onConnectArmed).toHaveBeenCalledTimes(2)
    expect(onRemoveMapping).toHaveBeenCalledTimes(2)

    // Empty Step inputs table shows empty copy
    root!.render(
      renderStepInputsTable({
        rows: [],
        onConnectArmed,
        onRemoveMapping,
      }),
    )
    root!.flush()
    expect(container.textContent).toContain('This component takes no inputs')
  })
})
