import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import {
  decodeTableFilterOption,
  encodeTableFilterOption,
  findActiveHotkeyButton,
  findActiveScanField,
  parseTableFilterSelection,
  resolveTableView,
  serializeTableFilterState,
  StackSession,
  uiStateKey,
  type EvalContext,
  type StackBlock,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

describe('Wave 0 S0.4 — active interaction scope, FIFO scan queue, and shared resolveTableView', () => {
  it('skips hidden/disabled scan fields and respects active split/tab slot scope', () => {
    const blocks: StackBlock[] = [
      {
        kind: 'section',
        id: 'sec-hidden',
        title: 'Hidden Section',
        visible: { op: 'eq', left: { $state: 'showHidden' }, right: true },
        blocks: [
          {
            kind: 'form',
            id: 'f-hidden',
            fields: [{ id: 's-hidden', kind: 'scan', label: 'Hidden Scan', stateKey: 'hiddenVal' }],
            actions: [],
          },
        ],
      },
      {
        kind: 'split',
        id: 'sp-panes',
        left: [
          {
            kind: 'form',
            id: 'f-left',
            fields: [
              {
                id: 's-disabled',
                kind: 'scan',
                label: 'Disabled Scan',
                stateKey: 'disabledVal',
                disabled: { op: 'eq', left: { $state: 'lockScan' }, right: true },
              },
              { id: 's-left', kind: 'scan', label: 'Left Scan', stateKey: 'leftVal' },
            ],
            actions: [
              {
                id: 'btn-left',
                label: 'Confirm Left',
                hotkey: 'F2',
                actions: [],
              },
            ],
          },
        ],
        right: [
          {
            kind: 'form',
            id: 'f-right',
            fields: [{ id: 's-right', kind: 'scan', label: 'Right Scan', stateKey: 'rightVal' }],
            actions: [
              {
                id: 'btn-right',
                label: 'Confirm Right',
                hotkey: 'F2',
                actions: [],
              },
            ],
          },
        ],
      },
    ]

    const ctx: EvalContext = {
      state: { showHidden: false, lockScan: true },
      user: { userId: 'OP1', environment: 'JDV920' },
    }
    expect(findActiveScanField(blocks, ctx)?.id).toBe('s-left')
    expect(findActiveScanField(blocks, ctx, { 'sp-panes': 'right' })?.id).toBe('s-right')
    expect(findActiveHotkeyButton(blocks, 'F2', ctx, { 'sp-panes': 'right' })?.button.id).toBe(
      'btn-right',
    )
  })

  it('serializes external scans in FIFO order and cancels queued scans when active tab or card changes', async () => {
    const processed: string[] = []
    let releaseBlocked!: () => void
    let markBlockedStarted!: () => void
    let blockedStarted = new Promise<void>((resolve) => {
      markBlockedStarted = resolve
    })
    const { client } = createFakeOrchestrationClient(async (call) => {
      const inputs = Array.isArray(call.payload.inputs) ? call.payload.inputs : []
      const code = String(inputs.find((entry) => entry.name === 'code')?.value ?? '')
      processed.push(code)
      if (code === 'SCAN-1' || code === 'SCAN-3') {
        markBlockedStarted()
        await new Promise<void>((resolve) => {
          releaseBlocked = resolve
        })
      }
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 's04-scan-queue', title: 'S0.4 Scan Queue' },
      orchestrations: {
        lookup: { name: 'ORCH_SCAN', label: 'Lookup', mode: 'query', inputFormat: 'inputs' },
      },
      initialState: { barcode: '' },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'scan1',
                  kind: 'scan',
                  label: 'Barcode',
                  stateKey: 'barcode',
                  onScan: [
                    {
                      type: 'callOrchestration',
                      binding: 'lookup',
                      inputs: { code: { $state: 'barcode' } },
                    },
                  ],
                },
              ],
              actions: [],
            },
          ],
        },
        { id: 'other', title: 'Other', blocks: [] },
      ],
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    // Enqueue 2 scans while SCAN-1 blocks in async lookup
    const p1 = session.routeScan('SCAN-1\n')
    const p2 = session.routeScan('SCAN-2\n')
    await blockedStarted
    expect(processed).toEqual(['SCAN-1'])

    // Release SCAN-1 -> SCAN-2 runs in strict FIFO order
    releaseBlocked()
    await Promise.all([p1, p2])
    expect(processed).toEqual(['SCAN-1', 'SCAN-2'])

    // Now test scope cancellation: start a blocking scan, queue another, then switch active tab
    blockedStarted = new Promise<void>((resolve) => {
      markBlockedStarted = resolve
    })
    const processedBeforeCancel = processed.length
    const p3 = session.routeScan('SCAN-3\n')
    const p4 = session.routeScan('SCAN-DROPPED\n')
    await blockedStarted
    session.setActiveTab('tabs1', 'staged')
    releaseBlocked()
    const [r3, r4] = await Promise.all([p3, p4])
    expect(r3?.value).toBe('SCAN-3')
    expect(r4).toBeUndefined()
    expect(processed.slice(processedBeforeCancel)).toEqual(['SCAN-3'])
  })

  it('unifies table filtering across web/native without colliding on literal "all" or "(Blank)" values', () => {
    const table: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 't1',
      title: 'Orders',
      rowsPath: 'rows',
      filterField: 'status',
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'status', label: 'Status' },
      ],
    }
    const rows = [
      { id: '1', status: 'all' },
      { id: '2', status: 'OPEN' },
      { id: '3', status: '' },
      { id: '4', status: '   ' },
      { id: '5', status: '(Blank)' },
    ]

    // Unfiltered view (searchable defaults to true!)
    const allView = resolveTableView({ block: table, state: { rows } })
    expect(allView.searchable).toBe(true)
    expect(allView.rows).toHaveLength(5)
    expect(allView.filterSelection).toEqual({ kind: 'none' })
    expect(allView.filterOptions.map((o) => o.label)).toEqual([
      'All',
      '(Blank)',
      'all',
      'OPEN',
      '(Blank)',
    ])

    // Filtering by literal value "all" matches ONLY row 1 (never acts as "show all")
    const literalAllEncoded = encodeTableFilterOption({ kind: 'value', value: 'all' })
    const literalAllState = serializeTableFilterState(decodeTableFilterOption(literalAllEncoded))
    expect(literalAllState).toBe('all')
    const literalAllView = resolveTableView({
      block: table,
      state: { rows, [uiStateKey.tableFilter('t1')]: literalAllState },
    })
    expect(literalAllView.rows.map((r) => r.id)).toEqual(['1'])

    // Filtering by tagged blank matches rows 3 & 4, NOT literal row 5 "(Blank)"
    const blankState = serializeTableFilterState({ kind: 'blank' })
    const blankView = resolveTableView({
      block: table,
      state: { rows, [uiStateKey.tableFilter('t1')]: blankState },
    })
    expect(blankView.rows.map((r) => r.id)).toEqual(['3', '4'])

    // Filtering by literal "(Blank)" matches ONLY row 5
    const literalBlankState = serializeTableFilterState({ kind: 'value', value: '(Blank)' })
    const literalBlankView = resolveTableView({
      block: table,
      state: { rows, [uiStateKey.tableFilter('t1')]: literalBlankState },
    })
    expect(literalBlankView.rows.map((r) => r.id)).toEqual(['5'])

    // String '(Blank)' from chart cross-filters still parses as blank
    expect(parseTableFilterSelection('(Blank)')).toEqual({ kind: 'blank' })
    expect(parseTableFilterSelection('')).toEqual({ kind: 'none' })
  })
})
