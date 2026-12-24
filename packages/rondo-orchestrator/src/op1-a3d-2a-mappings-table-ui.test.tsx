// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  parseOrchestrationMetadata,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type StepTransformation,
} from './graph-ir.ts'
import { renderInspectorSection } from './inspector-primitives.tsx'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import {
  mappingStatusBadge,
  renderStepMappingsSection,
  type StepMappingsSectionProps,
} from './step-mappings-section.tsx'
import type { StudioAvailableOutputInfo, StudioStepInputInfo } from './studio-client.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

let root: ReturnType<typeof createRoot> | undefined

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
})

function buildDoc(transformations: readonly StepTransformation[] = []): OrchestrationDocument {
  return parseOrchestrationMetadata(
    {
      name: 'ORCH_MappingsUiFixture',
      description: 'Fixture for OP1-A3d-2a mappings table UI',
      productCode: '41',
      inputTypes: [
        { name: 'OrderNumber', type: 'Numeric', required: true },
        { name: 'BranchPlant', type: 'String', required: true },
        {
          name: 'OrderLines',
          type: 'Array',
          array: [
            { name: 'LineNumber', type: 'Numeric' },
            { name: 'ItemCode', type: 'String' },
          ],
        },
      ],
      variableTypes: [{ name: 'ApprovalNote', type: 'String' }],
      orchestrationSteps: [
        {
          id: 'step_prior',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F41021_Availability',
          outputMappings: {
            outputMappings: [{ id: 'LotStatus', name: 'LotStatus', type: 'String' }],
          },
        },
        {
          id: 'step_rule',
          name: 'Enough quantity?',
          type: 'Rule',
          omwObjectName: 'RULE_LotActive',
          trueActions: [
            {
              id: 'step_target',
              name: 'Post transfer',
              type: 'ServiceRequest',
              subType: 'FORM_REQUEST',
              omwObjectName: 'SREQ_P4113_Transfer',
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
          name: 'Send confirmation',
          type: 'Notification',
          omwObjectName: 'NTF_Confirm',
          outputMappings: {
            outputMappings: [{ id: 'ConfirmId', name: 'ConfirmId', type: 'String' }],
          },
        },
      ],
    },
    { omwObjectName: 'ORCH_MappingsUiFixture' },
  )
}

function getTargetStep(doc: OrchestrationDocument): OrchestrationStepNode {
  const step = doc.steps[1]?.trueActions[0]
  expect(step).toBeDefined()
  return step!
}

function makeSync(
  status: StepLiveSyncState['status'],
  stepInputs: readonly StudioStepInputInfo[] = [],
  availableOutputs: readonly StudioAvailableOutputInfo[] = [],
  extra?: { readonly checkedAt?: string; readonly error?: string },
): StepLiveSyncState {
  return {
    key: { objectId: 'SREQ_P4113_Transfer', stepId: 'step_target', documentRevision: 1 },
    status,
    stepInputs,
    availableOutputs,
    ...extra,
  }
}

function mountSection(props: StepMappingsSectionProps) {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const render = (next: StepMappingsSectionProps) => {
    const sec = renderStepMappingsSection(next)
    root!.render(
      renderInspectorSection({
        id: 'inspector-step-mappings',
        title: sec.title,
        summary: sec.summary,
        expanded: true,
        onToggle: () => undefined,
        body: sec.body,
        highlightQuery: next.filterQuery,
      }),
    )
    root!.flush()
    return sec
  }
  const section = render(props)
  return {
    container,
    section,
    rerender: render,
    buttonByText(text: string): HTMLButtonElement | undefined {
      return Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === text,
      )
    },
  }
}

describe('OP1-A3d-2a: Step Mappings From/To table UI & §1.7 live sync status', () => {
  it('counts mappings, defaults and rows needing attention separately', () => {
    const doc = buildDoc([
      { source: 'BranchPlant', target: 'MappedField', extra: {} },
      { source: '', target: 'DefaultField', defaultValue: 'Z1', extra: {} },
      { source: 'DeletedValue', target: 'MissingField', extra: {} },
    ])
    const ui = mountSection({
      doc,
      step: getTargetStep(doc),
      readOnly: false,
      stepLiveSync: makeSync('current', [
        { name: 'MappedField', type: 'String', required: true },
        { name: 'DefaultField', type: 'String', required: true },
        { name: 'MissingField', type: 'String', required: false },
        { name: 'RequiredField', type: 'String', required: true },
      ]),
      onToggleWireMapper: vi.fn(),
      onUpsertTransformation: vi.fn(),
      onRemoveTransformation: vi.fn(),
    })

    expect.soft(ui.container.textContent).toContain('1 mapped · 1 default · 2 need attention')
    expect
      .soft(ui.container.querySelector('[data-mapping-target="RequiredField"]')?.textContent)
      .toContain('Required · not mapped')
    expect.soft(ui.buttonByText('Map visually')).toBeDefined()
  })

  it('AT1: renders Map matching names, Add unmapped as orchestration inputs, and Open/Close wire view ghost button (never Table/Visual Wire)', () => {
    const doc = buildDoc([{ source: 'BranchPlant', target: 'BranchPlant', extra: {} }])
    const step = getTargetStep(doc)
    const liveInputs: readonly StudioStepInputInfo[] = [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'F41021.lot_status', type: 'String', required: false },
      { name: 'WarehouseZone', type: 'String', required: true, defaultValue: 'Z1' },
    ]
    const onUpsertTransformation = vi.fn()
    const onRemoveTransformation = vi.fn()
    const onAddUnmappedInputs = vi.fn()
    const onToggleWireMapper = vi.fn()

    const baseProps: StepMappingsSectionProps = {
      doc,
      step,
      readOnly: false,
      stepLiveSync: makeSync('current', liveInputs, [], { checkedAt: '2026-12-20T09:30:00.000Z' }),
      wireMapperOpen: false,
      onToggleWireMapper,
      onUpsertTransformation,
      onRemoveTransformation,
      onAddUnmappedInputs,
    }

    const ui = mountSection(baseProps)

    // Never renders legacy Table / Visual Wire SegmentedControl.
    expect(ui.container.textContent).not.toContain('Visual Wire')
    expect(ui.buttonByText('Table')).toBeUndefined()

    // Shows Map <n> matching names (>0), Add <n> unmapped as orchestration inputs (>0), and Map visually with flow icon.
    const mapBtn = ui.buttonByText('Map 1 matching names')
    expect(mapBtn).toBeDefined()
    const addBtn = ui.buttonByText('Add 2 unmapped as orchestration inputs')
    expect(addBtn).toBeDefined()
    const wireBtn = ui.buttonByText('Map visually')
    expect(wireBtn).toBeDefined()
    expect(wireBtn!.querySelector('svg')).not.toBeNull()

    // Clicking Map 1 matching names maps the matched input.
    mapBtn!.click()
    expect(onUpsertTransformation).toHaveBeenCalledTimes(1)
    expect(onUpsertTransformation).toHaveBeenCalledWith(undefined, {
      source: 'step_prior.LotStatus',
      target: 'F41021.lot_status',
      extra: {},
    })

    // Clicking Add 2 unmapped as orchestration inputs invokes onAddUnmappedInputs with inputs + transformations.
    addBtn!.click()
    expect(onAddUnmappedInputs).toHaveBeenCalledTimes(1)
    const added = onAddUnmappedInputs.mock.calls[0]?.[0]
    expect(added?.inputs.map((i: { name: string }) => i.name)).toEqual([
      'F41021.lot_status',
      'WarehouseZone',
    ])
    expect(
      added?.transformations.map((t: StepTransformation) => ({
        source: t.source,
        target: t.target,
      })),
    ).toEqual([
      { source: 'F41021.lot_status', target: 'F41021.lot_status' },
      { source: 'WarehouseZone', target: 'WarehouseZone' },
    ])

    // Clicking Map visually calls onToggleWireMapper; when open, label becomes Close visual map.
    wireBtn!.click()
    expect(onToggleWireMapper).toHaveBeenCalledTimes(1)
    ui.rerender({ ...baseProps, wireMapperOpen: true })
    expect(ui.buttonByText('Close visual map')).toBeDefined()
    expect(ui.buttonByText('Map visually')).toBeUndefined()

    // When all inputs are mapped (0 matches, 0 unmapped), both action buttons are omitted.
    const allMappedDoc = buildDoc([
      { source: 'BranchPlant', target: 'BranchPlant', extra: {} },
      { source: 'step_prior.LotStatus', target: 'F41021.lot_status', extra: {} },
      { source: '', target: 'WarehouseZone', defaultValue: 'Z1', extra: {} },
    ])
    ui.rerender({ ...baseProps, doc: allMappedDoc, step: getTargetStep(allMappedDoc) })
    expect(ui.container.textContent).not.toContain('matching names')
    expect(ui.container.textContent).not.toContain('unmapped as orchestration inputs')

    // In read-only mode, mutating toolbar actions are hidden while Map visually stays available.
    ui.rerender({ ...baseProps, readOnly: true })
    expect(ui.buttonByText('Map 1 matching names')).toBeUndefined()
    expect(ui.buttonByText('Add 2 unmapped as orchestration inputs')).toBeUndefined()
    expect(ui.buttonByText('Map visually')).toBeDefined()
  })

  it('AT2: renders all §1.7 live sync states (checking, current, sample, failed with Try again and expandable raw error)', () => {
    const doc = buildDoc([{ source: 'BranchPlant', target: 'BranchPlant', extra: {} }])
    const step = getTargetStep(doc)
    const onRetryStepLiveSync = vi.fn()
    const baseProps: StepMappingsSectionProps = {
      doc,
      step,
      readOnly: false,
      onRetryStepLiveSync,
      onUpsertTransformation: vi.fn(),
      onRemoveTransformation: vi.fn(),
    }

    // 1. Checking: shows Checking against JD Edwards… in reserved-height status line while saved rows remain visible.
    const ui = mountSection({ ...baseProps, stepLiveSync: makeSync('checking') })
    const statusLine = ui.container.querySelector<HTMLElement>('[data-live-sync-status]')
    expect(statusLine).not.toBeNull()
    expect(statusLine!.getAttribute('data-live-sync-status')).toBe('checking')
    expect(statusLine!.textContent).toContain('Checking against JD Edwards…')
    expect(statusLine!.querySelector('svg')).not.toBeNull()
    expect(ui.container.textContent).toContain('BranchPlant')

    // 2. Current: shows Matches JD Edwards as of <time>.
    ui.rerender({
      ...baseProps,
      stepLiveSync: makeSync(
        'current',
        [{ name: 'BranchPlant', type: 'String', required: true }],
        [],
        { checkedAt: '2026-12-20T09:15:00.000Z' },
      ),
    })
    const currentLine = ui.container.querySelector<HTMLElement>('[data-live-sync-status="current"]')
    expect(currentLine).not.toBeNull()
    expect(currentLine!.textContent).toMatch(/Matches JD Edwards as of \S+/)
    expect(ui.container.textContent).not.toContain('Sample data')

    // 3. Sample: shows StatusBadge Sample data and NEVER Matches JD Edwards.
    ui.rerender({
      ...baseProps,
      stepLiveSync: makeSync('sample', [{ name: 'BranchPlant', type: 'String', required: true }]),
    })
    expect(ui.container.textContent).toContain('Sample data')
    expect(ui.container.textContent).not.toContain('Matches JD Edwards')

    // 4. Failed: warning Banner with headline, guidance, Try again, saved rows visible, and expandable raw error.
    ui.rerender({
      ...baseProps,
      stepLiveSync: makeSync('failed', [], [], { error: 'AIS 503 step metadata unavailable' }),
    })
    const banner = ui.container.querySelector('[role="status"]')
    expect(banner).not.toBeNull()
    expect(banner!.textContent).toContain("Couldn't load this step's inputs from JD Edwards")
    expect(banner!.textContent).toContain(
      "Showing the inputs saved in this orchestration. Inputs added to the component since then won't appear",
    )
    expect(ui.container.textContent).toContain('BranchPlant')
    const retryBtn = ui.buttonByText('Try again')
    expect(retryBtn).toBeDefined()
    retryBtn!.click()
    expect(onRetryStepLiveSync).toHaveBeenCalledTimes(1)

    // Raw error starts collapsed and expands on demand.
    expect(ui.container.textContent).not.toContain('AIS 503 step metadata unavailable')
    const detailsBtn = ui.buttonByText('Show error details')
    expect(detailsBtn).toBeDefined()
    expect(detailsBtn!.getAttribute('aria-expanded')).toBe('false')
    detailsBtn!.click()
    root!.flush()
    expect(ui.container.textContent).toContain('AIS 503 step metadata unavailable')
    const hideBtn = ui.buttonByText('Hide error details')
    expect(hideBtn).toBeDefined()
    expect(hideBtn!.getAttribute('aria-expanded')).toBe('true')
    hideBtn!.click()
    root!.flush()
    expect(ui.container.textContent).not.toContain('AIS 503 step metadata unavailable')
  })

  it('AT3: displays exact §5.3 StatusBadges for all 8 statuses, Remove mapping for removed inputs, non-zero header summary, empty copy, and filter mark highlights', () => {
    // Exhaustive badge mapping check.
    expect(mappingStatusBadge('mapped')).toEqual({
      tone: 'success',
      icon: 'check',
      label: 'Mapped',
    })
    expect(mappingStatusBadge('uses-default')).toEqual({
      tone: 'neutral',
      icon: 'minusCircle',
      label: 'Uses default',
    })
    expect(mappingStatusBadge('optional')).toBeUndefined()
    expect(mappingStatusBadge('required')).toEqual({
      tone: 'danger',
      icon: 'alert',
      label: 'Required · not mapped',
    })
    expect(mappingStatusBadge('missing-source')).toEqual({
      tone: 'danger',
      icon: 'alert',
      label: 'Missing source',
    })
    expect(mappingStatusBadge('type-differs')).toEqual({
      tone: 'warning',
      icon: 'alert',
      label: 'Type differs',
    })
    expect(mappingStatusBadge('new-in-component')).toEqual({
      tone: 'info',
      icon: 'info',
      label: 'New in component',
    })
    expect(mappingStatusBadge('no-longer-in-component')).toEqual({
      tone: 'warning',
      icon: 'alert',
      label: 'No longer in component',
    })

    const doc = buildDoc([
      { source: 'BranchPlant', target: 'MappedField', extra: {} },
      { source: '', target: 'DefaultField', defaultValue: '00001', extra: {} },
      { source: 'DeletedVar', target: 'MissingField', extra: {} },
      { source: 'BranchPlant', target: 'TypeDiffField', extra: {} },
      { source: 'OrderNumber', target: 'RemovedField', extra: {} },
    ])
    const step = getTargetStep(doc)
    const liveInputs: readonly StudioStepInputInfo[] = [
      { name: 'MappedField', type: 'String', required: true },
      { name: 'DefaultField', type: 'String', required: false },
      { name: 'OptionalField', type: 'String', required: false },
      { name: 'RequiredField', type: 'Numeric', required: true },
      { name: 'MissingField', type: 'String', required: false },
      { name: 'TypeDiffField', type: 'Numeric', required: true },
      { name: 'NewField', type: 'Date', required: false },
    ]
    const savedInputNames = new Set([
      'MappedField',
      'DefaultField',
      'OptionalField',
      'RequiredField',
      'MissingField',
      'TypeDiffField',
      'RemovedField',
    ])
    const onRemoveTransformation = vi.fn()
    const baseProps: StepMappingsSectionProps = {
      doc,
      step,
      readOnly: false,
      savedInputNames,
      stepLiveSync: makeSync('current', liveInputs, [], { checkedAt: '2026-12-20T09:15:00.000Z' }),
      onUpsertTransformation: vi.fn(),
      onRemoveTransformation,
    }

    const ui = mountSection(baseProps)

    // Header summary: 2 mapped (MappedField + TypeDiffField) · 1 default (DefaultField) · 2 need attention (MissingField + RequiredField).
    const headerBtn = ui.container.querySelector<HTMLButtonElement>('button[aria-controls]')
    expect(headerBtn!.textContent).toContain('2 mapped · 1 default · 2 need attention')

    // Every §5.3 StatusBadge rendered on its row; optional row has NO badge.
    const rowOf = (target: string) =>
      ui.container.querySelector<HTMLElement>(`[data-mapping-target="${target}"]`)
    expect(rowOf('MappedField')?.querySelector('[title="Mapped"]')).not.toBeNull()
    expect(rowOf('DefaultField')?.querySelector('[title="Uses default"]')).not.toBeNull()
    expect(rowOf('OptionalField')?.querySelector('[title]')).toBeNull()
    expect(rowOf('RequiredField')?.querySelector('[title="Required · not mapped"]')).not.toBeNull()
    expect(rowOf('MissingField')?.querySelector('[title="Missing source"]')).not.toBeNull()
    expect(rowOf('TypeDiffField')?.querySelector('[title="Type differs"]')).not.toBeNull()
    expect(rowOf('NewField')?.querySelector('[title="New in component"]')).not.toBeNull()
    expect(rowOf('RemovedField')?.querySelector('[title="No longer in component"]')).not.toBeNull()

    // Removed input is NOT auto-removed and offers Remove mapping action.
    const removeBtn = ui.buttonByText('Remove mapping')
    expect(removeBtn).toBeDefined()
    removeBtn!.click()
    expect(onRemoveTransformation).toHaveBeenCalledTimes(1)
    expect(onRemoveTransformation).toHaveBeenCalledWith(4)

    // Read-only mode hides Remove mapping.
    ui.rerender({ ...baseProps, readOnly: true })
    expect(ui.buttonByText('Remove mapping')).toBeUndefined()

    // Filter query matches target/source and wraps matches in <mark>.
    ui.rerender({ ...baseProps, filterQuery: 'TypeDiff' })
    expect(rowOf('TypeDiffField')).not.toBeNull()
    expect(rowOf('OptionalField')).toBeNull()
    const marks = Array.from(ui.container.querySelectorAll('mark')).map((m) => m.textContent)
    expect(marks).toContain('TypeDiff')

    // Zero rows -> empty line and non-zero-only header summary (no 0 mapped / 0 need attention).
    const emptyDoc = buildDoc([])
    const emptySec = ui.rerender({
      ...baseProps,
      doc: emptyDoc,
      step: getTargetStep(emptyDoc),
      stepLiveSync: makeSync('current', [], [], { checkedAt: '2026-12-20T09:15:00.000Z' }),
    })
    expect(ui.container.textContent).toContain('This component takes no inputs')
    expect(emptySec.summary.filter((f) => f !== '')).toEqual([])
    expect(headerBtn!.textContent).not.toMatch(/\b0 (mapped|unmapped)\b/)
  })

  it('AT4: open row editor renders grouped From Select in §1.6 order, unavailable switch, Default value preserving "" vs absent, Preview Sample/Recorded, and no TRANSFORM_OPTIONS', () => {
    const doc = buildDoc([
      { source: 'OrderNumber', target: 'OrderNo', extra: {} },
      { source: '', target: 'BlankDefault', defaultValue: '', extra: {} },
      { source: 'DeletedVar', target: 'BrokenInput', extra: {} },
      { source: 'trim(BranchPlant)', target: 'TrimmedInput', extra: {} },
    ])
    const step = getTargetStep(doc)
    const liveInputs: readonly StudioStepInputInfo[] = [
      { name: 'OrderNo', type: 'Numeric', required: true },
      { name: 'BlankDefault', type: 'String', required: false },
      { name: 'BrokenInput', type: 'String', required: false },
      { name: 'TrimmedInput', type: 'String', required: false },
      { name: 'UnmappedInput', type: 'String', required: false },
    ]
    const onUpsertTransformation = vi.fn()
    const onRemoveTransformation = vi.fn()

    const baseProps: StepMappingsSectionProps = {
      doc,
      step,
      readOnly: false,
      expandedMappingIndex: 0,
      samplePayload: { OrderNumber: 4471, OrderLines: [{ LineNumber: 1, ItemCode: 'BIKE-100' }] },
      stepLiveSync: makeSync('current', liveInputs, [], { checkedAt: '2026-12-20T09:15:00.000Z' }),
      onUpsertTransformation,
      onRemoveTransformation,
    }

    const ui = mountSection(baseProps)

    // Exactly ONE <select> in the editor (From) — NO TRANSFORM_OPTIONS select!
    const selects = ui.container.querySelectorAll('select')
    expect(selects).toHaveLength(1)
    const fromSelect = selects[0]!
    expect(ui.container.textContent).not.toContain('Trim whitespace')
    expect(ui.container.textContent).not.toContain('UPPERCASE')

    // Grouped in exact §1.6 order.
    const groupLabels = () =>
      Array.from(fromSelect.querySelectorAll('optgroup')).map((g) => g.getAttribute('label'))
    expect(groupLabels()).toEqual([
      'Inputs',
      'Variables',
      'Values from earlier steps',
      'Current row',
      'System values',
    ])

    // Unavailable values are hidden until the switch is toggled on.
    expect(fromSelect.textContent).not.toContain('False branch only')
    expect(fromSelect.textContent).not.toContain('Set by a later step')

    const showUnavailSwitch = ui.container.querySelector<HTMLButtonElement>('[role="switch"]')
    expect(showUnavailSwitch).not.toBeNull()
    expect(showUnavailSwitch!.getAttribute('aria-checked')).toBe('false')
    expect(ui.container.textContent).toContain("Show values that aren't available here")
    showUnavailSwitch!.click()
    root!.flush()

    const allOptions = Array.from(fromSelect.querySelectorAll('option'))
    const holdOpt = allOptions.find((o) => o.textContent?.includes('HoldCode'))
    const confirmOpt = allOptions.find((o) => o.textContent?.includes('ConfirmId'))
    expect(holdOpt).toBeDefined()
    expect(holdOpt!.disabled).toBe(true)
    expect(holdOpt!.textContent).toContain('False branch only')
    expect(confirmOpt).toBeDefined()
    expect(confirmOpt!.disabled).toBe(true)
    expect(confirmOpt!.textContent).toContain('Set by a later step')

    // Preview shows Sample value when samplePayload has it.
    expect(ui.container.textContent).toContain('Preview')
    expect(ui.container.textContent).toContain('Sample')
    expect(ui.container.textContent).toContain('4471')

    // Preview shows Recorded when recordedPayload has the value.
    ui.rerender({ ...baseProps, recordedPayload: { OrderNumber: 8899 } })
    expect(ui.container.textContent).toContain('Recorded')
    expect(ui.container.textContent).toContain('8899')

    // Preview is omitted when neither samplePayload nor recordedPayload has a value.
    ui.rerender({ ...baseProps, samplePayload: undefined, recordedPayload: undefined })
    expect(ui.container.textContent).not.toContain('Preview')

    // Default value hint is exact; changing From on row with absent default keeps defaultValue absent.
    expect(ui.container.textContent).toContain('Used when the source is empty')
    fromSelect.value = 'BranchPlant'
    fromSelect.dispatchEvent(new Event('change', { bubbles: true }))
    expect(onUpsertTransformation).toHaveBeenLastCalledWith(0, {
      source: 'BranchPlant',
      target: 'OrderNo',
      extra: {},
    })
    expect('defaultValue' in (onUpsertTransformation.mock.calls.at(-1)?.[1] ?? {})).toBe(false)

    // Row 1 (BlankDefault with defaultValue: ''): changing From preserves "" default; Clear default clears it.
    ui.rerender({ ...baseProps, expandedMappingIndex: 1 })
    const blankSelect = ui.container.querySelector('select')!
    blankSelect.value = 'BranchPlant'
    blankSelect.dispatchEvent(new Event('change', { bubbles: true }))
    expect(onUpsertTransformation).toHaveBeenLastCalledWith(1, {
      source: 'BranchPlant',
      target: 'BlankDefault',
      defaultValue: '',
      extra: {},
    })
    const clearDefBtn = ui.buttonByText('Clear default')
    expect(clearDefBtn).toBeDefined()
    clearDefBtn!.click()
    expect(onRemoveTransformation).toHaveBeenCalledWith(1)

    // Row 4 (UnmappedInput): typing a Default value creates a default-only mapping; typing "" keeps "".
    ui.rerender({ ...baseProps, expandedMappingIndex: 4 })
    const defInput = ui.container.querySelector<HTMLInputElement>('input[type="text"]')!
    defInput.value = '00001'
    defInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(onUpsertTransformation).toHaveBeenLastCalledWith(undefined, {
      source: '',
      target: 'UnmappedInput',
      defaultValue: '00001',
      extra: {},
    })
    defInput.value = ''
    defInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(onUpsertTransformation).toHaveBeenLastCalledWith(undefined, {
      source: '',
      target: 'UnmappedInput',
      defaultValue: '',
      extra: {},
    })

    // Row 2 (BrokenInput): missing source stays as its own first option labelled "{name} (missing)".
    ui.rerender({ ...baseProps, expandedMappingIndex: 2 })
    const brokenSelect = ui.container.querySelector('select')!
    expect(brokenSelect.options[0]?.textContent?.trim()).toBe('DeletedVar (missing)')

    // Row 3 (TrimmedInput): saved transform expression stays readable as saved, no transform select.
    ui.rerender({ ...baseProps, expandedMappingIndex: 3 })
    expect(ui.container.querySelectorAll('select')).toHaveLength(1)
    expect(ui.container.querySelector('select')!.options[0]?.textContent?.trim()).toBe(
      'trim(BranchPlant)',
    )
    expect(ui.container.textContent).toContain('trim(BranchPlant)')

    // Read-only mode disables editor controls and hides Clear default.
    ui.rerender({ ...baseProps, expandedMappingIndex: 1, readOnly: true })
    expect(ui.container.querySelector('select')!.disabled).toBe(true)
    expect(ui.container.querySelector<HTMLInputElement>('input[type="text"]')!.disabled).toBe(true)
    expect(ui.container.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true)
    expect(ui.buttonByText('Clear default')).toBeUndefined()
  })
})
