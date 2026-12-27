import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildEffectCommitment,
  buildSessionExecutionEnvelope,
  compileOrchestrationWriteIntent,
  computeRoleSetHash,
  computeSpecDigest,
  createEntitlementSnapshot,
  createStackHostController,
  createStackMutationJournalStore,
  effectScopeKey,
  evaluateExpr,
  evaluatePredicate,
  executeIntent,
  generateEd25519SigningKeyPair,
  HELD_ORDERS_STACK,
  isReadOnlyAisServiceCall,
  isStackEntitled,
  publishJdeStackSpec,
  StackSession,
  type StackSpec,
  type TableBulkActionSpec,
} from './core.ts'
import { decideApproval } from './approval-decision.ts'
import { sameOperatingContext } from './host-controller.ts'
import { findBlockingScopeClaimAsync } from './mutation-checkpoint-journal.ts'
import { collectConfirmationFacts } from './session-types.ts'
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
})
