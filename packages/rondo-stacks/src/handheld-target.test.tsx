// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  classifyScannedBarcode,
  evaluateScanSubmission,
  lintStackSpec,
  resolveStackTargets,
  StackSession,
  type StackSpec,
} from './core.ts'
import { StackRenderer } from './StackRenderer.tsx'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function makeWarehouseSpec(overrides?: Partial<StackSpec['meta']>): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'handheld-transfer-test',
      title: 'Warehouse Transfer',
      targets: ['e1', 'android'],
      ...overrides,
    },
    orchestrations: {
      lookupStock: {
        name: 'ORCH_STOCK',
        label: 'Lookup Stock',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      postTransfer: {
        name: 'ORCH_TRANSFER',
        label: 'Post Transfer',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmMessage: 'Post transfer?',
      },
    },
    initialState: {
      scanInput: '',
      itemNumber: '',
      toLocation: '',
      quantity: '0',
      rows: [
        { LOCN: 'A01', LOTN: 'L-100', PQOH: 25, STAT: 'OK' },
        { LOCN: 'B02', LOTN: 'L-200', PQOH: 8, STAT: 'HOLD' },
      ],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Transfer',
        blocks: [
          {
            kind: 'form',
            id: 'scan-form',
            fields: [
              {
                id: 'f-scan',
                kind: 'scan',
                label: 'Scan Barcode',
                stateKey: 'scanInput',
                accumulateSuffix: '.',
                clearOnScan: true,
                scanRules: [
                  {
                    id: 'r-loc',
                    label: 'Location',
                    tone: 'info',
                    prefix: 'LOC-',
                    stripPrefix: true,
                    targetStateKey: 'toLocation',
                  },
                  {
                    id: 'r-item',
                    label: 'Item',
                    tone: 'success',
                    pattern: '^ITEM-\\d+$',
                    targetStateKey: 'itemNumber',
                  },
                ],
                onScan: [
                  {
                    type: 'callOrchestration',
                    binding: 'lookupStock',
                    inputs: { ITEM: { $state: 'itemNumber' } },
                    targetStateKey: 'rows',
                  },
                ],
              },
              {
                id: 'f-qty',
                kind: 'quantity',
                label: 'Count Quantity',
                stateKey: 'quantity',
                unit: 'EA',
                min: 0,
                step: 1,
                required: true,
              },
            ],
            actions: [
              {
                id: 'btn-post',
                label: 'Post Transfer',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postTransfer',
                    confirm: true,
                    inputs: { QTY: { $state: 'quantity' } },
                  },
                ],
              },
            ],
          },
          {
            kind: 'table',
            id: 'stock-table',
            title: 'Stock',
            rowsPath: 'rows',
            mobileCardTemplate: {
              titleKey: 'LOCN',
              subtitleKey: 'LOTN',
              metricKey: 'PQOH',
              badgeKey: 'STAT',
            },
            columns: [
              { key: 'LOCN', label: 'Location' },
              { key: 'LOTN', label: 'Lot' },
              { key: 'PQOH', label: 'On Hand', format: 'number' },
              { key: 'STAT', label: 'Status', toneMap: { OK: 'success', HOLD: 'warning' } },
            ],
            rowActionLabel: 'Pick Loc',
            rowActions: [{ type: 'setState', key: 'toLocation', value: { $item: 'LOCN' } }],
          },
        ],
      },
    ],
  }
}

describe('Phase 3 handheld barcode scan and target-aware linting', () => {
  it('evaluates keyboard-wedge accumulation and Tier-1 declarative barcode classification', () => {
    expect(evaluateScanSubmission('   ', '.')).toEqual({ kind: 'ignore' })
    expect(evaluateScanSubmission('01.', '.')).toEqual({ kind: 'accumulate' })
    expect(evaluateScanSubmission('LOC-A01', '.')).toEqual({ kind: 'scan', value: 'LOC-A01' })

    const rules = [
      {
        id: 'loc',
        label: 'Location',
        tone: 'info' as const,
        prefix: 'LOC-',
        stripPrefix: true,
        targetStateKey: 'toLocation',
      },
      {
        id: 'item',
        label: 'Item',
        tone: 'success' as const,
        pattern: '^ITEM-\\d+$',
        targetStateKey: 'itemNumber',
      },
    ]
    expect(classifyScannedBarcode('loc-b12', rules)).toMatchObject({
      value: 'b12',
      label: 'Location',
      tone: 'info',
      targetStateKey: 'toLocation',
    })
    expect(classifyScannedBarcode('ITEM-4012', rules)).toMatchObject({
      value: 'ITEM-4012',
      label: 'Item',
      targetStateKey: 'itemNumber',
    })
    expect(classifyScannedBarcode('RAW-99', rules)).toEqual({
      rawValue: 'RAW-99',
      value: 'RAW-99',
    })
  })

  it('enforces target-aware preflight lint rules for Android handhelds and scan rules', () => {
    const defaultTargetsSpec = makeWarehouseSpec({ targets: undefined })
    expect(resolveStackTargets(defaultTargetsSpec)).toEqual(['e1'])

    const androidOnlyWithE1Shell: StackSpec = {
      ...makeWarehouseSpec({ targets: ['android'] }),
      scripts: {
        custom: { label: 'Custom JS', code: 'return 1' },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'b1',
                  label: 'Open Fast Path',
                  actions: [{ type: 'openFastPath', command: 'P41202' }],
                },
              ],
            },
            {
              kind: 'fileUpload',
              id: 'u1',
              title: 'CSV Upload',
              targetStateKey: 'rows',
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(androidOnlyWithE1Shell)
    expect(
      findings.some((f) => f.code === 'ANDROID_UNSUPPORTED_E1_ACTION' && f.severity === 'error'),
    ).toBe(true)
    expect(
      findings.some((f) => f.code === 'ANDROID_DESKTOP_FILE_UPLOAD' && f.severity === 'warning'),
    ).toBe(true)
    expect(
      findings.some((f) => f.code === 'ANDROID_OTA_SCRIPT_POLICY' && f.severity === 'warning'),
    ).toBe(true)

    // Dual-target E1 + Android downgrades shell action from error to warning.
    const dualFindings = lintStackSpec({
      ...androidOnlyWithE1Shell,
      meta: { ...androidOnlyWithE1Shell.meta, targets: ['e1', 'android'] },
    })
    expect(
      dualFindings.some(
        (f) => f.code === 'ANDROID_UNSUPPORTED_E1_ACTION' && f.severity === 'warning',
      ),
    ).toBe(true)
  })

  it('routes scans via StackSession.submitScan and treats quantity 0 as valid (zero is not blank)', async () => {
    const spec = makeWarehouseSpec()
    const invoke = vi.fn(async () => ({
      rows: [{ LOCN: 'C03', LOTN: 'L-300', PQOH: 12, STAT: 'OK' }],
    }))
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, { user: { userId: 'OP1' }, client: { invoke } })

    const form = spec.cards[0]!.blocks[0]!
    if (form.kind !== 'form') {
      throw new Error('Expected form block')
    }
    const scanField = form.fields[0]!
    const classified = await session.submitScan(scanField, 'LOC-D09')
    expect(classified?.label).toBe('Location')
    expect(session.snapshot.state.toLocation).toBe('D09')
    expect(session.snapshot.state.scanInput).toBe('')
    expect(invoke).toHaveBeenCalledTimes(1)

    // Quantity '0' satisfies required: true (zero is not blank!)
    session.setState('quantity', '0')
    session.runFormActions(form.fields, form.actions[0]!.actions)
    expect(session.snapshot.fieldErrors.quantity).toBeUndefined()
    expect(session.snapshot.pendingConfirm?.title).toContain('Confirm')
    session.dispose()
  })
})

describe('StackRenderer handheld viewport rendering', () => {
  let hostEl: HTMLDivElement | undefined
  let root: ReturnType<typeof createRoot> | undefined

  afterEach(() => {
    root?.dispose()
    hostEl?.remove()
    root = undefined
    hostEl = undefined
  })

  it('renders scan + quantity controls, stacked mobile cards, and handles simulatedScan dispatch', async () => {
    const spec = makeWarehouseSpec()
    const invoke = vi.fn(async () => ({ rows: spec.initialState.rows }))
    const e1 = { user: { userId: 'OP1' }, client: { invoke } }

    hostEl = document.createElement('div')
    document.body.append(hostEl)
    root = createRoot(hostEl)

    let latestState: Readonly<Record<string, unknown>> = {}
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        enterpriseOne={e1}
        viewport="handheld"
        simulatedScan={{ seq: 1, value: 'LOC-Z99' }}
        onStateChange={(snap) => {
          latestState = snap.state
        }}
      />,
    )
    root.flush()
    await new Promise((r) => setTimeout(r, 30))
    root.flush()

    // Handheld viewport renders stacked mobile record cards instead of a desktop <table>.
    expect(hostEl.querySelector('table')).toBeNull()
    expect(hostEl.textContent).toContain('A01')
    expect(hostEl.textContent).toContain('L-100')
    expect(hostEl.textContent).toContain('Count Quantity (EA)')
    expect(hostEl.textContent).toContain('Location')
    expect(latestState.toLocation).toBe('Z99')
  })
})
