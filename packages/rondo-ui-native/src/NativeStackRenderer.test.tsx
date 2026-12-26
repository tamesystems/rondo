/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root, type TestInstance } from 'test-renderer'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createStackMutationJournalStore,
  readBulkLedgerAsync,
  StackSession,
  transactionStepScopeKey,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

import {
  buildNativePalette,
  GuardedReconcileNotice,
  NativeStackRenderer,
  NativeThemeProvider,
  QuantityField,
  resolveNativeTokens,
  ScanField,
  SignatureField,
  type OperatorFeedbackKind,
} from './index.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeRoot(): Root {
  return createRoot({ textComponentTypes: ['Text'] })
}

function findByTestId(root: Root, testID: string): TestInstance {
  const matches = root.container.queryAll((node) => node.props.testID === testID)
  const found = matches[0]
  if (found === undefined) {
    throw new Error(`testID "${testID}" not found`)
  }
  return found
}

function collectText(root: Root): string {
  const out: string[] = []
  const visit = (node: unknown): void => {
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node))
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item)
      }
      return
    }
    if (node !== null && typeof node === 'object' && 'children' in node) {
      visit((node as { children?: unknown }).children)
    }
  }
  visit(root.container.toJSON())
  return out.join(' ')
}

function makeAndroidWarehouseSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'android-transfer-test',
      title: 'Handheld Transfer',
      subtitle: 'Zebra & Honeywell',
      targets: ['android'],
    },
    orchestrations: {
      lookupStock: {
        name: 'ORCH_STOCK_LOOKUP',
        label: 'Lookup Stock',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      postTransfer: {
        name: 'ORCH_POST_TRANSFER',
        label: 'Post Transfer',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmTitle: 'Confirm transfer?',
        confirmMessage: 'Post this transfer to JD Edwards?',
        confirmActionLabel: 'Post Now',
      },
    },
    initialState: {
      scanInput: '',
      toLocation: '',
      quantity: '2',
      rows: [{ LOCN: 'A01', LOTN: 'L-100', PQOH: 25 }],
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
                id: 'scan-input',
                kind: 'scan',
                label: 'Scan Barcode',
                stateKey: 'scanInput',
                clearOnScan: true,
                scanRules: [
                  {
                    id: 'loc-rule',
                    label: 'Location',
                    tone: 'info',
                    prefix: 'LOC-',
                    stripPrefix: true,
                    targetStateKey: 'toLocation',
                  },
                ],
                onScan: [
                  {
                    type: 'callOrchestration',
                    binding: 'lookupStock',
                    inputs: { ToLoc: { $state: 'toLocation' } },
                    targetStateKey: 'rows',
                  },
                ],
              },
              {
                id: 'qty-input',
                kind: 'quantity',
                label: 'Quantity',
                stateKey: 'quantity',
                unit: 'EA',
                min: 0,
                required: true,
              },
            ],
            actions: [
              {
                id: 'submit-transfer',
                label: 'Post Transfer',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postTransfer',
                    confirm: true,
                    inputs: {
                      ToLoc: { $state: 'toLocation' },
                      Qty: { $state: 'quantity' },
                    },
                  },
                ],
              },
            ],
          },
          {
            kind: 'table',
            id: 'stock-list',
            title: 'Available Stock',
            rowsPath: 'rows',
            mobileCardTemplate: {
              titleKey: 'LOCN',
              subtitleKey: 'LOTN',
              metricKey: 'PQOH',
            },
            columns: [
              { key: 'LOCN', label: 'Location' },
              { key: 'LOTN', label: 'Lot' },
              { key: 'PQOH', label: 'On Hand', format: 'number' },
            ],
          },
        ],
      },
    ],
    ...overrides,
  }
}

describe('@tamesystems/rondo-ui-native rugged handheld primitives', () => {
  it('compiles light and dark Redwood native palettes and handles ScanField + QuantityField', async () => {
    expect(buildNativePalette('light').brand).toBe('#227e9e')
    expect(buildNativePalette('dark').bgBody).toMatch(/^#/)

    const onScan = vi.fn()
    const onChangeQty = vi.fn()
    const root = makeRoot()
    act(() => {
      root.render(
        <NativeThemeProvider mode="light">
          <ScanField
            accumulateSuffix="."
            clearOnScan
            label="Scan Item"
            onChangeText={() => {}}
            onScan={onScan}
            scannerMode
            testID="scan-field"
            value="ITEM-42"
          />
          <QuantityField
            label="Count"
            min={0}
            onChangeText={onChangeQty}
            onHand={{ value: 18, unit: 'EA' }}
            step={2}
            testID="qty-field"
            unit="EA"
            value="4"
          />
        </NativeThemeProvider>,
      )
    })

    const scanInput = findByTestId(root, 'scan-field')
    expect(scanInput.props.showSoftInputOnFocus).toBe(false)

    // Accumulating suffix does not fire onScan yet
    act(() => {
      scanInput.props.onSubmitEditing({ nativeEvent: { text: '120.' } })
    })
    expect(onScan).not.toHaveBeenCalled()

    // Complete scan fires onScan
    act(() => {
      scanInput.props.onSubmitEditing({ nativeEvent: { text: 'ITEM-42' } })
    })
    expect(onScan).toHaveBeenCalledWith('ITEM-42')

    // Quantity increment and 1-tap on-hand fill work cleanly
    const incBtn = findByTestId(root, 'qty-field-inc')
    act(() => {
      incBtn.props.onPress()
    })
    expect(onChangeQty).toHaveBeenCalledWith('6')

    const fillChip = findByTestId(root, 'qty-field-on-hand')
    act(() => {
      fillChip.props.onPress()
    })
    expect(onChangeQty).toHaveBeenCalledWith('18')
    act(() => {
      root.unmount()
    })
  })

  it('requires explicit attestation in GuardedReconcileNotice before resolving unconfirmed work', async () => {
    const onCheck = vi.fn()
    const onResolve = vi.fn()
    const root = makeRoot()
    act(() => {
      root.render(
        <NativeThemeProvider>
          <GuardedReconcileNotice
            checkLabel="Check JDE now"
            checkedMessage="JDE returned 0 matching receipts."
            onCheck={onCheck}
            phase="checked"
            primaryResolution={{
              label: 'Not recorded — unlock',
              onPress: onResolve,
              testID: 'unlock-btn',
            }}
            title="Transfer reply was lost"
            uncheckedMessage="Verify in JDE before retrying."
          />
        </NativeThemeProvider>,
      )
    })

    // First tap opens ConfirmPanel instead of calling onResolve directly
    const unlockBtn = findByTestId(root, 'unlock-btn')
    act(() => {
      unlockBtn.props.onPress()
    })
    expect(onResolve).not.toHaveBeenCalled()
    expect(collectText(root)).toContain('Keep locked')

    // Second tap confirms attestation
    const confirmBtn = findByTestId(root, 'unlock-btn-confirm')
    act(() => {
      confirmBtn.props.onPress()
    })
    expect(onResolve).toHaveBeenCalledTimes(1)
    act(() => {
      root.unmount()
    })
  })
})

describe('NativeStackRenderer', () => {
  it('routes hardware intent scans, renders mobile RecordRow cards, confirms JDE mutations, and fires operator feedback', async () => {
    const feedbackEvents: OperatorFeedbackKind[] = []
    let emitHardwareScan: ((barcode: string) => void) | undefined
    const invoke = vi.fn(async (orchestration: string) => {
      if (orchestration === 'ORCH_STOCK_LOOKUP') {
        return { rows: [{ LOCN: 'B12', LOTN: 'L-200', PQOH: 14 }] }
      }
      return { jde__status: 'SUCCESS', jde__simpleMessage: 'Transfer posted.' }
    })

    const spec = makeAndroidWarehouseSpec()
    const root = makeRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider feedback={{ notify: (kind) => feedbackEvents.push(kind) }}>
          <NativeStackRenderer
            enterpriseOne={{ user: { userId: 'WHOP1', environment: 'JPD920' }, client: { invoke } }}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            scanner={{
              scannerMode: true,
              onExternalScan: (listener) => {
                emitHardwareScan = listener
                return () => {
                  emitHardwareScan = undefined
                }
              },
            }}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await Promise.resolve()
    })

    expect(collectText(root)).toContain('A01')
    expect(collectText(root)).toContain('L-100')

    // Simulate Zebra DataWedge / Honeywell intent scan
    await act(async () => {
      emitHardwareScan?.('LOC-B12')
      await new Promise((r) => setTimeout(r, 15))
    })

    expect(invoke).toHaveBeenCalledWith('ORCH_STOCK_LOOKUP', {
      inputs: [{ name: 'ToLoc', value: 'B12' }],
    })
    expect(collectText(root)).toContain('B12')
    expect(collectText(root)).toContain('Location')

    // Tap Post Transfer -> opens ConfirmPanel (never fires mutation without confirmation!)
    const postBtn = findByTestId(root, 'btn-submit-transfer')
    await act(async () => {
      postBtn.props.onPress()
      await Promise.resolve()
    })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(collectText(root)).toContain('Confirm transfer?')
    expect(collectText(root)).toContain('Post this transfer to JD Edwards?')

    // Confirm -> invokes mutation and triggers audible/haptic success feedback
    const confirmBtn = findByTestId(root, 'native-confirm-panel-confirm')
    await act(async () => {
      confirmBtn.props.onPress()
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(invoke).toHaveBeenCalledWith('ORCH_POST_TRANSFER', {
      inputs: [
        { name: 'ToLoc', value: 'B12' },
        { name: 'Qty', value: '2' },
      ],
    })
    expect(feedbackEvents).toContain('success')
    act(() => {
      root.unmount()
    })
  })

  it('labels the unconfirmed-write retry "Not posted in JD Edwards — allow retry", matching the web renderer', async () => {
    const invoke = vi.fn(async (orchestration: string) => {
      if (orchestration === 'ORCH_POST_TRANSFER') {
        throw new Error('504 Gateway Timeout')
      }
      return { rows: [{ LOCN: 'B12', LOTN: 'L-200', PQOH: 14 }] }
    })
    let emitHardwareScan: ((barcode: string) => void) | undefined
    const root = makeRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{ user: { userId: 'WHOP1', environment: 'JPD920' }, client: { invoke } }}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            scanner={{
              scannerMode: true,
              onExternalScan: (listener) => {
                emitHardwareScan = listener
                return () => undefined
              },
            }}
            spec={makeAndroidWarehouseSpec()}
          />
        </NativeThemeProvider>,
      )
      await Promise.resolve()
    })
    await act(async () => {
      emitHardwareScan?.('LOC-B12')
      await new Promise((r) => setTimeout(r, 15))
    })
    await act(async () => {
      findByTestId(root, 'btn-submit-transfer').props.onPress()
      await Promise.resolve()
    })
    await act(async () => {
      findByTestId(root, 'native-confirm-panel-confirm').props.onPress()
      await new Promise((r) => setTimeout(r, 15))
    })

    // The verdict buttons appear once the operator has checked JD Edwards.
    await act(async () => {
      findByTestId(root, 'native-reconcile-check').props.onPress()
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(findByTestId(root, 'native-reconcile-absent')).toBeDefined()
    expect(collectText(root)).toContain('Not posted in JD Edwards — allow retry')
    expect(collectText(root)).not.toContain('Verified absent in JD Edwards')
    expect(collectText(root)).not.toContain('unlock form')
    act(() => {
      root.unmount()
    })
  })

  it('blocks Android-incompatible openE1App specs cleanly via DraftStatusScreen', async () => {
    const badSpec = makeAndroidWarehouseSpec({
      cards: [
        {
          id: 'main',
          title: 'Bad',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'b1',
                  label: 'Open E1',
                  actions: [{ type: 'openE1App', appId: 'P4113', formId: 'W4113A' }],
                },
              ],
            },
          ],
        },
      ],
    })
    const root = makeRoot()
    act(() => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{
              user: { userId: 'WHOP1' },
              client: { invoke: async () => ({}) },
            }}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            spec={badSpec}
          />
        </NativeThemeProvider>,
      )
    })

    expect(collectText(root)).toContain('This app cannot run on handheld')
    act(() => {
      root.unmount()
    })
  })

  it('supports high-contrast native palette, visible SignatureField ink strokes, and native decisionBar parity', async () => {
    const hc = buildNativePalette('high-contrast')
    const hcTokens = resolveNativeTokens({ theme: 'high-contrast' })
    expect(hc.bgSurface).toBe(hcTokens['core.bg.content'])
    expect(hc.textPrimary).toBe(hcTokens['core.text.primary'])

    const onChangeSig = vi.fn()
    const sigRoot = makeRoot()
    act(() => {
      sigRoot.render(
        <NativeThemeProvider mode="high-contrast">
          <SignatureField label="Receiver" onChange={onChangeSig} testID="sig" value="" />
        </NativeThemeProvider>,
      )
    })
    const pad = findByTestId(sigRoot, 'sig-pad')
    act(() => {
      pad.props.onResponderGrant({ nativeEvent: { locationX: 24, locationY: 32 } })
      pad.props.onResponderMove({ nativeEvent: { locationX: 60, locationY: 44 } })
    })
    expect(findByTestId(sigRoot, 'sig-ink')).toBeDefined()
    act(() => {
      sigRoot.unmount()
    })

    const approvalSpec = makeAndroidWarehouseSpec({
      approvals: {
        poApproval: {
          label: 'PO Release Approval',
          amountExpr: { $state: 'orderAmount' },
          approveBinding: 'postTransfer',
          approveInputs: {},
          rejectBinding: 'postTransfer',
          requireReasonOnReject: true,
          tiers: [{ id: 't1', label: 'Supervisor', role: 'SUPERVISOR', slaHours: 4 }],
        },
      },
      initialState: { orderAmount: 5000 },
      cards: [
        {
          id: 'main',
          title: 'Approve',
          blocks: [{ kind: 'decisionBar', id: 'd1', policyId: 'poApproval' }],
        },
      ],
    })
    const root = makeRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{
              user: { userId: 'SUP1', role: 'SUPERVISOR' },
              client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
            }}
            roles={['SUPERVISOR']}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            spec={approvalSpec}
          />
        </NativeThemeProvider>,
      )
      await Promise.resolve()
    })

    expect(findByTestId(root, 'decision-approve-d1').props.disabled).toBe(false)
    expect(findByTestId(root, 'decision-reject-d1').props.disabled).toBe(true)
    act(() => {
      findByTestId(root, 'decision-reason-d1').props.onChangeText('Damaged packaging')
    })
    expect(findByTestId(root, 'decision-reject-d1').props.disabled).toBe(false)
    act(() => {
      root.unmount()
    })
  })

  it('enforces form validation when a hardware hotkey fires a form submit button', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    let emitKey: ((key: string) => void) | undefined
    const hotkeySpec = makeAndroidWarehouseSpec({
      initialState: { toLoc: '' },
      cards: [
        {
          id: 'main',
          title: 'Hotkey Form',
          blocks: [
            {
              kind: 'form',
              id: 'f-hotkey',
              fields: [
                {
                  id: 'fld-loc',
                  kind: 'text',
                  label: 'Location',
                  stateKey: 'toLoc',
                  required: true,
                },
              ],
              actions: [
                {
                  id: 'btn-hk',
                  label: 'Post',
                  hotkey: 'F5',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'postTransfer',
                      inputs: { ToLoc: { $state: 'toLoc' } },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    const root = makeRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{ user: { userId: 'WHOP1' }, client: { invoke } }}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            scanner={{
              onHardwareKey: (listener) => {
                emitKey = listener
                return () => {
                  emitKey = undefined
                }
              },
            }}
            spec={hotkeySpec}
          />
        </NativeThemeProvider>,
      )
      await Promise.resolve()
    })

    // Fire F5 with blank required field -> form validation must block dispatch!
    await act(async () => {
      emitKey?.('F5')
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(collectText(root)).toContain('Enter Location.')

    act(() => {
      root.unmount()
    })
  })

  it('opens in-place TaskSheet row editor for editable staged table rows and validates before saving', async () => {
    let latestState: Readonly<Record<string, unknown>> = {}
    const tableSpec = makeAndroidWarehouseSpec({
      initialState: {
        staged: [{ item: '00500', qty: '2', loc: 'A1' }],
      },
      cards: [
        {
          id: 'main',
          title: 'Staged Lines',
          blocks: [
            {
              kind: 'table',
              id: 't-staged',
              title: 'Staged Cart',
              rowsPath: 'staged',
              allowDeleteRow: true,
              columns: [
                { key: 'item', label: 'Item' },
                {
                  key: 'qty',
                  label: 'Quantity',
                  editable: true,
                  editType: 'number',
                  min: 1,
                  required: true,
                },
                { key: 'loc', label: 'Location', editable: true, editType: 'text', required: true },
              ],
            },
          ],
        },
      ],
    })
    const root = makeRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{ user: { userId: 'WHOP1' }, client: { invoke: async () => ({}) } }}
            onStateChange={(s) => {
              latestState = s.state
            }}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            spec={tableSpec}
          />
        </NativeThemeProvider>,
      )
      await Promise.resolve()
    })

    // Tap Edit on staged row 0 -> opens TaskSheet in place
    const editBtn = findByTestId(root, 'table-t-staged-row-0-action-t-staged-edit')
    expect(editBtn).toBeDefined()
    await act(async () => {
      editBtn!.props.onPress()
    })
    expect(findByTestId(root, 'native-row-editor-sheet')).toBeDefined()

    // Enter invalid qty 0 (min: 1) -> blocked by validateEditableCell
    const qtyInput = findByTestId(root, 'row-editor-field-qty')
    await act(async () => {
      qtyInput!.props.onChangeText('0')
    })
    await act(async () => {
      findByTestId(root, 'row-editor-save')!.props.onPress()
    })
    expect(collectText(root)).toContain('Quantity must be at least 1.')

    // Fix qty to 7 and save -> updates staged row without changing card
    await act(async () => {
      findByTestId(root, 'row-editor-field-qty')!.props.onChangeText('7')
    })
    await act(async () => {
      findByTestId(root, 'row-editor-save')!.props.onPress()
    })
    expect((latestState.staged as { qty: string }[])[0]?.qty).toBe('7')

    act(() => {
      root.unmount()
    })
  })

  it('renders in-card tabs block with live countExpr badges and scopes hardware scans to active pane', async () => {
    let emitScan: ((barcode: string) => void) | undefined
    let latestState: Readonly<Record<string, unknown>> = {}
    const tabsSpec = makeAndroidWarehouseSpec({
      initialState: {
        openLines: [{ item: 'A' }, { item: 'B' }],
        stagedLines: [{ item: 'A' }],
        openBarcode: '',
        stagedBarcode: '',
      },
      cards: [
        {
          id: 'main',
          title: 'Receipts',
          blocks: [
            {
              kind: 'tabs',
              id: 'receipt-tabs',
              tabs: [
                {
                  key: 'open',
                  label: 'Open',
                  countExpr: { $count: 'openLines' },
                  blocks: [
                    {
                      kind: 'form',
                      id: 'f-open',
                      fields: [
                        { id: 's-open', kind: 'scan', label: 'Open Scan', stateKey: 'openBarcode' },
                      ],
                      actions: [],
                    },
                  ],
                },
                {
                  key: 'staged',
                  label: 'Staged',
                  countExpr: { $count: 'stagedLines' },
                  blocks: [
                    {
                      kind: 'form',
                      id: 'f-staged',
                      fields: [
                        {
                          id: 's-staged',
                          kind: 'scan',
                          label: 'Staged Scan',
                          stateKey: 'stagedBarcode',
                        },
                      ],
                      actions: [],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    const root = makeRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{ user: { userId: 'WHOP1' }, client: { invoke: async () => ({}) } }}
            onStateChange={(s) => {
              latestState = s.state
            }}
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            scanner={{
              onExternalScan: (listener) => {
                emitScan = listener
                return () => {
                  emitScan = undefined
                }
              },
            }}
            spec={tabsSpec}
          />
        </NativeThemeProvider>,
      )
      await Promise.resolve()
    })

    expect(collectText(root)).toContain('Open')
    expect(collectText(root)).toContain('Staged')
    expect(findByTestId(root, 'tabs-receipt-tabs-panel-open')).toBeDefined()

    // Switch to Staged tab and emit hardware scan -> routes ONLY to stagedBarcode
    const stagedChip = findByTestId(root, 'tabs-receipt-tabs-staged')
    await act(async () => {
      stagedChip!.props.onPress()
    })
    expect(findByTestId(root, 'tabs-receipt-tabs-panel-staged')).toBeDefined()

    await act(async () => {
      emitScan?.('CARTON-99\n')
      await new Promise((r) => setTimeout(r, 15))
    })
    expect(latestState.stagedBarcode).toBe('CARTON-99')
    expect(latestState.openBarcode).toBe('')

    act(() => {
      root.unmount()
    })
  })

  it('surfaces frozen recovered bulk inputs and requires explicit revision-bound attestation to clear', async () => {
    const spec = makeAndroidWarehouseSpec()
    const env = createMemoryStackRuntimeEnv('native-bulk-reconcile', {
      mutationDurability: 'accept-best-effort',
      effectMode: 'live',
    })
    const priorSession = new StackSession(() => {}, env)
    priorSession.sync(spec, {
      user: { userId: 'WHOP1' },
      client: {
        invoke: async () => {
          throw new Error('Network dropped mid-batch')
        },
      },
    })
    priorSession.runBulkAction(
      {
        label: 'Batch Transfer',
        binding: 'postTransfer',
        inputs: { Item: { $item: 'LITM' } },
        rowKeyFields: ['LITM'],
      },
      [{ LITM: 'ITEM-42' }],
    )
    priorSession.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(async () => expect(await readBulkLedgerAsync(spec.meta.id, env)).toBeDefined())

    const root = makeRoot()
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{ user: { userId: 'WHOP1' }, client: { invoke: async () => ({}) } }}
            runtimeEnv={env}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await new Promise((r) => setTimeout(r, 30))
    })

    expect(collectText(root)).toContain('ITEM-42')
    const confirmBtn = findByTestId(root, 'native-recovered-bulk-confirmed')
    expect(findByTestId(root, 'native-recovered-bulk-absent')).toBeDefined()

    await act(async () => {
      confirmBtn.props.onPress()
      await new Promise((r) => setTimeout(r, 30))
    })

    expect(await readBulkLedgerAsync(spec.meta.id, env)).toBeUndefined()
    expect(root.container.queryAll((n) => n.props.testID === 'native-recovered-bulk')).toHaveLength(
      0,
    )
    act(() => {
      root.unmount()
    })
  })

  it('requires explicit attestation and verdict on orphaned claims in NativeStackRenderer and separates quarantined claims', async () => {
    const spec = makeAndroidWarehouseSpec()
    for (const choice of [
      { testIdPrefix: 'native-orphan-confirmed', verdict: 'confirmed' },
      { testIdPrefix: 'native-orphan-absent', verdict: 'absent' },
    ] as const) {
      const env = createMemoryStackRuntimeEnv(`native-orphan-${choice.verdict}`, {
        effectMode: 'live',
      })
      const store = createStackMutationJournalStore(env)
      const runId = `run-orphan-${choice.verdict}`
      const scopeKey = transactionStepScopeKey({ stackId: spec.meta.id }, runId, 'postStep')
      const claimed = await store.claim({
        scopeKey,
        attemptId: `att-${choice.verdict}`,
        nextRevision: 'rev-1',
        nowMs: 1_000,
        payload: { label: 'Post transfer' },
        stepIndex: 0,
        steps: [],
        maxHandoffMs: 30_000,
        settleGraceMs: 30_000,
      })
      await store.settle({
        scopeKey,
        attemptId: claimed.attemptId,
        expectedRevision: claimed.revision,
        nextRevision: 'rev-2',
        status: 'uncertain',
        nowMs: 1_001,
        message: 'Lost connection before reply.',
      })

      const root = makeRoot()
      await act(async () => {
        root.render(
          <NativeThemeProvider>
            <NativeStackRenderer
              enterpriseOne={{ user: { userId: 'WHOP1' }, client: { invoke: async () => ({}) } }}
              runtimeEnv={env}
              spec={spec}
            />
          </NativeThemeProvider>,
        )
        await new Promise((r) => setTimeout(r, 30))
      })

      // One-tap Discard must NOT appear; verdict buttons are disabled until attested.
      expect(
        root.container.queryAll((n) => n.props.testID === `native-journal-discard-${runId}`),
      ).toHaveLength(0)
      const actionBtn = findByTestId(root, `${choice.testIdPrefix}-${runId}`)
      expect(actionBtn.props.disabled).toBe(true)

      await act(async () => {
        findByTestId(root, `native-orphan-attest-${runId}`).props.onPress()
        await Promise.resolve()
      })
      expect(findByTestId(root, `${choice.testIdPrefix}-${runId}`).props.disabled).toBe(false)

      await act(async () => {
        findByTestId(root, `${choice.testIdPrefix}-${runId}`).props.onPress()
        await new Promise((r) => setTimeout(r, 30))
      })
      expect(await store.read(scopeKey)).toBeNull()
      act(() => {
        root.unmount()
      })
    }

    // Quarantined orphaned claim gets dedicated copy and single Clear quarantined claim button (no "It posted").
    const qEnv = createMemoryStackRuntimeEnv('native-orphan-quarantined', { effectMode: 'live' })
    const qStore = createStackMutationJournalStore(qEnv)
    const qRunId = 'run-orphan-q'
    const qScopeKey = transactionStepScopeKey({ stackId: spec.meta.id }, qRunId, 'corruptStep')
    await qEnv.storage()!.setItem(qScopeKey, '<<<corrupt>>>')
    expect((await qStore.read(qScopeKey))?.status).toBe('quarantined')

    const qRoot = makeRoot()
    await act(async () => {
      qRoot.render(
        <NativeThemeProvider>
          <NativeStackRenderer
            enterpriseOne={{ user: { userId: 'WHOP1' }, client: { invoke: async () => ({}) } }}
            runtimeEnv={qEnv}
            spec={spec}
          />
        </NativeThemeProvider>,
      )
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(collectText(qRoot)).not.toContain('It posted')
    expect(findByTestId(qRoot, `native-orphan-discard-quarantined-${qRunId}`).props.disabled).toBe(
      true,
    )
    await act(async () => {
      findByTestId(qRoot, `native-orphan-attest-${qRunId}`).props.onPress()
      await Promise.resolve()
    })
    await act(async () => {
      findByTestId(qRoot, `native-orphan-discard-quarantined-${qRunId}`).props.onPress()
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(await qStore.read(qScopeKey)).toBeNull()
    act(() => {
      qRoot.unmount()
    })
  })
})
