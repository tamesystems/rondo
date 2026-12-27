import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildEffectCommitment,
  buildSessionExecutionEnvelope,
  bulkLedgerDestinationScopeKey,
  compileOrchestrationWriteIntent,
  computeRoleSetHash,
  computeSpecDigest,
  createEntitlementSnapshot,
  createPreparedDispatchUnit,
  createStackHostController,
  createStackMutationJournalStore,
  dispatchPreparedMutation,
  effectScopeKey,
  evaluateExpr,
  evaluatePredicate,
  executeIntent,
  generateEd25519SigningKeyPair,
  HELD_ORDERS_STACK,
  isReadOnlyAisServiceCall,
  isStackEntitled,
  publishJdeStackSpec,
  readBulkLedgerAsync,
  recoverProjectedRunsAsync,
  StackSession,
  type StackSpec,
  type TableBulkActionSpec,
} from './core.ts'
import { decideApproval } from './approval-decision.ts'
import { sameOperatingContext } from './host-controller.ts'
import {
  findBlockingScopeClaimAsync,
  matchesDestinationIdentity,
} from './mutation-checkpoint-journal.ts'
import {
  collectConfirmationFacts,
  hasHostAuthoritySnapshotChanged,
  hostAuthorityFingerprint,
  refreshApprovalPolicyContext,
  unwrapRootOrchestrationClient,
} from './session-types.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

describe('Codex P1 & P2 Closure — Stacks Runtime, Auth, WYSIWYS, Key Lifecycle & Exact Eval', () => {
  it('P1 #1: switchBranchPlant re-mints EntitlementSnapshot at new epoch and sameOperatingContext detects snapshot diffs', () => {
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPY920', role: 'BUYER' },
      client: { invoke: vi.fn(async () => ({})) },
    }
    const ctrl = createStackHostController({
      mode: 'baked',
      enterpriseOne: e1,
      operatingContext: {
        branchPlant: 'M30',
        authorizedBranches: [
          { code: 'M30', label: 'M30' },
          { code: 'M40', label: 'M40' },
        ],
        entitlements: ['PO_APPROVAL'],
      },
    })

    const initial = ctrl.getSnapshot().operatingContext
    expect(initial?.scopeEpoch).toBe(1)
    expect(isStackEntitled(['PO_APPROVAL'], initial)).toBe(true)

    const switched = ctrl.switchBranchPlant('M40')
    expect(switched).toBe(true)
    const afterSwitch = ctrl.getSnapshot().operatingContext
    expect(afterSwitch?.branchPlant).toBe('M40')
    expect(afterSwitch?.scopeEpoch).toBe(2)
    expect(afterSwitch?.entitlementSnapshot?.epoch).toBe(2)
    expect(isStackEntitled(['PO_APPROVAL'], afterSwitch)).toBe(true)

    // sameOperatingContext detects snapshot-only differences.
    expect(
      sameOperatingContext(afterSwitch, {
        ...afterSwitch,
        entitlementSnapshot: createEntitlementSnapshot({
          epoch: 2,
          identityKey: afterSwitch?.entitlementSnapshot?.identityKey ?? '',
          entitlements: ['OTHER_ENTITLEMENT'],
        }),
      }),
    ).toBe(false)
  })

  it('P1 #1b: role-only reauth clears entitlements and bumps scopeEpoch; branch-only reauth bumps scopeEpoch', () => {
    const client = { invoke: vi.fn(async () => ({})) }
    const ctrl = createStackHostController({
      mode: 'baked',
      enterpriseOne: {
        user: { userId: 'OP1', environment: 'JPY920', role: 'BUYER' },
        client,
      },
      operatingContext: {
        branchPlant: 'M40',
        authorizedBranches: [
          { code: 'M30', label: 'M30' },
          { code: 'M40', label: 'M40' },
        ],
        entitlements: ['PO_APPROVAL'],
      },
    })

    // Same user+env reauth with role change clears entitlements and bumps scopeEpoch.
    ctrl.completeReauth({
      user: { userId: 'OP1', environment: 'JPY920', role: 'VIEWER' },
      client,
    })
    const afterRoleReauth = ctrl.getSnapshot().operatingContext
    expect(afterRoleReauth?.scopeEpoch).toBe(2)
    expect(afterRoleReauth?.entitlements).toBeUndefined()
    expect(isStackEntitled(['PO_APPROVAL'], afterRoleReauth)).toBe(false)

    // Re-entitle, then branch-only reauth bumps scopeEpoch and re-mints snapshot.
    ctrl.setOperatingContext({
      branchPlant: 'M40',
      authorizedBranches: [
        { code: 'M30', label: 'M30' },
        { code: 'M40', label: 'M40' },
      ],
      entitlements: ['PO_APPROVAL'],
    })
    const beforeBranchEpoch = ctrl.getSnapshot().operatingContext?.scopeEpoch ?? 0
    ctrl.completeReauth(
      { user: { userId: 'OP1', environment: 'JPY920', role: 'VIEWER' }, client },
      { branchPlant: 'M30', entitlements: ['PO_APPROVAL'] },
    )
    const afterBranchReauth = ctrl.getSnapshot().operatingContext
    expect(afterBranchReauth?.branchPlant).toBe('M30')
    expect(afterBranchReauth?.scopeEpoch).toBe(beforeBranchEpoch + 1)
    expect(afterBranchReauth?.entitlementSnapshot?.epoch).toBe(beforeBranchEpoch + 1)
  })

  it('P1 #2: bulk row pre-claim PEP evaluates bulk.approvalAmountExpr per row instead of detail-view selectedVoucher', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', rowsUpdated: 1 }))
    const bulkAction: TableBulkActionSpec = {
      label: 'Approve selected',
      binding: 'approveVoucher',
      inputs: { doc: '{{item.doc}}' },
      approvalPolicyId: 'voucherApproval',
      approvalAmountExpr: '{{item.grossAmount}}',
    }
    const spec: StackSpec = {
      version: 1,
      initialCard: 'main',
      meta: { id: 'bulk-pep-override', title: 'Bulk PEP Override' },
      orchestrations: {
        approveVoucher: {
          name: 'ORCH_APPROVE_VOUCHER',
          label: 'Approve Voucher',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      approvals: {
        voucherApproval: {
          label: 'Voucher Approval',
          approveBinding: 'approveVoucher',
          amountExpr: '{{state.selectedVoucher.grossAmount}}',
          tiers: [
            { id: 'clerk', label: 'Clerk', role: 'AP_CLERK', maxAmount: 1000 },
            { id: 'director', label: 'Director', role: 'AP_DIRECTOR', maxAmount: 50000 },
          ],
          approveInputs: { doc: '{{state.selectedVoucher.doc}}' },
        },
      },
      initialState: {
        selectedVoucher: { doc: 'V-SMALL', grossAmount: 100 },
        vouchers: [{ doc: 'V-BIG', grossAmount: 15000 }],
      },
      cards: [
        {
          id: 'main',
          title: 'Vouchers',
          blocks: [
            {
              kind: 'table',
              id: 'vouchers-table',
              title: 'Vouchers',
              rowsPath: 'vouchers',
              columns: [{ key: 'doc', label: 'Doc' }],
              bulkAction,
            },
          ],
        },
      ],
    }

    const env = createMemoryStackRuntimeEnv('https://ais.local/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const session = new StackSession(() => {}, env)
    session.sync(
      spec,
      {
        user: { userId: 'CLERK1', environment: 'JDV920', role: 'AP_CLERK' },
        client: { invoke },
      },
      undefined,
      ['AP_CLERK'],
    )

    // Even though selectedVoucher.grossAmount is $100 (within AP_CLERK's $1,000 limit),
    // the bulk row is $15,000 — bulk.approvalAmountExpr must block dispatch!
    session.runBulkAction(bulkAction, [{ doc: 'V-BIG', grossAmount: 15000 }])
    await new Promise((r) => setTimeout(r, 30))

    expect(invoke).not.toHaveBeenCalled()
  })

  it('P1 #3: EffectCommitment binds targetIdentity and collectConfirmationFacts discloses arrays and overflow count', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPY920', role: 'BUYER' },
      targetIdentity: 'https://ais-prod-b.example.com/jderest',
      client: { invoke },
    }
    const intent = compileOrchestrationWriteIntent('ORCH_APPROVE_PO', { orderNumber: '45001' })
    const baseAuthority = {
      origin: 'https://ais-py-a.example.com',
      environment: 'JPY920',
      targetIdentity: 'https://ais-py-a.example.com/jderest',
      branchPlant: 'M30',
      userId: 'OP1',
      roleSetHash: computeRoleSetHash(['BUYER']),
      specDigest: computeSpecDigest(HELD_ORDERS_STACK),
      destination: 'ORCH_APPROVE_PO',
      canonicalPayload: { orderNumber: '45001' },
    }
    const committed = buildEffectCommitment({
      ...baseAuthority,
      title: 'Approve PO 45001',
    })

    const store = createMemoryJournalStore({ durability: 'strict' })
    let caughtError: unknown
    await runDurableEffect({
      store,
      scopeKey: 'p1-3-target-drift',
      attemptId: 'att-target-drift',
      payload: { intent },
      terminal: 'release',
      dispatch: async (attempt) => {
        try {
          await executeIntent(attempt, {
            e1,
            expectedKind: 'orchestration',
            effectMode: 'live',
            commitment: committed,
            currentAuthority: {
              ...baseAuthority,
              targetIdentity: 'https://ais-prod-b.example.com/jderest',
            },
          })
          return { outcome: 'confirmed', output: 'unexpected' }
        } catch (error) {
          caughtError = error
          return { outcome: 'rejected', dispatch: 'not-sent', error }
        }
      },
    })
    expect(caughtError).toBeInstanceOf(JdeConfigurationError)
    expect(invoke).not.toHaveBeenCalled()

    const facts = collectConfirmationFacts({
      f1: 'a',
      f2: 'b',
      f3: 'c',
      f4: 'd',
      f5: 'e',
      f6: 'f',
      f7: 'g',
      f8: 'h',
      f9: 'i',
      f10: 'j',
      f11: 'k',
      lines: [{ sku: 'A' }, { sku: 'B' }, { sku: 'C' }],
      meta: { warehouse: 'M30', priority: 1 },
    })
    expect(facts).toHaveLength(13)
    expect(facts).toContainEqual({
      key: 'lines',
      value: '3 row(s): {sku=A}; {sku=B}; {sku=C}',
    })
    expect(facts).toContainEqual({ key: 'meta', value: '{warehouse=M30, priority=1}' })

    const compactFacts = collectConfirmationFacts({
      orderNumber: '45001',
      lines: [{ sku: 'A' }, { sku: 'B' }, { sku: 'C' }],
      meta: { warehouse: 'M30', priority: 1 },
    })
    expect(compactFacts).toContainEqual({
      key: 'lines',
      value: '3 row(s): {sku=A}; {sku=B}; {sku=C}',
    })
    expect(compactFacts).toContainEqual({ key: 'meta', value: '{warehouse=M30, priority=1}' })
  })

  it('P1 #4: Classic Pages openE1Ube obeys live entitlement preflight before invoking JAS runUbe', async () => {
    const runUbe = vi.fn(() => true)
    const spec: StackSpec = {
      version: 1,
      initialState: {},
      initialCard: 'main',
      meta: {
        id: 'ube-preflight-test',
        title: 'UBE Preflight',
        requiredEntitlements: ['UBE_RUNNER'],
      },
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const env = createMemoryStackRuntimeEnv('https://ais.local/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const session = new StackSession(() => {}, env)
    session.sync(spec, {
      user: { userId: 'OP1', environment: 'JPD920', role: 'BUYER' },
      client: { invoke: vi.fn(async () => ({})) },
      runUbe,
    })
    session.setOperatingContext({
      branchPlant: 'M30',
      entitlements: ['OTHER_ENTITLEMENT'],
    })

    await session.runActions([{ type: 'openE1Ube', ubeId: 'R43500', version: 'XJDE0001' }])
    expect(runUbe).not.toHaveBeenCalled()
  })

  it('P1 #6: publishJdeStackSpec refuses signing with retired or revoked Ed25519 keys', async () => {
    const kp = generateEd25519SigningKeyPair()
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = {
      user: { userId: 'ADMIN', environment: 'JPY920', role: '*ALL' },
      client: { invoke },
    }
    const envelope = buildSessionExecutionEnvelope({
      spec: HELD_ORDERS_STACK,
      enterpriseOne: e1,
      environment: 'JPY920',
      role: '*ALL',
      targetIdentity: 'ais://py',
    })

    const res = await publishJdeStackSpec({ invoke }, HELD_ORDERS_STACK, {
      category: 'Operations',
      role: '*ALL',
      environment: 'JPY920',
      status: 'published',
      version: '1.0.1',
      reviewedLiveText: null,
      expectedEnvelope: envelope,
      currentEnvelope: envelope,
      journalStore: createMemoryJournalStore(),
      signing: { keyId: 'retired-key', privateKeyHex: kp.privateKeyHex },
      verifyOptions: {
        publicKeys: { 'retired-key': kp.publicKeyHex },
        keyStates: {
          'retired-key': { state: 'retired' },
        },
      },
    })

    expect(res.status).toBe('failure')
    expect(res.message).toMatch(/retired/i)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('P1 #9: exact evaluator preserves precision past Number.MAX_SAFE_INTEGER in arithmetic and predicates', () => {
    const ctx = {
      state: { base: '9007199254740992' },
      row: {},
      user: { userId: 'OP1' },
    }
    const sum = evaluateExpr({ $math: { op: 'add', left: { $state: 'base' }, right: 1 } }, ctx)
    expect(sum).toBe('9007199254740993')
    expect(
      evaluatePredicate(
        {
          op: 'gt',
          left: { $math: { op: 'add', left: { $state: 'base' }, right: 1 } },
          right: { $state: 'base' },
        },
        ctx,
      ),
    ).toBe(true)
    expect(
      evaluatePredicate(
        {
          op: 'eq',
          left: { $math: { op: 'add', left: { $state: 'base' }, right: 1 } },
          right: '9007199254740993',
        },
        ctx,
      ),
    ).toBe(true)
    // Exact division preserves precision past MAX_SAFE_INTEGER and exact tier comparisons refuse 25000.000000000001 <= 25000.
    expect(evaluateExpr({ $math: { op: 'div', left: '9007199254740993', right: 1 } }, ctx)).toBe(
      '9007199254740993',
    )
    const tierOutcome = decideApproval({
      tiers: [
        { id: 'buyer', label: 'Buyer', role: 'BUYER', maxAmount: 25_000 },
        { id: 'director', label: 'Director', role: 'FIN_DIRECTOR' },
      ],
      amountValue: '25000.000000000001',
      operatorRoles: ['BUYER'],
      submittedAtMs: undefined,
      nowMs: Date.now(),
    })
    expect(tierOutcome.requiredTier?.id).toBe('director')
    expect(tierOutcome.authorized).toBe(false)

    // P2 #1: Form Service read-only classifier rejects mutating DoAction even when formServiceAction is 'R'.
    expect(
      isReadOnlyAisServiceCall('/formservice.ais', {
        formName: 'P4310_W4310A',
        formServiceAction: 'R',
        formActions: [{ command: 'DoAction', controlID: '12' }],
      }),
    ).toBe(false)
    expect(
      isReadOnlyAisServiceCall('/formservice.ais', {
        formName: 'P4310_W4310A',
        formServiceAction: 'R',
        formActions: [{ command: 'SetControlValue', controlID: '14', value: '45001' }],
      }),
    ).toBe(true)
  })

  it('P2 #1: bidirectional catalog <-> runtime blocking works across branch-scoped runtime and branchless catalog claims', async () => {
    const env = createMemoryStackRuntimeEnv('https://ais-py.example.com/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const store = createStackMutationJournalStore(env)
    const jdeEnv = 'JPY920'
    const target = 'https://ais-py.example.com/jderest'
    const stackId = 'po-approval'

    const catalogScope = effectScopeKey(
      'mutation-checkpoint',
      { stackId },
      'catalog',
      jdeEnv,
      target,
    )
    const runtimeScope = effectScopeKey(
      'mutation-checkpoint',
      { stackId, branchPlant: 'M30' },
      jdeEnv,
      'OP1',
      target,
      'ORCH_APPROVE_PO',
    )

    // Direction A: active branchless catalog claim with bare URL blocks branch-scoped runtime scan using ais: URL.
    await runDurableEffect({
      store,
      scopeKey: catalogScope,
      attemptId: 'att-cat-1',
      payload: {
        executionEnvelope: { environment: jdeEnv, targetIdentity: target },
      },
      allowBestEffortMutations: true,
      terminal: 'retain',
      clock: env.now,
      dispatch: async () => ({ outcome: 'uncertain', message: 'Catalog publish uncertain' }),
    })
    const blockedRuntime = await findBlockingScopeClaimAsync(
      store,
      { stackId, branchPlant: 'M30' },
      runtimeScope,
      { environment: jdeEnv, targetIdentity: `ais:${target}/` },
    )
    expect(blockedRuntime?.scopeKey).toBe(catalogScope)

    // Direction B: separate store with branch-scoped runtime claim blocks branchless catalog scan.
    const env2 = createMemoryStackRuntimeEnv('https://ais-py.example.com/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const store2 = createStackMutationJournalStore(env2)
    await runDurableEffect({
      store: store2,
      scopeKey: runtimeScope,
      attemptId: 'att-run-1',
      payload: {
        executionEnvelope: { environment: jdeEnv, targetIdentity: target },
      },
      allowBestEffortMutations: true,
      terminal: 'retain',
      clock: env2.now,
      dispatch: async () => ({ outcome: 'uncertain', message: 'Runtime write uncertain' }),
    })
    const blockedCatalog = await findBlockingScopeClaimAsync(store2, { stackId }, catalogScope, {
      environment: jdeEnv,
      targetIdentity: target,
      includeAnyBranchPlant: true,
    })
    expect(blockedCatalog?.scopeKey).toBe(runtimeScope)
  })

  it('Round 2 P0-1: bulk approval blocks self-approval and missing-requester rows even when selectedVoucher has a different requester', async () => {
    const sent: unknown[] = []
    const bulkSodSpec: StackSpec = {
      ...HELD_ORDERS_STACK,
      meta: { id: 'bulk-sod-test', title: 'Bulk SoD Test' },
      approvals: {
        voucherApproval: {
          label: 'AP Voucher Approval',
          amountExpr: { $state: 'selectedVoucher.F0411_AG' },
          requesterExpr: { $state: 'selectedVoucher.F0411_TORG' },
          requireRequesterForSod: true,
          approveBinding: 'decideVoucher',
          rejectBinding: 'decideVoucher',
          approveInputs: { Decision: 'APPROVE' },
          rejectInputs: { Decision: 'REJECT' },
          tiers: [{ id: 't1', label: 'Analyst', role: 'AP_ANALYST', maxAmount: 5000 }],
        },
      },
      orchestrations: {
        decideVoucher: {
          name: 'ORCH_DECIDE_VOUCHER',
          label: 'Decide Voucher',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {
        selectedVoucher: { F0411_DOC: '999', F0411_AG: 100, F0411_TORG: 'OTHER_REQUESTER' },
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const env = createMemoryStackRuntimeEnv('https://ais-py.example.com/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const session = new StackSession(() => undefined, env)
    const e1: EnterpriseOne = {
      user: { userId: 'OP_ANALYST', environment: 'JPY920', role: 'AP_ANALYST' },
      client: {
        invoke: async (_n, payload) => {
          sent.push(payload)
          return { ok: true }
        },
      },
    }
    session.sync(bulkSodSpec, e1, undefined, ['AP_ANALYST'])
    const bulk: TableBulkActionSpec = {
      label: 'Approve Selected Vouchers',
      binding: 'decideVoucher',
      approvalPolicyId: 'voucherApproval',
      approvalAmountExpr: { $item: 'F0411_AG' },
      approvalRequesterExpr: { $item: 'F0411_TORG' },
      inputs: {
        VoucherNumber: { $item: 'F0411_DOC' },
        RequesterUserId: { $item: 'F0411_TORG' },
        Decision: 'APPROVE',
      },
    }
    // Row 1 belongs to OP_ANALYST (self-approval!) while selectedVoucher belongs to OTHER_REQUESTER.
    session.runBulkAction(bulk, [{ F0411_DOC: '101', F0411_AG: 500, F0411_TORG: 'OP_ANALYST' }])
    await new Promise((r) => setTimeout(r, 20))
    expect(sent).toHaveLength(0)
    expect(session.snapshot.notice?.guidance).toMatch(/self-approval/i)

    // Row 2 is missing F0411_TORG — must fail closed instead of borrowing selectedVoucher.F0411_TORG!
    session.runBulkAction(bulk, [{ F0411_DOC: '102', F0411_AG: 500 }])
    await new Promise((r) => setTimeout(r, 20))
    expect(sent).toHaveLength(0)
    expect(session.snapshot.notice?.guidance).toMatch(/requester/i)
  })

  it('Round 2 P1-1: shared approve/reject binding cross-checks Decision payload and refreshes at dispatch', async () => {
    let liveAmount = 40_000
    let mutationCalls = 0
    const refreshSpec: StackSpec = {
      ...HELD_ORDERS_STACK,
      meta: { id: 'po-refresh-test', title: 'PO Refresh Test' },
      approvals: {
        poPolicy: {
          label: 'PO Policy',
          amountExpr: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'eq',
                left: { $item: 'OrderNumber' },
                right: { $state: 'selectedOrder' },
              },
              field: 'OrderTotal',
            },
          },
          requesterExpr: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'eq',
                left: { $item: 'OrderNumber' },
                right: { $state: 'selectedOrder' },
              },
              field: 'RequesterUserId',
            },
          },
          requireRequesterForSod: true,
          requireReasonOnReject: true,
          reasonStateKey: 'remark',
          refreshBeforeDecision: {
            binding: 'loadPending',
            targetStateKey: 'pendingApprovals',
          },
          approveBinding: 'decidePo',
          rejectBinding: 'decidePo',
          approveInputs: { OrderNumber: { $state: 'selectedOrder' }, Decision: 'APPROVE' },
          rejectInputs: { OrderNumber: { $state: 'selectedOrder' }, Decision: 'REJECT' },
          tiers: [
            { id: 'buyer', label: 'Buyer', maxAmount: 25_000, role: 'BUYER_APPROVER' },
            { id: 'director', label: 'Director', role: 'FIN_DIRECTOR' },
          ],
        },
      },
      orchestrations: {
        loadPending: {
          name: 'ORCH_LOAD_PENDING',
          label: 'Load Pending',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        decidePo: {
          name: 'ORCH_DECIDE_PO',
          label: 'Decide PO',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {
        selectedOrder: '45099',
        remark: '',
        // Tampered/stale client state claims $1,000, while live server holds $40,000!
        pendingApprovals: [{ OrderNumber: '45099', OrderTotal: 1_000, RequesterUserId: 'REQ_1' }],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const env = createMemoryStackRuntimeEnv('https://ais-py.example.com/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const session = new StackSession(() => undefined, env)
    const e1: EnterpriseOne = {
      user: { userId: 'BUYER1', environment: 'JPY920', role: 'BUYER_APPROVER' },
      client: {
        invoke: async (name) => {
          if (name === 'ORCH_LOAD_PENDING') {
            return {
              rows: [{ OrderNumber: '45099', OrderTotal: liveAmount, RequesterUserId: 'REQ_1' }],
            }
          }
          mutationCalls += 1
          return { ok: true }
        },
      },
    }
    session.sync(refreshSpec, e1, undefined, ['BUYER_APPROVER'])

    // Direct call with stale $1,000 in state: dispatch refreshes live $40,000 and blocks BUYER_APPROVER!
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'decidePo',
        approvalDecision: 'approve',
        inputs: { OrderNumber: '45099', Decision: 'APPROVE' },
      },
    ])
    expect(mutationCalls).toBe(0)
    expect(session.snapshot.notice?.guidance).toMatch(/FIN_DIRECTOR|denied/i)

    // Contradictory decision flag (approve flag with REJECT payload) is refused even for $1,000!
    liveAmount = 1_000
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'decidePo',
        approvalDecision: 'approve',
        inputs: { OrderNumber: '45099', Decision: 'REJECT' },
      },
    ])
    expect(mutationCalls).toBe(0)
    expect(session.snapshot.notice?.guidance).toMatch(/contradicts/i)

    // Shared binding with missing Decision payload is refused instead of defaulting to approve!
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'decidePo',
        inputs: { OrderNumber: '45099' },
      },
    ])
    expect(mutationCalls).toBe(0)
    expect(session.snapshot.notice?.guidance).toMatch(/Decision|authorized approve or reject/i)
  })

  it('Round 2 P0-4 & P1-3: production publish requires pinned publicKeys + allowedEnvironments, and rollback binds verified archive SHA-256', async () => {
    const keys = generateEd25519SigningKeyPair()
    const env = createMemoryStackRuntimeEnv('https://ais-pd.example.com/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const invoke = vi.fn(async () => ({ status: 'ok' }))
    // Missing verifyOptions.publicKeys on JPD920 must fail closed!
    const unpinned = await publishJdeStackSpec({ invoke }, HELD_ORDERS_STACK, {
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JPD920',
      signing: { privateKeyHex: keys.privateKeyHex, keyId: 'k-prod' },
      reviewedLiveText: null,
      env,
    })
    expect(unpinned.status).toBe('failure')
    expect(unpinned.message).toMatch(/pinned Ed25519 trust manifest/i)
    expect(invoke).not.toHaveBeenCalled()

    // Disallowed environment in manifest must fail closed before writing!
    const wrongEnv = await publishJdeStackSpec({ invoke }, HELD_ORDERS_STACK, {
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JPD920',
      signing: { privateKeyHex: keys.privateKeyHex, keyId: 'k-prod' },
      verifyOptions: {
        publicKeys: { 'k-prod': keys.publicKeyHex },
        allowedEnvironments: ['JPY920'],
      },
      reviewedLiveText: null,
      env,
    })
    expect(wrongEnv.status).toBe('failure')
    expect(wrongEnv.message).toMatch(/does not allow publishing to environment/i)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('Round 2 P1-2: JAS default targetIdentity fails closed against explicit AIS destination claims', async () => {
    const env = createMemoryStackRuntimeEnv('https://ais-pd.example.com/jderest', {
      effectMode: 'live',
      mutationDurability: 'accept-best-effort',
    })
    const store = createStackMutationJournalStore(env)
    const jasScope = effectScopeKey(
      'mutation-checkpoint',
      { stackId: 'stack-jas' },
      'JPD920',
      'u',
      'default',
      'b',
    )
    const catalogScope = effectScopeKey(
      'mutation-checkpoint',
      { stackId: 'stack-jas' },
      'catalog',
      'JPD920',
      'ais:https://ais-pd.example.com',
    )
    await runDurableEffect({
      store,
      scopeKey: jasScope,
      attemptId: 'att-jas-1',
      payload: { executionEnvelope: { environment: 'JPD920', targetIdentity: 'default' } },
      allowBestEffortMutations: true,
      terminal: 'retain',
      clock: env.now,
      dispatch: async () => ({ outcome: 'uncertain', message: 'JAS write uncertain' }),
    })
    const blocked = await findBlockingScopeClaimAsync(
      store,
      { stackId: 'stack-jas' },
      catalogScope,
      {
        environment: 'JPD920',
        targetIdentity: 'ais:https://ais-pd.example.com',
        includeAnyBranchPlant: true,
      },
    )
    expect(blocked?.scopeKey).toBe(jasScope)
  })

  it('Round 3 P1-2 & P1-5: cross-channel JAS/AIS matches conservatively, mutable host role updates trigger epoch change, and reauth detects roles-only changes', () => {
    // JAS web origin vs direct AIS URL in same environment matches conservatively (fail-closed)
    expect(
      matchesDestinationIdentity(
        { environment: 'JPD920', targetIdentity: 'jas:https://jde-web.corp.example' },
        { environment: 'JPD920', targetIdentity: 'ais:https://ais.corp.example' },
      ),
    ).toBe(true)
    // Distinct direct AIS endpoints remain strictly isolated
    expect(
      matchesDestinationIdentity(
        { environment: 'JPD920', targetIdentity: 'ais:https://ais-east.corp.example' },
        { environment: 'JPD920', targetIdentity: 'ais:https://ais-west.corp.example' },
      ),
    ).toBe(false)

    // In-place user role mutation on a reused EnterpriseOne object still trips snapshot change detection
    const mutableUser = { userId: 'OP1', environment: 'JPY920', role: 'BUYER', roles: ['BUYER'] }
    const reusedHost: EnterpriseOne = {
      get user() {
        return mutableUser
      },
      client: { invoke: vi.fn(async () => ({})) },
    }
    const fp1 = hostAuthorityFingerprint(reusedHost)
    const root1 = unwrapRootOrchestrationClient(reusedHost.client)
    mutableUser.roles = ['VIEWER']
    expect(hasHostAuthoritySnapshotChanged(fp1, root1, reusedHost, undefined, undefined)).toBe(true)

    // HostController.completeReauth detects user.roles-only changes (same primary role)
    const ctrl = createStackHostController({
      mode: 'baked',
      enterpriseOne: {
        user: { userId: 'OP1', environment: 'JPY920', role: '*ALL', roles: ['BUYER'] },
        client: { invoke: vi.fn(async () => ({})) },
      },
      operatingContext: { entitlements: ['PO_APPROVAL'] },
    })
    const epochBefore = ctrl.getSnapshot().operatingContext?.scopeEpoch ?? 0
    ctrl.completeReauth({
      user: { userId: 'OP1', environment: 'JPY920', role: '*ALL', roles: ['VIEWER'] },
      client: { invoke: vi.fn(async () => ({})) },
    })
    expect(ctrl.getSnapshot().operatingContext?.scopeEpoch).toBe(epochBefore + 1)
    expect(ctrl.getSnapshot().operatingContext?.entitlements).toBeUndefined()
  })

  it('Round 4 P1-1: refreshApprovalPolicyContext rejects mismatched order inputs when actionInputs is undefined', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'po-bind-test', title: 'PO Bind Test' },
      initialCard: 'main',
      initialState: {
        selectedOrderNumber: '1001',
        selectedOrderType: 'OP',
        pendingApprovals: [],
      },
      approvals: {
        poPolicy: {
          label: 'PO Policy',
          amountExpr: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'eq',
                left: { $item: 'OrderNumber' },
                right: { $state: 'selectedOrderNumber' },
              },
              field: 'OrderTotal',
            },
          },
          requesterExpr: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'eq',
                left: { $item: 'OrderNumber' },
                right: { $state: 'selectedOrderNumber' },
              },
              field: 'RequesterUserId',
            },
          },
          requireRequesterForSod: true,
          refreshBeforeDecision: {
            binding: 'loadOrders',
            targetStateKey: 'pendingApprovals',
          },
          tiers: [{ id: 'buyer', label: 'Buyer', maxAmount: 1000, role: 'BUYER' }],
          approveBinding: 'decidePo',
          approveInputs: {
            OrderNumber: { $state: 'selectedOrderNumber' },
            OrderType: { $state: 'selectedOrderType' },
            Decision: 'APPROVE',
          },
        },
      },
      orchestrations: {
        loadOrders: {
          name: 'ORCH_LOAD_PO',
          label: 'Load POs',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        decidePo: {
          name: 'ORCH_DECIDE_PO',
          label: 'Decide PO',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'BUYER1', environment: 'JDV920', role: 'BUYER' },
      client: {
        invoke: vi.fn(async () => ({
          rows: [
            { OrderNumber: '1001', OrderType: 'OP', OrderTotal: 40, RequesterUserId: 'OTHER' },
            { OrderNumber: '9999', OrderType: 'OP', OrderTotal: 60000, RequesterUserId: 'BUYER1' },
          ],
        })),
      },
    }
    // Caller submits OrderNumber=9999 while session selected OrderNumber=1001 -> must fail closed!
    const mismatch = await refreshApprovalPolicyContext({
      e1,
      spec,
      bindingKey: 'decidePo',
      actionInputs: undefined,
      currentResolvedInputs: { OrderNumber: '9999', OrderType: 'OP', Decision: 'APPROVE' },
      hasCommitment: false,
      baseCtx: {
        state: { selectedOrderNumber: '1001', selectedOrderType: 'OP', pendingApprovals: [] },
        user: e1.user,
      },
      isCurrent: () => true,
      onRefreshedState: () => undefined,
    })
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) {
      expect(mismatch.reason).toContain('OrderNumber')
    }

    // Matching order succeeds cleanly
    const matched = await refreshApprovalPolicyContext({
      e1,
      spec,
      bindingKey: 'decidePo',
      actionInputs: undefined,
      currentResolvedInputs: { OrderNumber: '1001', OrderType: 'OP', Decision: 'APPROVE' },
      hasCommitment: false,
      baseCtx: {
        state: { selectedOrderNumber: '1001', selectedOrderType: 'OP', pendingApprovals: [] },
        user: e1.user,
      },
      isCurrent: () => true,
      onRefreshedState: () => undefined,
    })
    expect(matched.ok).toBe(true)
  })

  it('Round 4 P1-2: readBulkLedgerAsync and StackSession isolate bulk ledgers across destinations', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const envA = {
      ...createMemoryStackRuntimeEnv('ais:https://ais-east.example.com', {
        effectMode: 'live',
      }),
      journalStore: store,
    }
    const envB = {
      ...createMemoryStackRuntimeEnv('ais:https://ais-west.example.com', {
        effectMode: 'live',
      }),
      journalStore: store,
    }
    const keyA = bulkLedgerDestinationScopeKey(HELD_ORDERS_STACK.meta.id, {
      environment: 'JPD920',
      userId: 'OP1',
      targetIdentity: 'ais:https://ais-east.example.com',
    })
    await runDurableEffect({
      store,
      scopeKey: keyA,
      attemptId: 'bulk-att-a',
      payload: {
        ownerId: 'tab-a',
        specId: HELD_ORDERS_STACK.meta.id,
        label: 'East batch',
        total: 1,
        completed: 0,
        succeeded: 0,
        failed: 0,
        executionEnvelope: {
          schemaVersion: 2,
          environment: 'JPD920',
          userId: 'OP1',
          branchPlant: '*NONE',
          targetIdentity: 'ais:https://ais-east.example.com',
          specId: HELD_ORDERS_STACK.meta.id,
          specVersion: '1',
        },
      },
      terminal: 'retain',
      clock: envA.now,
      dispatch: async () => ({ outcome: 'uncertain', message: 'East batch uncertain' }),
    })

    expect(
      await readBulkLedgerAsync(HELD_ORDERS_STACK.meta.id, envA, {
        environment: 'JPD920',
        targetIdentity: 'ais:https://ais-east.example.com',
      }),
    ).toBeDefined()
    expect(
      await readBulkLedgerAsync(HELD_ORDERS_STACK.meta.id, envB, {
        environment: 'JPD920',
        targetIdentity: 'ais:https://ais-west.example.com',
      }),
    ).toBeUndefined()

    const sessionB = new StackSession(() => undefined, envB)
    sessionB.sync(HELD_ORDERS_STACK, {
      user: { userId: 'OP1', environment: 'JPD920' },
      targetIdentity: 'ais:https://ais-west.example.com',
      client: { invoke: vi.fn(async () => ({ jde__status: 'SUCCESS' })) },
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(sessionB.snapshot.recoveredBulk).toBeUndefined()
    sessionB.dispose()
  })

  it('Round 4 P1-5: confirmed transaction enforces reviewed step commitment and refuses if state drifts before confirm', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', {
        effectMode: 'live',
      }),
      journalStore: store,
    }
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const txSpec: StackSpec = {
      version: 1,
      meta: { id: 'tx-wysiwys', title: 'TX WYSIWYS' },
      initialCard: 'main',
      initialState: { orderNo: '1001' },
      orchestrations: {
        postOrder: {
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        postTx: {
          label: 'Post Order TX',
          confirmTitle: 'Confirm Post',
          confirmMessage: 'Post order?',
          steps: [
            {
              id: 'step1',
              label: 'Post',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(() => undefined, env)
    session.sync(txSpec, {
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
      targetIdentity: 'ais:https://dv.example.com',
      client: { invoke },
    })
    await new Promise((resolve) => setTimeout(resolve, 25))

    await session.runActions([{ type: 'runTransaction', transactionId: 'postTx', confirm: true }])
    const pending = session.snapshot.pendingConfirm
    expect(pending).toBeDefined()

    // Mutate state AFTER operator opened confirmation modal showing OrderNo=1001
    session.setState('orderNo', '9999')
    pending?.onConfirm()
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(invoke).not.toHaveBeenCalled()

    // Round 5 P0-2: Persisted run plan retains reviewedStepCommitments so Resume from Step
    // still refuses a mismatched commitment instead of minting a fresh one.
    const { persistNewRunPlanAsync } = await import('./run-store.ts')
    const { buildPersistedRunPlan } = await import('./run-plan.ts')
    const { buildTransactionExecutionEnvelope } = await import('./execution-envelope.ts')
    const { buildSessionEffectCommitment } = await import('./session-types.ts')
    const tx = txSpec.transactions?.['postTx']
    expect(tx).toBeDefined()
    if (tx !== undefined) {
      const e1 = {
        user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
        targetIdentity: 'ais:https://dv.example.com',
        client: { invoke },
      }
      const envl = buildSessionExecutionEnvelope({
        spec: txSpec,
        enterpriseOne: e1,
        targetIdentity: 'ais:https://dv.example.com',
      })
      const txEnv = buildTransactionExecutionEnvelope({
        envelope: envl,
        spec: txSpec,
        transactionId: 'postTx',
        transaction: tx,
      })
      const mismatchedCommitment = buildSessionEffectCommitment({
        spec: txSpec,
        environment: 'JDV920',
        targetIdentity: 'ais:https://dv.example.com',
        userId: 'OP1',
        roles: ['BUYER'],
        destination: 'ORCH_POST_ORDER',
        canonicalPayload: { OrderNo: '1001' },
        title: 'Post Order',
        now: env.now(),
      })
      const plan = buildPersistedRunPlan({
        runId: 'tx-resume-commit-check',
        transactionId: 'postTx',
        initialStatus: 'running',
        executionEnvelope: txEnv,
        spec: txSpec,
        transaction: tx,
        evalContext: { state: { orderNo: '9999' }, user: e1.user, roles: ['BUYER'] },
        reviewedStepCommitments: { step1: mismatchedCommitment },
        now: env.now(),
      })
      await persistNewRunPlanAsync(plan, env)
      const session2 = new StackSession(() => undefined, env)
      session2.sync(txSpec, e1)
      session2.startCurrentCard()
      await vi.waitFor(() => {
        expect(
          session2.snapshot.journalRuns.find((r) => r.runId === 'tx-resume-commit-check'),
        ).toBeDefined()
      })
      const paused = session2.snapshot.journalRuns.find((r) => r.runId === 'tx-resume-commit-check')
      expect(paused?.status).toBe('paused_failed')
      if (paused !== undefined) {
        const resumed = await session2.resumeJournalRun(paused.runId)
        expect(resumed?.status).toBe('paused_failed')
        expect(invoke).not.toHaveBeenCalled()
      }
      session2.dispose()

      // Round 6 P0-2: A VALID persisted reviewedStepCommitment survives JSON serialization and
      // succeeds cleanly on Resume from Step (does not false-fail WeakSet identity check!).
      const { compileBindingWriteIntent } = await import('./invoke-binding.ts')
      const { extractIntentCommitmentPayload } = await import('./session-types.ts')
      const postBinding = txSpec.orchestrations['postOrder']
      expect(postBinding?.mode).toBe('mutation')
      if (postBinding?.mode !== 'mutation') {
        throw new Error('Expected mutation binding')
      }
      const validIntent = compileBindingWriteIntent(postBinding, { OrderNo: '1001' })
      const validCommitment = buildSessionEffectCommitment({
        spec: txSpec,
        environment: 'JDV920',
        targetIdentity: 'ais:https://dv.example.com',
        userId: 'OP1',
        roles: ['BUYER'],
        destination: 'ORCH_POST_ORDER',
        canonicalPayload: extractIntentCommitmentPayload(validIntent),
        title: 'Post Order',
        now: env.now(),
      })
      const validPlan = buildPersistedRunPlan({
        runId: 'tx-resume-valid-commit',
        transactionId: 'postTx',
        initialStatus: 'running',
        executionEnvelope: txEnv,
        spec: txSpec,
        transaction: tx,
        evalContext: { state: { orderNo: '1001' }, user: e1.user, roles: ['BUYER'] },
        reviewedStepCommitments: { step1: validCommitment },
        now: env.now(),
      })
      await persistNewRunPlanAsync(validPlan, env)
      const session3 = new StackSession(() => undefined, env)
      session3.sync(txSpec, e1)
      session3.startCurrentCard()
      await vi.waitFor(() => {
        expect(
          session3.snapshot.journalRuns.find((r) => r.runId === 'tx-resume-valid-commit'),
        ).toBeDefined()
      })
      const resumedValid = await session3.resumeJournalRun('tx-resume-valid-commit')
      expect(resumedValid?.status).toBe('completed')
      expect(invoke).toHaveBeenCalledTimes(1)
      session3.dispose()
    }
    session.dispose()
  })

  it('Round 7 P0-2: forged or stripped persisted transaction commitments fail closed on Resume', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', { effectMode: 'live' }),
      journalStore: store,
      now: () => 1_760_000_000_000,
    }
    const invoke = vi.fn(async () => ({ ok: true }))
    const txSpec: StackSpec = {
      version: 1,
      meta: { id: 'tx-tamper-check', title: 'TX Tamper Check' },
      initialCard: 'main',
      initialState: { orderNo: '1001' },
      orchestrations: {
        postOrder: {
          mode: 'mutation',
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        postTx: {
          label: 'Post Order TX',
          confirmMessage: 'Confirm post?',
          steps: [
            {
              id: 'step1',
              label: 'Post Order',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1 = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
      targetIdentity: 'ais:https://dv.example.com',
      client: { invoke },
    }
    const tx = txSpec.transactions!['postTx']!
    const postBinding = txSpec.orchestrations['postOrder']
    expect(postBinding?.mode).toBe('mutation')
    if (postBinding?.mode !== 'mutation') {
      throw new Error('Expected mutation binding')
    }
    const { persistNewRunPlanAsync } = await import('./run-store.ts')
    const { buildPersistedRunPlan, runPlanScopeKey } = await import('./run-plan.ts')
    const { buildTransactionExecutionEnvelope } = await import('./execution-envelope.ts')
    const { buildSessionEffectCommitment, extractIntentCommitmentPayload } =
      await import('./session-types.ts')
    const { compileBindingWriteIntent } = await import('./invoke-binding.ts')
    const { computeEffectCommitmentDigest, rehydratePersistedEffectCommitment } =
      await import('./effect-commitment.ts')
    const { createStackMutationJournalStore, getJournalIndexRecord, putJournalIndexRecord } =
      await import('./mutation-checkpoint-journal.ts')

    const validIntent = compileBindingWriteIntent(postBinding, { OrderNo: '1001' })
    const validCommitment = buildSessionEffectCommitment({
      spec: txSpec,
      environment: 'JDV920',
      targetIdentity: 'ais:https://dv.example.com',
      userId: 'OP1',
      roles: ['BUYER'],
      destination: 'ORCH_POST_ORDER',
      canonicalPayload: extractIntentCommitmentPayload(validIntent),
      title: 'Post Order',
      now: env.now(),
    })

    // Coherently forged commitment (recomputed digest for altered payload) must fail rehydration.
    const forgedAuthority = { ...validCommitment.authority, canonicalPayload: { OrderNo: '7777' } }
    const forgedCommitment = {
      digest: computeEffectCommitmentDigest(forgedAuthority),
      authority: forgedAuthority,
      display: validCommitment.display,
      createdAt: validCommitment.createdAt,
    }
    expect(rehydratePersistedEffectCommitment(forgedCommitment)).toBeUndefined()

    // Stripping reviewedStepCommitments and altering frozenInputs in storage must fail closed.
    const envl = buildSessionExecutionEnvelope({
      spec: txSpec,
      enterpriseOne: e1,
      targetIdentity: 'ais:https://dv.example.com',
    })
    const txEnv = buildTransactionExecutionEnvelope({
      envelope: envl,
      spec: txSpec,
      transactionId: 'postTx',
      transaction: tx,
    })
    const strippedPlan = buildPersistedRunPlan({
      runId: 'tx-resume-stripped-commit',
      transactionId: 'postTx',
      initialStatus: 'running',
      executionEnvelope: txEnv,
      spec: txSpec,
      transaction: tx,
      evalContext: { state: { orderNo: '1001' }, user: e1.user, roles: ['BUYER'] },
      reviewedStepCommitments: { step1: validCommitment },
      now: env.now(),
    })
    await persistNewRunPlanAsync(strippedPlan, env)
    const planKey = runPlanScopeKey(txSpec.meta.id, 'tx-resume-stripped-commit')
    const jStore = createStackMutationJournalStore(env)
    const savedEntry = await getJournalIndexRecord(jStore, planKey)
    expect(savedEntry?.status).toBe('ok')
    if (savedEntry?.status === 'ok') {
      const tampered: Record<string, unknown> = {
        ...(savedEntry.value as Record<string, unknown>),
        frozenInputs: { state: { orderNo: '7777' }, user: e1.user, roles: ['BUYER'] },
      }
      delete tampered['reviewedStepCommitments']
      await putJournalIndexRecord({
        store: jStore,
        scopeKey: planKey,
        payload: tampered,
        ifMatch: savedEntry.revision,
      })
    }
    const session4 = new StackSession(() => undefined, env)
    session4.sync(txSpec, e1)
    session4.startCurrentCard()
    await new Promise((resolve) => setTimeout(resolve, 40))
    const resumedTampered = await session4.resumeJournalRun('tx-resume-stripped-commit')
    expect(resumedTampered).toBeUndefined()
    expect(invoke).not.toHaveBeenCalled()
    session4.dispose()
  })

  it('Round 8 P0-1/P0-2/P1-1: post-reload reviewed plan projects cleanly, prompts WYSIWYS re-confirm instead of silent dispatch, and rejects altered step order', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', { effectMode: 'live' }),
      journalStore: store,
      now: () => 1_760_000_000_000,
    }
    const invoke = vi.fn(async () => ({ ok: true }))
    const txSpec: StackSpec = {
      version: 1,
      meta: { id: 'tx-reload-check', title: 'TX Reload Check' },
      initialCard: 'main',
      initialState: { orderNo: '2001' },
      orchestrations: {
        postOrder: {
          mode: 'mutation',
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        postTx: {
          label: 'Post Order TX',
          confirmMessage: 'Confirm post?',
          steps: [
            {
              id: 'step1',
              label: 'Post Order',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1 = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
      targetIdentity: 'ais:https://dv.example.com',
      client: { invoke },
    }
    const tx = txSpec.transactions!['postTx']!
    const { persistNewRunPlanAsync } = await import('./run-store.ts')
    const { buildPersistedRunPlan, runPlanScopeKey } = await import('./run-plan.ts')
    const { buildTransactionExecutionEnvelope } = await import('./execution-envelope.ts')
    const { computeEffectCommitmentDigest, computeRoleSetHash, computeSpecDigest } =
      await import('./effect-commitment.ts')
    const { createStackMutationJournalStore, getJournalIndexRecord, putJournalIndexRecord } =
      await import('./mutation-checkpoint-journal.ts')

    const envl = buildSessionExecutionEnvelope({
      spec: txSpec,
      enterpriseOne: e1,
      targetIdentity: 'ais:https://dv.example.com',
    })
    const txEnv = buildTransactionExecutionEnvelope({
      envelope: envl,
      spec: txSpec,
      transactionId: 'postTx',
      transaction: tx,
    })

    // Simulate a persisted plan saved before a browser reload (commitment digest is structurally
    // valid but NOT in this runtime's in-memory ISSUED_COMMITMENTS_BY_DIGEST map).
    const preReloadAuthority = {
      origin: 'same-origin',
      environment: 'JDV920',
      targetIdentity: 'ais:https://dv.example.com',
      userId: 'OP1',
      roleSetHash: computeRoleSetHash(['BUYER']),
      branchPlant: '',
      specDigest: computeSpecDigest(txSpec),
      destination: 'ORCH_POST_ORDER',
      canonicalPayload: { mode: 'inputs', inputs: [{ name: 'OrderNo', value: '2001' }] },
    }
    const preReloadCommitment = {
      digest: computeEffectCommitmentDigest(preReloadAuthority),
      authority: preReloadAuthority,
      display: {
        title: 'Post Order',
        destination: 'ORCH_POST_ORDER',
        environment: 'JDV920',
        userId: 'OP1',
        branchPlant: '',
        facts: [{ key: 'Step 1', value: 'OrderNo=2001' }],
      },
      createdAt: env.now(),
    }
    const plan = buildPersistedRunPlan({
      runId: 'tx-pre-reload-valid',
      transactionId: 'postTx',
      initialStatus: 'running',
      executionEnvelope: txEnv,
      spec: txSpec,
      transaction: tx,
      evalContext: { state: { orderNo: '2001' }, user: e1.user, roles: ['BUYER'] },
      now: env.now(),
    })
    await persistNewRunPlanAsync(plan, env)
    const jStore = createStackMutationJournalStore(env)
    const planKey = runPlanScopeKey(txSpec.meta.id, 'tx-pre-reload-valid')
    const saved = await getJournalIndexRecord(jStore, planKey)
    expect(saved?.status).toBe('ok')
    if (saved?.status === 'ok') {
      await putJournalIndexRecord({
        store: jStore,
        scopeKey: planKey,
        payload: {
          ...(saved.value as Record<string, unknown>),
          reviewRequired: true,
          reviewedStepCommitments: { step1: preReloadCommitment },
        },
        ifMatch: saved.revision,
      })
    }

    // Reloaded session projects the plan cleanly (no JournalCorruptionError!).
    const session = new StackSession(() => undefined, env)
    session.sync(txSpec, e1)
    session.startCurrentCard()
    await vi.waitFor(() => {
      expect(
        session.snapshot.journalRuns.find((r) => r.runId === 'tx-pre-reload-valid'),
      ).toBeDefined()
    })

    // Calling resumeJournalRun does NOT silently dispatch; it opens WYSIWYS confirmation.
    const beforeConfirm = await session.resumeJournalRun('tx-pre-reload-valid')
    expect(beforeConfirm).toBeUndefined()
    expect(invoke).not.toHaveBeenCalled()
    expect(session.snapshot.pendingConfirm).toBeDefined()

    // Round 9 P0-1: Dismissing/cancelling the reload confirmation MUST NOT authorize a later Resume!
    session.dismissConfirm()
    expect(session.snapshot.pendingConfirm).toBeUndefined()
    const afterCancel = await session.resumeJournalRun('tx-pre-reload-valid')
    expect(afterCancel).toBeUndefined()
    expect(invoke).not.toHaveBeenCalled()
    expect(session.snapshot.pendingConfirm).toBeDefined()

    // Confirming the WYSIWYS modal issues accepted review bound to the run and completes cleanly!
    session.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledTimes(1)
    })

    // P0-2: Altering persisted plan.steps (e.g., removing a freshness step from a 2-step tx)
    // fails closed even when executionEnvelope.planHash still matches the current spec.
    const freshnessSpec: StackSpec = {
      ...txSpec,
      meta: { id: 'tx-freshness-order', title: 'TX Freshness Order' },
      orchestrations: {
        ...txSpec.orchestrations,
        checkOrder: {
          mode: 'query',
          name: 'ORCH_CHECK_ORDER',
          label: 'Check Order',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        postTx: {
          label: 'Freshness + Post TX',
          confirmMessage: 'Confirm post?',
          steps: [
            {
              id: 'checkFresh',
              label: 'Check Freshness',
              kind: 'freshness',
              binding: 'checkOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
              stagedRowsPath: 'rows',
              keys: ['OrderNo'],
            },
            {
              id: 'step1',
              label: 'Post Order',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
            },
          ],
        },
      },
    }
    const freshTx = freshnessSpec.transactions!['postTx']!
    const freshEnvl = buildSessionExecutionEnvelope({
      spec: freshnessSpec,
      enterpriseOne: e1,
      targetIdentity: 'ais:https://dv.example.com',
    })
    const freshTxEnv = buildTransactionExecutionEnvelope({
      envelope: freshEnvl,
      spec: freshnessSpec,
      transactionId: 'postTx',
      transaction: freshTx,
    })
    const badStepsPlan = buildPersistedRunPlan({
      runId: 'tx-tampered-steps',
      transactionId: 'postTx',
      initialStatus: 'running',
      executionEnvelope: freshTxEnv,
      spec: freshnessSpec,
      transaction: freshTx,
      evalContext: { state: { orderNo: '2001' }, user: e1.user, roles: ['BUYER'] },
      now: env.now(),
    })
    await persistNewRunPlanAsync(badStepsPlan, env)
    const badKey = runPlanScopeKey(freshnessSpec.meta.id, 'tx-tampered-steps')
    const badSaved = await getJournalIndexRecord(jStore, badKey)
    expect(badSaved?.status).toBe('ok')
    if (badSaved?.status === 'ok') {
      const savedSteps = (badSaved.value as { steps: unknown[] }).steps
      await putJournalIndexRecord({
        store: jStore,
        scopeKey: badKey,
        payload: {
          ...(badSaved.value as Record<string, unknown>),
          // Drop the leading freshness step while keeping executionEnvelope.planHash intact!
          steps: savedSteps.slice(1),
        },
        ifMatch: badSaved.revision,
      })
    }
    const session2 = new StackSession(() => undefined, env)
    session2.sync(freshnessSpec, e1)
    session2.startCurrentCard()
    await vi.waitFor(() => {
      expect(
        session2.snapshot.journalRuns.find((r) => r.runId === 'tx-tampered-steps'),
      ).toBeDefined()
    })
    const resumedBadSteps = await session2.resumeJournalRun('tx-tampered-steps')
    expect(resumedBadSteps).toBeUndefined()
    expect(invoke).toHaveBeenCalledTimes(1)
    session2.dispose()
    session.dispose()
  })

  it('Round 5 P0-1 & P1-5: direct actionInputs still enforces policy binding and retain-confirmed retries rejections while retaining confirmations', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'po-direct-bind', title: 'PO Direct Bind' },
      initialCard: 'main',
      initialState: { selectedOrderNumber: '1001', pendingApprovals: [] },
      approvals: {
        poPolicy: {
          label: 'PO Policy',
          amountExpr: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'eq',
                left: { $item: 'OrderNumber' },
                right: { $state: 'selectedOrderNumber' },
              },
              field: 'OrderTotal',
            },
          },
          requesterExpr: {
            $find: {
              from: 'pendingApprovals',
              where: {
                op: 'eq',
                left: { $item: 'OrderNumber' },
                right: { $state: 'selectedOrderNumber' },
              },
              field: 'RequesterUserId',
            },
          },
          requireRequesterForSod: true,
          refreshBeforeDecision: { binding: 'loadOrders', targetStateKey: 'pendingApprovals' },
          tiers: [{ id: 'buyer', label: 'Buyer', maxAmount: 1000, role: 'BUYER' }],
          approveBinding: 'decidePo',
          approveInputs: { OrderNumber: { $state: 'selectedOrderNumber' }, Decision: 'APPROVE' },
        },
      },
      orchestrations: {
        loadOrders: {
          name: 'ORCH_LOAD_PO',
          label: 'Load POs',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        decidePo: {
          name: 'ORCH_DECIDE_PO',
          label: 'Decide PO',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'BUYER1', environment: 'JDV920', role: 'BUYER' },
      client: {
        invoke: vi.fn(async () => ({
          rows: [
            { OrderNumber: '1001', OrderTotal: 40, RequesterUserId: 'OTHER' },
            { OrderNumber: '9999', OrderTotal: 60000, RequesterUserId: 'BUYER1' },
          ],
        })),
      },
    }
    // Even with explicit hardcoded actionInputs, mismatched OrderNumber must fail closed!
    const directMismatch = await refreshApprovalPolicyContext({
      e1,
      spec,
      bindingKey: 'decidePo',
      actionInputs: { OrderNumber: '9999', Decision: 'APPROVE' },
      currentResolvedInputs: { OrderNumber: '9999', Decision: 'APPROVE' },
      hasCommitment: false,
      baseCtx: {
        state: { selectedOrderNumber: '1001', pendingApprovals: [] },
        user: e1.user,
      },
      isCurrent: () => true,
      onRefreshedState: () => undefined,
    })
    expect(directMismatch.ok).toBe(false)

    // P1-5: terminal: 'retain-confirmed' releases definitive rejection for retry, retains confirmation!
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', { effectMode: 'live' }),
      journalStore: store,
    }
    const scopeKey = effectScopeKey('mutation-checkpoint', { stackId: 'photo-test' }, 'entry-1')
    const makeUnit = () =>
      createPreparedDispatchUnit({
        specId: 'photo-test',
        scopeKey,
        bindingKey: 'upload',
        orchestration: 'F00165:GT4801',
        label: 'Upload Photo',
        inputsSummary: 'photo',
        resolvedInputs: { id: 'entry-1' },
        mappedPayload: { id: 'entry-1' },
        now: env.now(),
      })
    const rejected = await dispatchPreparedMutation({
      unit: makeUnit(),
      env,
      terminal: 'retain-confirmed',
      send: async () => ({ status: 'failure' as const }),
      classify: () => ({ status: 'failure', message: 'Fixable validation error' }),
    })
    expect(rejected.outcome).toBe('rejected')

    // Retrying same scopeKey after rejection MUST succeed cleanly!
    const confirmed = await dispatchPreparedMutation({
      unit: makeUnit(),
      env,
      terminal: 'retain-confirmed',
      send: async () => ({ status: 'success' as const }),
      classify: () => ({ status: 'success', message: 'Uploaded' }),
    })
    expect(confirmed.outcome).toBe('confirmed')

    // Attempting a 3rd send on the already-confirmed scopeKey MUST be blocked with existingStatus='confirmed'!
    const duplicate = await dispatchPreparedMutation({
      unit: makeUnit(),
      env,
      terminal: 'retain-confirmed',
      send: async () => ({ status: 'success' as const }),
      classify: () => ({ status: 'success', message: 'Duplicate' }),
    })
    expect(duplicate.outcome).toBe('blocked')

    // Round 6 P1-5: Pre-existing stale retained 'rejected' record (e.g. crash before cleanup) is
    // automatically released so subsequent retain-confirmed drain retries cleanly!
    const staleRejectScope = effectScopeKey(
      'mutation-checkpoint',
      { stackId: 'photo-test' },
      'entry-stale-reject',
    )
    const makeStaleUnit = () =>
      createPreparedDispatchUnit({
        specId: 'photo-test',
        scopeKey: staleRejectScope,
        bindingKey: 'upload',
        orchestration: 'F00165:GT4801',
        label: 'Upload Photo 2',
        inputsSummary: 'photo2',
        resolvedInputs: { id: 'entry-stale-reject' },
        mappedPayload: { id: 'entry-stale-reject' },
        now: env.now(),
      })
    const retainedReject = await dispatchPreparedMutation({
      unit: makeStaleUnit(),
      env,
      terminal: 'retain',
      send: async () => ({ status: 'failure' as const }),
      classify: () => ({ status: 'failure', message: 'Legacy retained rejection' }),
    })
    expect(retainedReject.outcome).toBe('rejected')
    const recoveredAfterReject = await dispatchPreparedMutation({
      unit: makeStaleUnit(),
      env,
      terminal: 'retain-confirmed',
      send: async () => ({ status: 'success' as const }),
      classify: () => ({ status: 'success', message: 'Uploaded on retry' }),
    })
    expect(recoveredAfterReject.outcome).toBe('confirmed')
  })

  it('Round 10 & 11 P1-1/P1-2: legacy reconfirm survives second retry and public recovery/finalizer preserve truncated runs with or without stepsDigest', async () => {
    const { persistNewRunPlanAsync } = await import('./run-store.ts')
    const { buildPersistedRunPlan, runPlanScopeKey } = await import('./run-plan.ts')
    const { buildTransactionExecutionEnvelope } = await import('./execution-envelope.ts')
    const { getJournalIndexRecord, putJournalIndexRecord } =
      await import('./mutation-checkpoint-journal.ts')
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', { effectMode: 'live' }),
      journalStore: store,
      now: () => 1_760_000_000_000,
    }

    // P1-1: Legacy plan with absent disk review fields -> 1st Resume prompts & confirms ->
    // transient server failure -> 2nd Resume does NOT strand with tamper error and succeeds!
    let failFirstTry = true
    const legacyInvoke = vi.fn(async () => {
      if (failFirstTry) {
        failFirstTry = false
        return { status: 'ERROR', message: 'Temporary JDE lock' }
      }
      return { jde__status: 'SUCCESS' }
    })
    const legacySpec: StackSpec = {
      version: 1,
      meta: { id: 'r10-legacy-retry', title: 'R10 Legacy Retry' },
      initialCard: 'main',
      initialState: { orderNo: '5001' },
      orchestrations: {
        postOrder: {
          mode: 'mutation',
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          inputFormat: 'inputs',
          confirmMessage: 'Post order?',
        },
      },
      transactions: {
        postTx: {
          label: 'Post Order TX',
          confirmMessage: 'Confirm post?',
          steps: [
            {
              id: 'step1',
              label: 'Post Order',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const legacyE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
      targetIdentity: 'ais:https://dv.example.com',
      client: { invoke: legacyInvoke },
    }
    const legacyTx = legacySpec.transactions!['postTx']!
    const legacyEnvl = buildSessionExecutionEnvelope({
      spec: legacySpec,
      enterpriseOne: legacyE1,
      targetIdentity: 'ais:https://dv.example.com',
    })
    const legacyTxEnv = buildTransactionExecutionEnvelope({
      envelope: legacyEnvl,
      spec: legacySpec,
      transactionId: 'postTx',
      transaction: legacyTx,
    })
    const legacyPlan = buildPersistedRunPlan({
      runId: 'tx-legacy-retry',
      transactionId: 'postTx',
      initialStatus: 'running',
      executionEnvelope: legacyTxEnv,
      spec: legacySpec,
      transaction: legacyTx,
      evalContext: { state: { orderNo: '5001' }, user: legacyE1.user, roles: ['BUYER'] },
      now: env.now(),
    })
    await persistNewRunPlanAsync(legacyPlan, env)

    const session = new StackSession(() => undefined, env)
    session.sync(legacySpec, legacyE1)
    session.startCurrentCard()
    await vi.waitFor(() => {
      expect(session.snapshot.journalRuns.find((r) => r.runId === 'tx-legacy-retry')).toBeDefined()
    })
    const firstTry = await session.resumeJournalRun('tx-legacy-retry')
    expect(firstTry).toBeUndefined()
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(legacyInvoke).toHaveBeenCalledTimes(1)
      expect(session.snapshot.journalRuns[0]?.status).toBe('paused_failed')
    })

    // Second retry MUST NOT strand with COMMITMENT_MISMATCH and MUST succeed cleanly!
    const secondTry = await session.resumeJournalRun('tx-legacy-retry')
    expect(secondTry?.status).toBe('completed')
    expect(legacyInvoke).toHaveBeenCalledTimes(2)
    session.dispose()

    // P1-2: Public recoverProjectedRunsAsync(scope, env) WITHOUT spec MUST NOT GC a truncated run!
    const twoStepSpec: StackSpec = {
      ...legacySpec,
      meta: { id: 'r10-truncated-public', title: 'R10 Truncated Public' },
      transactions: {
        twoStep: {
          label: 'Two Step TX',
          confirmMessage: 'Confirm two steps?',
          steps: [
            {
              id: 's1',
              label: 'Step 1',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: '1' },
            },
            {
              id: 's2',
              label: 'Step 2',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: '2' },
            },
          ],
        },
      },
    }
    const twoTx = twoStepSpec.transactions!['twoStep']!
    const twoEnvl = buildSessionExecutionEnvelope({
      spec: twoStepSpec,
      enterpriseOne: legacyE1,
      targetIdentity: 'ais:https://dv.example.com',
    })
    const twoTxEnv = buildTransactionExecutionEnvelope({
      envelope: twoEnvl,
      spec: twoStepSpec,
      transactionId: 'twoStep',
      transaction: twoTx,
    })
    const twoPlan = buildPersistedRunPlan({
      runId: 'tx-trunc-public',
      transactionId: 'twoStep',
      initialStatus: 'running',
      executionEnvelope: twoTxEnv,
      spec: twoStepSpec,
      transaction: twoTx,
      evalContext: { state: { orderNo: '5001' }, user: legacyE1.user, roles: ['BUYER'] },
      now: env.now(),
    })
    await persistNewRunPlanAsync(twoPlan, env)
    const jStore = createStackMutationJournalStore(env)
    const step1Scope = effectScopeKey('tx-step', twoStepSpec.meta.id, 'tx-trunc-public', 's1')
    await runDurableEffect({
      store: jStore,
      scopeKey: step1Scope,
      payload: { stepId: 's1' },
      terminal: 'retain',
      clock: env.now,
      dispatch: async () => ({ outcome: 'confirmed' as const, output: { ok: true } }),
    })
    const planKey = runPlanScopeKey(twoStepSpec.meta.id, 'tx-trunc-public')
    const savedPlan = await getJournalIndexRecord(jStore, planKey)
    expect(savedPlan?.status).toBe('ok')
    if (savedPlan?.status === 'ok') {
      const savedSteps = (savedPlan.value as { steps: unknown[] }).steps
      await putJournalIndexRecord({
        store: jStore,
        scopeKey: planKey,
        payload: {
          ...(savedPlan.value as Record<string, unknown>),
          // Truncate to confirmed prefix [s1] so projection without digest check looks completed!
          steps: savedSteps.slice(0, 1),
        },
        ifMatch: savedPlan.revision,
      })
    }
    const recoveredPublic = await recoverProjectedRunsAsync(twoStepSpec.meta.id, env)
    expect(recoveredPublic).toHaveLength(1)
    expect(recoveredPublic[0]?.runId).toBe('tx-trunc-public')
    expect(recoveredPublic[0]?.status).toBe('paused_failed')

    // Round 11 P1-2: Legacy head WITHOUT stepsDigest + truncated steps must ALSO be preserved
    // by spec-less recoverProjectedRunsAsync AND rejected by finalizeCompletedRunAsync!
    const { finalizeCompletedRunAsync } = await import('./run-store.ts')
    const { runHeadScopeKey } = await import('./run-plan.ts')
    const headKey = runHeadScopeKey(twoStepSpec.meta.id, 'tx-trunc-public')
    const savedHead = await getJournalIndexRecord(jStore, headKey)
    expect(savedHead?.status).toBe('ok')
    if (savedHead?.status === 'ok') {
      const { stepsDigest: _drop, ...legacyHead } = savedHead.value as Record<string, unknown>
      await putJournalIndexRecord({
        store: jStore,
        scopeKey: headKey,
        payload: legacyHead,
        ifMatch: savedHead.revision,
      })
    }
    const recoveredLegacy = await recoverProjectedRunsAsync(twoStepSpec.meta.id, env)
    expect(recoveredLegacy).toHaveLength(1)
    expect(recoveredLegacy[0]?.status).toBe('paused_failed')
    await expect(
      finalizeCompletedRunAsync(twoStepSpec.meta.id, 'tx-trunc-public', env),
    ).rejects.toThrow(/steps could not be verified/i)
  })

  it('Round 12 P1-2 & P1-3: complete legacy plan without stepsDigest finalizes cleanly on StackSession resume, and hostController distinguishes roles undefined vs []', async () => {
    const { persistNewRunPlanAsync } = await import('./run-store.ts')
    const { buildPersistedRunPlan, runHeadScopeKey } = await import('./run-plan.ts')
    const { buildTransactionExecutionEnvelope } = await import('./execution-envelope.ts')
    const { getJournalIndexRecord, putJournalIndexRecord } =
      await import('./mutation-checkpoint-journal.ts')
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', { effectMode: 'live' }),
      journalStore: store,
      now: () => 1_760_000_000_000,
    }
    const legacyInvoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const legacySpec: StackSpec = {
      version: 1,
      meta: { id: 'r12-complete-legacy', title: 'R12 Complete Legacy' },
      initialCard: 'main',
      initialState: { orderNo: '5002' },
      orchestrations: {
        postOrder: {
          mode: 'mutation',
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          inputFormat: 'inputs',
          confirmMessage: 'Post order?',
        },
      },
      transactions: {
        postTx: {
          label: 'Post Order TX',
          confirmMessage: 'Confirm post?',
          steps: [
            {
              id: 'step1',
              label: 'Post Order',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const legacyE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
      targetIdentity: 'ais:https://dv.example.com',
      client: { invoke: legacyInvoke },
    }
    const legacyTx = legacySpec.transactions!['postTx']!
    const legacyEnvl = buildSessionExecutionEnvelope({
      spec: legacySpec,
      enterpriseOne: legacyE1,
      targetIdentity: 'ais:https://dv.example.com',
    })
    const legacyTxEnv = buildTransactionExecutionEnvelope({
      envelope: legacyEnvl,
      spec: legacySpec,
      transactionId: 'postTx',
      transaction: legacyTx,
    })
    const jStore = createStackMutationJournalStore(env)
    const completeLegacyPlan = buildPersistedRunPlan({
      runId: 'tx-complete-legacy',
      transactionId: 'postTx',
      initialStatus: 'running',
      executionEnvelope: legacyTxEnv,
      spec: legacySpec,
      transaction: legacyTx,
      evalContext: { state: { orderNo: '5002' }, user: legacyE1.user, roles: ['BUYER'] },
      now: env.now(),
    })
    await persistNewRunPlanAsync(completeLegacyPlan, env)
    const completeHeadKey = runHeadScopeKey(legacySpec.meta.id, 'tx-complete-legacy')
    const completeSavedHead = await getJournalIndexRecord(jStore, completeHeadKey)
    expect(completeSavedHead?.status).toBe('ok')
    if (completeSavedHead?.status === 'ok') {
      const { stepsDigest: _drop2, ...oldHead } = completeSavedHead.value as Record<string, unknown>
      await putJournalIndexRecord({
        store: jStore,
        scopeKey: completeHeadKey,
        payload: oldHead,
        ifMatch: completeSavedHead.revision,
      })
    }
    const legacySession = new StackSession(() => undefined, env)
    legacySession.sync(legacySpec, legacyE1)
    legacySession.startCurrentCard()
    await vi.waitFor(() =>
      expect(
        legacySession.snapshot.journalRuns.find((r) => r.runId === 'tx-complete-legacy'),
      ).toBeDefined(),
    )
    await legacySession.resumeJournalRun('tx-complete-legacy')
    expect(legacySession.snapshot.pendingConfirm).toBeDefined()
    legacySession.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() =>
      expect(
        legacySession.snapshot.journalRuns.find((r) => r.runId === 'tx-complete-legacy'),
      ).toBeUndefined(),
    )
    expect(legacyInvoke).toHaveBeenCalledTimes(1)
    expect(legacySession.snapshot.notice?.headline).not.toMatch(/could not resume/i)
    legacySession.dispose()

    // Round 12 P1-3: StackHostController distinguishes user.roles undefined -> [] (clears entitlements & bumps epoch)
    const roleCtrl = createStackHostController({
      mode: 'baked',
      enterpriseOne: {
        user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
        client: { invoke: vi.fn(async () => ({})) },
      },
      operatingContext: { entitlements: ['PO_APPROVAL'] },
    })
    const epochBefore = roleCtrl.getSnapshot().scopeEpoch
    expect(roleCtrl.getSnapshot().entitlementSnapshot?.entitlements).toEqual(['PO_APPROVAL'])
    roleCtrl.completeReauth({
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER', roles: [] },
      client: { invoke: vi.fn(async () => ({})) },
    })
    expect(roleCtrl.getSnapshot().scopeEpoch).toBeGreaterThan(epochBefore)
    expect(roleCtrl.getSnapshot().entitlementSnapshot).toBeUndefined()
    roleCtrl.dispose()
  })

  it('Round 11 & 12 P0-1/P2-1: reviewed printLabel discloses unredacted ZPL, verifies commitment, and refuses unreviewed dispatch', async () => {
    const { buildPersistedRunPlan } = await import('./run-plan.ts')
    const { persistNewRunPlanAsync } = await import('./run-store.ts')
    const { buildTransactionExecutionEnvelope } = await import('./execution-envelope.ts')
    const { executeJournalRun, attachHookEffectCommitmentVerifier } =
      await import('./transaction-runner.ts')
    const legacyE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
      targetIdentity: 'ais:https://dv.example.com',
      client: { invoke: vi.fn(async () => ({ jde__status: 'SUCCESS' })) },
    }
    const printedZpls: string[] = []
    const printEnv = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', { effectMode: 'live' }),
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
      labelPrinter: {
        async printZpl(req: { readonly zpl: string; readonly copies: number }) {
          printedZpls.push(req.zpl)
          return { acknowledged: true as const, jobId: 'job-1', copies: req.copies }
        },
      },
    }
    const printSpec: StackSpec = {
      version: 1,
      meta: { id: 'r11-reviewed-print', title: 'R11 Reviewed Print' },
      initialCard: 'main',
      initialState: { lotNo: 'token=LOT-998877' },
      orchestrations: {},
      transactions: {
        printTx: {
          label: 'Print Pallet Label',
          confirmMessage: 'Confirm printing pallet label?',
          steps: [
            {
              id: 'print1',
              label: 'Print Label',
              kind: 'printLabel',
              zplTemplate: '^XA^FO20,20^FD{{state.lotNo}}^FS^XZ',
              copies: 2,
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const printSession = new StackSession(() => undefined, printEnv)
    printSession.sync(printSpec, legacyE1)
    const beforePrintConfirm = await printSession.runTransaction('printTx')
    expect(beforePrintConfirm).toBeUndefined()
    expect(printedZpls).toHaveLength(0)
    const confirmFactsText = (printSession.snapshot.pendingConfirm?.facts ?? [])
      .map((f) => `${f.key}: ${f.value}`)
      .join('\n')
    expect(confirmFactsText).toContain('token=LOT-998877')
    expect(confirmFactsText).toContain('^PQ2')
    printSession.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(printedZpls).toHaveLength(1)
    })
    expect(confirmFactsText).toContain(printedZpls[0]!)
    printSession.dispose()

    // P2-1 negative check: if the dispatch commitment verifier rejects (e.g. unreviewed/drifted ZPL),
    // executeJournalRun MUST NOT invoke labelPrinter.printZpl!
    const printTx = printSpec.transactions!['printTx']!
    const pEnvl = buildSessionExecutionEnvelope({
      spec: printSpec,
      enterpriseOne: legacyE1,
      targetIdentity: 'ais:https://dv.example.com',
    })
    const pTxEnv = buildTransactionExecutionEnvelope({
      envelope: pEnvl,
      spec: printSpec,
      transactionId: 'printTx',
      transaction: printTx,
    })
    const unreviewedPlan = buildPersistedRunPlan({
      runId: 'tx-unreviewed-print',
      transactionId: 'printTx',
      initialStatus: 'running',
      executionEnvelope: pTxEnv,
      spec: printSpec,
      transaction: printTx,
      evalContext: { state: { lotNo: 'token=LOT-998877' }, user: legacyE1.user, roles: ['BUYER'] },
      now: printEnv.now(),
    })
    await persistNewRunPlanAsync(unreviewedPlan, printEnv)
    const { projectLiveRunAsync } = await import('./run-store.ts')
    const { resolveBlobStore } = await import('./blob-store.ts')
    const projected = await projectLiveRunAsync(printSpec.meta.id, 'tx-unreviewed-print', printEnv)
    const hooks = {
      spec: printSpec,
      transaction: printTx,
      plan: unreviewedPlan,
      e1: legacyE1,
      env: printEnv,
      blobStore: resolveBlobStore(printEnv),
      getEvalContext: () => ({
        state: { lotNo: 'token=LOT-998877' },
        user: legacyE1.user,
        roles: ['BUYER'],
      }),
      invokeQueryStep: vi.fn(async () => {
        throw new Error('unused')
      }),
      invokeMutationStep: vi.fn(async () => {
        throw new Error('unused')
      }),
      onApplyTargetState: () => undefined,
      onRunUpdated: () => undefined,
    }
    attachHookEffectCommitmentVerifier(hooks, () => ({
      ok: false,
      reason: 'Print commitment missing or drifted.',
    }))
    const haltedPrint = await executeJournalRun(projected!.run, hooks)
    expect(haltedPrint.status).toBe('paused_failed')
    expect(haltedPrint.steps[0]?.message).toMatch(/print commitment missing or drifted/i)
    expect(printedZpls).toHaveLength(1)
  })

  it('Round 11 P0-1 & P1-1 follow-on: media bytes integrity + attachmentIndex, full dialog disclosure (repeatingRows/6+ forEach/7+ steps), and review pause skips onFailure', async () => {
    const { MEDIA_OBJECT_UPLOAD_SERVICE } = await import('@tamesystems/rondo-host')
    const { resolveBlobStore } = await import('./blob-store.ts')
    const store = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('ais:https://dv.example.com', { effectMode: 'live' }),
      journalStore: store,
    }
    const uploaded: { moKey: readonly string[]; bytesLen: number }[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'BUYER' },
      targetIdentity: 'ais:https://dv.example.com',
      client: {
        invoke: vi.fn(async () => ({ jde__status: 'SUCCESS', docNo: 'DOC-42' })),
        callAISService: vi.fn(async (service, payload, opts) => {
          if (service === MEDIA_OBJECT_UPLOAD_SERVICE) {
            const p = payload as { readonly moKey: readonly string[] }
            uploaded.push({ moKey: p.moKey, bytesLen: opts?.files?.[0]?.bytes.byteLength ?? 0 })
            return { sequence: uploaded.length }
          }
          return {}
        }),
      },
    }

    // P0-1a: Tampered blob bytes in storage fail closed before AIS upload!
    const goodBytes = new Uint8Array([1, 2, 3, 4])
    const mediaSpec: StackSpec = {
      version: 1,
      meta: { id: 'r11-media-tamper', title: 'R11 Media Tamper' },
      initialCard: 'main',
      initialState: {
        woKey: 'WO-100',
        photos: [
          { fileName: 'dup.jpg', mimeType: 'image/jpeg', bytes: goodBytes },
          { fileName: 'dup.jpg', mimeType: 'image/jpeg', bytes: goodBytes },
        ],
      },
      orchestrations: {},
      transactions: {
        uploadTx: {
          label: 'Upload Photos',
          confirmMessage: 'Upload both photos?',
          offlineQueueable: true,
          steps: [
            {
              id: 'up',
              label: 'Upload',
              kind: 'mediaUpload',
              structure: 'GT4801A',
              keyInputs: [{ $state: 'woKey' }],
              filesStateKey: 'photos',
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const mediaSession = new StackSession(() => undefined, env)
    mediaSession.sync(mediaSpec, e1)
    await mediaSession.runTransaction('uploadTx', { forceOfflineQueue: true })
    mediaSession.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => expect(mediaSession.snapshot.journalRuns).toHaveLength(1))
    const blobId = mediaSession.snapshot.journalRuns[0]!.blobRefs[0]!.blobId
    // Corrupt stored blob bytes directly in storage while keeping the same blobId key!
    const rawKey = `e1-stacks.blob.${blobId}`
    const memStorage = env.storage()!
    const rawBlob = await memStorage.getItem(rawKey)
    expect(rawBlob).not.toBeNull()
    const parsedBlob = JSON.parse(rawBlob!) as Record<string, unknown>
    parsedBlob['base64'] = btoa('TAMPERED-PAYLOAD')
    await memStorage.setItem(rawKey, JSON.stringify(parsedBlob))
    const tamperedSync = await mediaSession.syncQueuedTransactions()
    expect(tamperedSync[0]?.status).toBe('paused_failed')
    expect(tamperedSync[0]?.steps[0]?.message).toMatch(/do not match its reviewed content digest/i)
    expect(uploaded).toHaveLength(0)
    // Restore authentic bytes and confirm distinct attachmentIndex (0 and 1) both upload!
    await memStorage.setItem(rawKey, rawBlob!)
    expect(await resolveBlobStore(env).get(blobId)).toBeDefined()
    const cleanResume = await mediaSession.resumeJournalRun(tamperedSync[0]!.runId)
    expect(cleanResume?.status).toBe('completed')
    expect(uploaded).toHaveLength(2)
    mediaSession.dispose()

    // P0-1b + P1-1 follow-on: Full dialog disclosure (repeatingRows, 6+ forEach units, 7+ steps)
    // AND review pause on newly resolved $step.* does NOT fire action.onFailure!
    const sixLines = Array.from({ length: 6 }, (_, i) => ({
      lineNo: `L${i + 1}`,
      qty: (i + 1) * 10,
    }))
    const sixChildren = Array.from({ length: 6 }, (_, i) => ({
      lineNo: `L${i + 1}`,
      childSku: `CHILD-SKU-${i + 1}`,
      childQty: i + 100,
    }))
    const fullSpec: StackSpec = {
      version: 1,
      meta: { id: 'r11-full-disclosure', title: 'R11 Full Disclosure' },
      initialCard: 'main',
      initialState: {
        lines: sixLines,
        childLines: sixChildren,
        repRows: [{ sku: 'SKU-REP-99', qty: 7 }],
        failedFlag: false,
      },
      orchestrations: {
        mStep: {
          mode: 'mutation',
          name: 'ORCH_M',
          label: 'Mutate',
          inputFormat: 'inputs',
          confirmMessage: 'Ok?',
        },
        repStep: {
          mode: 'mutation',
          name: 'ORCH_REP',
          label: 'Repeating',
          inputFormat: 'repeating',
          confirmMessage: 'Ok?',
        },
      },
      transactions: {
        bigTx: {
          label: 'Big TX',
          confirmMessage: 'Confirm all steps?',
          steps: [
            {
              id: 's1',
              label: 'S1',
              kind: 'orchestration',
              binding: 'repStep',
              repeatingRowsPath: 'repRows',
              inputs: { Hdr: 'H1' },
            },
            {
              id: 's2',
              label: 'S2',
              kind: 'forEach',
              rowsPath: 'lines',
              itemKeyFields: ['lineNo'],
              binding: 'repStep',
              inputs: { lineNo: { $item: 'lineNo' }, qty: { $item: 'qty' } },
              childRowsPath: 'childLines',
              repeatingInputs: {
                ChildSku: { $item: 'childSku' },
                ChildQty: { $item: 'childQty' },
              },
            },
            { id: 's3', label: 'S3', kind: 'orchestration', binding: 'mStep', inputs: { k: '3' } },
            { id: 's4', label: 'S4', kind: 'orchestration', binding: 'mStep', inputs: { k: '4' } },
            { id: 's5', label: 'S5', kind: 'orchestration', binding: 'mStep', inputs: { k: '5' } },
            { id: 's6', label: 'S6', kind: 'orchestration', binding: 'mStep', inputs: { k: '6' } },
            {
              id: 's7',
              label: 'S7',
              kind: 'orchestration',
              binding: 'mStep',
              inputs: { k: 'SEVENTH-STEP-VISIBLE' },
            },
          ],
        },
        pauseTx: {
          label: 'Pause TX',
          confirmMessage: 'Confirm pause tx?',
          steps: [
            { id: 'p1', label: 'P1', kind: 'orchestration', binding: 'mStep', inputs: { a: '1' } },
            {
              id: 'p2',
              label: 'P2',
              kind: 'orchestration',
              binding: 'mStep',
              inputs: { doc: { $step: 'p1.docNo' } },
            },
          ],
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'b-pause',
                  label: 'Run Pause TX',
                  variant: 'primary',
                  actions: [
                    {
                      type: 'runTransaction',
                      transactionId: 'pauseTx',
                      confirm: true,
                      onFailure: [{ type: 'setState', key: 'failedFlag', value: true }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    const bigSession = new StackSession(() => undefined, env)
    bigSession.sync(fullSpec, e1)
    await bigSession.runTransaction('bigTx')
    const factsText = (bigSession.snapshot.pendingConfirm?.facts ?? [])
      .map((f) => `${f.key}: ${f.value}`)
      .join('\n')
    expect(factsText).toContain('SKU-REP-99')
    expect(factsText).toContain('L6(lineNo=L6, qty=60')
    expect(factsText).toContain('CHILD-SKU-6')
    expect(factsText).toContain('105')
    expect(factsText).toContain('SEVENTH-STEP-VISIBLE')
    bigSession.dismissConfirm()

    // Round 13 P1: Non-print orchestration input named `zpl` and sensitive `forEach` tuples MUST stay redacted!
    const redactSpec: StackSpec = {
      version: 1,
      meta: { id: 'r13-redact-confirm', title: 'R13 Redact Confirm' },
      initialCard: 'main',
      initialState: {
        rows: [{ lineNo: 'R1', pw: 'secret-tuple-999' }],
        children: [{ lineNo: 'R1', childSku: 'SKU-OK' }],
        repSecretRows: [{ sku: 'SKU-REP-OK', password: 'rep-secret-555' }],
      },
      orchestrations: {
        mStep: {
          mode: 'mutation',
          name: 'ORCH_M',
          label: 'Mutate',
          inputFormat: 'inputs',
          confirmMessage: 'Ok?',
        },
        repStep: {
          mode: 'mutation',
          name: 'ORCH_REP',
          label: 'Repeating',
          inputFormat: 'repeating',
          confirmMessage: 'Ok?',
        },
      },
      transactions: {
        redactTx: {
          label: 'Redact TX',
          confirmMessage: 'Confirm redact?',
          steps: [
            {
              id: 'o1',
              label: 'O1',
              kind: 'orchestration',
              binding: 'mStep',
              inputs: { zpl: 'password=orch-secret-777' },
            },
            {
              id: 'o2',
              label: 'O2',
              kind: 'orchestration',
              binding: 'repStep',
              repeatingRowsPath: 'repSecretRows',
              inputs: { hdr: 'H1' },
            },
            {
              id: 'f1',
              label: 'F1',
              kind: 'forEach',
              rowsPath: 'rows',
              itemKeyFields: ['lineNo'],
              binding: 'repStep',
              inputs: { lineNo: { $item: 'lineNo' }, password: { $item: 'pw' } },
              childRowsPath: 'children',
              repeatingInputs: { ChildSku: { $item: 'childSku' } },
            },
          ],
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const redactSession = new StackSession(() => undefined, env)
    redactSession.sync(redactSpec, e1)
    await redactSession.runTransaction('redactTx')
    const redactFacts = (redactSession.snapshot.pendingConfirm?.facts ?? [])
      .map((f) => `${f.key}: ${f.value}`)
      .join('\n')
    expect(redactFacts).not.toContain('orch-secret-777')
    expect(redactFacts).not.toContain('rep-secret-555')
    expect(redactFacts).not.toContain('secret-tuple-999')
    expect(redactFacts).toContain('SKU-REP-OK')
    expect(redactFacts).toContain('SKU-OK')
    redactSession.dispose()

    // Trigger pauseTx via button action; Step 1 succeeds and Step 2 pauses for review ->
    // action.onFailure MUST NOT run!
    await bigSession.runActions([
      {
        type: 'runTransaction',
        transactionId: 'pauseTx',
        confirm: true,
        onFailure: [{ type: 'setState', key: 'failedFlag', value: true }],
      },
    ])
    expect(bigSession.snapshot.pendingConfirm).toBeDefined()
    bigSession.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => expect(bigSession.snapshot.journalRuns).toHaveLength(1))
    expect(bigSession.snapshot.journalRuns[0]?.status).toBe('paused_failed')
    expect(bigSession.snapshot.state['failedFlag']).toBe(false)
    bigSession.dispose()
  })
})
