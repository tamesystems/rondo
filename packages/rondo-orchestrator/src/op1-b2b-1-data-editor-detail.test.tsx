// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  renderDataRequestDetail,
  renderDataRequestMoreOptions,
  type DataRequestDetailProps,
  type DataRequestPreviewState,
} from './data-request-detail.tsx'
import { readDataRequestModel } from './data-request-model.ts'
import { applyWirePatches, readWirePath, type WirePatch } from './graph-ir.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function sample13Snapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_F41021Agg',
    omwObjectName: 'SREQ_13JDE',
    shortDesc: 'Inventory aggregation',
    productCode: '41',
    serviceRequestSteps: [
      {
        type: 'dataRequest',
        dataRequest: {
          targetName: 'F41021',
          targetType: 'table',
          dataServiceType: 'AGGREGATION',
          maxPageSize: '500',
          dataSetVariableName: 'InventoryRows',
          countVariableName: 'RowCount',
          returnControlIDs: 'F41021.MCU|F41021.LITM',
          query: {
            autoClear: true,
            autoFind: true,
            complexQuery: [
              {
                query: {
                  matchType: 'MATCH_ALL',
                  condition: [
                    {
                      controlId: 'F41021.MCU',
                      operator: 'EQUAL',
                      value: [{ content: 'M30', specialValueId: 'LITERAL' }],
                    },
                  ],
                },
              },
            ],
          },
          aggregation: {
            aggregations: [{ aggregation: 'SUM', column: 'F41021.PQOH' }],
          },
        },
      },
    ],
  }
}

function browseSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_F0101Browse',
    omwObjectName: 'SREQ_01JDE',
    shortDesc: 'Address Book browse',
    productCode: '01',
    serviceRequestSteps: [
      {
        type: 'dataRequest',
        dataRequest: {
          targetName: 'F0101',
          targetType: 'table',
          dataServiceType: 'BROWSE',
          returnControlIDs: 'F0101.AN8|F0101.ALPH',
          query: {
            matchType: 'MATCH_ALL',
            condition: [
              {
                controlId: 'F0101.AT1',
                operator: 'EQUAL',
                value: [{ content: 'C', specialValueId: 'LITERAL' }],
              },
            ],
          },
        },
      },
    ],
  }
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): { container: HTMLElement; settle: () => Promise<void> } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async () => {
      await new Promise((r) => setTimeout(r, 25))
      root.flush()
    },
  }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
})

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === text || b.textContent?.trim() === text,
  )
}

function findEnabledButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => !b.disabled && (b.getAttribute('aria-label') === text || b.textContent?.trim() === text),
  )
}

function findButtonContaining(
  container: ParentNode,
  snippet: string,
): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(snippet),
  )
}

function findInputByLabel(container: ParentNode, labelText: string): HTMLInputElement | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? (container.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`) ?? undefined)
    : undefined
}

function findSwitchByLabel(
  container: ParentNode,
  labelText: string,
): HTMLButtonElement | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? (container.querySelector<HTMLButtonElement>(`button[role="switch"]#${CSS.escape(id)}`) ??
        undefined)
    : undefined
}

function sectionPanel(container: ParentNode, title: string): HTMLElement {
  const btn = findButtonContaining(container, title)
  const panelId = btn?.getAttribute('aria-controls')
  const panel = panelId ? container.querySelector<HTMLElement>(`#${CSS.escape(panelId)}`) : null
  if (!panel) {
    throw new Error(`Missing section panel for ${title}`)
  }
  return panel
}

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly environment?: string | undefined
  readonly readOnly?: boolean | undefined
  readonly offline?: boolean | undefined
  readonly columnSuggestions?: readonly string[] | undefined
  readonly moreExpanded?: boolean | undefined
  readonly onMoreToggle?: (() => void) | undefined
  readonly onPreview?: (() => Promise<readonly Readonly<Record<string, unknown>>[]>) | undefined
  readonly previewState?: DataRequestPreviewState | undefined
  readonly onSnapshotChange?:
    | ((next: Record<string, unknown>, patches: readonly WirePatch[]) => void)
    | undefined
}

function DetailHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: DataRequestDetailProps = {
      rawSnapshot: snapshot,
      environment: p.environment ?? 'JDV920',
      readOnly: p.readOnly ?? false,
      offline: p.offline,
      columnSuggestions: p.columnSuggestions,
      onPreview: p.onPreview,
      previewState: p.previewState,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onSnapshotChange?.(snapshot, patches)
        requestRender(handle)
      },
    }
    return (
      <div>
        {renderDataRequestDetail(props)}
        {renderDataRequestMoreOptions({
          ...props,
          expanded: p.moreExpanded,
          onToggle: p.onMoreToggle,
        })}
      </div>
    )
  }
}

describe('op1-b2b-1-data-editor-detail', () => {
  it('AT1: renders Sample 13 Filters with Match all and read-only Operator, Totals with read-only SUM and RowCount, and non-zero More options summary', async () => {
    const { container, settle } = mount(<DetailHarness initial={sample13Snapshot()} />)

    // Filters shows Match all selected and row sentence F41021.MCU equals M30
    const matchAllBtn = findButton(container, 'Match all')!
    const matchAnyBtn = findButton(container, 'Match any')!
    expect(matchAllBtn).toBeDefined()
    expect(matchAllBtn.getAttribute('aria-pressed')).toBe('true')
    expect(matchAnyBtn.getAttribute('aria-pressed')).toBe('false')

    const filterRowBtn = findButtonContaining(container, 'F41021.MCU equals M30')!
    expect(filterRowBtn).toBeDefined()
    filterRowBtn.click()
    await settle()

    // Read-only Operator marked Kept as saved
    const opInput = findInputByLabel(container, 'Operator')!
    expect(opInput).toBeDefined()
    expect(opInput.disabled).toBe(true)
    const opHintId = opInput.getAttribute('aria-describedby')!
    expect(opHintId).toBeTruthy()
    expect(container.querySelector(`#${CSS.escape(opHintId)}`)!.textContent).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    )

    // Totals shows F41021.PQOH with read-only SUM (Kept as saved) and Save the count as (RowCount)
    const totalRowBtn = findButtonContaining(container, 'F41021.PQOH')!
    expect(totalRowBtn).toBeDefined()
    expect(totalRowBtn.textContent).toContain('SUM')
    totalRowBtn.click()
    await settle()

    const fnInput = findInputByLabel(container, 'Function')!
    expect(fnInput).toBeDefined()
    expect(fnInput.value).toBe('SUM')
    expect(fnInput.disabled).toBe(true)
    const fnHintId = fnInput.getAttribute('aria-describedby')!
    expect(fnHintId).toBeTruthy()
    expect(container.querySelector(`#${CSS.escape(fnHintId)}`)!.textContent).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    )

    const countVarInput = findInputByLabel(container, 'Save the count as')!
    expect(countVarInput).toBeDefined()
    expect(countVarInput.value).toBe('RowCount')

    // More options starts collapsed and summarizes only active options (zero empty/zero-count noise)
    const moreBtn = findButtonContaining(container, 'More options')!
    expect(moreBtn).toBeDefined()
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false')
    expect(moreBtn.textContent).toContain('Max 500 rows')
    expect(moreBtn.textContent).toContain('Find on entry')
    expect(moreBtn.textContent).toContain('Clear before finding')
    expect(moreBtn.textContent).not.toMatch(/\b0\b/)
  })

  it('AT2: emits surgical WirePatch[] for Filters, Sort order, Totals, Group by, and all 8 More options while leaving unverified wire spellings untouched', async () => {
    let latest: Record<string, unknown> = sample13Snapshot()
    const emitted: Array<readonly WirePatch[]> = []
    const { container, settle } = mount(
      <DetailHarness
        initial={latest}
        onSnapshotChange={(next, patches) => {
          latest = next
          emitted.push(patches)
        }}
      />,
    )

    // 1. Filter match type -> Match any
    findButton(container, 'Match any')!.click()
    await settle()
    expect(readDataRequestModel(latest).filterMatchType).toBe('MATCH_ANY')

    // 2. Filter column and value edits
    findButtonContaining(container, 'F41021.MCU equals M30')!.click()
    await settle()
    setInputValue(findInputByLabel(container, 'Column')!, 'F41021.LOCN')
    await settle()
    setInputValue(findInputByLabel(container, 'Value')!, 'M40')
    await settle()
    expect(readDataRequestModel(latest).filters[0]?.column).toBe('F41021.LOCN')
    expect(readDataRequestModel(latest).filters[0]?.value).toBe('M40')

    // 3. Include filters whose value is empty
    findSwitchByLabel(container, 'Include filters whose value is empty')!.click()
    await settle()
    expect(readDataRequestModel(latest).includeEmptyQueryValues).toBe(true)

    // 4. Sort order: add a sort row, edit column and switch to Descending
    findButton(container, 'Add sort')!.click()
    await settle()
    expect(readDataRequestModel(latest).sortRows).toHaveLength(1)
    findButton(container, 'Descending')!.click()
    await settle()
    expect(readDataRequestModel(latest).sortRows[0]?.direction).toBe('DESC')

    // 5. Totals: Include a row count and Save the count as
    findSwitchByLabel(container, 'Include a row count')!.click()
    await settle()
    expect(readDataRequestModel(latest).includeCount).toBe(true)
    setInputValue(findInputByLabel(container, 'Save the count as')!, 'TotalInventoryCount')
    await settle()
    expect(readDataRequestModel(latest).countVariableName).toBe('TotalInventoryCount')

    // 6. Group by: add group column
    findButton(container, 'Add group by')!.click()
    await settle()
    expect(readDataRequestModel(latest).groupByColumns).toHaveLength(1)

    // 7. Expand More options and edit all 8 controls
    findButtonContaining(container, 'More options')!.click()
    await settle()

    setInputValue(findInputByLabel(container, 'Rows per page')!, '50')
    await settle()
    setInputValue(findInputByLabel(container, 'Most rows to return')!, '1000')
    await settle()
    findSwitchByLabel(container, 'Fetch the next page automatically')!.click()
    await settle()
    findSwitchByLabel(container, 'Cache results')!.click()
    await settle()
    setInputValue(findInputByLabel(container, 'Cache for')!, '120')
    await settle()
    findSwitchByLabel(container, 'Find on entry')!.click()
    await settle()
    findSwitchByLabel(container, 'Clear before finding')!.click()
    await settle()
    setInputValue(findInputByLabel(container, 'Output type')!, 'GRID_DATA')
    await settle()

    const view = readDataRequestModel(latest)
    expect(view.pageSize).toBe(50)
    expect(view.maxPageSize).toBe(1000)
    expect(view.enableNextPageProcessing).toBe(true)
    expect(view.allowCache).toBe(true)
    expect(view.cacheTime).toBe(120)
    expect(view.autoFind).toBe(false)
    expect(view.autoClear).toBe(false)
    expect(view.outputType).toBe('GRID_DATA')

    // All patches emitted non-empty surgical WirePatch[] and preserved unverified wire keys byte-for-byte
    expect(emitted.length).toBeGreaterThanOrEqual(14)
    expect(
      readWirePath(latest, ['serviceRequestSteps', 0, 'dataRequest', 'dataServiceType']).value,
    ).toBe('AGGREGATION')
    expect(
      readWirePath(latest, ['serviceRequestSteps', 0, 'dataRequest', 'targetType']).value,
    ).toBe('table')
    expect(
      readWirePath(latest, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'query',
        'complexQuery',
        0,
        'query',
        'condition',
        0,
        'operator',
      ]).value,
    ).toBe('EQUAL')
    expect(
      readWirePath(latest, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'aggregations',
        0,
        'aggregation',
      ]).value,
    ).toBe('SUM')
  })

  it('AT3: invokes guarded Preview 10 rows callback and renders rows in ScrollingTable headed Preview, or shows honest offline notice without fabricating rows', async () => {
    const onPreview = vi.fn(async () => [
      { 'F41021.MCU': 'M30', 'F41021.LITM': '210', 'F41021.PQOH': 42 },
      { 'F41021.MCU': 'M30', 'F41021.LITM': '220', 'F41021.PQOH': 18 },
    ])
    const live = mount(
      <DetailHarness initial={sample13Snapshot()} environment="JDV920" onPreview={onPreview} />,
    )

    const previewBtn = findButton(live.container, 'Preview 10 rows from JDV920')
    expect(previewBtn).toBeDefined()
    previewBtn!.click()
    await live.settle()

    expect(onPreview).toHaveBeenCalledTimes(1)
    const tableRegion = live.container.querySelector('[role="region"][aria-label^="Preview"]')
    expect(tableRegion).not.toBeNull()
    expect(live.container.textContent).toContain('Preview')
    expect(tableRegion?.textContent).toContain('F41021.MCU')
    expect(tableRegion?.textContent).toContain('210')
    expect(tableRegion?.textContent).toContain('42')
    expect(tableRegion?.textContent).toContain('220')

    // Offline mode renders honest Sample data / offline notice and never invokes callback or fabricates rows
    const offlineCb = vi.fn(async () => [{ 'F41021.MCU': 'FAKE' }])
    const off = mount(
      <DetailHarness
        initial={sample13Snapshot()}
        environment="JDV920"
        offline
        onPreview={offlineCb}
      />,
    )
    findButton(off.container, 'Preview 10 rows from JDV920')?.click()
    await off.settle()
    expect(offlineCb).not.toHaveBeenCalled()
    expect(off.container.textContent).toContain('Sample data')
    expect(off.container.textContent).toContain('offline')
    expect(off.container.querySelector('tbody tr[data-row]')).toBeNull()
    expect(off.container.textContent).not.toContain('FAKE')

    // No preview callback renders honest unavailable notice and never fabricates rows
    const noCb = mount(<DetailHarness initial={sample13Snapshot()} environment="JDV920" />)
    findButton(noCb.container, 'Preview 10 rows from JDV920')?.click()
    await noCb.settle()
    expect(noCb.container.textContent).toContain('Connect to JD Edwards')
    expect(noCb.container.querySelector('tbody tr[data-row]')).toBeNull()
  })

  it('AT4: omits Summarize-only Totals and Group by sections for return_rows Data Requests while rendering Filters and Sort order cleanly', () => {
    const { container } = mount(<DetailHarness initial={browseSnapshot()} environment="JDV920" />)

    expect(findButtonContaining(container, 'Filters')).toBeDefined()
    expect(findButtonContaining(container, 'Sort order')).toBeDefined()
    expect(findButtonContaining(container, 'F0101.AT1 equals C')).toBeDefined()

    expect(findButtonContaining(container, 'Totals')).toBeUndefined()
    expect(findButtonContaining(container, 'Group by')).toBeUndefined()
    expect(findInputByLabel(container, 'Save the count as')).toBeUndefined()
  })

  it('AT5: covers filter add/remove/BETWEEN/unary, sort and group reorder, totals alias/add/remove, preview states, string findOnEntry, and readOnly mode', async () => {
    // 1. BETWEEN + unary filters + alias total + string findOnEntry
    let snap: Record<string, unknown> = {
      name: 'SREQ_Edge',
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            targetType: 'table',
            dataServiceType: 'AGGREGATION',
            findOnEntry: 'TRUE',
            returnControlIDs: 'F41021.MCU|F41021.LITM',
            query: {
              matchType: 'MATCH_ALL',
              condition: [
                {
                  controlId: 'F41021.PQOH',
                  operator: 'BETWEEN',
                  value: [
                    { content: '10', specialValueId: 'LITERAL' },
                    { content: '50', specialValueId: 'LITERAL' },
                  ],
                },
                {
                  controlId: 'F41021.LOCN',
                  operator: 'BLANK',
                  value: [],
                },
              ],
            },
            aggregation: {
              aggregations: [{ aggregation: 'SUM', column: 'F41021.PQOH', alias: 'TotalQty' }],
            },
          },
        },
      ],
    }

    const edge = mount(
      <DetailHarness
        initial={snap}
        columnSuggestions={['F41021.SRP1']}
        onSnapshotChange={(next) => {
          snap = next
        }}
      />,
    )

    // BETWEEN filter shows First value + Second value and patches both
    findButtonContaining(edge.container, 'F41021.PQOH is between 10 and 50')!.click()
    await edge.settle()
    setInputValue(findInputByLabel(edge.container, 'First value')!, '20')
    await edge.settle()
    setInputValue(findInputByLabel(edge.container, 'Second value')!, '80')
    await edge.settle()
    expect(readDataRequestModel(snap).filters[0]!.value).toBe('20')
    expect(readDataRequestModel(snap).filters[0]!.secondValue).toBe('80')

    // Unary BLANK filter hides Value input and shows read-only Operator
    findButtonContaining(edge.container, 'F41021.LOCN is blank')!.click()
    await edge.settle()
    expect(findInputByLabel(edge.container, 'Value')).toBeUndefined()
    expect(findInputByLabel(edge.container, 'Operator')!.value).toBe('is blank')

    // Add filter + remove filter
    findButton(edge.container, 'Add filter')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).filters).toHaveLength(3)
    expect(readDataRequestModel(snap).filters[2]!.column).toBe('F41021.SRP1')
    findButton(edge.container, 'Remove filter')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).filters).toHaveLength(2)

    // Sort order: add 2 rows, edit column, move up/down, remove
    const sortPanel = sectionPanel(edge.container, 'Sort order')
    findButton(sortPanel, 'Add sort')!.click()
    await edge.settle()
    setInputValue(findInputByLabel(sortPanel, 'Column')!, 'F41021.MCU')
    await edge.settle()
    findButton(sortPanel, 'Add sort')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).sortRows.map((r) => r.column)).toEqual([
      'F41021.MCU',
      'F41021.SRP1',
    ])
    findEnabledButton(sortPanel, 'Move up')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).sortRows.map((r) => r.column)).toEqual([
      'F41021.SRP1',
      'F41021.MCU',
    ])
    findEnabledButton(sortPanel, 'Move down')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).sortRows.map((r) => r.column)).toEqual([
      'F41021.MCU',
      'F41021.SRP1',
    ])
    findButton(sortPanel, 'Remove sort')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).sortRows).toHaveLength(1)

    // Totals: shows Result name (alias), column edit, add + remove
    const totPanel = sectionPanel(edge.container, 'Totals')
    findButtonContaining(totPanel, 'F41021.PQOH')!.click()
    await edge.settle()
    const aliasInput = findInputByLabel(totPanel, 'Result name')!
    expect(aliasInput.value).toBe('TotalQty')
    expect(aliasInput.disabled).toBe(true)
    setInputValue(findInputByLabel(totPanel, 'Column')!, 'F41021.QAVAL')
    await edge.settle()
    expect(readDataRequestModel(snap).aggregations[0]!.column).toBe('F41021.QAVAL')
    findButton(totPanel, 'Add total')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).aggregations).toHaveLength(2)
    findButton(totPanel, 'Remove total')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).aggregations).toHaveLength(1)

    // Group by: add 2 rows, edit column, move up, remove
    const grpPanel = sectionPanel(edge.container, 'Group by')
    findButton(grpPanel, 'Add group by')!.click()
    await edge.settle()
    setInputValue(findInputByLabel(grpPanel, 'Column')!, 'F41021.MCU')
    await edge.settle()
    findButton(grpPanel, 'Add group by')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).groupByColumns).toEqual(['F41021.MCU', 'F41021.SRP1'])
    findEnabledButton(grpPanel, 'Move up')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).groupByColumns).toEqual(['F41021.SRP1', 'F41021.MCU'])
    findButton(grpPanel, 'Remove group by')!.click()
    await edge.settle()
    expect(readDataRequestModel(snap).groupByColumns).toEqual(['F41021.MCU'])

    // Section collapse + re-expand
    const fltHeader = findButtonContaining(edge.container, 'Filters')!
    expect(fltHeader.getAttribute('aria-expanded')).toBe('true')
    fltHeader.click()
    await edge.settle()
    expect(fltHeader.getAttribute('aria-expanded')).toBe('false')
    fltHeader.click()
    await edge.settle()
    expect(fltHeader.getAttribute('aria-expanded')).toBe('true')

    // More options: string findOnEntry toggles 'TRUE' -> 'FALSE' and clearing numeric/output fields works
    findButtonContaining(edge.container, 'More options')!.click()
    await edge.settle()
    const findSwitch = findSwitchByLabel(edge.container, 'Find on entry')!
    expect(findSwitch.getAttribute('aria-checked')).toBe('true')
    findSwitch.click()
    await edge.settle()
    expect(readWirePath(snap, ['serviceRequestSteps', 0, 'dataRequest', 'findOnEntry']).value).toBe(
      'FALSE',
    )
    setInputValue(findInputByLabel(edge.container, 'Rows per page')!, '25')
    await edge.settle()
    expect(readDataRequestModel(snap).pageSize).toBe(25)
    setInputValue(findInputByLabel(edge.container, 'Rows per page')!, '')
    await edge.settle()
    expect(readDataRequestModel(snap).pageSize).toBeUndefined()
    setInputValue(findInputByLabel(edge.container, 'Output type')!, 'GRID')
    await edge.settle()
    setInputValue(findInputByLabel(edge.container, 'Output type')!, '   ')
    await edge.settle()
    expect(readDataRequestModel(snap).outputType).toBeUndefined()

    // 2. Preview loading, empty rows, error banner, and object cell rendering
    let resolveRows: ((rows: readonly Readonly<Record<string, unknown>>[]) => void) | undefined
    const pendingPreview = vi.fn(
      () =>
        new Promise<readonly Readonly<Record<string, unknown>>[]>((res) => {
          resolveRows = res
        }),
    )
    const pv = mount(
      <DetailHarness
        initial={sample13Snapshot()}
        environment="JDV920"
        onPreview={pendingPreview}
      />,
    )
    findButton(pv.container, 'Preview 10 rows from JDV920')!.click()
    await pv.settle()
    expect(pv.container.querySelector('[role="status"]')!.textContent).toContain(
      'Previewing rows from JDV920',
    )
    expect(findButton(pv.container, 'Previewing from JDV920…')!.disabled).toBe(true)

    resolveRows!([])
    await pv.settle()
    expect(pv.container.textContent).toContain('No rows returned from JDV920')

    const failingPreview = vi.fn(async () => {
      throw new Error('AIS timeout')
    })
    const errMount = mount(
      <DetailHarness
        initial={sample13Snapshot()}
        environment="JDV920"
        onPreview={failingPreview}
      />,
    )
    findButton(errMount.container, 'Preview 10 rows from JDV920')!.click()
    await errMount.settle()
    expect(errMount.container.textContent).toContain("Couldn't preview rows from JDV920")
    expect(errMount.container.textContent).toContain('AIS timeout')

    // Controlled ready state with nested object cell value
    const objMount = mount(
      <DetailHarness
        initial={sample13Snapshot()}
        environment="JDV920"
        previewState={{ status: 'ready', rows: [{ 'F41021.MCU': { nested: 1 } }] }}
      />,
    )
    expect(objMount.container.textContent).toContain('{"nested":1}')

    // 3. readOnly hides add/remove/move controls and disables inputs/switches
    const roToggle = vi.fn()
    const roMount = mount(
      <DetailHarness initial={sample13Snapshot()} readOnly moreExpanded onMoreToggle={roToggle} />,
    )
    expect(findButton(roMount.container, 'Add filter')).toBeUndefined()
    expect(findButton(roMount.container, 'Add sort')).toBeUndefined()
    expect(findButton(roMount.container, 'Add total')).toBeUndefined()
    expect(findButton(roMount.container, 'Add group by')).toBeUndefined()
    expect(findSwitchByLabel(roMount.container, 'Include a row count')!.disabled).toBe(true)
    expect(findInputByLabel(roMount.container, 'Save the count as')!.disabled).toBe(true)
    expect(findInputByLabel(roMount.container, 'Rows per page')!.disabled).toBe(true)
    findButtonContaining(roMount.container, 'More options')!.click()
    expect(roToggle).toHaveBeenCalledTimes(1)
  })
})
