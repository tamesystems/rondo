import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildSessionExecutionEnvelope,
  bulkLedgerDestinationScopeKey,
  computeBindingContractHash,
  computeConfirmationEnvelopeDigest,
  computeTransactionPlanHash,
  isProductionJdeEnvironment,
  printLabelScopeKey,
  StackSession,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { buildReadSnapshotStorageKey } from './read-snapshot-store.ts'
import { resolveStackScope } from './scope-key.ts'

function makeEnv(overrides?: Partial<StackRuntimeEnv>): StackRuntimeEnv {
  return {
    ownerId: 'gc2-5-tab',
    effectMode: 'live',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => undefined,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    journalStore: createMemoryJournalStore({ durability: 'strict' }),
    ...overrides,
  }
}

const SAMPLE_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'gc2-5-confirm', title: 'GC 2.5 Confirmations' },
  initialCard: 'main',
  initialState: { item: 'ITEM-01', printer: 'tcp://10.0.0.50:9100' },
  orchestrations: {
    postItem: {
      name: 'ORCH_POST_ITEM',
      label: 'Post Item',
      mode: 'mutation',
      inputFormat: 'inputs',
      confirmMessage: 'Post {{state.item}}?',
    },
  },
  transactions: {
    postTx: {
      label: 'Post Tx',
      steps: [
        {
          id: 'step1',
          label: 'Post',
          kind: 'orchestration',
          binding: 'postItem',
          inputs: { Item: { $state: 'item' } },
        },
      ],
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [],
    },
  ],
}

describe('GC-2.5: M3 Clear-Confirm envelopes, SHA-256 JCS digest, claim binding, and PD detection', () => {
  it('computes SHA-256 JCS digests (not 64-bit FNV-1a) for binding contracts, transaction plans, and confirmations', () => {
    const binding = SAMPLE_SPEC.orchestrations['postItem']!
    const tx = SAMPLE_SPEC.transactions!['postTx']!
    const bindingHash = computeBindingContractHash(binding)
    const planHash = computeTransactionPlanHash(SAMPLE_SPEC, 'postTx', tx)
    expect(bindingHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(planHash).toMatch(/^sha256:[0-9a-f]{64}$/)

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920', role: 'WHSE_LEAD' },
      client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
    }
    const envA = buildSessionExecutionEnvelope({
      spec: SAMPLE_SPEC,
      enterpriseOne: e1,
      branchPlant: 'M30',
      targetIdentity: 'https://ais-prod.example',
    })
    const envB = buildSessionExecutionEnvelope({
      spec: SAMPLE_SPEC,
      enterpriseOne: e1,
      branchPlant: 'M40',
      targetIdentity: 'https://ais-prod.example',
    })
    const digestA1 = computeConfirmationEnvelopeDigest(envA, { b: 2, a: 1 })
    const digestA2 = computeConfirmationEnvelopeDigest(envA, { a: 1, b: 2 })
    const digestB = computeConfirmationEnvelopeDigest(envB, { a: 1, b: 2 })
    expect(digestA1).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(digestA1).toBe(digestA2)
    expect(digestA1).not.toBe(digestB)
  })

  it('requires confirmation for runUbe and printLabel when confirm: true and binds destination + envelope', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const claimSpy = vi.spyOn(store, 'claim')
    const printSpy = vi.fn(async () => ({ acknowledged: true }))
    const serviceSpy = vi.fn(async () => ({
      jde__status: 'SUCCESS',
      jobNumber: '42001',
      executionServer: 'ENT01',
    }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920', role: 'WHSE_LEAD' },
      client: {
        invoke: async () => ({ jde__status: 'SUCCESS' }),
        callAISService: serviceSpy,
      },
    }
    const session = new StackSession(
      () => {},
      makeEnv({ journalStore: store, labelPrinter: { printZpl: printSpy } }),
    )
    session.setBranchPlant('M30')
    session.sync(SAMPLE_SPEC, e1)

    // 1. Confirmed runUbe pauses for confirmation with destination + envelope context
    await session.runActions([
      {
        type: 'runUbe',
        reportName: 'R42565',
        reportVersion: 'ZJDE0001',
        confirm: true,
      },
    ])
    expect(serviceSpy).not.toHaveBeenCalled()
    expect(session.snapshot.pendingConfirm?.destination).toBe('UBE R42565 (ZJDE0001)')
    expect(session.snapshot.pendingConfirm?.envelope?.environment).toBe('JPD920')
    expect(session.snapshot.pendingConfirm?.envelope?.branchPlant).toBe('M30')
    expect(session.snapshot.pendingConfirm?.envelope?.specVersion).toBe('1')
    session.dismissConfirm()

    // 2. Confirmed printLabel pauses for confirmation and claims printer-bound scope key on confirm
    await session.runActions([
      {
        type: 'printLabel',
        label: 'Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^FD{{state.item}}^FS^XZ',
        printerEndpoint: { $state: 'printer' },
        copies: 2,
        confirm: true,
      },
    ])
    expect(printSpy).not.toHaveBeenCalled()
    expect(session.snapshot.pendingConfirm?.destination).toBe('Printer tcp://10.0.0.50:9100')
    expect(session.snapshot.pendingConfirm?.envelope?.environment).toBe('JPD920')
    session.snapshot.pendingConfirm?.onConfirm()
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(printSpy).toHaveBeenCalledTimes(1)
    expect(claimSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeKey: printLabelScopeKey(
          { stackId: 'gc2-5-confirm', branchPlant: 'M30' },
          {
            environment: 'JPD920',
            userId: 'OP1',
            targetIdentity: 'default',
            printerEndpoint: 'tcp://10.0.0.50:9100',
          },
        ),
      }),
    )
    session.dispose()
  })

  it('binds environment/user/target into bulk destination claim keys and specVersion into offline snapshot keys', () => {
    const bulkA = bulkLedgerDestinationScopeKey(
      { stackId: 'orders', branchPlant: 'M30' },
      { environment: 'JPD920', userId: 'OP1', targetIdentity: 'ais-a' },
    )
    const bulkB = bulkLedgerDestinationScopeKey(
      { stackId: 'orders', branchPlant: 'M30' },
      { environment: 'JPD920', userId: 'OP1', targetIdentity: 'ais-b' },
    )
    expect(bulkA).not.toBe(bulkB)

    const scope = resolveStackScope({
      environment: 'JPD920',
      userId: 'OP1',
      branchPlant: 'M30',
      stackId: 'orders',
    })
    const snapV1 = buildReadSnapshotStorageKey(scope, 'loadOrders', { status: 'OPEN' }, '1')
    const snapV2 = buildReadSnapshotStorageKey(scope, 'loadOrders', { status: 'OPEN' }, '2')
    expect(snapV1).not.toBe(snapV2)
  })

  it('broadens production environment detection cleanly while keeping DV/PY non-production', () => {
    for (const prodEnv of [
      'JPD920',
      'JPD920B',
      'PRODJDE',
      'PROD920',
      'PRODUCTION',
      'E1_PD',
      'US_PROD',
    ]) {
      expect(isProductionJdeEnvironment(prodEnv), prodEnv).toBe(true)
    }
    for (const nonProdEnv of ['JDV920', 'DV920', 'JPY920', 'PY920', '']) {
      expect(isProductionJdeEnvironment(nonProdEnv), nonProdEnv).toBe(false)
    }
  })
})
