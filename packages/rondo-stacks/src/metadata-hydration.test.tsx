// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import * as XLSX from 'xlsx'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { uiStateKey } from './block-viewmodels.ts'
import { renderMetricsBlock } from './blocks/DataBlocks.tsx'
import { renderFormBlock } from './blocks/FormBlock.tsx'
import { renderTableBlock } from './blocks/TableBlock.tsx'
import type { BlockCallbacks } from './blocks/block-types.ts'
import type { EvalContext } from './eval.ts'
import type { JdeLocalePreferences } from './i18n.ts'
import type { StackBlock, StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { buildTableXlsxBytes, formatRowsAsCsv, resolveExportCell } from './table-utils.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

const sheetProto = CSSStyleSheet.prototype as unknown as {
  insertRule: (rule: string, index?: number) => number
}
const rawInsertRule = Reflect.get(sheetProto, 'insertRule') as (
  rule: string,
  index?: number,
) => number
sheetProto.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return Reflect.apply(rawInsertRule, this, [rule, index])
  } catch {
    return 0
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function flushAsync(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 15))
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeAisEnterpriseOne(
  callAISService: (service: string, payload: unknown, options?: unknown) => Promise<unknown>,
  orchestrationHandler?: (name: string) => unknown,
): EnterpriseOne {
  const { client } = createFakeOrchestrationClient((call) => {
    if (orchestrationHandler) {
      return orchestrationHandler(call.orchestration)
    }
    return { jde__status: 'SUCCESS', jde__simpleMessage: 'OK' }
  })
  return {
    client: {
      ...client,
      callAISService,
    },
    user: { userId: 'OP1', environment: 'JDV920' },
  }
}

function startMetadataSession(
  block: StackBlock,
  call: Parameters<typeof makeAisEnterpriseOne>[0],
  initialState: StackSpec['initialState'] = {},
): StackSession {
  const session = new StackSession(
    () => {},
    createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
  )
  session.sync(
    {
      version: 1,
      meta: { id: 'metadata', title: 'Metadata' },
      orchestrations: {},
      initialState,
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [block] }],
    },
    makeAisEnterpriseOne(call),
  )
  session.startCurrentCard()
  return session
}

function makeCallbacks(
  state: Record<string, unknown>,
  overrides: Partial<BlockCallbacks> = {},
): BlockCallbacks {
  return {
    busy: false,
    cardId: 'main',
    specId: 'spec-hydration',
    onSetState: (key, value) => {
      state[key] = value
    },
    onRunActions: () => {},
    ...overrides,
  }
}

describe('metadata hydration diagnostics & TableBlock localePrefs exports', () => {
  it('renders trimmed text and row currencies consistently with CSV and Excel', async () => {
    const columns = [
      { key: 'name', label: 'Name' },
      {
        key: 'amount',
        label: 'Amount',
        format: 'currency',
        currencyKey: 'code',
        currencyCode: 'EUR',
      },
    ] as const
    const orders = [
      { name: '  ABC  ', amount: 12, code: ' USD ' },
      { name: '  DEF  ', amount: 34, code: '   ' },
    ]
    const state = { orders }
    const table = {
      kind: 'table',
      id: 'orders',
      title: 'Orders',
      rowsPath: 'orders',
      columns,
    } as const
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      const ctx = { state, user: { userId: 'OP1', environment: 'JDV920' } }
      root.render(renderTableBlock(table, ctx, makeCallbacks(state)))
      root.flush()
      const displayed = [...container.querySelectorAll('tbody td')].map((td) => td.textContent)
      expect(displayed).toEqual(['ABC', '$12.00', 'DEF', '€34.00'])
      expect(
        orders.flatMap((row) => columns.map((col) => resolveExportCell(col, row).formattedText)),
      ).toEqual(displayed)
      expect(formatRowsAsCsv(columns, orders)).toBe(
        '\uFEFFName,Amount\r\nABC,$12.00\r\nDEF,€34.00\r\n',
      )
      const bytes = await buildTableXlsxBytes('Orders', columns, orders)
      const sheet = XLSX.read(bytes, { type: 'array', cellNF: true }).Sheets['Orders']!
      expect(sheet['A2']?.w).toBe('ABC')
      expect(sheet['B2']?.w).toBe('$12.00')
      expect(sheet['A3']?.w).toBe('DEF')
      expect(sheet['B3']).toMatchObject({ t: 'n', v: 34, z: '#,##0.00 "EUR"' })
    } finally {
      root.dispose()
    }
  })

  it('reports a malformed UDC reply and retries without invalidating the cache', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({ message: 'Service error' })
      .mockResolvedValue({
        fs_DATABROWSE_F0005: { data: { gridData: { rowset: [] } } },
      })
    const valueKey = uiStateKey.udc('42', 'HC')
    const errorKey = uiStateKey.udcError('42', 'HC')
    const session = startMetadataSession(
      {
        kind: 'form',
        id: 'hold',
        fields: [
          { id: 'hc', kind: 'select', label: 'Hold', stateKey: 'hc', udc: { sy: '42', rt: 'HC' } },
        ],
        actions: [],
      },
      call,
      { [valueKey]: [{ value: 'old', label: 'Old' }] },
    )
    try {
      await flushAsync()
      expect(session.snapshot.state[errorKey]).toBe(
        'Could not load dropdown options (42/HC): JD Edwards did not return a valid list of dropdown options.',
      )
      expect(session.snapshot.state[valueKey]).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      session.startCurrentCard()
      await flushAsync()
      expect(call).toHaveBeenCalledTimes(2)
      expect(session.snapshot.state[valueKey]).toEqual([])
      expect(session.snapshot.state[errorKey]).toBeUndefined()
      session.startCurrentCard()
      await flushAsync()
      expect(call).toHaveBeenCalledTimes(2)
    } finally {
      session.dispose()
    }
  })

  it('formats JDE blank UDC sentinel rows cleanly while preserving meaningful blank labels', async () => {
    const call = vi.fn().mockResolvedValue({
      fs_DATABROWSE_F0005: {
        data: {
          gridData: {
            rowset: [
              { F0005_KY: ' ', F0005_DL01: '                             .' },
              { F0005_KY: '        1', F0005_DL01: 'Over Credit Limit' },
            ],
          },
        },
      },
    })
    const cmKey = uiStateKey.udc('00', 'CM')
    const session = startMetadataSession(
      {
        kind: 'form',
        id: 'credit',
        fields: [
          {
            id: 'cm',
            kind: 'select',
            label: 'Credit Message',
            stateKey: 'cm',
            udc: { sy: '00', rt: 'CM' },
          },
        ],
        actions: [],
      },
      call,
    )
    try {
      await flushAsync()
      expect(session.snapshot.state[cmKey]).toEqual([
        { value: ' ', label: '(Blank)' },
        { value: '1', label: '1 — Over Credit Limit' },
      ])
    } finally {
      session.dispose()
    }

    const lotCall = vi.fn().mockResolvedValue({
      fs_DATABROWSE_F0005: {
        data: {
          gridData: {
            rowset: [{ F0005_KY: ' ', F0005_DL01: 'Released' }],
          },
        },
      },
    })
    const lotKey = uiStateKey.udc('41', 'L')
    const lotSession = startMetadataSession(
      {
        kind: 'form',
        id: 'lot',
        fields: [
          {
            id: 'lots',
            kind: 'select',
            label: 'Lot Status',
            stateKey: 'lots',
            udc: { sy: '41', rt: 'L' },
          },
        ],
        actions: [],
      },
      lotCall,
    )
    try {
      await flushAsync()
      expect(lotSession.snapshot.state[lotKey]).toEqual([{ value: ' ', label: 'Blank — Released' }])
    } finally {
      lotSession.dispose()
    }
  })

  it('clears stale widget values on malformed replies and accepts a genuine zero', async () => {
    let reply: unknown = { value: 23 }
    const valueKey = uiStateKey.widget('open')
    const errorKey = uiStateKey.widgetError('open')
    const session = startMetadataSession(
      {
        kind: 'metrics',
        id: 'kpis',
        items: [
          {
            id: 'open',
            label: 'Open',
            rowsPath: 'orders',
            aggregate: 'count',
            widgetId: 'WGT_OPEN',
          },
        ],
      },
      async () => reply,
    )
    try {
      await flushAsync()
      expect(session.snapshot.state[valueKey]).toBe(23)
      for (const malformed of [{ status: 'ok' }, null, { value: 'abc' }]) {
        reply = malformed
        session.refreshCurrentCard()
        await flushAsync()
        expect(session.snapshot.state[errorKey]).toBe(
          'Widget unavailable: JD Edwards did not return a numeric widget value.',
        )
        expect(session.snapshot.state[valueKey]).toBeUndefined()
        expect(session.snapshot.notice).toMatchObject({
          status: 'failure',
          headline: 'Could not load widget (WGT_OPEN)',
        })
        session.dismissNotice()
      }
      reply = { value: 0 }
      session.refreshCurrentCard()
      await flushAsync()
      expect(session.snapshot.state[valueKey]).toBe(0)
      expect(session.snapshot.state[errorKey]).toBeUndefined()
    } finally {
      session.dispose()
    }
  })

  it('AT2: TableBlock passes callbacks.localePrefs to both CSV and XLSX exports', async () => {
    const blobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        blobs.push(obj)
      }
      return 'blob:test'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const dmyLocale: JdeLocalePreferences = {
      locale: 'de-DE',
      dateFormat: 'DMY',
      decimalSeparator: ',',
      thousandsSeparator: '.',
    }
    const tableBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'orders',
      title: 'Orders',
      rowsPath: 'orders',
      columns: [
        { key: 'LITM', label: 'Item', format: 'text' },
        { key: 'UORG', label: 'Qty', format: 'number', decimalShift: 2 },
        { key: 'DRQJ', label: 'Requested', format: 'date' },
      ],
    }
    const state: Record<string, unknown> = {
      orders: [{ LITM: '000421', UORG: 123456, DRQJ: '20260921' }],
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      const ctx: EvalContext = { state, user: { userId: 'OP1', environment: 'JDV920' } }
      root.render(
        renderTableBlock(tableBlock, ctx, makeCallbacks(state, { localePrefs: dmyLocale })),
      )
      root.flush()

      const csvBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Export Orders to CSV"]',
      )
      const xlsxBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Export Orders to Excel"]',
      )
      expect(csvBtn).not.toBeNull()
      expect(xlsxBtn).not.toBeNull()

      csvBtn!.click()
      xlsxBtn!.click()
      await flushAsync()

      expect(blobs).toHaveLength(2)
      const csvText = await blobs[0]!.text()
      expect(csvText).toContain('000421,"1.234,56",21/09/2026')

      const xlsxBytes = new Uint8Array(await blobs[1]!.arrayBuffer())
      const wb = XLSX.read(xlsxBytes, { type: 'array', cellNF: true })
      const sheet = wb.Sheets[wb.SheetNames[0]!]!
      expect(sheet['A2']?.v).toBe('000421')
      expect(sheet['A2']?.z).toBe('@')
      expect(sheet['B2']?.v).toBe(1234.56)
      expect(sheet['C2']?.v).toBe('21/09/2026')
    } finally {
      root.dispose()
    }
  })

  it('AT3: records UDC hydration failure in session state and notice, renders visible FormBlock diagnostic, and clears on later success', async () => {
    let shouldFail = true
    const e1 = makeAisEnterpriseOne(async (service) => {
      if (service.includes('dataservice')) {
        if (shouldFail) {
          throw new Error('UDC security denied for 42/HC')
        }
        return {
          fs_DATABROWSE_F0005: {
            data: {
              gridData: {
                rowset: [{ F0005_KY: 'C1', F0005_DL01: 'Credit Hold' }],
              },
            },
          },
        }
      }
      return {}
    })

    const formBlock: Extract<StackBlock, { kind: 'form' }> = {
      kind: 'form',
      id: 'hold-form',
      fields: [
        {
          id: 'holdCode',
          kind: 'select',
          label: 'Hold Code',
          stateKey: 'holdCode',
          udc: { sy: '42', rt: 'HC' },
        },
      ],
      actions: [],
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'udc-diag', title: 'UDC Diag' },
      orchestrations: {},
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [formBlock] }],
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()
    await flushAsync()

    // Non-silent diagnostic recorded in state and notice
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toContain('UDC security denied for 42/HC')
    expect(session.snapshot.state[uiStateKey.udcError('42', 'HC')]).toBe(
      'Could not load dropdown options (42/HC): UDC security denied for 42/HC',
    )

    // Rendered FormBlock shows visible error diagnostic for that UDC field
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      const renderForm = () => {
        const ctx: EvalContext = {
          state: session.snapshot.state,
          user: { userId: 'OP1', environment: 'JDV920' },
        }
        root.render(
          renderFormBlock(
            formBlock,
            ctx,
            makeCallbacks(session.snapshot.state as Record<string, unknown>),
          ),
        )
        root.flush()
      }
      renderForm()
      expect(container.textContent).toContain('UDC security denied for 42/HC')

      // On later success, diagnostic error is cleared and options populate
      shouldFail = false
      session.refreshCurrentCard()
      await flushAsync()

      expect(session.snapshot.state[uiStateKey.udc('42', 'HC')]).toEqual([
        { value: 'C1', label: 'C1 — Credit Hold' },
      ])
      expect(session.snapshot.state[uiStateKey.udcError('42', 'HC')]).toBeUndefined()

      renderForm()
      expect(container.textContent).not.toContain('UDC security denied for 42/HC')
      expect(container.textContent).toContain('C1 — Credit Hold')
    } finally {
      root.dispose()
      session.dispose()
    }
  })

  it('AT4: records Watchlist and Widget hydration failures in state, renders dash with visible diagnostic in DataBlocks, and clears on later success', async () => {
    let shouldFail = true
    const e1 = makeAisEnterpriseOne(async (service) => {
      if (service.includes('watchlist')) {
        if (shouldFail) {
          throw new Error('Watchlist WL_HELD access denied')
        }
        return { count: 7, warningThreshold: 5, criticalThreshold: 10 }
      }
      if (service.includes('widget')) {
        if (shouldFail) {
          throw new Error('Widget WGT_OPEN timed out')
        }
        return { value: 42 }
      }
      return {}
    })

    const metricsBlock: Extract<StackBlock, { kind: 'metrics' }> = {
      kind: 'metrics',
      id: 'kpis',
      title: 'Live KPIs',
      items: [
        {
          id: 'held',
          label: 'Held Orders',
          rowsPath: 'orders',
          aggregate: 'count',
          watchlistId: 'WL_HELD',
        },
        {
          id: 'open',
          label: 'Open Backorders',
          rowsPath: 'orders',
          aggregate: 'count',
          widgetId: 'WGT_OPEN',
        },
      ],
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'metric-diag', title: 'Metric Diag' },
      orchestrations: {},
      initialState: { orders: [] },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [metricsBlock] }],
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()
    await flushAsync()

    // Session state records both metric errors (and not misleading zero counts)
    expect(session.snapshot.state[uiStateKey.watchlistError('held')]).toBe(
      'Watchlist unavailable: Watchlist WL_HELD access denied',
    )
    expect(session.snapshot.state[uiStateKey.widgetError('open')]).toBe(
      'Widget unavailable: Widget WGT_OPEN timed out',
    )
    expect(session.snapshot.notice?.status).toBe('failure')

    // DataBlocks renders "—" and visible diagnostic instead of misleading "0"
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      const renderMetrics = () => {
        const ctx: EvalContext = {
          state: session.snapshot.state,
          user: { userId: 'OP1', environment: 'JDV920' },
        }
        root.render(
          renderMetricsBlock(
            metricsBlock,
            ctx,
            makeCallbacks(session.snapshot.state as Record<string, unknown>),
          ),
        )
        root.flush()
      }
      renderMetrics()
      const strongValues = [...container.querySelectorAll('strong')].map((el) =>
        el.textContent?.trim(),
      )
      expect(strongValues).toEqual(['—', '—'])
      expect(container.textContent).toContain('Unavailable')
      expect(container.textContent).toContain('Watchlist WL_HELD access denied')
      expect(container.textContent).toContain('Widget WGT_OPEN timed out')

      // On later success, errors clear and live numbers appear
      shouldFail = false
      session.refreshCurrentCard()
      await flushAsync()

      expect(session.snapshot.state[uiStateKey.watchlist('held')]).toMatchObject({ count: 7 })
      expect(session.snapshot.state[uiStateKey.widget('open')]).toBe(42)
      expect(session.snapshot.state[uiStateKey.watchlistError('held')]).toBeUndefined()
      expect(session.snapshot.state[uiStateKey.widgetError('open')]).toBeUndefined()

      renderMetrics()
      const recoveredValues = [...container.querySelectorAll('strong')].map((el) =>
        el.textContent?.trim(),
      )
      expect(recoveredValues).toEqual(['7', '42'])
      expect(container.textContent).not.toContain('Watchlist WL_HELD access denied')
      expect(container.textContent).not.toContain('Widget WGT_OPEN timed out')
    } finally {
      root.dispose()
      session.dispose()
    }
  })

  it('AT5: ignores stale hydration failures after session disposal or run switch', async () => {
    const staleUdc = createDeferred<unknown>()
    const staleWl = createDeferred<unknown>()
    let callCount = 0
    const e1 = makeAisEnterpriseOne(async (service) => {
      callCount += 1
      if (service.includes('dataservice')) {
        return staleUdc.promise
      }
      if (service.includes('watchlist')) {
        return staleWl.promise
      }
      return {}
    })

    const specA: StackSpec = {
      version: 1,
      meta: { id: 'spec-a', title: 'Spec A' },
      orchestrations: {},
      initialState: {},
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
                  id: 'hc',
                  kind: 'select',
                  label: 'Hold',
                  stateKey: 'hc',
                  udc: { sy: '42', rt: 'HC' },
                },
              ],
              actions: [],
            },
            {
              kind: 'metrics',
              id: 'm1',
              items: [
                {
                  id: 'held',
                  label: 'Held',
                  rowsPath: 'rows',
                  aggregate: 'count',
                  watchlistId: 'WL_HELD',
                },
              ],
            },
          ],
        },
      ],
    }
    const specB: StackSpec = {
      version: 1,
      meta: { id: 'spec-b', title: 'Spec B' },
      orchestrations: {},
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main B', blocks: [] }],
    }

    // Case 1: switch to a new spec/run before stale hydration rejects
    const onChange = vi.fn()
    const session = new StackSession(
      onChange,
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(specA, e1)
    session.startCurrentCard()
    expect(callCount).toBe(2)

    session.sync(specB, e1)
    onChange.mockClear()

    staleUdc.reject(new Error('Late UDC failure'))
    staleWl.reject(new Error('Late WL failure'))
    await flushAsync()

    expect(session.snapshot.activeSpecId).toBe('spec-b')
    expect(session.snapshot.notice).toBeUndefined()
    expect(Object.keys(session.snapshot.state)).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
    session.dispose()

    // Case 2: dispose session before hydration rejects
    const disposedUdc = createDeferred<unknown>()
    const e1Disposed = makeAisEnterpriseOne(async () => disposedUdc.promise)
    const onChange2 = vi.fn()
    const session2 = new StackSession(
      onChange2,
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session2.sync(specA, e1Disposed)
    session2.startCurrentCard()
    onChange2.mockClear()
    session2.dispose()

    disposedUdc.reject(new Error('Post-dispose UDC failure'))
    await flushAsync()

    expect(session2.snapshot.notice).toBeUndefined()
    expect(Object.keys(session2.snapshot.state)).toEqual([])
    expect(onChange2).not.toHaveBeenCalled()
  })

  it('AT3b: preserves an already-active higher-severity notice while still recording the UDC field error', async () => {
    const delayedUdc = createDeferred<unknown>()
    const e1 = makeAisEnterpriseOne(
      async (service) => {
        if (service.includes('dataservice')) {
          return delayedUdc.promise
        }
        return {}
      },
      () => ({
        jde__status: 'ERROR',
        jde__simpleMessage: 'Primary query rejected by JD Edwards',
      }),
    )

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'higher-severity', title: 'Higher Severity' },
      orchestrations: {
        loadOrders: {
          name: 'ORCH_ORDERS',
          label: 'Load orders',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      initialState: {},
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          onEnter: [{ type: 'callOrchestration', binding: 'loadOrders', inputs: {} }],
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'hc',
                  kind: 'select',
                  label: 'Hold Code',
                  stateKey: 'hc',
                  udc: { sy: '42', rt: 'HC' },
                },
              ],
              actions: [],
            },
          ],
        },
      ],
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()
    await flushAsync()

    // Primary onEnter query failed and established a higher-severity notice
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toBe('Load orders failed')

    // Now the UDC hydration rejects on the same run
    delayedUdc.reject(new Error('UDC 42/HC unavailable'))
    await flushAsync()

    // Field error is recorded in state, while the primary failure notice is NOT overwritten
    expect(session.snapshot.state[uiStateKey.udcError('42', 'HC')]).toBe(
      'Could not load dropdown options (42/HC): UDC 42/HC unavailable',
    )
    expect(session.snapshot.notice?.headline).toBe('Load orders failed')
    session.dispose()
  })
})
