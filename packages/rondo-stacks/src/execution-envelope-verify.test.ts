import { describe, expect, it } from 'vite-plus/test'

import {
  isOfflineExecutionEnvelope,
  isSessionExecutionEnvelope,
  isTransactionExecutionEnvelope,
  readOptionalTrimmedString,
  verifySessionExecutionEnvelope,
  type OfflineExecutionEnvelope,
  type SessionExecutionEnvelope,
  type TransactionExecutionEnvelope,
} from './execution-envelope-verify.ts'

const current = {
  schemaVersion: 2,
  environment: 'PROD',
  userId: 'operator',
  role: 'SHIPPING',
  branchPlant: '30',
  targetIdentity: 'ais-east',
  specId: 'shipping',
  specVersion: '4',
} satisfies SessionExecutionEnvelope

const offline = {
  ...current,
  kind: 'offline-command',
  bindingKey: 'ship',
  bindingHash: 'binding-hash',
  orchestration: 'ShipOrder',
  mode: 'mutation',
} satisfies OfflineExecutionEnvelope

const transaction = {
  ...current,
  kind: 'transaction',
  transactionId: 'ship-order',
  planHash: 'plan-hash',
} satisfies TransactionExecutionEnvelope

const commonFields = ['environment', 'userId', 'branchPlant', 'specId', 'specVersion']

describe.each([
  {
    name: 'session',
    accepts: isSessionExecutionEnvelope,
    record: current,
    fields: ['targetIdentity'],
  },
  {
    name: 'offline',
    accepts: isOfflineExecutionEnvelope,
    record: offline,
    fields: ['bindingKey', 'bindingHash', 'orchestration'],
  },
  {
    name: 'transaction',
    accepts: isTransactionExecutionEnvelope,
    record: transaction,
    fields: ['transactionId', 'planHash'],
  },
])('$name envelope shape', ({ accepts, record, fields }) => {
  it('accepts a current envelope with a missing or nonblank role', () => {
    expect(accepts(record)).toBe(true)
    expect(accepts({ ...record, role: undefined })).toBe(true)
    expect(accepts({ ...record, role: ' SHIPPING ' })).toBe(true)
  })

  it('rejects invalid schema versions, arrays and non-record values', () => {
    for (const bad of [
      undefined,
      null,
      false,
      2,
      'record',
      [],
      {},
      { ...record, schemaVersion: 1 },
      { ...record, schemaVersion: 3 },
      { ...record, schemaVersion: '2' },
      Object.assign([], record),
      Object.assign(() => {}, record),
    ]) {
      expect(accepts(bad)).toBe(false)
    }
  })

  it('requires a nonblank string in every required field', () => {
    for (const field of [...commonFields, ...fields]) {
      for (const value of [undefined, null, 30, '', ' \t ']) {
        expect(accepts({ ...record, [field]: value }), field).toBe(false)
      }
    }
    for (const role of [null, 30, '', ' \t ']) {
      expect(accepts({ ...record, role })).toBe(false)
    }
  })
})

describe('deferred envelope shapes', () => {
  it('requires the matching operation kind and allows either offline mode', () => {
    expect(isOfflineExecutionEnvelope({ ...offline, mode: 'query' })).toBe(true)
    for (const mode of [undefined, 'read', null]) {
      expect(isOfflineExecutionEnvelope({ ...offline, mode })).toBe(false)
    }
    expect(isOfflineExecutionEnvelope({ ...offline, kind: 'transaction' })).toBe(false)
    expect(isTransactionExecutionEnvelope({ ...transaction, kind: 'offline-command' })).toBe(false)
  })

  it('accepts an absent target but rejects a malformed one', () => {
    for (const [accepts, record] of [
      [isOfflineExecutionEnvelope, offline],
      [isTransactionExecutionEnvelope, transaction],
    ] as const) {
      expect(accepts({ ...record, targetIdentity: undefined })).toBe(true)
      for (const targetIdentity of [null, 30, '', ' \t ']) {
        expect(accepts({ ...record, targetIdentity })).toBe(false)
      }
    }
  })
})

describe('session envelope verification', () => {
  it('normalizes supplied strings without coercing other values', () => {
    expect(readOptionalTrimmedString('  SHIPPING ')).toBe('SHIPPING')
    expect(readOptionalTrimmedString(' \t ')).toBeUndefined()
    expect(readOptionalTrimmedString(30)).toBeUndefined()
  })

  it('accepts the same context and normalized roles', () => {
    expect(
      verifySessionExecutionEnvelope({ persisted: { ...current }, currentEnvelope: current }),
    ).toEqual({ ok: true })
    expect(
      verifySessionExecutionEnvelope({
        persisted: { ...current, role: ' SHIPPING ' },
        currentEnvelope: current,
      }),
    ).toEqual({ ok: true })
    expect(
      verifySessionExecutionEnvelope({
        persisted: { ...current, role: ' \t ', targetIdentity: undefined },
        currentEnvelope: { ...current, role: undefined, targetIdentity: 'default' },
      }),
    ).toEqual({ ok: true })
  })

  it('pauses when the persisted envelope is absent', () => {
    for (const [noun, label] of [
      [undefined, 'record'],
      ['bulk ledger', 'bulk ledger'],
    ] as const) {
      expect(
        verifySessionExecutionEnvelope({ persisted: undefined, currentEnvelope: current, noun }),
      ).toEqual({
        ok: false,
        reasons: ['missing execution envelope'],
        message: `Paused ${label} (not-sent): missing persisted execution envelope. Verify in JD Edwards before discarding or re-entering.`,
      })
    }
  })

  it('names every context mismatch in order and pauses the named operation', () => {
    const persisted = {
      environment: 'TEST',
      userId: 'other',
      role: ' RECEIVING ',
      branchPlant: '40',
      targetIdentity: 'ais-west',
      specId: 'receiving',
      specVersion: '3',
    }
    const reasons = [
      'environment (TEST != PROD)',
      'user (other != operator)',
      'role (RECEIVING != SHIPPING)',
      'branch (40 != 30)',
      'target (ais-west != ais-east)',
      'stack (receiving != shipping)',
      'spec version (3 != 4)',
    ]
    expect(
      verifySessionExecutionEnvelope({
        persisted,
        currentEnvelope: current,
        noun: 'offline command',
      }),
    ).toEqual({
      ok: false,
      reasons,
      message: `Paused offline command (not-sent): execution context mismatch (${reasons.join(', ')}).`,
    })
  })
})
