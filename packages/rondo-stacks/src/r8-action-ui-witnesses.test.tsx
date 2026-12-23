// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test'

import type { E1AppLaunchRequest, EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  parseStackSpec,
  projectReadOnlyActions,
  StackSession,
  type ActivityLogEntry,
  type StackAction,
  type StackEffectMode,
  type StackSpec,
} from './core.ts'
import { StackRenderer, type StackCanvasEditor } from './index.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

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

afterEach(() => {
  document.body.innerHTML = ''
})

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (button === undefined) {
    throw new Error(`Button "${label}" not found`)
  }
  return button
}

function clickButton(container: HTMLElement, label: string): void {
  findButton(container, label).click()
}

function createHostDouble(overrides?: {
  readonly openApp?: (request: E1AppLaunchRequest) => boolean
  readonly openFastPath?: (command: string) => boolean
  readonly openMessageCenter?: () => boolean
}) {
  const { client, calls } = createFakeOrchestrationClient(() => ({
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Posted.',
  }))
  const e1: EnterpriseOne = {
    user: { userId: 'OP01', environment: 'JDV920' },
    client,
    ...(overrides?.openApp ? { openApp: overrides.openApp } : {}),
    ...(overrides?.openFastPath ? { openFastPath: overrides.openFastPath } : {}),
    ...(overrides?.openMessageCenter ? { openMessageCenter: overrides.openMessageCenter } : {}),
  }
  return { e1, calls }
}

interface MountedStack {
  readonly container: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
  readonly stateSnapshots: { cardId: string; state: Readonly<Record<string, unknown>> }[]
  readonly activities: ActivityLogEntry[]
}

function mountStack(options: {
  readonly spec: StackSpec
  readonly e1: EnterpriseOne
  readonly effectMode?: StackEffectMode | undefined
  readonly editor?: StackCanvasEditor | undefined
  readonly runtimeEnvMode?: StackEffectMode | undefined
}): MountedStack {
  const mode = options.effectMode ?? 'live'
  const envMode = options.runtimeEnvMode ?? mode
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const stateSnapshots: { cardId: string; state: Readonly<Record<string, unknown>> }[] = []
  const activities: ActivityLogEntry[] = []
  root.render(
    <StackRenderer
      effectMode={mode}
      spec={options.spec}
      enterpriseOne={options.e1}
      runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: envMode })}
      editor={options.editor}
      onStateChange={(snapshot) => {
        stateSnapshots.push(snapshot)
      }}
      onActivity={(entry) => {
        activities.push(entry)
      }}
    />,
  )
  root.flush()
  return { container, root, stateSnapshots, activities }
}

function buildStateCollectionSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-ui-state-collection', title: 'State & Collection Witness' },
    orchestrations: {
      postBatch: {
        name: 'ORCH_POST_BATCH',
        label: 'Post batch',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: {
      note: 'Initial note',
      staged: [{ item: 'ITEM-1', qty: 2, status: 'OPEN' }],
      afterDuplicate: 'untouched',
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'State & Collection',
        blocks: [
          {
            kind: 'facts',
            id: 'state-facts',
            title: 'Current state',
            items: [
              { label: 'Note', value: { $state: 'note' } },
              { label: 'After duplicate', value: { $state: 'afterDuplicate' } },
            ],
          },
          {
            kind: 'table',
            id: 'staged-table',
            title: 'Staged lines',
            rowsPath: 'staged',
            columns: [
              { key: 'item', label: 'Item' },
              { key: 'qty', label: 'Qty' },
              { key: 'status', label: 'Status' },
            ],
          },
          {
            kind: 'actions',
            id: 'state-actions',
            buttons: [
              {
                id: 'set-note',
                label: 'Set note',
                actions: [{ type: 'setState', key: 'note', value: 'Updated operator note' }],
              },
              {
                id: 'append-line',
                label: 'Append line',
                actions: [
                  {
                    type: 'collection',
                    op: 'append',
                    target: 'staged',
                    identity: ['item'],
                    values: { item: 'ITEM-2', qty: 3, status: 'OPEN' },
                  },
                ],
              },
              {
                id: 'merge-line',
                label: 'Merge qty',
                actions: [
                  {
                    type: 'collection',
                    op: 'upsert',
                    target: 'staged',
                    identity: ['item'],
                    mergeSumKeys: ['qty'],
                    onDuplicate: 'merge',
                    values: { item: 'ITEM-1', qty: 4.5, status: 'OPEN' },
                  },
                ],
              },
              {
                id: 'patch-line',
                label: 'Patch status',
                actions: [
                  {
                    type: 'collection',
                    op: 'patch',
                    target: 'staged',
                    where: { op: 'eq', left: { $item: 'item' }, right: 'ITEM-2' },
                    values: { status: 'CLOSED' },
                  },
                ],
              },
              {
                id: 'remove-closed',
                label: 'Remove closed',
                actions: [
                  {
                    type: 'collection',
                    op: 'remove',
                    target: 'staged',
                    where: { op: 'eq', left: { $item: 'status' }, right: 'CLOSED' },
                  },
                ],
              },
              {
                id: 'clear-lines',
                label: 'Clear lines',
                actions: [{ type: 'collection', op: 'clear', target: 'staged' }],
              },
              {
                id: 'reset-all',
                label: 'Reset all',
                actions: [{ type: 'resetState' }],
              },
              {
                id: 'append-duplicate',
                label: 'Append duplicate',
                actions: [
                  {
                    type: 'collection',
                    op: 'append',
                    target: 'staged',
                    identity: ['item'],
                    onDuplicate: 'reject',
                    duplicateMessage: 'ITEM-1 is already staged.',
                    values: { item: 'ITEM-1', qty: 1, status: 'OPEN' },
                  },
                  { type: 'setState', key: 'afterDuplicate', value: 'should-not-run' },
                  { type: 'callOrchestration', binding: 'postBatch', inputs: {} },
                ],
              },
              {
                id: 'post-batch',
                label: 'Post batch',
                actions: [{ type: 'callOrchestration', binding: 'postBatch', inputs: {} }],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildFlowSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-ui-flow', title: 'Flow & Confirmation Witness' },
    orchestrations: {
      commitFlow: {
        name: 'ORCH_COMMIT_FLOW',
        label: 'Commit flow',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: {
      flag: true,
      qty: 5,
      branchResult: 'none',
      assertResult: 'none',
      warnResult: 'none',
      confirmBody: 'pending',
      confirmAfter: 'pending',
      refusalMarker: 'untouched',
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Flow Control',
        blocks: [
          {
            kind: 'facts',
            id: 'flow-facts',
            title: 'Flow results',
            items: [
              { label: 'Branch', value: { $state: 'branchResult' } },
              { label: 'Assert', value: { $state: 'assertResult' } },
              { label: 'Warn', value: { $state: 'warnResult' } },
              { label: 'Confirm body', value: { $state: 'confirmBody' } },
              { label: 'Confirm after', value: { $state: 'confirmAfter' } },
              { label: 'Refusal marker', value: { $state: 'refusalMarker' } },
            ],
          },
          {
            kind: 'actions',
            id: 'flow-actions',
            buttons: [
              {
                id: 'toggle-false',
                label: 'Set flag false',
                actions: [{ type: 'setState', key: 'flag', value: false }],
              },
              {
                id: 'eval-if',
                label: 'Evaluate branch',
                actions: [
                  {
                    type: 'if',
                    when: { op: 'eq', left: { $state: 'flag' }, right: true },
                    onTrue: [{ type: 'setState', key: 'branchResult', value: 'true-branch' }],
                    onFalse: [{ type: 'setState', key: 'branchResult', value: 'false-branch' }],
                  },
                ],
              },
              {
                id: 'pass-assert',
                label: 'Check threshold',
                actions: [
                  {
                    type: 'assert',
                    when: { op: 'gte', left: { $state: 'qty' }, right: 1 },
                    title: 'Invalid quantity',
                    message: 'Quantity must be at least 1.',
                    severity: 'block',
                  },
                  { type: 'setState', key: 'assertResult', value: 'assert-passed' },
                ],
              },
              {
                id: 'warn-assert',
                label: 'Warn check',
                actions: [
                  {
                    type: 'assert',
                    when: { op: 'gt', left: { $state: 'qty' }, right: 100 },
                    title: 'Small batch warning',
                    message: 'Batch quantity is below 100 units.',
                    severity: 'warn',
                  },
                  { type: 'setState', key: 'warnResult', value: 'warn-continued' },
                ],
              },
              {
                id: 'confirm-batch',
                label: 'Approve batch',
                actions: [
                  {
                    type: 'confirm',
                    title: { $template: 'Approve batch for {{state.qty}} units?' },
                    message: { $template: 'Confirm release of {{state.qty}} units.' },
                    actionLabel: 'Approve now',
                    onConfirm: [{ type: 'setState', key: 'confirmBody', value: 'confirm-body' }],
                  },
                  { type: 'setState', key: 'confirmAfter', value: 'confirm-after' },
                ],
              },
              {
                id: 'block-assert',
                label: 'Run blocked assert',
                actions: [
                  {
                    type: 'assert',
                    when: { op: 'gt', left: { $state: 'qty' }, right: 50 },
                    title: 'Quantity too low',
                    message: 'Minimum batch quantity is 51.',
                    severity: 'block',
                  },
                  { type: 'setState', key: 'refusalMarker', value: 'mutated-after-assert' },
                  { type: 'callOrchestration', binding: 'commitFlow', inputs: {} },
                ],
              },
              {
                id: 'confirm-mutation',
                label: 'Confirm mutation',
                actions: [
                  {
                    type: 'confirm',
                    title: 'Post guarded update?',
                    message: 'This will call JD Edwards.',
                    actionLabel: 'Post now',
                    onConfirm: [
                      { type: 'setState', key: 'refusalMarker', value: 'mutated-in-confirm' },
                      { type: 'callOrchestration', binding: 'commitFlow', inputs: {} },
                    ],
                  },
                  { type: 'setState', key: 'refusalMarker', value: 'mutated-after-confirm' },
                  { type: 'callOrchestration', binding: 'commitFlow', inputs: {} },
                ],
              },
              {
                id: 'if-refuse',
                label: 'Guard with if',
                actions: [
                  {
                    type: 'if',
                    when: { op: 'eq', left: { $state: 'flag' }, right: true },
                    onTrue: [
                      { type: 'setState', key: 'refusalMarker', value: 'mutated-in-if' },
                      { type: 'callOrchestration', binding: 'commitFlow', inputs: {} },
                    ],
                    onFalse: [{ type: 'setState', key: 'branchResult', value: 'refused-by-if' }],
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

function buildScanFeedbackFocusSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-ui-scan-focus', title: 'Scan, Feedback & Focus Witness' },
    orchestrations: {
      postScan: {
        name: 'ORCH_POST_SCAN',
        label: 'Post scan',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: {
      openLines: [
        { lineNo: '1', item: '00500', upc: '000500', status: 'OPEN' },
        { lineNo: '2', item: '00500', upc: '000500', status: 'CLOSED' },
        { lineNo: '3', item: '00900', upc: '000900', status: 'OPEN' },
      ],
      packs: [{ barcode: 'CASE-500', item: '00500', packQty: 12 }],
      matchedLine: null,
      matchedQty: 0,
      staged: [],
      scanFallback: 'none',
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Scan & Focus',
        blocks: [
          {
            kind: 'facts',
            id: 'scan-facts',
            title: 'Scan status',
            items: [
              { label: 'Matched qty', value: { $state: 'matchedQty' } },
              { label: 'Fallback', value: { $state: 'scanFallback' } },
            ],
          },
          {
            kind: 'tabs',
            id: 'work-tabs',
            tabs: [
              {
                key: 'overview',
                label: 'Overview',
                blocks: [
                  {
                    kind: 'table',
                    id: 'staged-scans',
                    title: 'Staged picks',
                    rowsPath: 'staged',
                    columns: [
                      { key: 'item', label: 'Item' },
                      { key: 'qty', label: 'Qty' },
                    ],
                  },
                ],
              },
              {
                key: 'entry',
                label: 'Quantity Entry',
                blocks: [
                  {
                    kind: 'form',
                    id: 'qty-form',
                    fields: [
                      {
                        id: 'qty-input',
                        kind: 'quantity',
                        label: 'Picked Quantity',
                        stateKey: 'matchedQty',
                      },
                    ],
                    actions: [],
                  },
                ],
              },
            ],
          },
          {
            kind: 'actions',
            id: 'scan-actions',
            buttons: [
              {
                id: 'scan-pack',
                label: 'Scan pack barcode',
                actions: [
                  {
                    type: 'scanMatch',
                    value: 'CASE-500',
                    rowsPath: 'openLines',
                    keys: ['item', 'upc'],
                    packTablePath: 'packs',
                    packBarcodeKey: 'barcode',
                    packItemKey: 'item',
                    packQtyKey: 'packQty',
                    where: { op: 'eq', left: { $item: 'status' }, right: 'OPEN' },
                    pick: 'unique',
                    targetStateKey: 'matchedLine',
                    quantityStateKey: 'matchedQty',
                    onMatch: [
                      {
                        type: 'collection',
                        op: 'upsert',
                        target: 'staged',
                        identity: ['item'],
                        values: { item: { $item: 'item' }, qty: { $item: '__matchedQty' } },
                      },
                      {
                        type: 'feedback',
                        tone: 'success',
                        message: { $template: 'Matched {{item.item}} x{{item.__matchedQty}}' },
                        speak: 'Picked twelve of item 00500',
                      },
                      { type: 'focusField', fieldId: 'qty-input' },
                    ],
                  },
                ],
              },
              {
                id: 'scan-miss-fallback',
                label: 'Scan missing with fallback',
                actions: [
                  {
                    type: 'scanMatch',
                    value: 'UNKNOWN-SKU',
                    rowsPath: 'openLines',
                    keys: ['item', 'upc'],
                    targetStateKey: 'matchedLine',
                    onMatch: [{ type: 'callOrchestration', binding: 'postScan', inputs: {} }],
                    onNoMatch: [
                      { type: 'setState', key: 'scanFallback', value: 'not-found' },
                      {
                        type: 'feedback',
                        tone: 'warning',
                        message: 'Barcode UNKNOWN-SKU not in order',
                      },
                    ],
                  },
                ],
              },
              {
                id: 'scan-miss-halt',
                label: 'Scan missing halt',
                actions: [
                  {
                    type: 'scanMatch',
                    value: 'UNKNOWN-SKU',
                    rowsPath: 'openLines',
                    keys: ['item', 'upc'],
                    onMatch: [{ type: 'callOrchestration', binding: 'postScan', inputs: {} }],
                  },
                  { type: 'callOrchestration', binding: 'postScan', inputs: {} },
                ],
              },
              {
                id: 'scan-ambiguous',
                label: 'Scan ambiguous unique',
                actions: [
                  {
                    type: 'scanMatch',
                    value: '00500',
                    rowsPath: 'openLines',
                    keys: ['item'],
                    pick: 'unique',
                    onMatch: [{ type: 'callOrchestration', binding: 'postScan', inputs: {} }],
                  },
                  { type: 'callOrchestration', binding: 'postScan', inputs: {} },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function buildNavigationSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-ui-navigation', title: 'Navigation & Drawer Witness' },
    orchestrations: {
      postAdvance: {
        name: 'ORCH_POST_ADVANCE',
        label: 'Post advance',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: { ready: false, marker: 'main-card' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main Workspace',
        blocks: [
          {
            kind: 'facts',
            id: 'main-facts',
            items: [{ label: 'Card marker', value: { $state: 'marker' } }],
          },
          {
            kind: 'actions',
            id: 'nav-actions',
            buttons: [
              {
                id: 'open-drawer',
                label: 'Open drawer',
                actions: [{ type: 'navigate', cardId: 'inspectDrawer', presentation: 'drawer' }],
              },
              {
                id: 'go-detail',
                label: 'Go to detail',
                actions: [{ type: 'navigate', cardId: 'detail', presentation: 'card' }],
              },
              {
                id: 'go-guarded',
                label: 'Advance guarded',
                actions: [
                  { type: 'navigate', cardId: 'guardedStep', presentation: 'card' },
                  { type: 'callOrchestration', binding: 'postAdvance', inputs: {} },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'inspectDrawer',
        title: 'Inspection Drawer',
        description: 'Secondary slide-over review',
        blocks: [
          {
            kind: 'facts',
            id: 'drawer-facts',
            items: [{ label: 'Drawer status', value: 'Drawer body visible' }],
          },
          {
            kind: 'actions',
            id: 'drawer-actions',
            buttons: [
              {
                id: 'close-drawer-btn',
                label: 'Done in drawer',
                actions: [{ type: 'closeDrawer' }],
              },
            ],
          },
        ],
      },
      {
        id: 'detail',
        title: 'Order Detail View',
        blocks: [
          {
            kind: 'facts',
            id: 'detail-facts',
            items: [{ label: 'Detail screen', value: 'Detail card rendered' }],
          },
        ],
      },
      {
        id: 'guardedStep',
        title: 'Guarded Final Step',
        guard: {
          allow: { op: 'eq', left: { $state: 'ready' }, right: true },
          message: 'Complete inspection before advancing.',
        },
        blocks: [
          {
            kind: 'facts',
            id: 'guarded-facts',
            items: [{ label: 'Guarded', value: 'Reached guarded step' }],
          },
        ],
      },
    ],
  }
}

function buildHostNavigationSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-ui-host-nav', title: 'E1 Host Navigation Witness' },
    orchestrations: {
      postAfterHost: {
        name: 'ORCH_POST_AFTER_HOST',
        label: 'Post after host',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: { orderNo: '240118', hostFilter: '' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'EnterpriseOne Launchpad',
        blocks: [
          {
            kind: 'actions',
            id: 'host-actions',
            buttons: [
              {
                id: 'open-app',
                label: 'Open Sales Orders',
                actions: [
                  {
                    type: 'openE1App',
                    appId: 'P4210',
                    formId: 'W4210E',
                    version: 'ZJDE0001',
                    params: { '1': { $state: 'orderNo' } },
                  },
                ],
              },
              {
                id: 'open-fast-path',
                label: 'Jump WSJ',
                actions: [{ type: 'openFastPath', command: 'WSJ' }],
              },
              {
                id: 'open-work-center',
                label: 'Open Work Center',
                actions: [{ type: 'openMessageCenter' }],
              },
              {
                id: 'open-app-then-mutate',
                label: 'Open app then mutate',
                actions: [
                  {
                    type: 'openE1App',
                    appId: 'P4210',
                    formId: 'W4210E',
                    version: 'ZJDE0001',
                    params: { '1': { $state: 'orderNo' } },
                  },
                  { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
                ],
              },
              {
                id: 'fast-path-then-mutate',
                label: 'Fast path then mutate',
                actions: [
                  { type: 'openFastPath', command: 'WSJ' },
                  { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
                ],
              },
              {
                id: 'work-center-then-mutate',
                label: 'Work center then mutate',
                actions: [
                  { type: 'openMessageCenter' },
                  { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

describe('R8 P2 UI, state, flow, and navigation StackAction witnesses', () => {
  it('action state & collection: setState, collection (append/upsert/patch/remove/clear), and resetState update visible DOM and session state', async () => {
    const spec = buildStateCollectionSpec()
    expect(parseStackSpec(spec).ok).toBe(true)

    const { e1, calls } = createHostDouble()
    const mounted = mountStack({ spec, e1 })
    try {
      expect(mounted.container.textContent).toContain('Initial note')
      expect(mounted.container.textContent).toContain('ITEM-1')

      clickButton(mounted.container, 'Set note')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Updated operator note')

      clickButton(mounted.container, 'Append line')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('ITEM-2')

      clickButton(mounted.container, 'Merge qty')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('6.5')

      clickButton(mounted.container, 'Patch status')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('CLOSED')

      clickButton(mounted.container, 'Remove closed')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).not.toContain('ITEM-2')
      expect(mounted.container.textContent).toContain('ITEM-1')

      clickButton(mounted.container, 'Clear lines')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).not.toContain('ITEM-1')

      clickButton(mounted.container, 'Reset all')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Initial note')
      expect(mounted.container.textContent).toContain('ITEM-1')
      expect(mounted.stateSnapshots.at(-1)?.state.note).toBe('Initial note')
      expect(mounted.stateSnapshots.at(-1)?.state.staged).toEqual([
        { item: 'ITEM-1', qty: 2, status: 'OPEN' },
      ])
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }
  })

  it('action state & collection negative control: duplicate collection rejection and Design/read-only mode block downstream mutations with zero E1 calls', async () => {
    const spec = buildStateCollectionSpec()
    const { e1, calls } = createHostDouble()

    // Part A: duplicate rejection halts downstream setState and callOrchestration
    const runMounted = mountStack({ spec, e1, effectMode: 'live' })
    try {
      clickButton(runMounted.container, 'Append duplicate')
      await flushMicrotasks()
      runMounted.root.flush()
      expect(runMounted.container.textContent).toContain('Could not update list')
      expect(runMounted.container.textContent).toContain('ITEM-1 is already staged.')
      expect(runMounted.container.textContent).toContain('untouched')
      expect(runMounted.container.textContent).not.toContain('should-not-run')
      expect(calls).toHaveLength(0)
    } finally {
      runMounted.root.dispose()
    }

    // Part B: Design mode selects buttons without executing state changes or E1 mutations
    const selectedButtons: string[] = []
    const designMounted = mountStack({
      spec,
      e1,
      effectMode: 'design',
      editor: {
        onSelectAction: (_cardId, _blockId, buttonId) => {
          selectedButtons.push(buttonId)
        },
      },
    })
    try {
      clickButton(designMounted.container, 'Set note')
      clickButton(designMounted.container, 'Append line')
      clickButton(designMounted.container, 'Post batch')
      await flushMicrotasks()
      designMounted.root.flush()
      expect(designMounted.container.textContent).toContain('Initial note')
      expect(designMounted.container.textContent).not.toContain('Updated operator note')
      expect(designMounted.container.textContent).not.toContain('ITEM-2')
      expect(selectedButtons).toEqual(['set-note', 'append-line', 'post-batch'])
      expect(calls).toHaveLength(0)
    } finally {
      designMounted.root.dispose()
    }

    // Part C: Read-only effectMode mismatch fails closed, and read-only onChange strips mutations
    const mismatchContainer = document.createElement('div')
    document.body.append(mismatchContainer)
    const mismatchRoot = createRoot(mismatchContainer)
    let mismatchError: unknown
    mismatchRoot.addEventListener('error', (event) => {
      event.preventDefault()
      mismatchError = event.error
    })
    try {
      mismatchRoot.render(
        <StackRenderer
          effectMode="read-only"
          spec={spec}
          enterpriseOne={e1}
          runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        />,
      )
      mismatchRoot.flush()
      expect(mismatchError).toBeInstanceOf(Error)
      expect((mismatchError as Error).message).toMatch(/refusing mismatched effect policy/i)
      expect(mismatchContainer.textContent).toBe('')
    } finally {
      mismatchRoot.dispose()
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'read-only' }),
    )
    session.sync(spec, e1)
    const cascadeActions: readonly StackAction[] = [
      { type: 'setState', key: 'note', value: 'Safe cascade' },
      { type: 'callOrchestration', binding: 'postBatch', inputs: {} },
    ]
    expect(projectReadOnlyActions(spec, cascadeActions)).toEqual([
      { type: 'setState', key: 'note', value: 'Safe cascade' },
    ])
    session.setFieldValue(
      {
        id: 'note-field',
        kind: 'text',
        label: 'Note',
        stateKey: 'note',
        onChange: cascadeActions,
      },
      'Typed value',
    )
    await flushMicrotasks()
    expect(session.snapshot.state.note).toBe('Safe cascade')
    expect(calls).toHaveLength(0)
  })

  it('action flow: if branches, assert (pass and warn confirm), and confirm dialog execute continuations on visible DOM', async () => {
    const spec = buildFlowSpec()
    expect(parseStackSpec(spec).ok).toBe(true)

    const { e1, calls } = createHostDouble()
    const mounted = mountStack({ spec, e1 })
    try {
      // if -> onTrue
      clickButton(mounted.container, 'Evaluate branch')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('true-branch')

      // if -> onFalse
      clickButton(mounted.container, 'Set flag false')
      await flushMicrotasks()
      mounted.root.flush()
      clickButton(mounted.container, 'Evaluate branch')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('false-branch')

      // assert passing allows downstream setState
      clickButton(mounted.container, 'Check threshold')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('assert-passed')

      // assert severity: 'warn' suspends behind warning dialog until confirmed
      clickButton(mounted.container, 'Warn check')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Small batch warning')
      expect(mounted.container.textContent).toContain('Batch quantity is below 100 units.')
      expect(mounted.container.textContent).not.toContain('warn-continued')

      clickButton(mounted.container, 'Continue anyway')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('warn-continued')

      // confirm opens modal and runs both onConfirm and trailing continuation after confirmation
      clickButton(mounted.container, 'Approve batch')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Approve batch for 5 units?')
      expect(mounted.container.textContent).toContain('Confirm release of 5 units.')
      expect(mounted.container.textContent).not.toContain('confirm-body')
      expect(mounted.container.textContent).not.toContain('confirm-after')

      clickButton(mounted.container, 'Approve now')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('confirm-body')
      expect(mounted.container.textContent).toContain('confirm-after')
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }
  })

  it('action flow negative control: failed blocking assert, declined confirm, and false if predicate halt downstream mutations with zero E1 calls', async () => {
    const spec = buildFlowSpec()
    const { e1, calls } = createHostDouble()
    const mounted = mountStack({ spec, e1 })
    try {
      // 1. Failed assert with severity: 'block' halts downstream setState and mutation
      clickButton(mounted.container, 'Run blocked assert')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Quantity too low')
      expect(mounted.container.textContent).toContain('Minimum batch quantity is 51.')
      expect(mounted.container.textContent).toContain('untouched')
      expect(mounted.container.textContent).not.toContain('mutated-after-assert')
      expect(calls).toHaveLength(0)

      // 2. Declined confirm blocks both onConfirm and trailing mutations
      clickButton(mounted.container, 'Confirm mutation')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Post guarded update?')
      expect(calls).toHaveLength(0)

      clickButton(mounted.container, 'Cancel')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).not.toContain('Post guarded update?')
      expect(mounted.container.textContent).toContain('untouched')
      expect(mounted.container.textContent).not.toContain('mutated-in-confirm')
      expect(mounted.container.textContent).not.toContain('mutated-after-confirm')
      expect(calls).toHaveLength(0)

      // 3. False if predicate skips onTrue mutation and runs onFalse fallback
      clickButton(mounted.container, 'Set flag false')
      await flushMicrotasks()
      mounted.root.flush()
      clickButton(mounted.container, 'Guard with if')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('refused-by-if')
      expect(mounted.container.textContent).not.toContain('mutated-in-if')
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }

    // Verify StackSession.runActions return outcomes & error feedback directly
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    const halted = await session.runActions([
      {
        type: 'assert',
        when: { op: 'gt', left: { $state: 'qty' }, right: 50 },
        title: 'Quantity too low',
        message: 'Minimum batch quantity is 51.',
        severity: 'block',
      },
      { type: 'callOrchestration', binding: 'commitFlow', inputs: {} },
    ])
    expect(halted).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.lastFeedback?.tone).toBe('error')

    const suspended = await session.runActions([
      {
        type: 'confirm',
        title: 'Post guarded update?',
        message: 'Confirm?',
        onConfirm: [{ type: 'callOrchestration', binding: 'commitFlow', inputs: {} }],
      },
    ])
    expect(suspended).toBe('suspended')
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.dismissConfirm()
    expect(session.snapshot.pendingConfirm).toBeUndefined()
    expect(calls).toHaveLength(0)
  })

  it('action scan, feedback & focus: scanMatch matches direct and pack barcodes, feedback records spoken/visual events, and focusField activates hidden tab fields', async () => {
    const spec = buildScanFeedbackFocusSpec()
    expect(parseStackSpec(spec).ok).toBe(true)

    const { e1, calls } = createHostDouble()
    const mounted = mountStack({ spec, e1 })
    try {
      // Initially on Overview tab; qty-input on Quantity Entry tab is not rendered yet
      expect(mounted.container.querySelector('#qty-input')).toBeNull()

      clickButton(mounted.container, 'Scan pack barcode')
      await flushMicrotasks()
      mounted.root.flush()

      // focusField activated the Quantity Entry tab, revealing #qty-input in the DOM
      const qtyInput = mounted.container.querySelector<HTMLInputElement>('#qty-input')
      expect(qtyInput).not.toBeNull()
      expect(mounted.container.textContent).toContain('Picked Quantity')
      expect(mounted.stateSnapshots.at(-1)?.state.matchedQty).toBe(12)
      expect(mounted.stateSnapshots.at(-1)?.state.staged).toEqual([{ item: '00500', qty: 12 }])
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }

    // Public StackSession witness for direct scanMatch, feedback payload, and focusField state/tab
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    const packOutcome = await session.runActions([
      {
        type: 'scanMatch',
        value: 'CASE-500',
        rowsPath: 'openLines',
        keys: ['item', 'upc'],
        packTablePath: 'packs',
        packBarcodeKey: 'barcode',
        packItemKey: 'item',
        packQtyKey: 'packQty',
        where: { op: 'eq', left: { $item: 'status' }, right: 'OPEN' },
        pick: 'unique',
        targetStateKey: 'matchedLine',
        quantityStateKey: 'matchedQty',
        onMatch: [
          {
            type: 'feedback',
            tone: 'success',
            message: { $template: 'Matched {{item.item}} x{{item.__matchedQty}}' },
            speak: 'Picked twelve of item 00500',
          },
          { type: 'focusField', fieldId: 'qty-input' },
        ],
      },
    ])
    expect(packOutcome).toBe('completed')
    expect(session.snapshot.state.matchedQty).toBe(12)
    expect(session.snapshot.lastFeedback).toMatchObject({
      tone: 'success',
      message: 'Matched 00500 x12',
      speak: 'Picked twelve of item 00500',
    })
    const firstFeedbackId = session.snapshot.lastFeedback?.id ?? 0
    expect(firstFeedbackId).toBeGreaterThan(0)
    expect(session.snapshot.lastFocusRequest?.fieldId).toBe('qty-input')
    const firstFocusId = session.snapshot.lastFocusRequest?.id ?? 0
    expect(firstFocusId).toBeGreaterThan(0)
    expect(session.activeTabFor('work-tabs')).toBe('entry')

    // Direct barcode match resets quantityStateKey to 1, and focusField by stateKey increments id
    const directOutcome = await session.runActions([
      {
        type: 'scanMatch',
        value: '000900',
        rowsPath: 'openLines',
        keys: ['item', 'upc'],
        packTablePath: 'packs',
        packBarcodeKey: 'barcode',
        packItemKey: 'item',
        packQtyKey: 'packQty',
        targetStateKey: 'matchedLine',
        quantityStateKey: 'matchedQty',
        onMatch: [
          { type: 'feedback', tone: 'warning', message: 'Single unit scanned' },
          { type: 'focusField', stateKey: 'matchedQty' },
        ],
      },
    ])
    expect(directOutcome).toBe('completed')
    expect(session.snapshot.state.matchedQty).toBe(1)
    expect(session.snapshot.lastFeedback?.id).toBeGreaterThan(firstFeedbackId)
    expect(session.snapshot.lastFeedback?.tone).toBe('warning')
    expect(session.snapshot.lastFocusRequest?.id).toBeGreaterThan(firstFocusId)
    expect(session.snapshot.lastFocusRequest?.stateKey).toBe('matchedQty')
    expect(calls).toHaveLength(0)
  })

  it('action scan, feedback & focus negative control: unmatched or ambiguous scanMatch skips onMatch mutations with zero E1 calls and records explicit error feedback', async () => {
    const spec = buildScanFeedbackFocusSpec()
    const { e1, calls } = createHostDouble()

    // Part A: UI refusal paths via StackRenderer
    const mounted = mountStack({ spec, e1 })
    try {
      clickButton(mounted.container, 'Scan missing with fallback')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('not-found')
      expect(calls).toHaveLength(0)

      clickButton(mounted.container, 'Scan missing halt')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('No matching line')
      expect(calls).toHaveLength(0)

      clickButton(mounted.container, 'Scan ambiguous unique')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Multiple matching lines')
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }

    // Part B: Session-level verification of halted outcomes, error feedback, and untouched state
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    const fallbackOutcome = await session.runActions([
      {
        type: 'scanMatch',
        value: 'UNKNOWN-SKU',
        rowsPath: 'openLines',
        keys: ['item', 'upc'],
        targetStateKey: 'matchedLine',
        onMatch: [{ type: 'callOrchestration', binding: 'postScan', inputs: {} }],
        onNoMatch: [
          { type: 'setState', key: 'scanFallback', value: 'not-found' },
          { type: 'feedback', tone: 'warning', message: 'Not in order' },
        ],
      },
    ])
    expect(fallbackOutcome).toBe('completed')
    expect(session.snapshot.state.matchedLine).toBeNull()
    expect(session.snapshot.state.scanFallback).toBe('not-found')
    expect(session.snapshot.lastFeedback?.tone).toBe('warning')

    const haltedMiss = await session.runActions([
      {
        type: 'scanMatch',
        value: 'UNKNOWN-SKU',
        rowsPath: 'openLines',
        keys: ['item'],
        onMatch: [{ type: 'callOrchestration', binding: 'postScan', inputs: {} }],
      },
      { type: 'callOrchestration', binding: 'postScan', inputs: {} },
    ])
    expect(haltedMiss).toBe('halted')
    expect(session.snapshot.notice?.headline).toBe('No matching line')
    expect(session.snapshot.lastFeedback?.tone).toBe('error')

    const haltedAmbiguous = await session.runActions([
      {
        type: 'scanMatch',
        value: '00500',
        rowsPath: 'openLines',
        keys: ['item'],
        pick: 'unique',
        onMatch: [{ type: 'callOrchestration', binding: 'postScan', inputs: {} }],
      },
      { type: 'callOrchestration', binding: 'postScan', inputs: {} },
    ])
    expect(haltedAmbiguous).toBe('halted')
    expect(session.snapshot.notice?.headline).toBe('Multiple matching lines')
    expect(session.snapshot.lastFeedback?.tone).toBe('error')
    expect(calls).toHaveLength(0)

    // Part C: Design mode does not run scanMatch or focusField tab switches
    const designMounted = mountStack({ spec, e1, effectMode: 'design', editor: {} })
    try {
      clickButton(designMounted.container, 'Scan pack barcode')
      await flushMicrotasks()
      designMounted.root.flush()
      expect(designMounted.container.querySelector('#qty-input')).toBeNull()
      expect(calls).toHaveLength(0)
    } finally {
      designMounted.root.dispose()
    }
  })

  it('action navigation: navigate switches cards and opens drawers, and closeDrawer dismisses the open drawer', async () => {
    const spec = buildNavigationSpec()
    expect(parseStackSpec(spec).ok).toBe(true)

    const { e1, calls } = createHostDouble()
    const mounted = mountStack({ spec, e1 })
    try {
      expect(mounted.container.textContent).toContain('main-card')
      expect(mounted.container.textContent).not.toContain('Drawer body visible')
      expect(mounted.container.textContent).not.toContain('Detail card rendered')

      // Open drawer presentation
      clickButton(mounted.container, 'Open drawer')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Inspection Drawer')
      expect(mounted.container.textContent).toContain('Drawer body visible')
      expect(mounted.container.textContent).toContain('main-card')

      // Close drawer via closeDrawer action button inside drawer
      clickButton(mounted.container, 'Done in drawer')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).not.toContain('Drawer body visible')
      expect(mounted.container.textContent).toContain('main-card')

      // Card navigation switches active card
      clickButton(mounted.container, 'Go to detail')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Detail card rendered')
      expect(mounted.container.textContent).not.toContain('main-card')
      expect(mounted.stateSnapshots.at(-1)?.cardId).toBe('detail')
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }
  })

  it('action navigation negative control: guarded navigate refusal, Design mode click, and idle closeDrawer block downstream mutations with zero E1 calls', async () => {
    const spec = buildNavigationSpec()
    const { e1, calls } = createHostDouble()

    // Part A: Guarded card navigation refuses transition and blocks trailing mutation
    const mounted = mountStack({ spec, e1 })
    try {
      clickButton(mounted.container, 'Advance guarded')
      await flushMicrotasks()
      mounted.root.flush()
      expect(mounted.container.textContent).toContain('Complete required step first')
      expect(mounted.container.textContent).toContain('Complete inspection before advancing.')
      expect(mounted.container.textContent).toContain('main-card')
      expect(mounted.container.textContent).not.toContain('Reached guarded step')
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }

    // Part B: Session verifies halted outcome on guarded navigate and safe no-op on idle closeDrawer
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    const haltedNav = await session.runActions([
      { type: 'navigate', cardId: 'guardedStep', presentation: 'card' },
      { type: 'callOrchestration', binding: 'postAdvance', inputs: {} },
    ])
    expect(haltedNav).toBe('halted')
    expect(session.snapshot.currentCardId).toBe('main')
    expect(session.snapshot.notice?.headline).toBe('Complete required step first')

    const idleClose = await session.runActions([{ type: 'closeDrawer' }])
    expect(idleClose).toBe('completed')
    expect(session.snapshot.currentCardId).toBe('main')
    expect(session.snapshot.drawerCardId).toBeUndefined()
    expect(calls).toHaveLength(0)

    // Part C: Design mode refuses navigate/drawer clicks
    const designMounted = mountStack({ spec, e1, effectMode: 'design', editor: {} })
    try {
      clickButton(designMounted.container, 'Open drawer')
      clickButton(designMounted.container, 'Go to detail')
      await flushMicrotasks()
      designMounted.root.flush()
      expect(designMounted.container.textContent).not.toContain('Drawer body visible')
      expect(designMounted.container.textContent).not.toContain('Detail card rendered')
      expect(calls).toHaveLength(0)
    } finally {
      designMounted.root.dispose()
    }
  })

  it('action E1 host navigation: openE1App, openFastPath, and openMessageCenter invoke EnterpriseOne host callbacks with resolved parameters and show success notices', async () => {
    const spec = buildHostNavigationSpec()
    expect(parseStackSpec(spec).ok).toBe(true)

    const appLaunches: E1AppLaunchRequest[] = []
    const fastPaths: string[] = []
    let workCenterCount = 0

    const { e1, calls } = createHostDouble({
      openApp: (request) => {
        appLaunches.push(request)
        return true
      },
      openFastPath: (command) => {
        fastPaths.push(command)
        return true
      },
      openMessageCenter: () => {
        workCenterCount += 1
        return true
      },
    })

    const mounted = mountStack({ spec, e1 })
    try {
      clickButton(mounted.container, 'Open Sales Orders')
      await flushMicrotasks()
      mounted.root.flush()
      expect(appLaunches).toEqual([
        {
          appId: 'P4210',
          formId: 'W4210E',
          version: 'ZJDE0001',
          params: { '1': '240118' },
        },
      ])
      expect(mounted.container.textContent).toContain('Opened P4210')
      expect(
        mounted.activities.some((entry) => entry.mode === 'app' && entry.status === 'success'),
      ).toBe(true)

      clickButton(mounted.container, 'Jump WSJ')
      await flushMicrotasks()
      mounted.root.flush()
      expect(fastPaths).toEqual(['WSJ'])
      expect(mounted.container.textContent).toContain('Opened WSJ')

      clickButton(mounted.container, 'Open Work Center')
      await flushMicrotasks()
      mounted.root.flush()
      expect(workCenterCount).toBe(1)
      expect(mounted.container.textContent).toContain('Opened Work Center')
      expect(calls).toHaveLength(0)
    } finally {
      mounted.root.dispose()
    }
  })

  it('action E1 host navigation negative control: missing/refused host capability, invalid launch inputs, and Design/read-only mode block launch and downstream mutations with zero E1 calls', async () => {
    const spec = buildHostNavigationSpec()

    // Part A: Missing host capabilities produce explicit preview/refusal notices and halt mutations
    const missingHost = createHostDouble()
    const missingMounted = mountStack({ spec, e1: missingHost.e1 })
    try {
      clickButton(missingMounted.container, 'Open app then mutate')
      await flushMicrotasks()
      missingMounted.root.flush()
      expect(missingMounted.container.textContent).toContain('EnterpriseOne app preview (P4210)')

      clickButton(missingMounted.container, 'Fast path then mutate')
      await flushMicrotasks()
      missingMounted.root.flush()
      expect(missingMounted.container.textContent).toContain('Fast Path preview (WSJ)')

      clickButton(missingMounted.container, 'Work center then mutate')
      await flushMicrotasks()
      missingMounted.root.flush()
      expect(missingMounted.container.textContent).toContain('Work Center preview')
      expect(missingHost.calls).toHaveLength(0)
    } finally {
      missingMounted.root.dispose()
    }

    // Part B: Blocked host callbacks (returning false) and invalid arguments halt with zero E1 calls
    let blockedAppCalls = 0
    let blockedFastPathCalls = 0
    let blockedMessageCenterCalls = 0
    const blockedHost = createHostDouble({
      openApp: () => {
        blockedAppCalls += 1
        return false
      },
      openFastPath: () => {
        blockedFastPathCalls += 1
        return false
      },
      openMessageCenter: () => {
        blockedMessageCenterCalls += 1
        return false
      },
    })
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, blockedHost.e1)

    expect(
      await session.runActions([
        { type: 'openE1App', appId: 'P4210', formId: 'W4210E' },
        { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('unknown')

    expect(
      await session.runActions([
        { type: 'openFastPath', command: 'WSJ' },
        { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('unknown')

    expect(
      await session.runActions([
        { type: 'openMessageCenter' },
        { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(blockedAppCalls).toBe(1)
    expect(blockedFastPathCalls).toBe(1)
    expect(blockedMessageCenterCalls).toBe(1)

    // Invalid host inputs fail validation BEFORE calling host callbacks
    expect(
      await session.runActions([
        { type: 'openE1App', appId: 'bad id!', formId: 'W4210E' },
        { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('Cannot open bad id!')

    expect(
      await session.runActions([
        { type: 'openFastPath', command: 'bad;cmd' },
        { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toBe('Invalid Fast Path')
    expect(blockedAppCalls).toBe(1)
    expect(blockedFastPathCalls).toBe(1)
    expect(blockedHost.calls).toHaveLength(0)

    // Part C: Design mode & read-only onChange projection never invoke host callbacks or E1 calls
    let designHostCalls = 0
    const designHost = createHostDouble({
      openApp: () => {
        designHostCalls += 1
        return true
      },
      openFastPath: () => {
        designHostCalls += 1
        return true
      },
      openMessageCenter: () => {
        designHostCalls += 1
        return true
      },
    })
    const designMounted = mountStack({
      spec,
      e1: designHost.e1,
      effectMode: 'design',
      editor: {},
    })
    try {
      clickButton(designMounted.container, 'Open Sales Orders')
      clickButton(designMounted.container, 'Jump WSJ')
      clickButton(designMounted.container, 'Open Work Center')
      await flushMicrotasks()
      designMounted.root.flush()
      expect(designHostCalls).toBe(0)
      expect(designHost.calls).toHaveLength(0)
    } finally {
      designMounted.root.dispose()
    }

    const hostAndMutationActions: readonly StackAction[] = [
      { type: 'openE1App', appId: 'P4210', formId: 'W4210E' },
      { type: 'openFastPath', command: 'WSJ' },
      { type: 'openMessageCenter' },
      { type: 'callOrchestration', binding: 'postAfterHost', inputs: {} },
    ]
    expect(projectReadOnlyActions(spec, hostAndMutationActions)).toEqual([])

    const readOnlySession = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'read-only' }),
    )
    readOnlySession.sync(spec, designHost.e1)
    readOnlySession.setFieldValue(
      {
        id: 'host-filter',
        kind: 'text',
        label: 'Filter',
        stateKey: 'hostFilter',
        onChange: hostAndMutationActions,
      },
      'SO',
    )
    await flushMicrotasks()
    expect(designHostCalls).toBe(0)
    expect(designHost.calls).toHaveLength(0)
  })
})
