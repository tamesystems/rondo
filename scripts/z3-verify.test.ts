import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { init } from 'z3-solver'

import {
  readModelBool,
  readModelInt,
  synthesizeAndReplayModels,
  validateCommittedManifest,
  validateEquivalenceProofEntries,
  verifyProductionDecisionTable,
  type Z3ProofsManifest,
} from './z3-engine.ts'

describe('implementation-bound Z3 decision verification engine', () => {
  it('rejects a broken production observer with a concrete Z3 SAT counterexample (non-tautology proof)', async () => {
    const { Context } = await init()
    const z3 = Context('main')

    // Simulate a broken claim function that accidentally allows claiming over a 'quarantined' record.
    const brokenClaim = (status: 'none' | 'pending' | 'quarantined') => status !== 'pending'
    const rows = (['none', 'pending', 'quarantined'] as const).map((status, code) => ({
      code,
      allowed: brokenClaim(status),
    }))

    await expect(
      verifyProductionDecisionTable(z3, {
        id: 'TEST-BROKEN-CLAIM',
        kernel: 'packages/durable-effects/src/internal-utils.ts',
        property: 'pending and quarantined records must block claims',
        rows,
        declareVars: (ctx) => ({
          code: ctx.Int.const('t_code'),
          allowed: ctx.Bool.const('t_allowed'),
        }),
        encodeRow: (ctx, v, r) => ctx.And(v.code.eq(r.code), v.allowed.eq(r.allowed)),
        unsafePredicate: (ctx, v) => ctx.And(ctx.Or(v.code.eq(1), v.code.eq(2)), v.allowed),
        reachability: [
          {
            name: 'claim-allowed',
            predicate: (_ctx, v) => v.allowed,
            verifyModel: (model, v) => {
              expect(readModelBool(model, v.allowed)).toBe(true)
            },
          },
        ],
      }),
    ).rejects.toThrow(/verdict=sat[\s\S]*Counterexample model:/)
  })

  it('rejects vacuous decision tables when reachability predicate is UNSAT', async () => {
    const { Context } = await init()
    const z3 = Context('main')

    const rows = [
      { flag: false, out: false },
      { flag: true, out: false },
    ]

    await expect(
      verifyProductionDecisionTable(z3, {
        id: 'TEST-VACUOUS',
        kernel: 'packages/jde-wire/src/reply.ts',
        property: 'must actually reach positive outcome',
        rows,
        declareVars: (ctx) => ({
          flag: ctx.Bool.const('v_flag'),
          out: ctx.Bool.const('v_out'),
        }),
        encodeRow: (ctx, v, r) => ctx.And(v.flag.eq(r.flag), v.out.eq(r.out)),
        unsafePredicate: (ctx, v) => ctx.And(ctx.Not(v.flag), v.out),
        reachability: [
          {
            name: 'positive-reachable',
            predicate: (_ctx, v) => v.out,
            verifyModel: () => {},
          },
        ],
      }),
    ).rejects.toThrow(/vacuous table/)
  })

  it('synthesizes distinct concrete All-SAT witnesses and replays them against production logic', async () => {
    const { Context } = await init()
    const z3 = Context('main')
    const replayed: number[] = []

    const witnesses = await synthesizeAndReplayModels(z3, {
      name: 'TEST-ALL-SAT',
      count: 3,
      declareVars: (ctx) => ({ n: ctx.Int.const('w_n') }),
      constraints: (_ctx, v) => [v.n.ge(10), v.n.le(12)],
      extractWitness: (model, v) => readModelInt(model, v.n),
      blockWitness: (_ctx, v, n) => v.n.neq(n),
      replay: (n) => {
        replayed.push(n)
      },
    })

    expect(witnesses).toHaveLength(3)
    expect(new Set(replayed)).toEqual(new Set([10, 11, 12]))
  })

  it('detects full-ledger drift on any theorem field, not just theorem IDs', () => {
    const root = resolve('.')
    const committedRaw = readFileSync(resolve(root, 'docs/verifiability/z3-proofs.json'), 'utf8')
    const parsed = JSON.parse(committedRaw) as Z3ProofsManifest

    // Exact match passes with zero drift errors
    expect(validateCommittedManifest(committedRaw, parsed, root)).toEqual([])

    // Tampering with observedRows, verdict, or property (while keeping identical theorem IDs) must fail
    const mutatedRows: Z3ProofsManifest = {
      ...parsed,
      theorems: parsed.theorems.map((t, idx) =>
        idx === 0 ? { ...t, observedRows: t.observedRows + 1 } : t,
      ),
    }
    expect(validateCommittedManifest(committedRaw, mutatedRows, root).length).toBeGreaterThan(0)

    const mutatedProperty: Z3ProofsManifest = {
      ...parsed,
      theorems: parsed.theorems.map((t, idx) =>
        idx === 0 ? { ...t, property: 'tampered property' } : t,
      ),
    }
    expect(validateCommittedManifest(committedRaw, mutatedProperty, root).length).toBeGreaterThan(0)

    // Invalid equivalence proof pointing to a nonexistent file must fail validation
    const eqErrors = validateEquivalenceProofEntries(
      [
        {
          mutantId: 'm-1',
          proofId: 'EQ-1',
          file: 'packages/does-not-exist/src/nope.ts',
          domain: 'int',
          rationale: 'bogus',
        },
      ],
      root,
    )
    expect(eqErrors.some((msg) => msg.includes('missing file'))).toBe(true)
  })
})
