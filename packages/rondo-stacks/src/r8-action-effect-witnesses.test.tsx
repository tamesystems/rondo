// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'

import {
  DATA_SERVICE,
  REPORT_DOWNLOAD_SERVICE,
  REPORT_EXECUTE_SERVICE,
  type E1EmailRequest,
  type E1MeetingInviteRequest,
  type E1UbeLaunchRequest,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  createMemoryTagBridge,
  lintStackSpec,
  parseStackSpec,
  StackRenderer,
  StackSession,
  type ActivityLogEntry,
  type LabelPrintRequest,
  type StackAction,
  type StackCanvasEditor,
  type StackEffectMode,
  type StackRuntimeEnv,
  type StackSpec,
} from './index.ts'
import { createMemoryJournalStore, createMemoryStackRuntimeEnv } from './testing.ts'

beforeAll(() => {
  const desc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
  const originalInsertRule = desc?.value as
    | ((this: CSSStyleSheet, rule: string, index?: number) => number)
    | undefined
  CSSStyleSheet.prototype.insertRule = function patchedInsertRule(
    rule: string,
    index?: number,
  ): number {
    try {
      return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
    } catch {
      return 0
    }
  }
})

const activeRoots: ReturnType<typeof createRoot>[] = []

afterEach(() => {
  while (activeRoots.length > 0) {
    activeRoots.pop()?.dispose()
  }
  document.body.innerHTML = ''
})

async function flushUi(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function assertValidSpec(spec: StackSpec): void {
  const parsed = parseStackSpec(spec)
  expect(parsed.ok).toBe(true)
  const errors = lintStackSpec(spec).filter((finding) => finding.severity === 'error')
  expect(errors).toEqual([])
}

interface StrictEnvOptions {
  readonly ownerId: string
  readonly effectMode: StackEffectMode
  readonly labelPrinter?: StackRuntimeEnv['labelPrinter'] | undefined
  readonly tagBridge?: StackRuntimeEnv['tagBridge'] | undefined
  readonly isGatewayConnected?: (() => boolean) | undefined
}

function createStrictRuntimeEnv(options: StrictEnvOptions) {
  const store = createMemoryJournalStore({ durability: 'strict' })
  expect(store.durability).toBe('strict')
  const claimSpy = vi.spyOn(store, 'claim')
  const base = createMemoryStackRuntimeEnv(options.ownerId, {
    mutationDurability: 'strict',
    effectMode: options.effectMode,
  })
  const env: StackRuntimeEnv = {
    ...base,
    journalStore: store,
    mutationDurability: 'strict',
    effectMode: options.effectMode,
    ...(options.labelPrinter !== undefined ? { labelPrinter: options.labelPrinter } : {}),
    ...(options.tagBridge !== undefined ? { tagBridge: options.tagBridge } : {}),
    ...(options.isGatewayConnected !== undefined
      ? { isGatewayConnected: options.isGatewayConnected }
      : {}),
  }
  return { env, store, claimSpy }
}

function mountRenderer(props: {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly runtimeEnv: StackRuntimeEnv
  readonly effectMode: StackEffectMode
  readonly editor?: StackCanvasEditor | undefined
  readonly tagBridge?: StackRuntimeEnv['tagBridge'] | undefined
  readonly gatewayConnected?: boolean | undefined
  readonly operatingContext?:
    | {
        readonly branchPlant?: string | undefined
        readonly entitlements?: readonly string[] | undefined
      }
    | undefined
  readonly onActivity?: ((entry: ActivityLogEntry) => void) | undefined
}): { readonly container: HTMLDivElement; readonly root: ReturnType<typeof createRoot> } {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  activeRoots.push(root)
  root.render(
    <StackRenderer
      spec={props.spec}
      enterpriseOne={props.enterpriseOne}
      runtimeEnv={props.runtimeEnv}
      effectMode={props.effectMode}
      editor={props.editor}
      tagBridge={props.tagBridge}
      gatewayConnected={props.gatewayConnected}
      operatingContext={props.operatingContext}
      onActivity={props.onActivity}
    />,
  )
  root.flush()
  return { container, root }
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (found === undefined) {
    throw new Error(`Button "${label}" not found in rendered Stack`)
  }
  return found
}

async function clickDesignModeButton(options: {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly runtimeEnv: StackRuntimeEnv
  readonly buttonLabel: string
  readonly expectedButtonId: string
  readonly tagBridge?: StackRuntimeEnv['tagBridge'] | undefined
}): Promise<void> {
  const selectedActions: {
    readonly cardId: string
    readonly blockId: string
    readonly buttonId: string
  }[] = []
  const { container, root } = mountRenderer({
    spec: options.spec,
    enterpriseOne: options.enterpriseOne,
    runtimeEnv: options.runtimeEnv,
    effectMode: 'design',
    tagBridge: options.tagBridge,
    editor: {
      activeCardId: options.spec.initialCard,
      onSelectAction: (cardId, blockId, buttonId) => {
        selectedActions.push({ cardId, blockId, buttonId })
      },
    },
  })
  const button = findButton(container, options.buttonLabel)
  button.click()
  await flushUi()
  root.flush()
  expect(selectedActions).toEqual([
    { cardId: options.spec.initialCard, blockId: 'act', buttonId: options.expectedButtonId },
  ])
}

function buildCallOrchestrationSpec(requiredEntitlements?: readonly string[]): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'r8-witness-call-orch',
      title: 'R8 Call Orchestration Witness',
      ...(requiredEntitlements !== undefined ? { requiredEntitlements } : {}),
    },
    orchestrations: {
      postCompletion: {
        name: 'ORCH_POST_WO_COMPLETION',
        label: 'Post WO Completion',
        mode: 'mutation',
        inputFormat: 'inputs',
        resultPath: 'receiptId',
      },
    },
    initialState: { workOrder: '450012', qty: '15', receiptId: '', posted: '' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [
              { label: 'Receipt', value: { $state: 'receiptId' } },
              { label: 'Status', value: { $state: 'posted' } },
            ],
          },
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'post',
                label: 'Post Completion',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postCompletion',
                    inputs: {
                      WorkOrder: { $state: 'workOrder' },
                      Quantity: { $state: 'qty' },
                    },
                    targetStateKey: 'receiptId',
                    onSuccess: [{ type: 'setState', key: 'posted', value: 'POSTED_OK' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildFreshnessCheckSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-witness-freshness', title: 'R8 Freshness Check Witness' },
    orchestrations: {
      getOpenLines: {
        name: 'ORCH_GET_OPEN_PO_LINES',
        label: 'Get Open PO Lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      postReceipt: {
        name: 'ORCH_POST_PO_RECEIPT',
        label: 'Post PO Receipt',
        mode: 'mutation',
        inputFormat: 'inputs',
        resultPath: 'docNumber',
      },
    },
    initialState: {
      orderNumber: '45120',
      staged: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
      verifiedRows: [],
      receiptDoc: '',
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [{ label: 'Receipt Doc', value: { $state: 'receiptDoc' } }],
          },
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'verifyAndPost',
                label: 'Verify and Post',
                variant: 'primary',
                actions: [
                  {
                    type: 'freshnessCheck',
                    binding: 'getOpenLines',
                    inputs: { orderNumber: { $state: 'orderNumber' } },
                    stagedRowsPath: 'staged',
                    keys: ['lineNumber', 'item'],
                    expect: [{ field: 'openQty', mode: 'eq' }],
                    targetStateKey: 'verifiedRows',
                  },
                  {
                    type: 'callOrchestration',
                    binding: 'postReceipt',
                    inputs: { orderNumber: { $state: 'orderNumber' } },
                    targetStateKey: 'receiptDoc',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildOpenE1UbeSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-witness-open-e1-ube', title: 'R8 Open E1 UBE Witness' },
    orchestrations: {},
    initialState: {},
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'launchUbe',
                label: 'Launch Invoice UBE',
                variant: 'primary',
                actions: [
                  {
                    type: 'openE1Ube',
                    ubeId: 'R42565',
                    version: 'ZJDE0001',
                    launchAction: 'S',
                    promptPO: '0',
                    syncRecent: true,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildPrintLabelSpec(zplTemplate = '^XA^FD{{state.item}}^FS^XZ'): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-witness-print-label', title: 'R8 Print Label Witness', targets: ['android'] },
    orchestrations: {},
    initialState: { item: 'ITEM-42', printer: 'tcp://192.168.10.50:9100' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [{ label: 'Last ZPL', value: { $state: '__lastRenderedZpl' } }],
          },
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'print',
                label: 'Print Pallet Tag',
                variant: 'primary',
                actions: [
                  {
                    type: 'printLabel',
                    label: 'Pallet Tag',
                    format: 'zpl',
                    zplTemplate,
                    printerEndpoint: { $state: 'printer' },
                    copies: 2,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildRunScriptSpec(options?: {
  readonly mutates?: boolean | undefined
  readonly requiredEntitlements?: readonly string[] | undefined
}): StackSpec {
  const mutates = options?.mutates ?? true
  return {
    version: 1,
    meta: {
      id: 'r8-witness-run-script',
      title: 'R8 Run Script Witness',
      ...(options?.requiredEntitlements !== undefined
        ? { requiredEntitlements: options.requiredEntitlements }
        : {}),
    },
    orchestrations: {
      postScrap: {
        name: 'ORCH_POST_SCRAP',
        label: 'Post Scrap',
        mode: 'mutation',
        inputFormat: 'inputs',
        resultPath: 'docId',
      },
    },
    scripts: {
      reportScrap: {
        label: 'Report Scrap Script',
        mutates,
        code: [
          'const item = getState("item")',
          'const qty = getState("qty")',
          'const res = await call("postScrap", { Item: item, Qty: qty })',
          'setState("scrapReceipt", res.data)',
          'return "Scrap logged as " + res.data',
        ].join('\n'),
      },
    },
    initialState: { item: 'WIDGET-7', qty: '3', scrapReceipt: '' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [{ label: 'Scrap Receipt', value: { $state: 'scrapReceipt' } }],
          },
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'run',
                label: 'Run Scrap Script',
                variant: 'primary',
                actions: [{ type: 'runScript', scriptId: 'reportScrap' }],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildRunTransactionSpec(options?: {
  readonly includeFreshness?: boolean | undefined
  readonly requiredEntitlements?: readonly string[] | undefined
}): StackSpec {
  const freshnessSteps =
    options?.includeFreshness === true
      ? [
          {
            id: 'verifyOpen',
            label: 'Verify Open Quantity',
            kind: 'freshness' as const,
            binding: 'getOpenStock',
            inputs: { Item: { $state: 'item' } },
            stagedRowsPath: 'staged',
            keys: ['item'],
            expect: [{ field: 'openQty', mode: 'eq' as const }],
          },
        ]
      : []

  return {
    version: 1,
    meta: {
      id: 'r8-witness-run-tx',
      title: 'R8 Run Transaction Witness',
      ...(options?.requiredEntitlements !== undefined
        ? { requiredEntitlements: options.requiredEntitlements }
        : {}),
    },
    orchestrations: {
      getOpenStock: {
        name: 'ORCH_GET_OPEN_STOCK',
        label: 'Get Open Stock',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      createWo: {
        name: 'ORCH_CREATE_WO',
        label: 'Create Work Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        resultPath: 'workOrderNumber',
      },
      issueMaterial: {
        name: 'ORCH_ISSUE_MATERIAL',
        label: 'Issue Material',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    transactions: {
      createAndPrintWo: {
        label: 'Create WO, Issue Material & Print Tag',
        steps: [
          ...freshnessSteps,
          {
            id: 'createWo',
            label: 'Create Work Order',
            kind: 'orchestration',
            binding: 'createWo',
            inputs: { Item: { $state: 'item' } },
            targetStateKey: 'createdWo',
          },
          {
            id: 'issueMaterial',
            label: 'Issue Material',
            kind: 'orchestration',
            binding: 'issueMaterial',
            inputs: {
              WorkOrder: { $step: 'createWo.workOrderNumber' },
              Item: { $state: 'item' },
            },
          },
          {
            id: 'printWoTag',
            label: 'Print WO Label',
            kind: 'printLabel',
            zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
            copies: 1,
            printerEndpoint: { $state: 'printer' },
          },
        ],
      },
    },
    initialState: {
      item: 'AXLE-900',
      printer: 'tcp://192.168.10.60:9100',
      staged: [{ item: 'AXLE-900', openQty: 12 }],
      createdWo: '',
      txDone: '',
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [
              { label: 'Created WO', value: { $state: 'createdWo' } },
              { label: 'Transaction', value: { $state: 'txDone' } },
            ],
          },
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'runTx',
                label: 'Execute WO Transaction',
                variant: 'primary',
                actions: [
                  {
                    type: 'runTransaction',
                    transactionId: 'createAndPrintWo',
                    onSuccess: [{ type: 'setState', key: 'txDone', value: 'TX_DONE' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildRunUbeSpec(requiredEntitlements?: readonly string[]): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'r8-witness-run-ube',
      title: 'R8 Run UBE Witness',
      ...(requiredEntitlements !== undefined ? { requiredEntitlements } : {}),
    },
    orchestrations: {},
    initialState: { ubeJob: null },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'facts',
            id: 'facts',
            items: [
              { label: 'Job Number', value: { $state: 'ubeJob.jobNumber' } },
              { label: 'PDF File', value: { $state: 'ubeJob.pdfFileName' } },
            ],
          },
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'submitUbe',
                label: 'Submit Batch Report',
                variant: 'primary',
                actions: [
                  {
                    type: 'runUbe',
                    reportName: 'R42565',
                    reportVersion: 'ZJDE0001',
                    label: 'Print Invoices',
                    targetStateKey: 'ubeJob',
                    downloadPdf: true,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildSendE1EmailSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-witness-send-email', title: 'R8 Send E1 Email Witness' },
    orchestrations: {},
    initialState: { orderNumber: '240118', recipient: 'buyer@example.com' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'email',
                label: 'Send Order Email',
                variant: 'primary',
                actions: [
                  {
                    type: 'sendE1Email',
                    formTitle: { $template: 'Order {{orderNumber}} Hold Review' },
                    parameterizedURL: {
                      $template: 'https://jde.example/jde/E1Menu.maf?order={{orderNumber}}',
                    },
                    recipients: { $state: 'recipient' },
                    showParameterizedURL: true,
                    mailtoInNewWindow: true,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildSendE1MeetingInviteSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-witness-send-invite', title: 'R8 Send E1 Meeting Invite Witness' },
    orchestrations: {},
    initialState: { orderNumber: '240118', planner: 'planner@example.com' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'invite',
                label: 'Schedule Review Invite',
                variant: 'primary',
                actions: [
                  {
                    type: 'sendE1MeetingInvite',
                    formTitle: { $template: 'Order {{orderNumber}} Escalation' },
                    parameterizedURL: {
                      $template: 'https://jde.example/jde/E1Menu.maf?order={{orderNumber}}',
                    },
                    recipients: { $state: 'planner' },
                    showParameterizedURL: true,
                    useThunderbird: true,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildWriteTagSpec(options?: {
  readonly tagMode?: 'read' | 'write' | undefined
  readonly requiredEntitlements?: readonly string[] | undefined
}): StackSpec {
  const tagMode = options?.tagMode ?? 'write'
  return {
    version: 1,
    meta: {
      id: 'r8-witness-write-tag',
      title: 'R8 Write Tag Witness',
      targets: ['ignition'],
      ...(options?.requiredEntitlements !== undefined
        ? { requiredEntitlements: options.requiredEntitlements }
        : {}),
    },
    tags: {
      completeAck: {
        label: 'PLC Completion Ack',
        defaultPath: '[default]Line1/MES/CompleteAck',
        mode: tagMode,
        dataType: 'boolean',
      },
    },
    orchestrations: {},
    initialState: { ackValue: true },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'act',
            buttons: [
              {
                id: 'write',
                label: 'Send PLC Ack',
                variant: 'primary',
                actions: [
                  {
                    type: 'writeTag',
                    tag: 'completeAck',
                    value: { $state: 'ackValue' },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

describe('R8 P2 action effect witnesses', () => {
  it('callOrchestration witness: invokes the JDE orchestration in live Run mode, records durable activity, and updates visible state', async () => {
    const spec = buildCallOrchestrationSpec()
    assertValidSpec(spec)
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      receiptId: 'RCPT-8841',
    }))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'witness-call-orch',
      effectMode: 'live',
    })
    const activities: ActivityLogEntry[] = []

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
      onActivity: (entry) => activities.push(entry),
    })

    findButton(container, 'Post Completion').click()
    await flushUi()
    root.flush()

    expect(calls).toEqual([
      {
        orchestration: 'ORCH_POST_WO_COMPLETION',
        payload: {
          inputs: [
            { name: 'WorkOrder', value: '450012' },
            { name: 'Quantity', value: '15' },
          ],
        },
      },
    ])
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(
      activities.some(
        (a) => a.orchestration === 'ORCH_POST_WO_COMPLETION' && a.status === 'success',
      ),
    ).toBe(true)
    expect(container.textContent).toContain('RCPT-8841')
    expect(container.textContent).toContain('POSTED_OK')
  })

  it('callOrchestration negative control: refuses execution in Design mode and read-only entitlement-blocked mode with zero E1 calls', async () => {
    const spec = buildCallOrchestrationSpec(['WO_POST'])
    assertValidSpec(spec)
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      receiptId: 'RCPT-SHOULD-NOT-SEND',
    }))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-call-orch-design',
      effectMode: 'design',
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Post Completion',
      expectedButtonId: 'post',
    })
    expect(calls).toHaveLength(0)
    expect(designEnv.claimSpy).not.toHaveBeenCalled()

    const readOnlyEnv = createStrictRuntimeEnv({
      ownerId: 'neg-call-orch-ro',
      effectMode: 'read-only',
    })
    const session = new StackSession(() => {}, readOnlyEnv.env)
    session.sync(spec, e1)
    session.setOperatingContext({ entitlements: [] })
    const outcome = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postCompletion',
        inputs: { WorkOrder: { $state: 'workOrder' }, Quantity: { $state: 'qty' } },
        targetStateKey: 'receiptId',
      },
    ])
    expect(outcome).toBe('halted')
    expect(calls).toHaveLength(0)
    expect(readOnlyEnv.claimSpy).not.toHaveBeenCalled()
    expect(await readOnlyEnv.store.list('')).toHaveLength(0)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('blocked — missing workflow entitlement')
    expect(session.snapshot.state['receiptId']).toBe('')
    session.dispose()
  })

  it('freshnessCheck witness: verifies live JDE rows match staged state and allows the chained mutation to execute', async () => {
    const spec = buildFreshnessCheckSpec()
    assertValidSpec(spec)
    const { client, calls } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'ORCH_GET_OPEN_PO_LINES') {
        return {
          moreRecords: false,
          rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
        }
      }
      return { jde__status: 'SUCCESS', docNumber: 'OV-7710' }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'witness-freshness',
      effectMode: 'live',
    })

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Verify and Post').click()
    await flushUi()
    root.flush()

    expect(calls.map((c) => c.orchestration)).toEqual([
      'ORCH_GET_OPEN_PO_LINES',
      'ORCH_POST_PO_RECEIPT',
    ])
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(container.textContent).toContain('OV-7710')
  })

  it('freshnessCheck negative control: halts on drifted or truncated live rows as not-sent with zero downstream mutations', async () => {
    const spec = buildFreshnessCheckSpec()
    assertValidSpec(spec)
    let liveReply: unknown = {
      moreRecords: false,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 7 }],
    }
    const { client, calls } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'ORCH_GET_OPEN_PO_LINES') {
        return liveReply
      }
      return { jde__status: 'SUCCESS', docNumber: 'OV-BAD' }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-freshness-design',
      effectMode: 'design',
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Verify and Post',
      expectedButtonId: 'verifyAndPost',
    })
    expect(calls).toHaveLength(0)

    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'neg-freshness-drift',
      effectMode: 'live',
    })
    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Verify and Post').click()
    await flushUi()
    root.flush()

    expect(calls.map((c) => c.orchestration)).toEqual(['ORCH_GET_OPEN_PO_LINES'])
    expect(claimSpy).not.toHaveBeenCalled()
    expect(await store.list('')).toHaveLength(0)
    expect(container.textContent).toContain('Live data changed — update not sent')
    expect(container.textContent).not.toContain('OV-BAD')

    liveReply = {
      moreRecords: true,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
    }
    findButton(container, 'Verify and Post').click()
    await flushUi()
    root.flush()

    expect(calls.map((c) => c.orchestration)).toEqual([
      'ORCH_GET_OPEN_PO_LINES',
      'ORCH_GET_OPEN_PO_LINES',
    ])
    expect(claimSpy).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Freshness check incomplete — update not sent')
  })

  it('openE1Ube witness: launches the declared EnterpriseOne UBE via the JAS host and syncs recent reports', async () => {
    const spec = buildOpenE1UbeSpec()
    assertValidSpec(spec)
    const ubeLaunches: E1UbeLaunchRequest[] = []
    const recentSyncs: (boolean | undefined)[] = []
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client,
      runUbe: (req) => {
        ubeLaunches.push(req)
        return true
      },
      syncRecentReports: (autoOpen) => {
        recentSyncs.push(autoOpen)
        return true
      },
    }
    const { env } = createStrictRuntimeEnv({ ownerId: 'witness-open-e1-ube', effectMode: 'live' })

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Launch Invoice UBE').click()
    await flushUi()
    root.flush()

    expect(ubeLaunches).toEqual([
      { ubeId: 'R42565', version: 'ZJDE0001', launchAction: 'S', promptPO: '0' },
    ])
    expect(recentSyncs).toEqual([true])
    expect(container.textContent).toContain('Requested R42565')
    expect(container.textContent).toContain('Requested R42565 / ZJDE0001 in EnterpriseOne.')
  })

  it('openE1Ube negative control: produces zero host launches in Design mode, on invalid UBE IDs, and without a JAS host', async () => {
    const spec = buildOpenE1UbeSpec()
    assertValidSpec(spec)
    const ubeLaunches: E1UbeLaunchRequest[] = []
    const recentSyncs: (boolean | undefined)[] = []
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1WithHost: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client,
      runUbe: (req) => {
        ubeLaunches.push(req)
        return true
      },
      syncRecentReports: (autoOpen) => {
        recentSyncs.push(autoOpen)
        return true
      },
    }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-open-e1-ube-design',
      effectMode: 'design',
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1WithHost,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Launch Invoice UBE',
      expectedButtonId: 'launchUbe',
    })
    expect(ubeLaunches).toHaveLength(0)
    expect(recentSyncs).toHaveLength(0)

    const readOnlyEnv = createStrictRuntimeEnv({
      ownerId: 'neg-open-e1-ube-ro',
      effectMode: 'read-only',
    })
    const invalidSession = new StackSession(() => {}, readOnlyEnv.env)
    invalidSession.sync(spec, e1WithHost)
    const invalidOutcome = await invalidSession.runActions([
      { type: 'openE1Ube', ubeId: 'bad ube!', version: 'ZJDE0001', syncRecent: true },
    ])
    expect(invalidOutcome).toBe('halted')
    expect(ubeLaunches).toHaveLength(0)
    expect(recentSyncs).toHaveLength(0)
    expect(invalidSession.snapshot.notice?.status).toBe('failure')
    expect(invalidSession.snapshot.notice?.headline).toBe('Cannot run bad ube!')
    invalidSession.dispose()

    const noHostE1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const noHostSession = new StackSession(() => {}, readOnlyEnv.env)
    noHostSession.sync(spec, noHostE1)
    const noHostOutcome = await noHostSession.runActions([
      { type: 'openE1Ube', ubeId: 'R42565', version: 'ZJDE0001', syncRecent: true },
    ])
    expect(noHostOutcome).toBe('halted')
    expect(noHostSession.snapshot.notice?.status).toBe('unknown')
    expect(noHostSession.snapshot.notice?.headline).toBe('EnterpriseOne UBE preview (R42565)')
    noHostSession.dispose()
  })

  it('printLabel witness: prints sanitized ZPL through the durable gateway to the Zebra printer and updates session state', async () => {
    const spec = buildPrintLabelSpec()
    assertValidSpec(spec)
    const printed: LabelPrintRequest[] = []
    const printZpl = vi.fn(async (request: LabelPrintRequest) => {
      printed.push(request)
      return { acknowledged: true }
    })
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'witness-print-label',
      effectMode: 'live',
      labelPrinter: { printZpl },
    })

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Print Pallet Tag').click()
    await flushUi()
    root.flush()

    expect(printed).toEqual([
      {
        label: 'Pallet Tag',
        zpl: '^XA^FDITEM-42^FS^PQ2\n^XZ',
        copies: 2,
        endpoint: 'tcp://192.168.10.50:9100',
      },
    ])
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(container.textContent).toContain('Printed "Pallet Tag"')
    expect(container.textContent).toContain('^XA^FDITEM-42^FS^PQ2')
  })

  it('printLabel negative control: refuses Design/read-only modes, over-cap ZPL quantities, and missing printers with zero physical prints', async () => {
    const spec = buildPrintLabelSpec()
    assertValidSpec(spec)
    const printZpl = vi.fn(async () => ({ acknowledged: true }))
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-print-design',
      effectMode: 'design',
      labelPrinter: { printZpl },
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Print Pallet Tag',
      expectedButtonId: 'print',
    })
    expect(printZpl).not.toHaveBeenCalled()
    expect(designEnv.claimSpy).not.toHaveBeenCalled()

    const restrictedModes: readonly StackEffectMode[] = ['design', 'read-only']
    for (const effectMode of restrictedModes) {
      const restricted = createStrictRuntimeEnv({
        ownerId: `neg-print-${effectMode}`,
        effectMode,
        labelPrinter: { printZpl },
      })
      const session = new StackSession(() => {}, restricted.env)
      session.sync(spec, e1)
      const outcome = await session.runActions([
        {
          type: 'printLabel',
          label: 'Pallet Tag',
          format: 'zpl',
          zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
          copies: 1,
        },
      ])
      expect(outcome).toBe('halted')
      expect(printZpl).not.toHaveBeenCalled()
      expect(restricted.claimSpy).not.toHaveBeenCalled()
      expect(await restricted.store.list('')).toHaveLength(0)
      expect(session.snapshot.notice?.status).toBe('failure')
      expect(session.snapshot.notice?.guidance).toContain('no label was sent to the printer')
      session.dispose()
    }

    const overCap = createStrictRuntimeEnv({
      ownerId: 'neg-print-overcap',
      effectMode: 'live',
      labelPrinter: { printZpl },
    })
    const overCapSession = new StackSession(() => {}, overCap.env)
    overCapSession.sync(spec, e1)
    const overCapOutcome = await overCapSession.runActions([
      {
        type: 'printLabel',
        label: 'Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^PQ51^XZ',
        copies: 1,
      },
    ])
    expect(overCapOutcome).toBe('halted')
    expect(printZpl).not.toHaveBeenCalled()
    expect(overCap.claimSpy).not.toHaveBeenCalled()
    expect(overCapSession.snapshot.notice?.guidance).toBe(
      'Set the label template quantity to a number from 1 to 50.',
    )
    overCapSession.dispose()

    const noPrinterLive = createStrictRuntimeEnv({
      ownerId: 'neg-print-no-driver-live',
      effectMode: 'live',
    })
    const noPrinterLiveSession = new StackSession(() => {}, noPrinterLive.env)
    noPrinterLiveSession.sync(spec, e1)
    const liveRefusedOutcome = await noPrinterLiveSession.runActions([
      {
        type: 'printLabel',
        label: 'Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
        copies: 1,
      },
    ])
    expect(liveRefusedOutcome).toBe('halted')
    expect(printZpl).not.toHaveBeenCalled()
    expect(noPrinterLive.claimSpy).not.toHaveBeenCalled()
    expect(noPrinterLiveSession.snapshot.notice?.status).toBe('failure')
    expect(noPrinterLiveSession.snapshot.notice?.headline).toBe('Could not print "Pallet Tag"')
    noPrinterLiveSession.dispose()

    const noPrinterPreview = createStrictRuntimeEnv({
      ownerId: 'neg-print-no-driver-preview',
      effectMode: 'preview',
    })
    const noPrinterSession = new StackSession(() => {}, noPrinterPreview.env)
    noPrinterSession.sync(spec, e1)
    const previewOutcome = await noPrinterSession.runActions([
      {
        type: 'printLabel',
        label: 'Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
        copies: 1,
      },
    ])
    expect(previewOutcome).toBe('completed')
    expect(printZpl).not.toHaveBeenCalled()
    expect(noPrinterPreview.claimSpy).not.toHaveBeenCalled()
    expect(noPrinterSession.snapshot.notice?.headline).toBe('Previewed ZPL label "Pallet Tag"')
    noPrinterSession.dispose()
  })

  it('runScript witness: runs a confined mutating script, invokes the declared JDE orchestration durably, and updates visible state', async () => {
    const spec = buildRunScriptSpec({ mutates: true })
    assertValidSpec(spec)
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      docId: 'SCRAP-309',
    }))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'witness-run-script',
      effectMode: 'live',
    })

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Run Scrap Script').click()
    await vi.waitFor(
      () => {
        root.flush()
        expect(
          calls.length > 0 &&
            (container.textContent?.includes('SCRAP-309') ?? false) &&
            (container.textContent?.includes('Scrap logged as SCRAP-309') ?? false),
        ).toBe(true)
      },
      { timeout: 5000, interval: 10 },
    )
    root.flush()

    expect(calls).toEqual([
      {
        orchestration: 'ORCH_POST_SCRAP',
        payload: {
          inputs: [
            { name: 'Item', value: 'WIDGET-7' },
            { name: 'Qty', value: '3' },
          ],
        },
      },
    ])
    expect(claimSpy).toHaveBeenCalled()
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(container.textContent).toContain('SCRAP-309')
    expect(container.textContent).toContain('Scrap logged as SCRAP-309')
  })

  it('runScript negative control: blocks execution in Design mode, read-only scripts calling mutations, and read-only blocked writes with zero E1 calls', async () => {
    const mutatingSpec = buildRunScriptSpec({ mutates: true, requiredEntitlements: ['SCRAP_POST'] })
    assertValidSpec(mutatingSpec)
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      docId: 'SCRAP-SHOULD-NOT-SEND',
    }))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-script-design',
      effectMode: 'design',
    })
    await clickDesignModeButton({
      spec: mutatingSpec,
      enterpriseOne: e1,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Run Scrap Script',
      expectedButtonId: 'run',
    })
    expect(calls).toHaveLength(0)
    expect(designEnv.claimSpy).not.toHaveBeenCalled()

    const readOnlyScriptSpec = buildRunScriptSpec({ mutates: false })
    const roScriptEnv = createStrictRuntimeEnv({
      ownerId: 'neg-script-ro-flag',
      effectMode: 'read-only',
    })
    const roScriptSession = new StackSession(() => {}, roScriptEnv.env)
    roScriptSession.sync(readOnlyScriptSpec, e1)
    const roScriptOutcome = await roScriptSession.runActions([
      { type: 'runScript', scriptId: 'reportScrap' },
    ])
    expect(roScriptOutcome).toBe('halted')
    expect(calls).toHaveLength(0)
    expect(roScriptEnv.claimSpy).not.toHaveBeenCalled()
    expect(roScriptSession.snapshot.notice?.status).toBe('failure')
    expect(roScriptSession.snapshot.notice?.guidance).toContain(
      'Read-only script "Report Scrap Script" cannot invoke mutation "ORCH_POST_SCRAP"',
    )
    roScriptSession.dispose()

    const blockedEnv = createStrictRuntimeEnv({
      ownerId: 'neg-script-entitlement',
      effectMode: 'read-only',
    })
    const blockedSession = new StackSession(() => {}, blockedEnv.env)
    blockedSession.sync(mutatingSpec, e1)
    blockedSession.setOperatingContext({ entitlements: [] })
    const blockedOutcome = await blockedSession.runActions([
      { type: 'runScript', scriptId: 'reportScrap' },
    ])
    expect(blockedOutcome).toBe('halted')
    expect(calls).toHaveLength(0)
    expect(blockedEnv.claimSpy).not.toHaveBeenCalled()
    expect(blockedSession.snapshot.notice?.status).toBe('failure')
    expect(blockedSession.snapshot.notice?.headline).toContain(
      'blocked — missing workflow entitlement',
    )
    blockedSession.dispose()
  })

  it('runTransaction witness: executes multi-step durable transaction with chained $step output across JDE and ZPL printer ports', async () => {
    const spec = buildRunTransactionSpec()
    assertValidSpec(spec)
    const printed: LabelPrintRequest[] = []
    const printZpl = vi.fn(async (request: LabelPrintRequest) => {
      printed.push(request)
      return { acknowledged: true }
    })
    const { client, calls } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'ORCH_CREATE_WO') {
        return { jde__status: 'SUCCESS', workOrderNumber: 'WO-90042' }
      }
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'witness-run-tx',
      effectMode: 'live',
      labelPrinter: { printZpl },
    })
    const putDataSpy = vi.spyOn(store.data!, 'putData')

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Execute WO Transaction').click()
    await flushUi(15)
    root.flush()

    expect(calls).toEqual([
      {
        orchestration: 'ORCH_CREATE_WO',
        payload: { inputs: [{ name: 'Item', value: 'AXLE-900' }] },
      },
      {
        orchestration: 'ORCH_ISSUE_MATERIAL',
        payload: {
          inputs: [
            { name: 'WorkOrder', value: 'WO-90042' },
            { name: 'Item', value: 'AXLE-900' },
          ],
        },
      },
    ])
    expect(printed).toEqual([
      {
        label: 'Print WO Label',
        zpl: '^XA^FDAXLE-900^FS^XZ',
        copies: 1,
        endpoint: 'tcp://192.168.10.60:9100',
      },
    ])
    expect(claimSpy).toHaveBeenCalledTimes(3)
    expect(putDataSpy).toHaveBeenCalled()
    expect(await store.list('')).toHaveLength(0)
    expect(container.textContent).toContain('WO-90042')
    expect(container.textContent).toContain('TX_DONE')
  })

  it('runTransaction negative control: refuses execution in Design mode, read-only blocked mode, and on drifted transaction freshness with zero destination writes', async () => {
    const spec = buildRunTransactionSpec({
      includeFreshness: true,
      requiredEntitlements: ['WO_TX_RUN'],
    })
    assertValidSpec(spec)
    const printZpl = vi.fn(async () => ({ acknowledged: true }))
    const { client, calls } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'ORCH_GET_OPEN_STOCK') {
        return { moreRecords: false, rows: [{ item: 'AXLE-900', openQty: 2 }] }
      }
      return { jde__status: 'SUCCESS', workOrderNumber: 'WO-SHOULD-NOT-CREATE' }
    })
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-tx-design',
      effectMode: 'design',
      labelPrinter: { printZpl },
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Execute WO Transaction',
      expectedButtonId: 'runTx',
    })
    expect(calls).toHaveLength(0)
    expect(printZpl).not.toHaveBeenCalled()
    expect(designEnv.claimSpy).not.toHaveBeenCalled()

    const readOnlyEnv = createStrictRuntimeEnv({
      ownerId: 'neg-tx-ro',
      effectMode: 'read-only',
      labelPrinter: { printZpl },
    })
    const roSession = new StackSession(() => {}, readOnlyEnv.env)
    roSession.sync(spec, e1)
    roSession.setOperatingContext({ entitlements: [] })
    const roOutcome = await roSession.runActions([
      { type: 'runTransaction', transactionId: 'createAndPrintWo' },
    ])
    expect(roOutcome).toBe('halted')
    expect(calls).toHaveLength(0)
    expect(printZpl).not.toHaveBeenCalled()
    expect(readOnlyEnv.claimSpy).not.toHaveBeenCalled()
    expect(roSession.snapshot.notice?.status).toBe('failure')
    expect(roSession.snapshot.notice?.headline).toContain('blocked — missing workflow entitlement')
    roSession.dispose()

    const driftEnv = createStrictRuntimeEnv({
      ownerId: 'neg-tx-drift',
      effectMode: 'live',
      labelPrinter: { printZpl },
    })
    const driftSession = new StackSession(() => {}, driftEnv.env)
    driftSession.sync(spec, e1)
    driftSession.setOperatingContext({ entitlements: ['WO_TX_RUN'] })
    const driftOutcome = await driftSession.runActions([
      { type: 'runTransaction', transactionId: 'createAndPrintWo' },
    ])
    expect(driftOutcome).toBe('halted')
    expect(calls.map((c) => c.orchestration)).toEqual(['ORCH_GET_OPEN_STOCK'])
    expect(printZpl).not.toHaveBeenCalled()
    expect(driftEnv.claimSpy).not.toHaveBeenCalled()
    expect(driftSession.snapshot.state['createdWo']).toBe('')
    driftSession.dispose()
  })

  it('runUbe witness: submits the batch report through AIS, polls completion, downloads the PDF preview, and updates visible state', async () => {
    const spec = buildRunUbeSpec()
    assertValidSpec(spec)
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF')
    const serviceCalls: { readonly service: string; readonly payload: unknown }[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: {
        invoke: vi.fn(async () => ({})),
        callAISService: vi.fn(async (service: string, payload: unknown) => {
          serviceCalls.push({ service, payload })
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jobNumber: '77001', executionServer: 'ENT01' }
          }
          if (service === DATA_SERVICE) {
            return {
              fs_DATABROWSE_F986110: {
                data: {
                  gridData: {
                    rowset: [
                      {
                        F986110_JCJOBNBR: '77001',
                        F986110_JCJOBSTS: 'D',
                        F986110_JCFNDFUF2: 'R42565_ZJDE0001',
                      },
                    ],
                  },
                },
              },
            }
          }
          if (service === REPORT_DOWNLOAD_SERVICE) {
            return { bytes: pdfBytes, mimeType: 'application/pdf', fileName: 'R42565_77001.pdf' }
          }
          return {}
        }),
      },
    }
    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'witness-run-ube',
      effectMode: 'live',
    })

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Submit Batch Report').click()
    await flushUi(15)
    root.flush()

    expect(serviceCalls.map((entry) => entry.service)).toEqual([
      REPORT_EXECUTE_SERVICE,
      DATA_SERVICE,
      REPORT_DOWNLOAD_SERVICE,
    ])
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(container.textContent).toContain('77001')
    expect(container.textContent).toContain('R42565_77001.pdf')
    expect(container.textContent).toContain('PDF ready: R42565_77001.pdf')
  })

  it('runUbe negative control: refuses submission in Design mode and read-only blocked mode with zero AIS report execute calls', async () => {
    const spec = buildRunUbeSpec(['UBE_SUBMIT'])
    assertValidSpec(spec)
    const callAISService = vi.fn(async () => ({ jobNumber: '99999', executionServer: 'ENT01' }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client: { invoke: vi.fn(async () => ({})), callAISService },
    }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-run-ube-design',
      effectMode: 'design',
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Submit Batch Report',
      expectedButtonId: 'submitUbe',
    })
    expect(callAISService).not.toHaveBeenCalled()
    expect(designEnv.claimSpy).not.toHaveBeenCalled()

    const readOnlyEnv = createStrictRuntimeEnv({
      ownerId: 'neg-run-ube-ro',
      effectMode: 'read-only',
    })
    const session = new StackSession(() => {}, readOnlyEnv.env)
    session.sync(spec, e1)
    session.setOperatingContext({ entitlements: [] })
    const outcome = await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        targetStateKey: 'ubeJob',
        downloadPdf: true,
      },
    ])
    expect(outcome).toBe('halted')
    expect(callAISService).not.toHaveBeenCalled()
    expect(readOnlyEnv.claimSpy).not.toHaveBeenCalled()
    expect(await readOnlyEnv.store.list('')).toHaveLength(0)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('blocked — missing workflow entitlement')
    expect(session.snapshot.state['ubeJob']).toBeNull()
    session.dispose()
  })

  it('sendE1Email witness: evaluates templated email fields and invokes the EnterpriseOne JAS email host', async () => {
    const spec = buildSendE1EmailSpec()
    assertValidSpec(spec)
    const emails: E1EmailRequest[] = []
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client,
      sendE1Email: (req) => {
        emails.push(req)
        return true
      },
    }
    const { env } = createStrictRuntimeEnv({ ownerId: 'witness-send-email', effectMode: 'live' })

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Send Order Email').click()
    await flushUi()
    root.flush()

    expect(emails).toEqual([
      {
        formTitle: 'Order 240118 Hold Review',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?order=240118',
        recipients: 'buyer@example.com',
        showParameterizedURL: true,
        mailtoInNewWindow: true,
      },
    ])
    expect(container.textContent).toContain('Opened EnterpriseOne email')
    expect(container.textContent).toContain(
      'Prepared Collaborate email "Order 240118 Hold Review".',
    )
  })

  it('sendE1Email negative control: produces zero email launches in Design mode and refuses cleanly without a JAS email host', async () => {
    const spec = buildSendE1EmailSpec()
    assertValidSpec(spec)
    const emails: E1EmailRequest[] = []
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1WithHost: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client,
      sendE1Email: (req) => {
        emails.push(req)
        return true
      },
    }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-send-email-design',
      effectMode: 'design',
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1WithHost,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Send Order Email',
      expectedButtonId: 'email',
    })
    expect(emails).toHaveLength(0)

    const readOnlyEnv = createStrictRuntimeEnv({
      ownerId: 'neg-send-email-ro',
      effectMode: 'read-only',
    })
    const noHostE1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const session = new StackSession(() => {}, readOnlyEnv.env)
    session.sync(spec, noHostE1)
    const action: StackAction = {
      type: 'sendE1Email',
      formTitle: { $template: 'Order {{orderNumber}} Hold Review' },
      parameterizedURL: { $template: 'https://jde.example/jde/E1Menu.maf?order={{orderNumber}}' },
      recipients: { $state: 'recipient' },
    }
    const outcome = await session.runActions([action])
    expect(outcome).toBe('halted')
    expect(emails).toHaveLength(0)
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.headline).toBe('Email action preview')
    session.dispose()
  })

  it('sendE1MeetingInvite witness: evaluates templated meeting fields and invokes the EnterpriseOne JAS iCalendar invite host', async () => {
    const spec = buildSendE1MeetingInviteSpec()
    assertValidSpec(spec)
    const invites: E1MeetingInviteRequest[] = []
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client,
      sendE1MeetingInvite: (req) => {
        invites.push(req)
        return true
      },
    }
    const { env } = createStrictRuntimeEnv({ ownerId: 'witness-send-invite', effectMode: 'live' })

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
    })

    findButton(container, 'Schedule Review Invite').click()
    await flushUi()
    root.flush()

    expect(invites).toEqual([
      {
        formTitle: 'Order 240118 Escalation',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?order=240118',
        recipients: 'planner@example.com',
        showParameterizedURL: true,
        useThunderbird: true,
      },
    ])
    expect(container.textContent).toContain('Requested meeting invite (.ics)')
    expect(container.textContent).toContain(
      'Requested EnterpriseOne iCalendar invite for "Order 240118 Escalation".',
    )
  })

  it('sendE1MeetingInvite negative control: produces zero meeting invites in Design mode and refuses cleanly without a JAS invite host', async () => {
    const spec = buildSendE1MeetingInviteSpec()
    assertValidSpec(spec)
    const invites: E1MeetingInviteRequest[] = []
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1WithHost: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JPD920' },
      client,
      sendE1MeetingInvite: (req) => {
        invites.push(req)
        return true
      },
    }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-send-invite-design',
      effectMode: 'design',
    })
    await clickDesignModeButton({
      spec,
      enterpriseOne: e1WithHost,
      runtimeEnv: designEnv.env,
      buttonLabel: 'Schedule Review Invite',
      expectedButtonId: 'invite',
    })
    expect(invites).toHaveLength(0)

    const readOnlyEnv = createStrictRuntimeEnv({
      ownerId: 'neg-send-invite-ro',
      effectMode: 'read-only',
    })
    const noHostE1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const session = new StackSession(() => {}, readOnlyEnv.env)
    session.sync(spec, noHostE1)
    const action: StackAction = {
      type: 'sendE1MeetingInvite',
      formTitle: { $template: 'Order {{orderNumber}} Escalation' },
      parameterizedURL: { $template: 'https://jde.example/jde/E1Menu.maf?order={{orderNumber}}' },
      recipients: { $state: 'planner' },
    }
    const outcome = await session.runActions([action])
    expect(outcome).toBe('halted')
    expect(invites).toHaveLength(0)
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.headline).toBe('Meeting invite preview')
    session.dispose()
  })

  it('writeTag witness: writes the evaluated PLC tag value through the durable gateway and updates the live tag bridge', async () => {
    const spec = buildWriteTagSpec({ tagMode: 'write' })
    assertValidSpec(spec)
    const tagBridge = createMemoryTagBridge({
      completeAck: {
        value: false,
        quality: 'good',
        timestamp: 1_700_000_000_000,
        sourcePath: '[default]Line1/MES/CompleteAck',
      },
    })
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }
    const { env, store, claimSpy } = createStrictRuntimeEnv({
      ownerId: 'witness-write-tag',
      effectMode: 'live',
      tagBridge,
    })
    const activities: ActivityLogEntry[] = []

    const { container, root } = mountRenderer({
      spec,
      enterpriseOne: e1,
      runtimeEnv: env,
      effectMode: 'live',
      tagBridge,
      onActivity: (entry) => activities.push(entry),
    })

    findButton(container, 'Send PLC Ack').click()
    await flushUi()
    root.flush()

    expect(tagBridge.getWriteLog()).toHaveLength(1)
    expect(tagBridge.getWriteLog()[0]).toMatchObject({ tagKey: 'completeAck', value: true })
    expect(tagBridge.getSnapshot()['completeAck']?.value).toBe(true)
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(await store.list('v2|tag-write|')).toHaveLength(0)
    expect(
      activities.some((a) => a.orchestration === 'tag:completeAck' && a.status === 'success'),
    ).toBe(true)
  })

  it('writeTag negative control: refuses writes in Design mode, to read-only tags, and in read-only disconnected/unentitled mode with zero PLC writes', async () => {
    const writableSpec = buildWriteTagSpec({
      tagMode: 'write',
      requiredEntitlements: ['PLC_WRITE'],
    })
    assertValidSpec(writableSpec)
    const tagBridge = createMemoryTagBridge({
      completeAck: {
        value: false,
        quality: 'good',
        timestamp: 1_700_000_000_000,
        sourcePath: '[default]Line1/MES/CompleteAck',
      },
    })
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'OP01', environment: 'JPD920' }, client }

    const designEnv = createStrictRuntimeEnv({
      ownerId: 'neg-write-tag-design',
      effectMode: 'design',
      tagBridge,
    })
    await clickDesignModeButton({
      spec: writableSpec,
      enterpriseOne: e1,
      runtimeEnv: designEnv.env,
      tagBridge,
      buttonLabel: 'Send PLC Ack',
      expectedButtonId: 'write',
    })
    expect(tagBridge.getWriteLog()).toHaveLength(0)
    expect(designEnv.claimSpy).not.toHaveBeenCalled()

    const readOnlyTagSpec = buildWriteTagSpec({ tagMode: 'read' })
    const roTagEnv = createStrictRuntimeEnv({
      ownerId: 'neg-write-tag-ro-tag',
      effectMode: 'read-only',
      tagBridge,
    })
    const roTagSession = new StackSession(() => {}, roTagEnv.env)
    roTagSession.sync(readOnlyTagSpec, e1)
    const roTagOutcome = await roTagSession.runActions([
      { type: 'writeTag', tag: 'completeAck', value: true },
    ])
    expect(roTagOutcome).toBe('halted')
    expect(tagBridge.getWriteLog()).toHaveLength(0)
    expect(roTagEnv.claimSpy).not.toHaveBeenCalled()
    expect(roTagSession.snapshot.notice?.status).toBe('failure')
    expect(roTagSession.snapshot.notice?.headline).toBe('Tag write blocked')
    roTagSession.dispose()

    const disconnectedEnv = createStrictRuntimeEnv({
      ownerId: 'neg-write-tag-disconnected',
      effectMode: 'read-only',
      tagBridge,
      isGatewayConnected: () => false,
    })
    const disconnectedSession = new StackSession(() => {}, disconnectedEnv.env)
    disconnectedSession.sync(writableSpec, e1)
    disconnectedSession.setOperatingContext({ entitlements: ['PLC_WRITE'] })
    const disconnectedOutcome = await disconnectedSession.runActions([
      { type: 'writeTag', tag: 'completeAck', value: true },
    ])
    expect(disconnectedOutcome).toBe('halted')
    expect(tagBridge.getWriteLog()).toHaveLength(0)
    expect(disconnectedEnv.claimSpy).not.toHaveBeenCalled()
    expect(disconnectedSession.snapshot.notice?.status).toBe('failure')
    expect(disconnectedSession.snapshot.notice?.headline).toBe(
      'Gateway connection lost — mutations disabled',
    )
    disconnectedSession.dispose()
  })
})
