import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyCollectionAction,
  buildRowIdentityKey,
  parseStackSpec,
  StackSession,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

describe('Wave 1.1 — keyed collection actions and revisioned durable drafts (meta.draft)', () => {
  it('supports append/reject, upsert/decimal-merge, patch, remove, clear, and max caps preserving leading zeros', () => {
    const ctx = {
      state: { item: '0012', loc: 'A1', lot: 'L01', qty: '0.1' },
      user: { userId: 'OP1' },
    }

    // Append first row
    const r1 = applyCollectionAction(
      [],
      {
        type: 'collection',
        op: 'append',
        target: 'cart',
        identity: ['item', 'loc', 'lot'],
        values: {
          item: { $state: 'item' },
          loc: { $state: 'loc' },
          lot: { $state: 'lot' },
          qty: { $state: 'qty' },
        },
        onDuplicate: 'reject',
        duplicateMessage: 'Line already staged.',
      },
      ctx,
    )
    expect(r1.ok).toBe(true)
    expect(r1.rows).toEqual([{ item: '0012', loc: 'A1', lot: 'L01', qty: '0.1' }])
    expect(buildRowIdentityKey(r1.rows[0]!, ['item', 'loc'])).toBe('0012|A1')

    // Duplicate append rejects
    const dup = applyCollectionAction(
      r1.rows,
      {
        type: 'collection',
        op: 'append',
        target: 'cart',
        identity: ['item', 'loc', 'lot'],
        values: { item: '0012', loc: 'A1', lot: 'L01', qty: '0.2' },
        onDuplicate: 'reject',
        duplicateMessage: 'Line already staged.',
      },
      ctx,
    )
    expect(dup.ok).toBe(false)
    expect(dup.error).toBe('Line already staged.')

    // Upsert merges duplicate with decimal-safe summation (0.1 + 0.2 === 0.3)
    const merged = applyCollectionAction(
      r1.rows,
      {
        type: 'collection',
        op: 'upsert',
        target: 'cart',
        identity: ['item', 'loc', 'lot'],
        mergeSumKeys: ['qty'],
        values: { item: '0012', loc: 'A1', lot: 'L01', qty: '0.2' },
      },
      ctx,
    )
    expect(merged.ok).toBe(true)
    expect(merged.rows).toEqual([{ item: '0012', loc: 'A1', lot: 'L01', qty: 0.3 }])

    // Leading zero distinctness: "12" does NOT collide with "0012"
    const second = applyCollectionAction(
      merged.rows,
      {
        type: 'collection',
        op: 'upsert',
        target: 'cart',
        identity: ['item', 'loc', 'lot'],
        values: { item: '12', loc: 'A1', lot: 'L01', qty: 2 },
        max: 2,
      },
      ctx,
    )
    expect(second.ok).toBe(true)
    expect(second.rows).toHaveLength(2)

    // Max row cap blocks third distinct row
    const capped = applyCollectionAction(
      second.rows,
      {
        type: 'collection',
        op: 'append',
        target: 'cart',
        values: { item: '99', loc: 'B1', lot: '', qty: 1 },
        max: 2,
      },
      ctx,
    )
    expect(capped.ok).toBe(false)
    expect(capped.error).toContain('2')

    // Patch by `where` predicate
    const patched = applyCollectionAction(
      second.rows,
      {
        type: 'collection',
        op: 'patch',
        target: 'cart',
        where: { op: 'eq', left: { $item: 'item' }, right: '0012' },
        values: { qty: 5 },
      },
      ctx,
    )
    expect(patched.rows[0]?.qty).toBe(5)
    expect(patched.rows[1]?.qty).toBe(2)

    // Remove by `where` predicate
    const removed = applyCollectionAction(
      patched.rows,
      {
        type: 'collection',
        op: 'remove',
        target: 'cart',
        where: { op: 'eq', left: { $item: 'item' }, right: '12' },
      },
      ctx,
    )
    expect(removed.rows).toHaveLength(1)

    // Clear
    const cleared = applyCollectionAction(
      removed.rows,
      { type: 'collection', op: 'clear', target: 'cart' },
      ctx,
    )
    expect(cleared.rows).toEqual([])
  })

  it('persists revisioned drafts scoped by env/user/branchPlant/stackId/docScope and supports prompt/auto resume', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: {
        id: 'po-receipts',
        title: 'PO Receipts',
        draft: {
          keys: ['stagedLines'],
          scopeKey: { $state: 'poNumber' },
          revisioned: true,
          resume: 'prompt',
          maxBytes: 65536,
        },
      },
      orchestrations: {},
      initialState: { poNumber: 'PO-1001', stagedLines: [] },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Receive', blocks: [] }],
    }
    expect(parseStackSpec(spec).ok).toBe(true)

    const env = createMemoryStackRuntimeEnv('handheld-1', { effectMode: 'live' })
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1A: EnterpriseOne = { user: { userId: 'OP01', environment: 'JDV920' }, client }
    const e1B: EnterpriseOne = { user: { userId: 'OP02', environment: 'JDV920' }, client }

    // Session 1 stages 2 lines in branchPlant 00030
    const s1 = new StackSession(() => {}, env)
    s1.setBranchPlant('00030')
    s1.sync(spec, e1A)
    s1.startCurrentCard()
    await s1.runActions([
      {
        type: 'collection',
        op: 'upsert',
        target: 'stagedLines',
        identity: ['item', 'loc'],
        mergeSumKeys: ['qty'],
        values: { item: '00500', loc: 'DOCK1', qty: 4 },
      },
    ])
    await s1.flushDraftWrites()
    expect(s1.snapshot.draftRevision).toBe(1)

    // Different branchPlant ('30' vs '00030') or different user sees NO leaked draft
    const sOtherBranch = new StackSession(() => {}, env)
    sOtherBranch.setBranchPlant('30')
    sOtherBranch.sync(spec, e1A)
    sOtherBranch.startCurrentCard()
    await Promise.resolve()
    await Promise.resolve()
    expect(sOtherBranch.snapshot.pendingDraft).toBeUndefined()

    const sOtherUser = new StackSession(() => {}, env)
    sOtherUser.setBranchPlant('00030')
    sOtherUser.sync(spec, e1B)
    sOtherUser.startCurrentCard()
    await Promise.resolve()
    await Promise.resolve()
    expect(sOtherUser.snapshot.pendingDraft).toBeUndefined()

    // Same scope (env + user + branchPlant + stackId + poNumber) recovers prompt draft after restart
    const sRestart = new StackSession(() => {}, env)
    sRestart.setBranchPlant('00030')
    sRestart.sync(spec, e1A)
    sRestart.startCurrentCard()
    await new Promise((r) => setTimeout(r, 10))
    expect(sRestart.snapshot.pendingDraft?.revision).toBe(1)
    expect(sRestart.snapshot.state.stagedLines).toEqual([])

    sRestart.resumePendingDraft()
    expect(sRestart.snapshot.pendingDraft).toBeUndefined()
    expect(sRestart.snapshot.state.stagedLines).toEqual([{ item: '00500', loc: 'DOCK1', qty: 4 }])
    expect(sRestart.snapshot.draftRevision).toBe(1)

    // Auto-resume mode restores immediately without prompting
    const autoSpec: StackSpec = {
      ...spec,
      meta: { ...spec.meta, draft: { ...spec.meta.draft!, resume: 'auto' } },
    }
    const sAuto = new StackSession(() => {}, env)
    sAuto.setBranchPlant('00030')
    sAuto.sync(autoSpec, e1A)
    sAuto.startCurrentCard()
    await new Promise((r) => setTimeout(r, 10))
    expect(sAuto.snapshot.pendingDraft).toBeUndefined()
    expect(sAuto.snapshot.state.stagedLines).toEqual([{ item: '00500', loc: 'DOCK1', qty: 4 }])
  })
})
