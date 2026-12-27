import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  assertDestinationAllowsWrite,
  assertLiveAttestedIdentity,
  attestServerIdentity,
  buildEffectCommitment,
  compileOrchestrationWriteIntent,
  computeRoleSetHash,
  computeSpecDigest,
  createDisplayIdentity,
  createEffectRealm,
  createReadOnlyHostMembrane,
  createStackHostController,
  enforceSessionApprovalPep,
  evaluateAndMintApprovalGrant,
  executeIntent,
  isApprovalGrant,
  isEffectCommitment,
  isEntitlementSnapshotCurrent,
  isLiveEffectGateway,
  isServerAttestedIdentity,
  markOfflineMockEnterpriseOne,
  resolveDecisionBarViewModel,
  StackSession,
  type StackEffectMode,
  type StackSpec,
} from './core.ts'
import { runStackScript } from './script-runner.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeApprovalSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'gc10-approval-spec', title: 'GC-10 Approval Spec' },
    initialCard: 'main',
    initialState: {
      voucherId: 'V-100',
      amount: 12000,
      reason: '',
      requesterUserId: 'REQ_USER',
    },
    orchestrations: {
      approveVoucher: {
        name: 'ORCH_APPROVE_VOUCHER',
        label: 'Approve Voucher',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['approved'] },
        confirmMessage: 'Approve voucher?',
      },
      rejectVoucher: {
        name: 'ORCH_REJECT_VOUCHER',
        label: 'Reject Voucher',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['rejected'] },
        confirmMessage: 'Reject voucher?',
      },
      lookupVoucher: {
        name: 'ORCH_LOOKUP_VOUCHER',
        label: 'Lookup Voucher',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    approvals: {
      voucherPolicy: {
        label: 'Voucher Approval',
        amountExpr: { $state: 'amount' },
        reasonStateKey: 'reason',
        requireReasonOnReject: true,
        approveBinding: 'approveVoucher',
        rejectBinding: 'rejectVoucher',
        approveInputs: { VoucherId: { $state: 'voucherId' } },
        rejectInputs: { VoucherId: { $state: 'voucherId' }, Reason: { $state: 'reason' } },
        tiers: [
          {
            id: 't-analyst',
            label: 'AP Analyst',
            role: 'AP_ANALYST',
            maxAmount: 5000,
            slaHours: 24,
            escalateToRole: 'AP_MANAGER',
          },
          {
            id: 't-manager',
            label: 'AP Manager',
            role: 'AP_MANAGER',
            maxAmount: 25000,
            slaHours: 24,
          },
        ],
      },
    },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('GC-10.1: OCap RehearsalRealm vs LiveRealm & ReadOnlyHost membrane', () => {
  const nonLiveModes: readonly Exclude<StackEffectMode, 'live'>[] = [
    'preview',
    'design',
    'read-only',
    'simulation',
    'demo',
  ]

  it.each(nonLiveModes)(
    'GC-10.1: RehearsalRealm (%s) holds no liveGateway and blocks live writes in StackSession with zero transport calls and zero claims',
    async (mode) => {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const claimSpy = vi.spyOn(store, 'claim')
      const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS', approved: true }))
      const env = {
        ...createMemoryStackRuntimeEnv(`gc10-realm-${mode}`, { effectMode: mode }),
        journalStore: store,
      }
      const realm = createEffectRealm(env)
      expect(realm.kind).toBe('rehearsal')
      expect(realm.liveGateway).toBeUndefined()
      expect(isLiveEffectGateway(realm.liveGateway)).toBe(false)

      const spec: StackSpec = {
        version: 1,
        meta: { id: 'gc10-write', title: 'GC-10 Write' },
        initialCard: 'main',
        initialState: {},
        orchestrations: {
          doWrite: {
            name: 'ORCH_DO_WRITE',
            label: 'Do Write',
            mode: 'mutation',
            inputFormat: 'inputs',
            confirmationEvidence: { requiredKeys: ['approved'] },
          },
        },
        cards: [{ id: 'main', title: 'Main', blocks: [] }],
      }
      const e1: EnterpriseOne = {
        user: { userId: 'OP1', environment: 'JDV920', role: 'AP_MANAGER' },
        client: { invoke: invokeSpy },
      }
      const session = new StackSession(() => {}, env)
      session.sync(spec, e1)
      await session.runActions([{ type: 'callOrchestration', binding: 'doWrite', inputs: {} }])

      expect(invokeSpy).not.toHaveBeenCalled()
      expect(claimSpy).not.toHaveBeenCalled()
      expect(session.snapshot.notice?.status).toBe('failure')
      session.dispose()
    },
  )

  it('GC-10.1: ReadOnlyHost membrane permits queries and refuses mutations/write AIS services with zero underlying calls', async () => {
    const invokeSpy = vi.fn(async () => ({ rows: [{ id: 1 }] }))
    const serviceSpy = vi.fn(async () => ({ ok: true }))
    const baseE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: invokeSpy,
        callAISService: serviceSpy,
      },
    }
    const membrane = createReadOnlyHostMembrane(baseE1)
    expect(membrane.isReadOnly).toBe(true)

    const readReply = await membrane.enterpriseOne.client.invoke(
      'ORCH_READ',
      { inputs: [] },
      { mode: 'read' },
    )
    expect(readReply).toEqual({ rows: [{ id: 1 }] })
    expect(invokeSpy).toHaveBeenCalledTimes(1)

    // Omitting dispatchOptions.mode MUST fail closed (no bypass!)
    await expect(
      membrane.enterpriseOne.client.invoke('ORCH_UNMODELED', { inputs: [] }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    await expect(
      membrane.enterpriseOne.client.invoke('ORCH_WRITE', { inputs: [] }, { mode: 'mutation' }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    await expect(
      membrane.enterpriseOne.client.callAISService!('/file/upload.ais', { moStructure: 'GT4801' }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(invokeSpy).toHaveBeenCalledTimes(1)
    expect(serviceSpy).not.toHaveBeenCalled()

    const liveRealm = createEffectRealm({ ownerId: 'o1', effectMode: 'live' })
    expect(liveRealm.kind).toBe('live')
    expect(isLiveEffectGateway(liveRealm.liveGateway)).toBe(true)
    expect(isLiveEffectGateway({ ownerId: 'o1', mode: 'live' })).toBe(false)

    // Explicitly marked offline mock is permitted only in simulation mode.
    const mockE1 = markOfflineMockEnterpriseOne({
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: { invoke: vi.fn(async () => ({ jde__status: 'SUCCESS', ok: true })) },
    })
    const simEnv = {
      ...createMemoryStackRuntimeEnv('gc10-offline-sim', { effectMode: 'simulation' }),
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
    }
    const simIntent = compileOrchestrationWriteIntent('ORCH_SIM', { inputs: [] })
    const simResult = await runDurableEffect({
      store: simEnv.journalStore,
      scopeKey: 'gc10-sim-mock',
      attemptId: 'att-sim-1',
      payload: { intent: simIntent },
      terminal: 'release',
      dispatch: async (attempt) => {
        const exec = await executeIntent(attempt, {
          e1: mockE1,
          expectedKind: 'orchestration',
          effectMode: 'simulation',
        })
        return { outcome: 'confirmed', output: exec }
      },
    })
    expect(simResult.outcome).toBe('confirmed')
  })
})

describe('GC-10.2: Provenance-Typed Identity, Unified PY/PD Gate & WYSIWYS EffectCommitment', () => {
  it('GC-10.2: separates DisplayIdentity from ServerAttestedIdentity and enforces fail-closed PY/PD destination write policy', () => {
    const e1: EnterpriseOne = {
      user: {
        userId: 'OP_FLOOR',
        environment: 'JPD920',
        role: '*ALL',
        roles: ['AP_MANAGER', '*ALL'],
      },
      client: { invoke: vi.fn(async () => ({})) },
    }
    const display = createDisplayIdentity(e1.user, 'https://studio.example.com')
    expect(isServerAttestedIdentity(display)).toBe(false)
    expect(() => assertLiveAttestedIdentity(display)).toThrow(JdeConfigurationError)

    const attested = attestServerIdentity(e1, {
      source: 'ais-auth',
      origin: 'https://ais.example.com',
    })
    expect(isServerAttestedIdentity(attested)).toBe(true)
    expect(attested.roles).toEqual(['AP_MANAGER'])
    expect(assertLiveAttestedIdentity(attested)).toBe(attested)

    // Destination write policy: DV allowed by default; PY/PD/blank/unknown blocked by default.
    expect(assertDestinationAllowsWrite('JDV920')).toBe('dv')
    expect(() => assertDestinationAllowsWrite('JPY920')).toThrow(JdeConfigurationError)
    expect(() => assertDestinationAllowsWrite('JPD920')).toThrow(JdeConfigurationError)
    expect(() => assertDestinationAllowsWrite('')).toThrow(JdeConfigurationError)
    expect(() => assertDestinationAllowsWrite('CUSTOM_ENV')).toThrow(JdeConfigurationError)
    expect(assertDestinationAllowsWrite('JPY920', { allowPrototype: true })).toBe('py')
    expect(assertDestinationAllowsWrite('JPD920', { allowProduction: true })).toBe('pd')
  })

  it('GC-10.2: executeIntent verifies WYSIWYS EffectCommitment and blocks any authority or payload drift with zero transport calls', async () => {
    const spec = makeApprovalSpec()
    const baseAuthority = {
      origin: 'https://ais.example.com',
      environment: 'JDV920',
      userId: 'OP1',
      roleSetHash: computeRoleSetHash(['AP_MANAGER']),
      branchPlant: '00030',
      specDigest: computeSpecDigest(spec),
      destination: 'ORCH_APPROVE_VOUCHER',
      canonicalPayload: { inputs: [{ name: 'VoucherId', value: 'V-100' }] },
    }
    const commitment = buildEffectCommitment({
      ...baseAuthority,
      title: 'Approve Voucher V-100',
      facts: [{ key: 'Voucher', value: 'V-100' }],
    })
    expect(isEffectCommitment(commitment)).toBe(true)
    expect(commitment.display.environment).toBe('JDV920')

    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS', approved: true }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: invokeSpy },
    }
    const intent = compileOrchestrationWriteIntent('ORCH_APPROVE_VOUCHER', {
      inputs: [{ name: 'VoucherId', value: 'V-100' }],
    })

    // Drift on EVERY single authority field must block with 0 transport calls!
    const drifts: readonly Partial<typeof baseAuthority>[] = [
      { origin: 'https://evil.example.com' },
      { environment: 'JPD920' },
      { userId: 'OP2' },
      { roleSetHash: computeRoleSetHash(['AP_ANALYST']) },
      { branchPlant: '00040' },
      { specDigest: 'sha256:drifted' },
      { destination: 'ORCH_OTHER' },
      { canonicalPayload: { inputs: [{ name: 'VoucherId', value: 'V-999' }] } },
    ]
    for (const [idx, drift] of drifts.entries()) {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const res = await runDurableEffect({
        store,
        scopeKey: `gc10-drift-${idx}`,
        attemptId: `att-drift-${idx}`,
        payload: { intent },
        terminal: 'release',
        dispatch: async (attempt) => {
          try {
            await executeIntent(attempt, {
              e1,
              expectedKind: 'orchestration',
              effectMode: 'live',
              commitment,
              currentAuthority: { ...baseAuthority, ...drift },
            })
            return { outcome: 'confirmed', output: 'unexpected' }
          } catch (error) {
            expect(error).toBeInstanceOf(JdeConfigurationError)
            return { outcome: 'rejected', dispatch: 'not-sent', error }
          }
        },
      })
      expect(res.outcome).toBe('rejected')
    }
    expect(invokeSpy).not.toHaveBeenCalled()

    // Exact matching commitment dispatches cleanly.
    const okStore = createMemoryJournalStore({ durability: 'strict' })
    const okRes = await runDurableEffect({
      store: okStore,
      scopeKey: 'gc10-match',
      attemptId: 'att-match',
      payload: { intent },
      terminal: 'release',
      dispatch: async (attempt) => {
        const exec = await executeIntent(attempt, {
          e1,
          expectedKind: 'orchestration',
          effectMode: 'live',
          commitment,
          currentAuthority: baseAuthority,
          destinationPolicy: { allowPrototype: false, allowProduction: false },
        })
        return { outcome: 'confirmed', output: exec }
      },
    })
    expect(okRes.outcome).toBe('confirmed')
    expect(invokeSpy).toHaveBeenCalledTimes(1)
  })
})

describe('GC-10.3: Session & Script PEP/PDP Approvals, SOX SoD, Single-Use Receipts & Epoch-Scoped Entitlements', () => {
  it('GC-10.3: denies unauthorized roles, *ALL wildcard, self-approval SoD, and script bypasses at the execution sink with zero transport calls', async () => {
    const spec = makeApprovalSpec()
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS', approved: true }))

    // 1. *ALL role MUST NOT satisfy AP_MANAGER tier ($12,000) in StackSession OR Psychoscript!
    const starAllE1: EnterpriseOne = {
      user: { userId: 'OP_STAR', environment: 'JDV920', role: '*ALL', roles: ['*ALL'] },
      client: { invoke: invokeSpy },
    }
    const env = {
      ...createMemoryStackRuntimeEnv('gc10-pep-starall', { effectMode: 'live' }),
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, starAllE1)
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'approveVoucher',
        inputs: { VoucherId: 'V-100' },
      },
    ])
    if (session.snapshot.pendingConfirm !== undefined) {
      session.snapshot.pendingConfirm.onConfirm()
      await vi.waitFor(() => {
        expect(session.snapshot.notice?.status).toBe('failure')
      })
    }
    expect(invokeSpy).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.guidance).toContain('AP_MANAGER')
    session.dispose()

    // 2. Direct Psychoscript call to approval-governed mutation is blocked by PEP!
    const scriptResult = await runStackScript({
      spec,
      script: {
        label: 'Bypass Script',
        mutates: true,
        code: `return await call('approveVoucher', { VoucherId: 'V-100' })`,
      },
      enterpriseOne: starAllE1,
      env: {
        ...createMemoryStackRuntimeEnv('gc10-script-pep', { effectMode: 'live' }),
        journalStore: createMemoryJournalStore({ durability: 'strict' }),
      },
      getState: () => spec.initialState,
      setState: () => {},
      navigate: () => {},
    })
    expect(scriptResult.status).toBe('failure')
    expect(invokeSpy).not.toHaveBeenCalled()

    // 3. SOX Separation of Duties: requesterUserId === approverUserId is denied even with AP_MANAGER role!
    const selfApproveE1: EnterpriseOne = {
      user: {
        userId: 'REQ_USER',
        environment: 'JDV920',
        role: 'AP_MANAGER',
        roles: ['AP_MANAGER'],
      },
      client: { invoke: invokeSpy },
    }
    const selfSession = new StackSession(() => {}, {
      ...createMemoryStackRuntimeEnv('gc10-sod', { effectMode: 'live' }),
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
    })
    selfSession.sync(spec, selfApproveE1)
    await selfSession.runActions([
      {
        type: 'callOrchestration',
        binding: 'approveVoucher',
        inputs: { VoucherId: 'V-100' },
      },
    ])
    if (selfSession.snapshot.pendingConfirm !== undefined) {
      selfSession.snapshot.pendingConfirm.onConfirm()
      await vi.waitFor(() => {
        expect(selfSession.snapshot.notice?.status).toBe('failure')
      })
    }
    expect(selfSession.snapshot.notice?.guidance).toContain('separation of duties')
    expect(invokeSpy).not.toHaveBeenCalled()
    selfSession.dispose()

    // 4. Single-use ApprovalGrant rejects payload drift and replay.
    const managerE1: EnterpriseOne = {
      user: { userId: 'MGR_2', environment: 'JDV920', role: 'AP_MANAGER', roles: ['AP_MANAGER'] },
      client: { invoke: invokeSpy },
    }
    const envelope = {
      schemaVersion: 2 as const,
      environment: 'JDV920',
      userId: 'MGR_2',
      role: 'AP_MANAGER',
      branchPlant: '00030',
      targetIdentity: 'default',
      specId: spec.meta.id,
      specVersion: '1',
    }
    const minted = evaluateAndMintApprovalGrant({
      policyId: 'voucherPolicy',
      policy: spec.approvals!.voucherPolicy!,
      bindingKey: 'approveVoucher',
      decision: 'approve',
      payload: { VoucherId: 'V-100' },
      ctx: { state: spec.initialState, user: managerE1.user, roles: ['AP_MANAGER'] },
      envelope,
      requesterUserId: 'REQ_USER',
    })
    expect(minted.ok).toBe(true)
    if (minted.ok) {
      expect(isApprovalGrant(minted.grant)).toBe(true)
      // Drifted payload refuses without consuming or dispatching.
      const drifted = enforceSessionApprovalPep({
        spec,
        bindingKey: 'approveVoucher',
        resolvedInputs: { VoucherId: 'V-999' },
        ctx: { state: spec.initialState, user: managerE1.user, roles: ['AP_MANAGER'] },
        envelope,
        grant: minted.grant,
      })
      expect(drifted.allowed).toBe(false)

      // Matching payload succeeds once, then replay is refused.
      const first = enforceSessionApprovalPep({
        spec,
        bindingKey: 'approveVoucher',
        resolvedInputs: { VoucherId: 'V-100' },
        ctx: { state: spec.initialState, user: managerE1.user, roles: ['AP_MANAGER'] },
        envelope,
        grant: minted.grant,
      })
      expect(first.allowed).toBe(true)
      const replay = enforceSessionApprovalPep({
        spec,
        bindingKey: 'approveVoucher',
        resolvedInputs: { VoucherId: 'V-100' },
        ctx: { state: spec.initialState, user: managerE1.user, roles: ['AP_MANAGER'] },
        envelope,
        grant: minted.grant,
      })
      expect(replay.allowed).toBe(false)
    }
  })

  it('GC-10.3: clears epoch-scoped entitlements atomically on identity change in StackHostController and labels client-only SLA as advisory', () => {
    const userA: EnterpriseOne = {
      user: { userId: 'OP_A', environment: 'JDV920', role: 'WH_LEAD' },
      client: { invoke: vi.fn(async () => ({})) },
    }
    const userB: EnterpriseOne = {
      user: { userId: 'OP_B', environment: 'JDV920', role: 'CLERK' },
      client: { invoke: vi.fn(async () => ({})) },
    }
    const controller = createStackHostController({
      mode: 'catalog',
      enterpriseOne: userA,
      operatingContext: {
        branchPlant: '00030',
        entitlements: ['RECEIVING', 'ADMIN_OVERRIDE'],
        authorizedBranches: [{ code: '00030' }],
      },
    })
    const snapA = controller.getSnapshot()
    expect(snapA.scopeEpoch).toBe(1)
    expect(isEntitlementSnapshotCurrent(snapA.entitlementSnapshot, 1, 'op_a|jdv920')).toBe(true)

    controller.notifySessionExpired('444')
    controller.completeReauth(userB)
    const snapB = controller.getSnapshot()
    expect(snapB.scopeEpoch).toBe(2)
    expect(snapB.operatingContext.entitlements).toBeUndefined()
    expect(controller.switchBranchPlant('99999')).toBe(false)
    expect(snapB.entitlementSnapshot).toBeUndefined()
    expect(
      isEntitlementSnapshotCurrent(snapA.entitlementSnapshot, snapB.scopeEpoch, 'op_b|jdv920'),
    ).toBe(false)

    // Client-only SLA countdown explicitly displays advisory disclosure.
    const spec = makeApprovalSpec()
    const vm = resolveDecisionBarViewModel(
      {
        kind: 'decisionBar',
        id: 'db1',
        policyId: 'voucherPolicy',
        submittedAtExpr: '2026-12-26T00:00:00Z',
        showSla: true,
      },
      spec.approvals!.voucherPolicy!,
      {
        state: spec.initialState,
        user: { userId: 'MGR_2', environment: 'JDV920', role: 'AP_MANAGER' },
        roles: ['AP_MANAGER'],
      },
      { nowMs: Date.parse('2026-12-26T12:00:00Z') },
    )
    expect(vm.slaBadge.visible).toBe(true)
    expect(vm.slaAdvisoryNote).toBe(
      'Advisory only — escalation is not enforced in this deployment.',
    )
  })
})
