import { describe, expect, it, vi } from 'vite-plus/test'

import {
  applyJargonLabelsToColumns,
  bulkLedgerTokenOf,
  classifyJdeOutcome,
  createStarterStack,
  defaultStackRuntimeEnv,
  deleteSavedQuery,
  downloadBulkIssuesCsv,
  downloadTableCsv,
  downloadTableXlsx,
  downloadTemplateCsv,
  evaluateExpr,
  evaluatePredicate,
  hasLintErrors,
  HELD_ORDERS_STACK,
  lintStackSpec,
  loadSavedQueries,
  loadTableViewPrefs,
  mutationCheckpointTokenOf,
  parseStackSpec,
  readBulkLedgerAsync,
  readMutationCheckpointAsync,
  readPath,
  resetTableViewPrefs,
  resolveBulkLedgerAsync,
  SAMPLE_STACKS,
  saveFilterQuery,
  saveTableViewPrefs,
  StackSession,
  type EvalContext,
  type ExportFilePayload,
  type KeyValueStorage,
  type StackRuntimeEnv,
  type StackSpec,
  type StackStorage,
} from './core.ts'

const ctx: EvalContext = {
  state: {
    branch: '00030',
    qty: 12,
    orders: [{ doco: '1001' }, { doco: '1002' }],
    emptyText: '   ',
  },
  user: { userId: 'BAUSER', userName: 'Alex', environment: 'JDV920' },
  item: { F4201_DOCO: '1001', F4201_HOLD: 'C1' },
  lastResponse: { jde__status: 'SUCCESS' },
}

describe('zero-dependency expression & predicate evaluator', () => {
  it('blocks prototype traversal in readPath', () => {
    expect(readPath({ a: 1 }, '__proto__.polluted')).toBeUndefined()
    expect(readPath({ a: 1 }, 'constructor.name')).toBeUndefined()
    expect(readPath({ a: { b: '00030' } }, 'a.b')).toBe('00030')
  })

  it('evaluates state, user, item, template, count, and conditional expressions', () => {
    expect(evaluateExpr({ $state: 'branch' }, ctx)).toBe('00030')
    expect(evaluateExpr({ $user: 'userId' }, ctx)).toBe('BAUSER')
    expect(evaluateExpr({ $item: 'F4201_DOCO' }, ctx)).toBe('1001')
    expect(evaluateExpr({ $count: 'orders' }, ctx)).toBe(2)
    expect(
      evaluateExpr(
        { $template: 'Order {{item.F4201_DOCO}} in {{state.branch}} by {{user.userId}}' },
        ctx,
      ),
    ).toBe('Order 1001 in 00030 by BAUSER')
    expect(
      evaluateExpr(
        {
          $cond: { op: 'gt', left: { $state: 'qty' }, right: 10 },
          whenTrue: 'Bulk',
          whenFalse: 'Single',
        },
        ctx,
      ),
    ).toBe('Bulk')
  })

  it('evaluates predicates including empty, in, contains, and boolean combinators', () => {
    expect(evaluatePredicate({ op: 'empty', value: { $state: 'emptyText' } }, ctx)).toBe(true)
    expect(evaluatePredicate({ op: 'nonEmpty', value: { $state: 'branch' } }, ctx)).toBe(true)
    expect(
      evaluatePredicate({ op: 'in', value: { $item: 'F4201_HOLD' }, list: ['C1', 'M1'] }, ctx),
    ).toBe(true)
    expect(
      evaluatePredicate(
        {
          op: 'and',
          clauses: [
            { op: 'contains', left: { $state: 'branch' }, right: '30' },
            { op: 'not', clause: { op: 'eq', left: { $state: 'qty' }, right: 0 } },
          ],
        },
        ctx,
      ),
    ).toBe(true)
  })
})

describe('classifyJdeOutcome', () => {
  it('classifies clean replies as success', () => {
    expect(
      classifyJdeOutcome({ jde__status: 'SUCCESS', jde__simpleMessage: 'Released' }),
    ).toMatchObject({
      status: 'success',
      message: 'Released',
    })
  })

  it('classifies ERROR replies as failure', () => {
    expect(classifyJdeOutcome({ status: 'ERROR', message: 'Invalid branch plant' })).toMatchObject({
      status: 'failure',
      message: 'Invalid branch plant',
    })
  })

  it('classifies WARNING and non-SUCCESS jde__status as unknown (unconfirmed)', () => {
    expect(
      classifyJdeOutcome({ status: 'WARNING', message: 'Continue on error triggered' }),
    ).toMatchObject({ status: 'unknown' })
    expect(classifyJdeOutcome({ jde__status: 'PARTIAL' })).toMatchObject({ status: 'unknown' })
    expect(classifyJdeOutcome(undefined)).toMatchObject({ status: 'unknown' })
  })
})

describe('StackSpec validation, linter, and starter generator', () => {
  it('validates and lints every built-in sample stack cleanly', () => {
    for (const sample of SAMPLE_STACKS) {
      expect(parseStackSpec(sample).ok).toBe(true)
      expect(lintStackSpec(sample)).toEqual([])
    }
  })

  it('rejects a mutation orchestration wired into card.onEnter', () => {
    const unsafe: StackSpec = {
      ...HELD_ORDERS_STACK,
      cards: [
        {
          ...HELD_ORDERS_STACK.cards[0]!,
          onEnter: [{ type: 'callOrchestration', binding: 'releaseHold', inputs: {} }],
        },
        HELD_ORDERS_STACK.cards[1]!,
      ],
    }
    const findings = lintStackSpec(unsafe)
    expect(hasLintErrors(findings)).toBe(true)
    expect(findings.some((finding) => finding.code === 'MUTATION_ON_ENTER')).toBe(true)
  })

  it('warns when a mutation has no confirmation prompt and errors on bad doc links', () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'bad', title: 'Bad', docUrl: 'javascript:alert(1)' },
      orchestrations: {
        write: { name: 'ORCH_WRITE', label: 'Write', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: {},
      initialCard: 'only',
      cards: [
        {
          id: 'only',
          title: 'Only',
          blocks: [
            {
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'go',
                  label: 'Write record',
                  actions: [{ type: 'callOrchestration', binding: 'write', inputs: {} }],
                },
              ],
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(spec)
    expect(findings.map((finding) => finding.code)).toContain('INVALID_LINK')
    expect(findings.map((finding) => finding.code)).toContain('MUTATION_WITHOUT_CONFIRM')
  })

  it('generates a preflight-clean starter stack from a /discover.ais orchestration', () => {
    const stack = createStarterStack({
      name: 'JDE_ORCH_UPDATE_METER',
      description: 'Updates equipment meter readings.',
      inputFormat: 'JDE Standard',
      inputs: [
        { name: 'EquipmentNumber', type: 'String' },
        { name: 'NewMeter', type: 'Numeric' },
      ],
    })
    expect(parseStackSpec(stack).ok).toBe(true)
    expect(lintStackSpec(stack)).toEqual([])
    expect(stack.orchestrations.main?.name).toBe('JDE_ORCH_UPDATE_METER')
    expect(stack.orchestrations.main?.declaredInputs).toEqual([
      { name: 'EquipmentNumber', type: 'String' },
      { name: 'NewMeter', type: 'Numeric' },
    ])
    const section = stack.cards[0]?.blocks[0]
    const form = section?.kind === 'section' ? section.blocks[0] : undefined
    expect(form?.kind === 'form' ? form.fields.map((f) => f.kind) : []).toEqual(['text', 'number'])
  })

  it('reports UNKNOWN_ORCHESTRATION when an action references an undeclared orchestration binding', () => {
    const broken: StackSpec = {
      ...HELD_ORDERS_STACK,
      orchestrations: {},
    }
    const findings = lintStackSpec(broken)
    expect(findings.some((f) => f.severity === 'error' && f.code === 'UNKNOWN_ORCHESTRATION')).toBe(
      true,
    )
  })

  it('blocks prototype-chain lookups and forbidden segments in readPath', () => {
    const inherited = Object.create({ secret: 'from-proto' }) as Record<string, unknown>
    expect(readPath(inherited, 'secret')).toBeUndefined()
    expect(readPath({ a: 1 }, 'toString')).toBeUndefined()
    const ownProto: Record<string, unknown> = {}
    Object.defineProperty(ownProto, '__proto__', {
      value: { leaked: true },
      enumerable: true,
    })
    expect(readPath(ownProto, '__proto__.leaked')).toBeUndefined()
    expect(readPath({ constructor: { leaked: true } }, 'constructor.leaked')).toBeUndefined()
  })

  it('wires discovered required inputs, outputs, Continue-on-Error, and file flags in starter Stacks and lint', () => {
    const stack = createStarterStack({
      name: 'JDE_ORCH_INVOICE_UPLOAD',
      description: 'Uploads an AP invoice PDF.',
      inputFormat: 'JDE Standard',
      containsContinueOnError: true,
      fileInputs: true,
      fileInputsRequired: true,
      fileOutputs: false,
      inputs: [
        { name: 'Supplier_AN8', type: 'Numeric', required: true },
        { name: 'Invoice_Note', type: 'String', required: false },
      ],
      outputs: [{ name: 'Voucher_Number', type: 'Numeric' }],
    })
    expect(parseStackSpec(stack).ok).toBe(true)
    expect(lintStackSpec(stack)).toEqual([])
    expect(stack.orchestrations.main?.containsContinueOnError).toBe(true)
    expect(stack.orchestrations.main?.fileInputsRequired).toBe(true)
    expect(stack.orchestrations.main?.declaredOutputs).toEqual([
      { name: 'Voucher_Number', type: 'Numeric' },
    ])
    const blocks = stack.cards[0]?.blocks ?? []
    expect(blocks.some((b) => b.kind === 'banner' && b.id === 'continue-on-error-note')).toBe(true)
    expect(blocks.some((b) => b.kind === 'banner' && b.id === 'file-transfer-note')).toBe(true)
    expect(blocks.some((b) => b.kind === 'facts' && b.id === 'discovered-outputs')).toBe(true)
    const section = blocks.find((b) => b.kind === 'section')
    const form = section?.kind === 'section' ? section.blocks[0] : undefined
    expect(form?.kind === 'form' ? form.fields.map((f) => Boolean(f.required)) : []).toEqual([
      true,
      false,
    ])

    // Removing a required input from the call action should trigger MISSING_REQUIRED_INPUT.
    const missingRequired: StackSpec = {
      ...stack,
      cards: [
        {
          ...stack.cards[0]!,
          blocks: [
            {
              kind: 'actions',
              id: 'test-actions',
              buttons: [
                {
                  id: 'go',
                  label: 'Run',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'main',
                      inputs: { Invoice_Note: 'hello' },
                      confirm: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    expect(lintStackSpec(missingRequired).some((f) => f.code === 'MISSING_REQUIRED_INPUT')).toBe(
      true,
    )
  })

  it('evaluates extended $user profile fields from getUserInfo()', () => {
    const ctx = {
      state: {},
      user: {
        userId: 'JDOE',
        role: 'FIN_MGR',
        addressNumber: '4242',
        locale: 'en_US',
        servicePack: '9.2.26.2',
      },
    }
    expect(evaluateExpr({ $user: 'addressNumber' }, ctx)).toBe('4242')
    expect(evaluateExpr({ $user: 'role' }, ctx)).toBe('FIN_MGR')
    expect(evaluateExpr({ $user: 'servicePack' }, ctx)).toBe('9.2.26.2')
    expect(evaluateExpr({ $template: 'AN8={{user.addressNumber}} ({{user.role}})' }, ctx)).toBe(
      'AN8=4242 (FIN_MGR)',
    )
  })

  it('applies /jargon.ais Data Dictionary labels and validates Pass 2 native shell actions', () => {
    const labeled = applyJargonLabelsToColumns(
      [
        { key: 'F4201_DOCO', label: 'Doco', sample: '240118', format: 'text' },
        { key: 'F4201_OTOT', label: 'Otot', sample: '100', format: 'currency' },
      ],
      { DOCO: 'Order Number', OTOT: 'Order Total' },
    )
    expect(labeled.map((c) => c.label)).toEqual(['Order Number', 'Order Total'])

    const badShellSpec: StackSpec = {
      ...HELD_ORDERS_STACK,
      cards: [
        {
          id: 'c1',
          title: 'Test',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'b1',
                  label: 'Run Bad UBE',
                  actions: [{ type: 'openE1Ube', ubeId: 'bad ube!' }],
                },
                {
                  id: 'b2',
                  label: 'Bad Fast Path',
                  actions: [{ type: 'openFastPath', command: 'WSJ;rm' }],
                },
              ],
            },
          ],
        },
      ],
      initialCard: 'c1',
    }
    const findings = lintStackSpec(badShellSpec)
    expect(findings.filter((f) => f.code === 'INVALID_E1_APP')).toHaveLength(2)
  })

  it('hydrates CafeOne interconnects, UDCs, live Watchlist/Widget metrics, cursor pagination, and shell actions in StackSession', async () => {
    const ubes: unknown[] = []
    const fastPaths: string[] = []
    let msgCenter = 0
    let syncedReports = 0
    const closeGuards: boolean[] = []

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'pass2-stack', title: 'Pass 2 Stack' },
      cafeOneParams: { orderFilter: '1' },
      orchestrations: {
        browse: {
          name: 'DATASERVICE_F4201',
          label: 'Browse F4201',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'fs_DATABROWSE_F4201.data.gridData.rowset',
          dataService: { targetName: 'F4201', targetType: 'table', maxPageSize: 1 },
        },
      },
      initialState: { orderFilter: '', holdCode: '', rows: [] },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'metrics',
              id: 'm1',
              items: [
                {
                  id: 'wl1',
                  label: 'Held Orders',
                  rowsPath: 'rows',
                  aggregate: 'count',
                  watchlistId: 'WL_HELD',
                },
                {
                  id: 'wgt1',
                  label: 'Open SO',
                  rowsPath: 'rows',
                  aggregate: 'count',
                  widgetId: 'WGT_SO',
                },
              ],
            },
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'hc',
                  kind: 'select',
                  label: 'Hold Code',
                  stateKey: 'holdCode',
                  udc: { sy: '42', rt: 'HC' },
                },
              ],
              actions: [],
            },
          ],
        },
      ],
    }

    const session = new StackSession(() => {})
    const emails: unknown[] = []
    const invites: unknown[] = []
    const e1 = {
      user: { userId: 'JDOE', environment: 'JDV920' },
      readCafeOneInterconnect: (key: string) => (key === '1' ? '240118' : undefined),
      runUbe: (req: unknown) => {
        ubes.push(req)
        return true
      },
      syncRecentReports: () => {
        syncedReports += 1
        return true
      },
      openFastPath: (cmd: string) => {
        fastPaths.push(cmd)
        return true
      },
      openMessageCenter: () => {
        msgCenter += 1
        return true
      },
      sendE1Email: (req: unknown) => {
        emails.push(req)
        return true
      },
      sendE1MeetingInvite: (req: unknown) => {
        invites.push(req)
        return true
      },
      setCloseGuard: (allow: boolean) => closeGuards.push(allow),
      client: {
        async invoke() {
          return {}
        },
        async callAISService(service: string, payload: unknown) {
          if (
            service === '/dataservice.ais' &&
            (payload as Record<string, unknown>).targetName === 'F0005'
          ) {
            return {
              fs_DATABROWSE_F0005: {
                data: { gridData: { rowset: [{ F0005_KY: 'C1', F0005_DL01: 'Credit Hold' }] } },
              },
            }
          }
          if (service === '/dataservice.ais') {
            return {
              fs_DATABROWSE_F4201: {
                data: { gridData: { rowset: [{ F4201_DOCO: '240118' }] } },
                links: [{ rel: 'next', href: '/jderest/v2/dataservice/next?stackId=1' }],
              },
            }
          }
          if (service === '/dataservice/next.ais') {
            return {
              fs_DATABROWSE_F4201: {
                data: { gridData: { rowset: [{ F4201_DOCO: '240145' }] } },
              },
            }
          }
          if (service === '/watchlist.ais') {
            return { records: 9, warningThreshold: 5, criticalThreshold: 10 }
          }
          if (service === '/widget.ais') {
            return { value: 77 }
          }
          return {}
        },
      },
    }

    session.sync(spec, e1)
    expect(session.snapshot.state.orderFilter).toBe('240118')
    session.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))
    expect(session.snapshot.state.__udc_42_HC).toEqual([{ value: 'C1', label: 'C1 — Credit Hold' }])
    expect(session.snapshot.state.__wl_wl1).toMatchObject({ count: 9, status: 'warning' })
    expect(session.snapshot.state.__wgt_wgt1).toBe(77)

    await session.runActions([
      { type: 'callOrchestration', binding: 'browse', inputs: {}, targetStateKey: 'rows' },
    ])
    expect(session.hasMoreRows('rows')).toBe(true)
    expect(await session.loadMoreRows('rows')).toBe(true)
    expect(session.hasMoreRows('rows')).toBe(false)
    expect(session.snapshot.state.rows).toEqual([
      { F4201_DOCO: '240118' },
      { F4201_DOCO: '240145' },
    ])

    await session.runActions([
      { type: 'openE1Ube', ubeId: 'R014021', version: 'XJDE0001', syncRecent: true },
      { type: 'openFastPath', command: 'WSJ' },
      { type: 'openMessageCenter' },
      {
        type: 'sendE1Email',
        formTitle: { $template: 'Order {{orderFilter}}' },
        parameterizedURL: { $template: 'https://jde.example/jde/E1Menu.maf?order={{orderFilter}}' },
        recipients: 'buyer@example.com',
        mailtoInNewWindow: true,
      },
      {
        type: 'sendE1MeetingInvite',
        formTitle: { $template: 'Review {{orderFilter}}' },
        parameterizedURL: { $template: 'https://jde.example/jde/E1Menu.maf?order={{orderFilter}}' },
        recipients: 'planner@example.com',
      },
    ])
    expect(ubes).toHaveLength(1)
    expect(syncedReports).toBe(1)
    expect(fastPaths).toEqual(['WSJ'])
    expect(msgCenter).toBe(1)
    expect(emails).toEqual([
      {
        formTitle: 'Order 240118',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?order=240118',
        recipients: 'buyer@example.com',
        showParameterizedURL: undefined,
        mailtoInNewWindow: true,
      },
    ])
    expect(invites).toEqual([
      {
        formTitle: 'Review 240118',
        parameterizedURL: 'https://jde.example/jde/E1Menu.maf?order=240118',
        recipients: 'planner@example.com',
        showParameterizedURL: undefined,
        useThunderbird: undefined,
      },
    ])
    expect(closeGuards).toEqual([])
    session.dispose()
  })
})

describe('platform-neutral Phase 1 adapters (async storage, saved queries, file export)', () => {
  function createAsyncMemoryStorage() {
    const map = new Map<string, string>()
    const log: string[] = []
    const storage: StackStorage = {
      async getItem(key) {
        await Promise.resolve()
        log.push(`get:${key}`)
        return map.get(key) ?? null
      },
      async setItem(key, value) {
        await Promise.resolve()
        log.push(`set:${key}`)
        map.set(key, value)
      },
      async removeItem(key) {
        await Promise.resolve()
        log.push(`del:${key}`)
        map.delete(key)
      },
    }
    return { map, log, storage }
  }

  function createSyncMemoryStorage(): KeyValueStorage {
    const map = new Map<string, string>()
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value)
      },
      removeItem: (key) => {
        map.delete(key)
      },
    }
  }

  it('awaits durable async mutation checkpoints before dispatching and recovers on next session', async () => {
    const { log, storage } = createAsyncMemoryStorage()
    const env: StackRuntimeEnv = {
      ...defaultStackRuntimeEnv('android-handheld'),
      storage: () => storage,
      locks: () => undefined,
      mutationDurability: 'accept-best-effort',
    }
    const events: string[] = []
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'async-checkpoint-test', title: 'Async Checkpoint' },
      orchestrations: {
        postReceipt: {
          name: 'ORCH_POST_RECEIPT',
          label: 'Post Receipt',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: { orderNo: '00042' },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, {
      user: { userId: 'OP1' },
      client: {
        async invoke() {
          const persisted = await readMutationCheckpointAsync(spec.meta.id, env)
          events.push(persisted?.status === 'pending' ? 'checkpoint-ready' : 'missing')
          return { jde__status: 'ERROR', message: 'Validation failed in JDE' }
        },
      },
    })
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { ORDER: { $state: 'orderNo' } },
      },
    ])
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(events).toEqual(['checkpoint-ready'])
    expect(log.some((entry) => entry.startsWith('set:v2|mutation-checkpoint|'))).toBe(true)
    expect(await readMutationCheckpointAsync(spec.meta.id, env)).toBeUndefined()
    session.dispose()

    // Simulate a killed Android process leaving an in-flight legacy v0.1.0 checkpoint in SQLite
    // BEFORE the next session opens the store (one-shot legacy migration under scope lock).
    const { storage: crashStorage, map: crashMap } = createAsyncMemoryStorage()
    const crashEnv: StackRuntimeEnv = {
      ...defaultStackRuntimeEnv('android-crash-recovery'),
      storage: () => crashStorage,
      locks: () => undefined,
      journalStore: undefined,
      mutationDurability: 'accept-best-effort',
    }
    const legacyCheckpointKey = `e1-stacks.mutation-checkpoint.${spec.meta.id}`
    await crashStorage.setItem(
      legacyCheckpointKey,
      JSON.stringify({
        specId: spec.meta.id,
        bindingKey: 'postReceipt',
        orchestration: 'ORCH_POST_RECEIPT',
        label: 'Post Receipt',
        inputsSummary: 'ORDER=00042',
        status: 'in-flight',
        message: 'Waiting for EnterpriseOne to confirm this update.',
        updatedAt: Date.now(),
      }),
    )
    const recoveredInvoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const recovered = new StackSession(() => {}, crashEnv)
    recovered.sync(spec, {
      user: { userId: 'OP1' },
      client: { invoke: recoveredInvoke },
    })
    recovered.startCurrentCard()
    await new Promise((r) => setTimeout(r, 10))
    expect(recovered.snapshot.pendingReconcile?.orchestration).toBe('ORCH_POST_RECEIPT')
    expect(crashMap.has(legacyCheckpointKey)).toBe(false)

    // Subsequent mutations stay blocked until operator acknowledges with explicit legacy verdict & token.
    await recovered.runActions([{ type: 'callOrchestration', binding: 'postReceipt', inputs: {} }])
    expect(recoveredInvoke).not.toHaveBeenCalled()
    const recoveredToken = mutationCheckpointTokenOf(recovered.snapshot.pendingReconcile!)!
    expect(
      await recovered.acknowledgeReconcile({
        verdict: 'manual-legacy-ack',
        expectedToken: recoveredToken,
      }),
    ).toBe(true)
    expect(await readMutationCheckpointAsync(spec.meta.id, crashEnv)).toBeUndefined()
    expect(crashMap.has(legacyCheckpointKey)).toBe(false)
    expect(Array.from(crashMap.keys()).some((k) => k.startsWith('v2|mutation-checkpoint|'))).toBe(
      false,
    )
    recovered.dispose()
  })

  it('persists and recovers bulk ledgers over async storage', async () => {
    const { storage } = createAsyncMemoryStorage()
    const env: StackRuntimeEnv = {
      ...defaultStackRuntimeEnv('android-bulk'),
      storage: () => storage,
      locks: () => undefined,
      mutationDurability: 'accept-best-effort',
    }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'async-bulk-test', title: 'Async Bulk' },
      orchestrations: {
        release: { name: 'ORCH_REL', label: 'Release', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    let done!: () => void
    const settled = new Promise<void>((resolve) => {
      done = resolve
    })
    const session = new StackSession(() => {
      if (session.snapshot.recoveredBulk !== undefined) {
        done()
      }
    }, env)
    session.sync(spec, {
      user: { userId: 'OP1' },
      client: { invoke: async () => ({ status: 'WARNING', message: 'Check order' }) },
    })
    session.runBulkAction(
      { label: 'Release', binding: 'release', inputs: { ID: { $item: 'id' } } },
      [{ id: '1' }],
    )
    await settled
    const ledger = await readBulkLedgerAsync(spec.meta.id, env)
    expect(ledger?.status).toBe('uncertain')
    session.dispose()
    const token = ledger ? bulkLedgerTokenOf(ledger) : undefined
    expect(token).toBeDefined()
    await resolveBulkLedgerAsync({ ledger: ledger!, verdict: 'absent', env })
    expect(await readBulkLedgerAsync(spec.meta.id, env)).toBeUndefined()
  })

  it('supports injected storage for saved queries and table view prefs without window.localStorage', () => {
    const storage = createSyncMemoryStorage()
    saveTableViewPrefs('op1', 'orders', { compact: true, hiddenKeys: ['KCOO'] }, storage)
    expect(loadTableViewPrefs('op1', 'orders', storage)).toEqual({
      compact: true,
      hiddenKeys: ['KCOO'],
    })
    resetTableViewPrefs('op1', 'orders', storage)
    expect(loadTableViewPrefs('op1', 'orders', storage).compact).toBe(false)

    const saved = saveFilterQuery({
      userId: 'op1',
      formKey: 'search',
      name: 'Branch 30',
      values: { mcu: '30' },
      isDefault: true,
      storage,
    })
    expect(saved).toHaveLength(1)
    expect(loadSavedQueries('op1', 'search', storage)[0]?.name).toBe('Branch 30')
    expect(deleteSavedQuery('op1', 'search', saved[0]!.id, storage)).toEqual([])
  })

  it('routes CSV, template, XLSX, and bulk issue exports through an injected FileExportHandler', async () => {
    const delivered: ExportFilePayload[] = []
    const handler = (payload: ExportFilePayload) => {
      delivered.push(payload)
    }
    downloadTemplateCsv('PO Receipts', ['DOCO', 'LITM'], handler)
    downloadTableCsv('Orders', [{ key: 'id', label: 'Order' }], [{ id: '00123' }], handler)
    await downloadTableXlsx('Orders', [{ key: 'id', label: 'Order' }], [{ id: '00123' }], handler)
    downloadBulkIssuesCsv(
      'Release',
      [{ rowIndex: 0, row: { id: '00123' }, status: 'failure', message: 'Hold active' }],
      handler,
    )
    expect(delivered.map((p) => p.filename)).toEqual([
      'po-receipts-template.csv',
      expect.stringMatching(/^orders-\d{4}-\d{2}-\d{2}\.csv$/),
      expect.stringMatching(/^orders-\d{4}-\d{2}-\d{2}\.xlsx$/),
      expect.stringMatching(/^release-issues-\d{4}-\d{2}-\d{2}\.csv$/),
    ])
    expect(delivered[2]?.data).toBeInstanceOf(Uint8Array)
  })
})
