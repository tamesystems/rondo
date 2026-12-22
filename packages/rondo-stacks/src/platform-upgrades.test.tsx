// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  OutcomeUnknownError,
  type E1AppLaunchRequest,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import {
  applyStackPatch,
  buildFactsBlockFromDetected,
  buildOrchestrationPayload,
  checkScriptRuntimeSupport,
  computeChartSeries,
  detectReplyShape,
  evaluatePredicate,
  lintStackSpec,
  mutationCheckpointTokenOf,
  parseStackSpec,
  StackRenderer,
  StackSession,
  toDetectedTableColumns,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
} from './index.ts'
import { runStackScript } from './script-runner.ts'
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

function createMemoryEnv(ownerId = 'frame-1'): {
  readonly env: StackRuntimeEnv
  readonly store: Map<string, string>
} {
  const store = new Map<string, string>()
  const storage: StackStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, val) => {
      store.set(key, val)
    },
    removeItem: (key) => {
      store.delete(key)
    },
  }
  const env: StackRuntimeEnv = {
    effectMode: 'live',
    ownerId,
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
  return { env, store }
}

function makeTestHost(options?: {
  readonly invoke?: (name: string, payload: unknown) => unknown
  readonly enableOpenApp?: boolean
}) {
  const calls: Array<{ name: string; payload: unknown }> = []
  const launches: E1AppLaunchRequest[] = []
  const enterpriseOne: EnterpriseOne = {
    user: { userId: 'BA_USER', userName: 'Analyst', environment: 'JDV920' },
    client: {
      async invoke(name, payload) {
        calls.push({ name, payload })
        if (options?.invoke) {
          return options.invoke(name, payload)
        }
        return { jde__status: 'SUCCESS', jde__simpleMessage: 'Done.' }
      },
    },
    ...(options?.enableOpenApp
      ? {
          openApp(req) {
            launches.push(req)
            return true
          },
        }
      : {}),
  }
  return { enterpriseOne, calls, launches }
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 15))
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('Core platform upgrades: repeating AIS payloads & reply inference', () => {
  it('encodes repeating GridData payloads preserving typed numbers and booleans', () => {
    const payload = buildOrchestrationPayload(
      {
        name: 'ORCH_PO_RECEIVE',
        label: 'Post PO Receipt',
        mode: 'mutation',
        inputFormat: 'repeating',
        detailName: 'GridData',
      },
      { BRANCH: '00030', ORDERNUM: '45012' },
      [
        { Line: 1, Qty: 10, Location: 'A1', Inspected: true },
        { Line: 2, Qty: 5, Location: 'B2', Inspected: false },
      ],
    )
    expect(payload).toEqual({
      inputs: [
        { name: 'BRANCH', value: '00030' },
        { name: 'ORDERNUM', value: '45012' },
      ],
      detailInputs: [
        {
          name: 'GridData',
          repeatingInputs: [
            {
              inputs: [
                { name: 'Line', value: 1 },
                { name: 'Qty', value: 10 },
                { name: 'Location', value: 'A1' },
                { name: 'Inspected', value: true },
              ],
            },
            {
              inputs: [
                { name: 'Line', value: 2 },
                { name: 'Qty', value: 5 },
                { name: 'Location', value: 'B2' },
                { name: 'Inspected', value: false },
              ],
            },
          ],
        },
      ],
    })
  })

  it('infers rowset path and formats while preserving leading-zero JDE IDs as text', () => {
    const reply = {
      errors: [{ code: 'IGNORED' }],
      ServiceRequest1: {
        fs_DATABROWSE_F4201: {
          data: {
            gridData: {
              rowset: [
                {
                  F4201_MCU: '00030',
                  F4201_DOCO: '00240118',
                  F4201_OTOT: '14850.50',
                  F4201_MARGIN_PCT: '18.5',
                  F4201_QTY: 12,
                  F4201_TRDJ: '2026-12-01',
                  jde__internal: 'skip',
                },
              ],
            },
          },
        },
      },
    }
    const detected = detectReplyShape(reply)
    expect(detected.resultPath).toBe('ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset')
    expect(detected.rowCount).toBe(1)
    expect(toDetectedTableColumns(detected.columns)).toEqual([
      { key: 'F4201_MCU', label: 'Branch / Plant' },
      { key: 'F4201_DOCO', label: 'Order Number' },
      { key: 'F4201_OTOT', label: 'Order Total', format: 'currency' },
      { key: 'F4201_MARGIN_PCT', label: 'Margin PCT', format: 'percent' },
      { key: 'F4201_QTY', label: 'Quantity', format: 'number' },
      { key: 'F4201_TRDJ', label: 'Order Date', format: 'date' },
    ])
    const facts = buildFactsBlockFromDetected({
      id: 'facts-1',
      title: 'Order details',
      statePrefix: 'selected',
      columns: detected.columns,
    })
    expect(facts.items[0]).toEqual({
      label: 'Branch / Plant',
      value: { $state: 'selected.F4201_MCU' },
    })
    expect(facts.items[2]).toEqual({
      label: 'Order Total',
      value: { $state: 'selected.F4201_OTOT' },
      format: 'currency',
    })
  })
})

describe('Core platform upgrades: safety linting & predicates', () => {
  it('supports startsWith and endsWith predicates', () => {
    const ctx = { state: { branch: '00030', code: 'ORD-HOLD' }, user: { userId: 'U1' } }
    expect(
      evaluatePredicate({ op: 'startsWith', left: { $state: 'branch' }, right: '000' }, ctx),
    ).toBe(true)
    expect(
      evaluatePredicate({ op: 'endsWith', left: { $state: 'code' }, right: 'hold' }, ctx),
    ).toBe(true)
    expect(
      evaluatePredicate({ op: 'startsWith', left: { $state: 'branch' }, right: '99' }, ctx),
    ).toBe(false)
  })

  it('rejects mutations in field.onChange, invalid openE1App targets, and warns on incomplete repeating calls', () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'lint-upgrades', title: 'Lint Upgrades' },
      orchestrations: {
        writeOrder: {
          name: 'ORCH_WRITE',
          label: 'Write Order',
          mode: 'mutation',
          inputFormat: 'repeating',
          confirmMessage: 'Write now?',
        },
      },
      initialState: { branch: '' },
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
                  id: 'branch',
                  kind: 'text',
                  label: 'Branch',
                  stateKey: 'branch',
                  onChange: [{ type: 'callOrchestration', binding: 'writeOrder', inputs: {} }],
                },
              ],
              actions: [
                {
                  id: 'bad-app',
                  label: 'Open E1',
                  actions: [{ type: 'openE1App', appId: 'bad app!', formId: 'W4210E' }],
                },
              ],
            },
            {
              kind: 'chart',
              id: 'c1',
              title: 'Broken chart',
              rowsPath: '',
              labelKey: '',
            },
          ],
        },
      ],
    }
    expect(parseStackSpec(spec).ok).toBe(true)
    const codes = lintStackSpec(spec).map((f) => f.code)
    expect(codes).toContain('MUTATION_ON_CHANGE')
    expect(codes).toContain('INCOMPLETE_REPEATING_CALL')
    expect(codes).toContain('INVALID_E1_APP')
    expect(codes).toContain('INCOMPLETE_CHART')
  })
})

describe('Core platform upgrades: session lifecycle (onChange, validations, guards, openE1App, reconcile)', () => {
  it('runs read-only field.onChange cascades, enforces cross-field validations, and guards step navigation', async () => {
    const { enterpriseOne, calls, launches } = makeTestHost({
      enableOpenApp: true,
      invoke(name) {
        if (name === 'ORCH_LOCATIONS') {
          return { locations: [{ loc: 'A1' }, { loc: 'B2' }] }
        }
        return { jde__status: 'SUCCESS' }
      },
    })
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'workflow-upgrades', title: 'Workflow Upgrades', navigation: 'stepper' },
      orchestrations: {
        getLocs: {
          name: 'ORCH_LOCATIONS',
          label: 'Load locations',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'locations',
        },
        postReceipt: {
          name: 'ORCH_POST_RECEIPT',
          label: 'Post receipt',
          mode: 'mutation',
          inputFormat: 'repeating',
        },
      },
      initialState: {
        branch: '',
        action: 'REJECT',
        reason: '',
        locs: [],
        lines: [{ item: '1001', qty: 4 }],
      },
      initialCard: 'step1',
      cards: [
        {
          id: 'step1',
          title: 'Enter details',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'branch',
                  kind: 'text',
                  label: 'Branch',
                  stateKey: 'branch',
                  onChange: [
                    {
                      type: 'callOrchestration',
                      binding: 'getLocs',
                      inputs: { BRANCH: { $state: 'branch' } },
                      targetStateKey: 'locs',
                    },
                  ],
                },
                { id: 'reason', kind: 'text', label: 'Reason', stateKey: 'reason' },
              ],
              validations: [
                {
                  id: 'reason-when-reject',
                  fieldKey: 'reason',
                  when: {
                    op: 'and',
                    clauses: [
                      { op: 'eq', left: { $state: 'action' }, right: 'REJECT' },
                      { op: 'empty', value: { $state: 'reason' } },
                    ],
                  },
                  message: 'Enter a rejection reason before continuing.',
                },
              ],
              actions: [
                {
                  id: 'submit',
                  label: 'Submit',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'postReceipt',
                      inputs: { BRANCH: { $state: 'branch' } },
                      repeatingRowsPath: 'lines',
                      repeatingInputs: {
                        ITEM: { $item: 'item' },
                        QTY: { $item: 'qty' },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: 'step2',
          title: 'Review & Post',
          guard: {
            allow: { op: 'nonEmpty', value: { $state: 'branch' } },
            message: 'Enter a Branch Plant before opening Review & Post.',
          },
          blocks: [],
        },
      ],
    }

    const { env } = createMemoryEnv()
    const session = new StackSession(() => {}, env)
    session.sync(spec, enterpriseOne)

    // Guard blocks navigation to step2 while branch is blank and surfaces inline field error
    await session.runActions([{ type: 'navigate', cardId: 'step2' }])
    expect(session.snapshot.currentCardId).toBe('step1')
    expect(session.snapshot.notice?.guidance).toContain('Enter a Branch Plant')
    expect(session.snapshot.fieldErrors.branch).toBe('Enter Branch.')

    // Changing branch triggers onChange lookup automatically
    const formBlock = spec.cards[0]!.blocks[0] as Extract<
      StackSpec['cards'][number]['blocks'][number],
      { kind: 'form' }
    >
    session.setFieldValue(formBlock.fields[0]!, '00030')
    await flushUi()
    expect(calls[0]).toEqual({
      name: 'ORCH_LOCATIONS',
      payload: { inputs: [{ name: 'BRANCH', value: '00030' }] },
    })
    expect(session.snapshot.state.locs).toEqual([{ loc: 'A1' }, { loc: 'B2' }])

    // Cross-field validation blocks submit when reason is missing for REJECT
    session.runFormActions(formBlock.fields, formBlock.actions[0]!.actions, formBlock.validations)
    expect(session.snapshot.fieldErrors.reason).toBe('Enter a rejection reason before continuing.')
    expect(calls).toHaveLength(1)

    // Filling reason lets repeating GridData submission proceed
    session.setState('reason', 'Damaged carton')
    session.runFormActions(formBlock.fields, formBlock.actions[0]!.actions, formBlock.validations)
    await flushUi()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({
      name: 'ORCH_POST_RECEIPT',
      payload: {
        inputs: [{ name: 'BRANCH', value: '00030' }],
        detailInputs: [
          {
            name: 'GridData',
            repeatingInputs: [
              {
                inputs: [
                  { name: 'ITEM', value: '1001' },
                  { name: 'QTY', value: 4 },
                ],
              },
            ],
          },
        ],
      },
    })

    // Guard now permits navigation to step2
    await session.runActions([{ type: 'navigate', cardId: 'step2' }])
    expect(session.snapshot.currentCardId).toBe('step2')

    // openE1App invokes host bridge with resolved params
    await session.runActions([
      {
        type: 'openE1App',
        appId: 'P4210',
        formId: 'W4210E',
        version: 'ZJDE0001',
        params: { '1': { $state: 'branch' } },
      },
    ])
    expect(launches).toEqual([
      { appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001', params: { '1': '00030' } },
    ])
  })

  it('persists single-mutation checkpoint on unknown reply, blocks follow-up writes, and recovers across reload', async () => {
    const { env } = createMemoryEnv()
    let failWithUnknown = true
    const { enterpriseOne, calls } = makeTestHost({
      invoke() {
        if (failWithUnknown) {
          throw new OutcomeUnknownError('Timed out waiting for AIS.')
        }
        return { jde__status: 'SUCCESS' }
      },
    })
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'reconcile-spec', title: 'Reconcile Test' },
      orchestrations: {
        approve: {
          name: 'ORCH_APPROVE',
          label: 'Approve Order',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: { order: '240118' },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const session1 = new StackSession(() => {}, env)
    session1.sync(spec, enterpriseOne)
    await session1.runActions([
      { type: 'callOrchestration', binding: 'approve', inputs: { ORDER: { $state: 'order' } } },
    ])
    expect(calls).toHaveLength(1)
    expect(session1.snapshot.pendingReconcile?.status).toBe('uncertain')

    // Follow-up write is blocked until operator acknowledges reconciliation
    failWithUnknown = false
    await session1.runActions([
      { type: 'callOrchestration', binding: 'approve', inputs: { ORDER: { $state: 'order' } } },
    ])
    expect(calls).toHaveLength(1)

    // Simulated frame reload recovers the persisted checkpoint and still blocks writes
    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, enterpriseOne)
    session2.startCurrentCard()
    expect(session2.snapshot.pendingReconcile?.orchestration).toBe('ORCH_APPROVE')
    await session2.runActions([
      { type: 'callOrchestration', binding: 'approve', inputs: { ORDER: { $state: 'order' } } },
    ])
    expect(calls).toHaveLength(1)

    // After explicit acknowledgement with token + verdict, the write is allowed again
    const pendingToken = mutationCheckpointTokenOf(session2.snapshot.pendingReconcile!)!
    expect(
      await session2.acknowledgeReconcile({ verdict: 'absent', expectedToken: pendingToken }),
    ).toBe(true)
    expect(session2.snapshot.pendingReconcile).toBeUndefined()
    await session2.runActions([
      { type: 'callOrchestration', binding: 'approve', inputs: { ORDER: { $state: 'order' } } },
    ])
    expect(calls).toHaveLength(2)
  })

  it('supports repeating calls and openE1App inside confined Psychoscript scripts', async () => {
    const { enterpriseOne, calls, launches } = makeTestHost({ enableOpenApp: true })
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'script-upgrade', title: 'Script Upgrade' },
      orchestrations: {
        postLines: {
          name: 'ORCH_POST_LINES',
          label: 'Post Lines',
          mode: 'mutation',
          inputFormat: 'repeating',
        },
      },
      scripts: {
        runAll: {
          label: 'Post and Open',
          mutates: true,
          code: `
            const reply = await call('postLines', {
              header: { BRANCH: '00030' },
              rows: [{ ITEM: 'A100', QTY: 5 }]
            });
            openE1App('P4210', 'W4210E', 'ZJDE0001', { '1': '00030' });
            reply.status;
          `,
        },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const result = await runStackScript({
      spec,
      script: spec.scripts!.runAll!,
      enterpriseOne,
      env: createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
      getState: () => ({}),
      setState: () => {},
      navigate: () => {},
    })
    expect(result.status).toBe('success')
    expect(calls[0]?.payload).toEqual({
      inputs: [{ name: 'BRANCH', value: '00030' }],
      detailInputs: [
        {
          name: 'GridData',
          repeatingInputs: [
            {
              inputs: [
                { name: 'ITEM', value: 'A100' },
                { name: 'QTY', value: 5 },
              ],
            },
          ],
        },
      ],
    })
    expect(launches).toEqual([
      { appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001', params: { '1': '00030' } },
    ])
  })
})

describe('Core platform upgrades: UI blocks (chart, multi-row buttons, editable add/remove rows)', () => {
  it('computes grouped chart series and renders pure-SVG chart + line-item add/remove + rowButtons', async () => {
    const series = computeChartSeries(
      [
        { hold: 'C1', amount: 1500 },
        { hold: 'C1', amount: 500 },
        { hold: 'M1', amount: 800 },
      ],
      { labelKey: 'hold', valueKey: 'amount', aggregate: 'sum', format: 'currency' },
    )
    expect(series.map((s) => ({ label: s.label, value: s.value }))).toEqual([
      { label: 'C1', value: 2000 },
      { label: 'M1', value: 800 },
    ])

    const { enterpriseOne, launches } = makeTestHost({ enableOpenApp: true })
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'ui-upgrades', title: 'UI Upgrades' },
      orchestrations: {},
      initialState: {
        rows: [
          { order: '240118', hold: 'C1', total: 1500 },
          { order: '240145', hold: 'M1', total: 800 },
        ],
      },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Orders',
          blocks: [
            {
              kind: 'chart',
              id: 'chart-1',
              title: 'Held value by code',
              chartType: 'horizontalBar',
              rowsPath: 'rows',
              labelKey: 'hold',
              valueKey: 'total',
              aggregate: 'sum',
              format: 'currency',
            },
            {
              kind: 'table',
              id: 'tbl-1',
              title: 'Order lines',
              rowsPath: 'rows',
              allowAddRow: true,
              allowDeleteRow: true,
              newRowTemplate: { order: 'NEW', hold: 'C1', total: 0 },
              columns: [
                { key: 'order', label: 'Order', editable: true },
                { key: 'hold', label: 'Hold' },
              ],
              rowButtons: [
                {
                  id: 'open-e1',
                  label: 'Open in P4210',
                  actions: [
                    {
                      type: 'openE1App',
                      appId: 'P4210',
                      formId: 'W4210E',
                      params: { '1': { $item: 'order' } },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={enterpriseOne} />)
    await flushUi()

    // Bar chart rendered both groups
    expect(host.querySelectorAll('[data-chart-bar="true"]').length).toBeGreaterThanOrEqual(2)
    expect(host.textContent).toContain('Held value by code')

    // Multi-row action button launches P4210 with row's order number
    const openBtns = [...host.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes('Open in P4210'),
    )
    expect(openBtns).toHaveLength(2)
    openBtns[0]?.click()
    await flushUi()
    expect(launches[0]).toEqual({
      appId: 'P4210',
      formId: 'W4210E',
      params: { '1': '240118' },
    })

    // + Add row appends a 3rd row, Remove deletes a row
    const addBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('+ Add row'),
    )
    addBtn?.click()
    await flushUi()
    expect(host.querySelectorAll('tbody tr')).toHaveLength(3)

    const removeBtns = [...host.querySelectorAll('button')].filter(
      (b) => b.getAttribute('aria-label') === 'Remove row 3',
    )
    removeBtns[0]?.click()
    await flushUi()
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2)

    root.dispose()
  })

  it('renders split master-detail and Media Object attachments with allowlisted links and add-note', async () => {
    const { enterpriseOne, calls } = makeTestHost({
      invoke(name) {
        if (name === 'ORCH_MO_GET') {
          return {
            text: 'Packing instructions: double wrap pallet.',
            attachments: [
              { name: 'BOL PDF', url: 'https://docs.example.com/bol/240118.pdf' },
              { name: 'Bad link', url: 'javascript:alert(1)' },
            ],
          }
        }
        return { jde__status: 'SUCCESS', jde__simpleMessage: 'Note saved.' }
      },
    })
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'split-attach-spec', title: 'Split & Attachments' },
      orchestrations: {
        getMo: { name: 'ORCH_MO_GET', label: 'Load notes', mode: 'query', inputFormat: 'inputs' },
        addMo: {
          name: 'ORCH_MO_ADD',
          label: 'Add note',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Save note to JD Edwards?',
        },
      },
      initialState: { order: '240118' },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'split',
              id: 'sp-1',
              ratio: 'wideLeft',
              left: [
                {
                  kind: 'facts',
                  id: 'left-facts',
                  title: 'Summary',
                  items: [{ label: 'Order', value: { $state: 'order' } }],
                },
              ],
              right: [
                {
                  kind: 'attachments',
                  id: 'att-1',
                  title: 'Order attachments',
                  binding: 'getMo',
                  inputs: { ORDER: { $state: 'order' } },
                  addBinding: 'addMo',
                },
              ],
            },
          ],
        },
      ],
    }

    expect(lintStackSpec(spec)).toEqual([])
    const patched = applyStackPatch(spec, {
      op: 'updateBlock',
      cardId: 'main',
      blockId: 'left-facts',
      patch: { title: 'Order Summary' },
    })
    expect(patched.ok).toBe(true)
    if (!patched.ok) {
      throw new Error(patched.errors.join(' '))
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(
      <StackRenderer effectMode="live" spec={patched.spec} enterpriseOne={enterpriseOne} />,
    )
    await flushUi()

    expect(host.textContent).toContain('Order Summary')
    const loadBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Load attachments'),
    )
    loadBtn?.click()
    await flushUi()

    expect(calls[0]?.name).toBe('ORCH_MO_GET')
    expect(host.textContent).toContain('Packing instructions: double wrap pallet.')
    const links = [...host.querySelectorAll('a')]
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute('href')).toBe('https://docs.example.com/bol/240118.pdf')
    expect(host.textContent).toContain('Bad link')

    root.dispose()
  })

  it('enforces browser floor & secure context guard for Level 4 scripts without crashing', async () => {
    expect(
      checkScriptRuntimeSupport({
        isSecureContext: false,
        hasRandomUUID: false,
        userAgent: 'Mozilla/5.0 Chrome/142.0.0.0',
      }).supported,
    ).toBe(false)
    expect(
      checkScriptRuntimeSupport({
        isSecureContext: true,
        hasRandomUUID: true,
        userAgent: 'Mozilla/5.0 Edg/128.0.0.0',
      }),
    ).toMatchObject({ supported: false })
    expect(
      checkScriptRuntimeSupport({
        isSecureContext: true,
        hasRandomUUID: true,
        userAgent: 'Mozilla/5.0 Chrome/142.0.0.0',
      }),
    ).toEqual({ supported: true })

    const { env } = createMemoryEnv()
    const guardedEnv: StackRuntimeEnv = {
      ...env,
      checkScriptSupport: () => ({
        supported: false,
        reason: 'Microsoft Edge 128 is below the minimum version (140) required for Stack scripts.',
      }),
    }
    const { enterpriseOne, calls } = makeTestHost()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'guard-script', title: 'Guard Script' },
      orchestrations: {},
      scripts: {
        calc: { label: 'Compute', code: 'setState("x", 1);' },
      },
      initialState: { x: 0 },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(() => {}, guardedEnv)
    session.sync(spec, enterpriseOne)
    await session.runActions([{ type: 'runScript', scriptId: 'calc' }])
    expect(calls).toHaveLength(0)
    expect(session.snapshot.state.x).toBe(0)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toContain('Edge 128')
  })

  it('adds blocks directly into sections and split panes via targeted addBlock patches', () => {
    const base: StackSpec = {
      version: 1,
      meta: { id: 'targeted-add', title: 'Targeted Add' },
      orchestrations: {},
      initialState: {},
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            { kind: 'section', id: 'sec-1', title: 'Step 1', blocks: [] },
            { kind: 'split', id: 'sp-1', ratio: 'wideLeft', left: [], right: [] },
          ],
        },
      ],
    }

    const r1 = applyStackPatch(base, {
      op: 'addBlock',
      cardId: 'main',
      parentBlockId: 'sec-1',
      block: { kind: 'banner', id: 'b-sec', tone: 'info', message: 'Inside section' },
    })
    expect(r1.ok).toBe(true)
    if (!r1.ok) {
      throw new Error(r1.errors.join(' '))
    }
    const r2 = applyStackPatch(r1.spec, {
      op: 'addBlock',
      cardId: 'main',
      parentBlockId: 'sp-1',
      pane: 'left',
      block: { kind: 'banner', id: 'b-left', tone: 'info', message: 'Left pane' },
    })
    expect(r2.ok).toBe(true)
    if (!r2.ok) {
      throw new Error(r2.errors.join(' '))
    }
    const r3 = applyStackPatch(r2.spec, {
      op: 'addBlock',
      cardId: 'main',
      parentBlockId: 'sp-1',
      pane: 'right',
      block: { kind: 'banner', id: 'b-right', tone: 'success', message: 'Right pane' },
    })
    expect(r3.ok).toBe(true)
    if (!r3.ok) {
      throw new Error(r3.errors.join(' '))
    }
    const blocks = r3.spec.cards[0]?.blocks ?? []
    const sec = blocks[0]
    const sp = blocks[1]
    expect(sec?.kind === 'section' ? sec.blocks.map((b) => b.id) : []).toEqual(['b-sec'])
    expect(sp?.kind === 'split' ? sp.left.map((b) => b.id) : []).toEqual(['b-left'])
    expect(sp?.kind === 'split' ? sp.right.map((b) => b.id) : []).toEqual(['b-right'])
  })
})
