// @vitest-environment happy-dom
import { createRoot, on, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import { DataRequestEditor, type DataRequestEditorProps } from './data-request-editor.tsx'
import {
  patchDataGroupByRows,
  patchDataSortRows,
  patchDataTargetName,
  patchInsertAggregation,
  patchInsertFilterCondition,
  patchToggleAllReturnColumns,
  patchToggleReturnColumn,
  readDataRequestModel,
} from './data-request-model.ts'
import { applyWirePatches, diffWireTrees, readWirePath, type WirePatch } from './graph-ir.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioFormSummary, StudioReadClient, StudioTableColumnInfo } from './studio-client.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function sample13Snapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_F41021Agg',
    omwObjectName: 'SREQ_13JDE',
    shortDesc: 'Inventory aggregation',
    productCode: '41',
    vendorUnknownKey: 'keep-me',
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

function browseF41021Snapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_F41021Browse',
    omwObjectName: 'SREQ_01JDE',
    serviceRequestSteps: [
      {
        type: 'dataRequest',
        dataRequest: {
          targetName: 'F41021',
          targetType: 'table',
          dataServiceType: 'BROWSE',
          dataSetVariableName: 'LotRows',
          returnControlIDs: 'F41021.MCU',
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
      },
    ],
  }
}

function flatAliasedSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_FlatTableAlias',
    tableName: 'F41021',
    targetType: 'table',
    actionType: 'select',
    returnControlIDs: 'F41021.MCU',
    filters: [{ name: 'F41021.MCU', operator: 'EQUAL', value: 'M30' }],
    returnFields: [],
  }
}

const F41021_COLS: readonly StudioTableColumnInfo[] = [
  { alias: 'MCU', title: 'Business Unit', dataType: 'String', table: 'F41021' },
  { alias: 'LOCN', title: 'Location', dataType: 'String', table: 'F41021' },
  { alias: 'PQOH', title: 'Quantity on Hand - Primary', dataType: 'Numeric', table: 'F41021' },
]

const F0101_COLS: readonly StudioTableColumnInfo[] = [
  { alias: 'AN8', title: 'Address Number', dataType: 'Numeric', table: 'F0101' },
  { alias: 'ALPH', title: 'Name - Alpha', dataType: 'String', table: 'F0101' },
]

function makeClient(overrides: Partial<StudioReadClient> = {}): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    mode: 'live',
    environment: 'JDV920',
    ...overrides,
  }
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): {
  container: HTMLElement
  settle: (ms?: number) => Promise<void>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async (ms = 30) => {
      await new Promise((r) => setTimeout(r, ms))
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

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly environment?: string | undefined
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly onSnapshotChange?:
    | ((next: Record<string, unknown>, patches: readonly WirePatch[]) => void)
    | undefined
}

function EditorHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: DataRequestEditorProps = {
      rawSnapshot: snapshot,
      studioClient: p.studioClient,
      environment: p.environment ?? 'JDV920',
      readOnly: p.readOnly ?? false,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onSnapshotChange?.(snapshot, patches)
        requestRender(handle)
      },
    }
    return <DataRequestEditor {...props} />
  }
}

function assertNoFlatShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  for (const key of [
    'targetName',
    'targetType',
    'dataServiceType',
    'returnControlIDs',
    'dataSetVariableName',
    'countVariableName',
    'filters',
    'returnFields',
    'query',
    'aggregation',
    'orderBy',
    'groupBy',
  ]) {
    expect(Object.hasOwn(doc, key), `unexpected flat shadow key ${key}`).toBe(false)
  }
}

describe('op1-b2b-2-data-editor-shell', () => {
  it('AT1: renders Sample 13 Target band, read-only Summarize Mode bar with Kept as saved hint, Detail Filters/Totals, active More options, and Kept as saved', async () => {
    const client = makeClient({ getTableOrViewSchema: vi.fn(async () => F41021_COLS) })
    const onReserve = vi.fn()
    const { container, settle } = mount(
      <EditorHarness
        initial={sample13Snapshot()}
        studioClient={client}
        readOnly
        canReserve
        onReserve={onReserve}
      />,
    )
    await settle()

    // 5-band surface with read-only notice
    const surface = container.querySelector<HTMLElement>('[data-component-editor-surface]')
    expect(surface).not.toBeNull()
    expect(container.textContent).toContain('Reserve this component to make changes')
    findButton(container, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    // Target band: Table or view (F41021), Use the view behind a form, Save the rows as (InventoryRows)
    const targetBand = container.querySelector<HTMLElement>('[data-editor-target-band]')!
    expect(targetBand).not.toBeNull()
    const targetInput = findInputByLabel(targetBand, 'Table or view')!
    expect(targetInput).toBeDefined()
    expect(targetInput.value).toBe('F41021')
    expect(findButton(targetBand, 'Use the view behind a form')).toBeDefined()
    const saveAsInput = findInputByLabel(targetBand, 'Save the rows as')!
    expect(saveAsInput).toBeDefined()
    expect(saveAsInput.value).toBe('InventoryRows')

    // Mode bar: Summarize selected, disabled/read-only, with Kept as saved hint
    const modeBand = container.querySelector<HTMLElement>('[data-editor-mode-bar]')!
    expect(modeBand).not.toBeNull()
    const returnRowsBtn = findButton(modeBand, 'Return rows')!
    const summarizeBtn = findButton(modeBand, 'Summarize')!
    expect(returnRowsBtn.disabled).toBe(true)
    expect(summarizeBtn.disabled).toBe(true)
    expect(summarizeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(modeBand.textContent).toContain("Request type can't be changed in Rondo")

    // Detail + More options panes render Filters, Totals, RowCount, and active More options summaries
    expect(findButtonContaining(container, 'F41021.MCU equals M30')).toBeDefined()
    expect(findButtonContaining(container, 'F41021.PQOH')).toBeDefined()
    expect(findInputByLabel(container, 'Save the count as')!.value).toBe('RowCount')
    const moreBtn = findButtonContaining(container, 'More options')!
    expect(moreBtn.textContent).toContain('Max 500 rows')
    expect(moreBtn.textContent).toContain('Find on entry')
    expect(moreBtn.textContent).toContain('Clear before finding')

    // Kept as saved section renders for unmodeled vendor key
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()
  })

  it('AT2: emits exact data-request-model WirePatch[] for return-column toggle, indeterminate select-all, column search, filter/sort/total/group buttons, and flat tableName alias with zero shadow keys', async () => {
    const getSchema = vi.fn(async () => F41021_COLS)
    const client = makeClient({ getTableOrViewSchema: getSchema })

    // 1. Return rows mode: toggle column, indeterminate select-all, filter search, filter & sort actions
    let browseSnap = browseF41021Snapshot()
    const browsePatches: Array<readonly WirePatch[]> = []
    const browse = mount(
      <EditorHarness
        initial={browseSnap}
        studioClient={client}
        onSnapshotChange={(next, patches) => {
          browseSnap = next
          browsePatches.push(patches)
        }}
      />,
    )
    await browse.settle()
    expect(getSchema).toHaveBeenCalledWith('F41021')

    // Header select-all checkbox starts indeterminate (1 of 3 visible columns returned: F41021.MCU)
    const selectAllBefore = browse.container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Select all visible columns"]',
    )!
    expect(selectAllBefore).not.toBeNull()
    expect(selectAllBefore.checked).toBe(false)
    expect(selectAllBefore.indeterminate).toBe(true)

    // Toggle individual Return this column checkbox on F41021.LOCN
    const locnRow = browse.container.querySelector<HTMLElement>('[data-column-id="F41021.LOCN"]')!
    expect(locnRow).not.toBeNull()
    const locnCb = locnRow.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Return this column"]',
    )!
    const expectedToggle = patchToggleReturnColumn(browseSnap, 'F41021.LOCN', true)
    locnCb.click()
    await browse.settle()
    expect(browsePatches.at(-1)).toEqual(expectedToggle)
    expect(readDataRequestModel(browseSnap).returnColumns).toEqual(['F41021.MCU', 'F41021.LOCN'])
    assertNoFlatShadowKeys(browseSnap)

    // Toggle header select-all checkbox -> selects all 3 visible columns and clears indeterminate
    const expectedSelectAll = patchToggleAllReturnColumns(
      browseSnap,
      ['F41021.MCU', 'F41021.LOCN', 'F41021.PQOH'],
      true,
    )
    browse.container
      .querySelector<HTMLInputElement>(
        'input[type="checkbox"][aria-label="Select all visible columns"]',
      )!
      .click()
    await browse.settle()
    expect(browsePatches.at(-1)).toEqual(expectedSelectAll)
    expect(readDataRequestModel(browseSnap).returnColumns).toEqual([
      'F41021.MCU',
      'F41021.LOCN',
      'F41021.PQOH',
    ])
    const selectAllAfter = browse.container.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Select all visible columns"]',
    )!
    expect(selectAllAfter.checked).toBe(true)
    expect(selectAllAfter.indeterminate).toBe(false)

    // Filter columns by search text -> narrows to Quantity on Hand (PQOH) only
    const searchInput = browse.container.querySelector<HTMLInputElement>(
      'input[type="search"][aria-label="Find a column"]',
    )!
    setInputValue(searchInput, 'PQOH')
    await browse.settle()
    expect(browse.container.querySelector('[data-column-id="F41021.PQOH"]')).not.toBeNull()
    expect(browse.container.querySelector('[data-column-id="F41021.MCU"]')).toBeNull()

    // Click Add a filter on this column and Sort by this column on F41021.PQOH
    const pqohRow = browse.container.querySelector<HTMLElement>('[data-column-id="F41021.PQOH"]')!
    const expectedFilter = patchInsertFilterCondition(browseSnap, 'F41021.PQOH', '')
    findButton(pqohRow, 'Add a filter on this column')!.click()
    await browse.settle()
    expect(browsePatches.at(-1)).toEqual(expectedFilter)
    assertNoFlatShadowKeys(browseSnap)

    const expectedSort = patchDataSortRows(browseSnap, [
      ...readDataRequestModel(browseSnap).sortRows,
      { column: 'F41021.PQOH', direction: 'ASC' },
    ])
    findButton(pqohRow, 'Sort by this column')!.click()
    await browse.settle()
    expect(browsePatches.at(-1)).toEqual(expectedSort)
    expect(readDataRequestModel(browseSnap).sortRows).toEqual([
      { column: 'F41021.PQOH', direction: 'ASC' },
    ])
    assertNoFlatShadowKeys(browseSnap)

    // 2. Summarize mode: Total this column and Group by this column
    let sumSnap = sample13Snapshot()
    const sumPatches: Array<readonly WirePatch[]> = []
    const sum = mount(
      <EditorHarness
        initial={sumSnap}
        studioClient={client}
        onSnapshotChange={(next, patches) => {
          sumSnap = next
          sumPatches.push(patches)
        }}
      />,
    )
    await sum.settle()

    const sumLocnRow = sum.container.querySelector<HTMLElement>('[data-column-id="F41021.LOCN"]')!
    expect(
      sumLocnRow.querySelector('input[type="checkbox"][aria-label="Return this column"]'),
    ).toBeNull()

    const expectedTotal = patchInsertAggregation(sumSnap, 'F41021.LOCN')
    findButton(sumLocnRow, 'Total this column')!.click()
    await sum.settle()
    expect(sumPatches.at(-1)).toEqual(expectedTotal)
    expect(readDataRequestModel(sumSnap).aggregations.map((a) => a.column)).toEqual([
      'F41021.PQOH',
      'F41021.LOCN',
    ])
    assertNoFlatShadowKeys(sumSnap)

    const expectedGroup = patchDataGroupByRows(sumSnap, ['F41021.LOCN'])
    findButton(sumLocnRow, 'Group by this column')!.click()
    await sum.settle()
    expect(sumPatches.at(-1)).toEqual(expectedGroup)
    expect(readDataRequestModel(sumSnap).groupByColumns).toEqual(['F41021.LOCN'])
    assertNoFlatShadowKeys(sumSnap)

    // 3. Flat aliased tableName snapshot edits in place via FamilySchema with zero shadow keys
    let flatSnap = flatAliasedSnapshot()
    const flatPatches: Array<readonly WirePatch[]> = []
    const flat = mount(
      <EditorHarness
        initial={flatSnap}
        studioClient={client}
        onSnapshotChange={(next, patches) => {
          flatSnap = next
          flatPatches.push(patches)
        }}
      />,
    )
    await flat.settle()

    const flatLocnRow = flat.container.querySelector<HTMLElement>('[data-column-id="F41021.LOCN"]')!
    const expectedFlatToggle = patchToggleReturnColumn(flatSnap, 'F41021.LOCN', true)
    flatLocnRow
      .querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Return this column"]')!
      .click()
    await flat.settle()
    expect(flatPatches.at(-1)).toEqual(expectedFlatToggle)
    expect(Object.hasOwn(flatSnap, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatSnap, 'targetName')).toBe(false)
    expect(flatSnap['tableName']).toBe('F41021')
    expect(flatSnap['returnControlIDs']).toBe('F41021.MCU|F41021.LOCN')
  })

  it('AT3: discards stale getTableOrViewSchema replies after target change, shows warning Banner with Try again on failure keeping saved rows intact, and displays Sample data when offline', async () => {
    // 1. Stale reply guard: F41021 resolves AFTER F0101 has already taken over
    let resolveOld: ((cols: readonly StudioTableColumnInfo[]) => void) | undefined
    let resolveNew: ((cols: readonly StudioTableColumnInfo[]) => void) | undefined
    const getSchema = vi.fn((table: string) => {
      if (table === 'F41021') {
        return new Promise<readonly StudioTableColumnInfo[]>((res) => {
          resolveOld = res
        })
      }
      return new Promise<readonly StudioTableColumnInfo[]>((res) => {
        resolveNew = res
      })
    })
    const liveClient = makeClient({ getTableOrViewSchema: getSchema })

    function TargetSwitcher(handle: Handle) {
      let snap = browseF41021Snapshot()
      return () => (
        <div>
          <button
            type="button"
            data-switch-target=""
            mix={on('click', () => {
              snap = applyWirePatches(snap, patchDataTargetName(snap, 'F0101'))
              requestRender(handle)
            })}
          >
            Switch
          </button>
          <DataRequestEditor
            rawSnapshot={snap}
            studioClient={liveClient}
            environment="JDV920"
            readOnly={false}
            onPatchWire={(patches) => {
              snap = applyWirePatches(snap, patches)
              requestRender(handle)
            }}
          />
        </div>
      )
    }

    const stale = mount(<TargetSwitcher />)
    await stale.settle()
    expect(getSchema).toHaveBeenCalledWith('F41021')

    // Switch target to F0101 while F41021 request is still in flight
    stale.container.querySelector<HTMLButtonElement>('[data-switch-target]')!.click()
    await stale.settle()
    expect(getSchema).toHaveBeenCalledWith('F0101')

    // Resolve newer F0101 first, then resolve older F41021 late -> old reply must be discarded
    resolveNew!(F0101_COLS)
    await stale.settle()
    expect(stale.container.querySelector('[data-column-id="F0101.AN8"]')).not.toBeNull()

    resolveOld!(F41021_COLS)
    await stale.settle()
    expect(stale.container.querySelector('[data-column-id="F0101.AN8"]')).not.toBeNull()
    expect(stale.container.querySelector('[data-column-id="F41021.PQOH"]')).toBeNull()

    // 2. Failure shows warning Banner with Try again while keeping saved rows intact; Try again recovers
    let shouldFail = true
    const flakySchema = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('AIS metadata service unavailable')
      }
      return F41021_COLS
    })
    const failingClient = makeClient({ getTableOrViewSchema: flakySchema })
    const failed = mount(
      <EditorHarness initial={sample13Snapshot()} studioClient={failingClient} />,
    )
    await failed.settle()

    const banner = failed.container.querySelector('[role="status"]')
    expect(banner).not.toBeNull()
    expect(failed.container.textContent).toContain("Couldn't load columns for F41021")
    const retryBtn = findButton(failed.container, 'Try again')!
    expect(retryBtn).toBeDefined()
    // Saved filter and total rows stay completely intact
    expect(findButtonContaining(failed.container, 'F41021.MCU equals M30')).toBeDefined()
    expect(findButtonContaining(failed.container, 'F41021.PQOH')).toBeDefined()

    // Clicking Try again succeeds and clears the warning banner
    shouldFail = false
    retryBtn.click()
    await failed.settle()
    expect(flakySchema).toHaveBeenCalledTimes(2)
    expect(failed.container.querySelector('[data-column-id="F41021.PQOH"]')).not.toBeNull()
    expect(findButton(failed.container, 'Try again')).toBeUndefined()

    // 3. Offline studioClient.mode === 'offline' displays Sample data
    const offlineClient = createOfflineStudioClient()
    const off = mount(<EditorHarness initial={sample13Snapshot()} studioClient={offlineClient} />)
    await off.settle()
    expect(off.container.textContent?.match(/Sample data/g)).toHaveLength(1)
  })

  it('AT4: clicking Use the view behind a form searches forms via studioClient.getApplicationForms and patches target via patchDataTargetName', async () => {
    const getForms = vi.fn(async (app: string): Promise<readonly StudioFormSummary[]> =>
      app.trim().toUpperCase() === 'P4113'
        ? [
            { formName: 'P4113_W4113A', title: 'Inventory Transfers' },
            { formName: 'P4113_W4113B', title: 'Work With Inventory Transfers' },
          ]
        : [],
    )
    const client = makeClient({
      getTableOrViewSchema: vi.fn(async () => F41021_COLS),
      getApplicationForms: getForms,
    })

    // Works on both Sample 13 nested snapshot AND flat aliased tableName snapshot
    let nestedSnap = sample13Snapshot()
    const nestedPatches: Array<readonly WirePatch[]> = []
    const nested = mount(
      <EditorHarness
        initial={nestedSnap}
        studioClient={client}
        onSnapshotChange={(next, patches) => {
          nestedSnap = next
          nestedPatches.push(patches)
        }}
      />,
    )
    await nested.settle()

    findButton(nested.container, 'Use the view behind a form')!.click()
    await nested.settle()

    const formInput = findInputByLabel(nested.container, 'Form')!
    expect(formInput).toBeDefined()
    formInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(formInput, 'P4113')
    await nested.settle(220)

    expect(getForms).toHaveBeenCalledWith('P4113')
    const options = Array.from(nested.container.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options.length).toBe(2)
    expect(options[0]!.textContent).toContain('Inventory Transfers')
    expect(options[0]!.textContent).toContain('P4113_W4113A')

    const expectedPatch = patchDataTargetName(nestedSnap, 'P4113_W4113A')
    options[0]!.click()
    await nested.settle()

    expect(nestedPatches.at(-1)).toEqual(expectedPatch)
    expect(
      readWirePath(nestedSnap, ['serviceRequestSteps', 0, 'dataRequest', 'targetName']).value,
    ).toBe('P4113_W4113A')
    // Unverified targetType stays untouched
    expect(
      readWirePath(nestedSnap, ['serviceRequestSteps', 0, 'dataRequest', 'targetType']).value,
    ).toBe('table')
    assertNoFlatShadowKeys(nestedSnap)

    // Also verifies flat aliased tableName snapshot patches tableName in place
    let flatSnap = flatAliasedSnapshot()
    const flat = mount(
      <EditorHarness
        initial={flatSnap}
        studioClient={client}
        onSnapshotChange={(next) => {
          flatSnap = next
        }}
      />,
    )
    await flat.settle()
    findButton(flat.container, 'Use the view behind a form')!.click()
    await flat.settle()
    const flatFormInput = findInputByLabel(flat.container, 'Form')!
    flatFormInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(flatFormInput, 'P4113')
    await flat.settle(220)
    const beforeFlat = flatSnap
    flat.container.querySelector<HTMLElement>('[role="option"]')!.click()
    await flat.settle()
    expect(diffWireTrees(beforeFlat, flatSnap).map((d) => d.path)).toEqual(['tableName'])
    expect(flatSnap['tableName']).toBe('P4113_W4113A')
  })

  it('AT5: covers Table or view lookup, Save the rows as, deselect-all, search empty/Clear filter, error details toggle, empty target, and readOnly action hiding', async () => {
    const getSchema = vi.fn(async (tbl: string) => (tbl === 'F41021' ? F41021_COLS : []))
    const client = makeClient({ getTableOrViewSchema: getSchema })

    // 1. Table or view lookup (default tables + custom code), Save the rows as, deselect-all, search empty + Clear filter
    let snap = browseF41021Snapshot()
    const m = mount(
      <EditorHarness
        initial={snap}
        studioClient={client}
        onSnapshotChange={(next) => {
          snap = next
        }}
      />,
    )
    await m.settle()
    expect(m.container.textContent).toContain('Loaded from JDV920')

    // Edit Save the rows as
    setInputValue(findInputByLabel(m.container, 'Save the rows as')!, 'StockRows')
    await m.settle()
    expect(readDataRequestModel(snap).dataSetVariableName).toBe('StockRows')

    // Select all then deselect all visible columns
    const selAll = () =>
      m.container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][aria-label="Select all visible columns"]',
      )!
    selAll().click()
    await m.settle()
    expect(readDataRequestModel(snap).returnColumns).toHaveLength(3)
    selAll().click()
    await m.settle()
    expect(readDataRequestModel(snap).returnColumns).toEqual([])
    expect(selAll().checked).toBe(false)
    expect(selAll().indeterminate).toBe(false)

    // Search with no matches shows No columns match and Clear filter restores columns
    const colSearch = m.container.querySelector<HTMLInputElement>(
      'input[type="search"][aria-label="Find a column"]',
    )!
    setInputValue(colSearch, 'ZZZZ')
    await m.settle()
    expect(m.container.textContent).toContain('No columns match')
    findButton(m.container, 'Clear filter')!.click()
    await m.settle()
    expect(m.container.querySelector('[data-column-id="F41021.MCU"]')).not.toBeNull()

    // Table or view LookupField searches default tables + custom table code and patches targetName
    const targetInput = findInputByLabel(m.container, 'Table or view')!
    targetInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    setInputValue(targetInput, 'V41021A')
    await m.settle(220)
    m.container.querySelector<HTMLElement>('[role="option"]')!.click()
    await m.settle()
    expect(readDataRequestModel(snap).targetName).toBe('V41021A')
    expect(m.container.textContent).toContain('No columns returned for V41021A')

    // 2. Empty target shows guidance without calling getTableOrViewSchema
    const emptySchema = vi.fn(async () => F41021_COLS)
    const emptyClient = makeClient({ getTableOrViewSchema: emptySchema })
    const emptyMount = mount(<EditorHarness initial={{}} studioClient={emptyClient} />)
    await emptyMount.settle()
    expect(emptySchema).not.toHaveBeenCalled()
    expect(emptyMount.container.textContent).toContain('Choose a table or view to see its columns')

    // 3. Error details toggle on failed schema lookup + readOnly hides column icon buttons
    const errClient = makeClient({
      getTableOrViewSchema: vi.fn(async () => {
        throw new Error('HTTP 503 backend offline')
      }),
    })
    const errMount = mount(
      <EditorHarness initial={browseF41021Snapshot()} studioClient={errClient} readOnly />,
    )
    await errMount.settle()
    expect(findButton(errMount.container, 'Add a filter on this column')).toBeUndefined()
    expect(findButton(errMount.container, 'Sort by this column')).toBeUndefined()
    findButton(errMount.container, 'Show error details')!.click()
    await errMount.settle()
    expect(errMount.container.textContent).toContain('HTTP 503 backend offline')
    findButton(errMount.container, 'Hide error details')!.click()
    await errMount.settle()
    expect(errMount.container.textContent).not.toContain('HTTP 503 backend offline')
  })
})
