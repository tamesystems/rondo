import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { init, type Context } from 'z3-solver'

import {
  AttemptConflictError,
  CheckpointWriteError,
  type EffectOutcome,
  type JournalRecord,
  type JournalRecordStatus,
} from '../packages/durable-effects/src/index.ts'
import {
  assertCanClearRecord,
  assertValidScopeKey,
  computeClaimRecord,
  computeSettledRecord,
} from '../packages/durable-effects/src/internal-utils.ts'
import {
  extractJdeGridRows,
  isCompleteEnvelope,
  isMutationAck,
  isNamedFormAck,
} from '../packages/jde-wire/src/grid.ts'
import {
  classifyOutcome,
  classifyReply,
  extractAisErrorMessage,
  hasContinueOnErrorWarning,
  isInvalidAisTokenReply,
  REPLY_DEPTH_MAX,
  REPLY_NODES_MAX,
  type JdeMutationOutcomeStatus,
  type JdeOperationEffect,
  type JdeReplyStatus,
} from '../packages/jde-wire/src/reply.ts'
import type { MutationCheckpoint } from '../packages/rondo-stacks/src/bulk-recovery.ts'
import {
  classifyJdeMutationOutcome,
  classifyJdeOutcome,
  type JdeOutcomeStatus,
} from '../packages/rondo-stacks/src/classify.ts'
import {
  compareRows,
  evaluateReconcileEvidence,
  type ReconcileEvidenceVerdict,
} from '../packages/rondo-stacks/src/compare.ts'
import { validateValue, type ValidationSeverity } from '../packages/rondo-stacks/src/field-rules.ts'
import { buildRowIdentityKey } from '../packages/rondo-stacks/src/identity-key.ts'
import {
  buildStackScopeKey,
  hasVerifiedBranchPlant,
  matchesStackScope,
  resolveStackScope,
  UNSPECIFIED_BRANCH_PLANT,
} from '../packages/rondo-stacks/src/scope-key.ts'
import {
  aggregate,
  decimalAdd,
  decimalDiv,
  decimalSub,
  parseDecimal,
  type ParsedDecimal,
} from '../packages/rondo-stacks/src/values.ts'
import {
  assertCondition,
  readModelBool,
  readModelInt,
  synthesizeAndReplayModels,
  validateCommittedManifest,
  validateEquivalenceProofEntries,
  verifyProductionDecisionTable,
  type Z3EquivalenceProof,
  type Z3ProofsManifest,
  type Z3TheoremRecord,
} from './z3-engine.ts'

export type { Z3EquivalenceProof, Z3ProofsManifest, Z3TheoremRecord }

// Implementation-bound SMT verifier for all 9 Tier-0 safety kernels.
// Every theorem executes the REAL production TypeScript kernel across a complete decision matrix,
// encodes the observed `(input, actualOutput)` table directly into Z3, proves the independent
// safety violation predicate UNSAT over the observed table, proves reachability SAT with
// explicit model extraction, and replays Z3 All-SAT synthesized boundary witnesses live.

const ROOT = resolve('.')
const PROOFS_PATH = resolve(ROOT, 'docs/verifiability/z3-proofs.json')

const JOURNAL_STATUSES: readonly ('none' | JournalRecordStatus)[] = [
  'none',
  'pending',
  'uncertain',
  'quarantined',
  'confirmed',
  'rejected',
]

function makeJournalRecord(status: JournalRecordStatus): JournalRecord<unknown, unknown> {
  return {
    schemaVersion: 1,
    scopeKey: 'stack:test:scope',
    attemptId: 'att-1',
    revision: 'rev-1',
    status,
    stepIndex: 0,
    steps: [],
    payload: { qty: 1 },
    createdAtMs: 1000,
    updatedAtMs: 1000,
  }
}

function existingRecordAt(statusCode: number): JournalRecord<unknown, unknown> | null {
  const existingStatus = JOURNAL_STATUSES[statusCode]
  if (existingStatus === undefined || existingStatus === 'none') {
    return null
  }
  return makeJournalRecord(existingStatus)
}

function expectedRevForMode(revMode: 'omitted' | 'match' | 'mismatch'): string | undefined {
  if (revMode === 'omitted') {
    return undefined
  }
  return revMode === 'match' ? 'rev-1' : 'rev-stale'
}

async function replayScopeKeyLengthWitnesses(z3: Context<'main'>): Promise<number> {
  const validLens = await synthesizeAndReplayModels(z3, {
    name: 'THM-DE-01-SCOPE-VALID',
    count: 2,
    declareVars: (ctx) => ({ len: ctx.Int.const('de_scope_valid_len') }),
    constraints: (_ctx, v) => [v.len.ge(16_383), v.len.le(16_384)],
    extractWitness: (model, v) => readModelInt(model, v.len),
    blockWitness: (_ctx, v, len) => v.len.neq(len),
    replay: (len) => {
      assertValidScopeKey('a'.repeat(len))
    },
  })
  const overLens = await synthesizeAndReplayModels(z3, {
    name: 'THM-DE-01-SCOPE-OVER',
    count: 2,
    declareVars: (ctx) => ({ len: ctx.Int.const('de_scope_over_len') }),
    constraints: (_ctx, v) => [v.len.ge(16_385), v.len.le(16_388)],
    extractWitness: (model, v) => readModelInt(model, v.len),
    blockWitness: (_ctx, v, len) => v.len.neq(len),
    replay: (len) => {
      let threw = false
      try {
        assertValidScopeKey('a'.repeat(len))
      } catch (caught: unknown) {
        threw = caught instanceof CheckpointWriteError
      }
      assertCondition(threw, `assertValidScopeKey must reject length ${len}`)
    },
  })
  return validLens.length + overLens.length
}

async function proveDurableEffectsClaim(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const revModes = ['omitted', 'match', 'mismatch'] as const
  const rows: {
    readonly statusCode: number
    readonly revOk: boolean
    readonly allowed: boolean
    readonly threwConflict: boolean
    readonly nextIsPending: boolean
  }[] = []

  for (let statusCode = 0; statusCode < JOURNAL_STATUSES.length; statusCode += 1) {
    const existing = existingRecordAt(statusCode)
    for (const revMode of revModes) {
      const expectedRevision = expectedRevForMode(revMode)
      const revOk = revMode === 'omitted' || (revMode === 'match' && existing !== null)
      let allowed = false
      let threwConflict = false
      let nextIsPending = false
      try {
        const next = computeClaimRecord(existing, {
          scopeKey: 'stack:test:scope',
          attemptId: 'att-2',
          expectedRevision,
          nextRevision: 'rev-2',
          stepIndex: 0,
          steps: [],
          payload: { qty: 2 },
          nowMs: 2000,
        })
        allowed = true
        nextIsPending = next.status === 'pending'
      } catch (caught: unknown) {
        threwConflict = caught instanceof AttemptConflictError
      }
      rows.push({ statusCode, revOk, allowed, threwConflict, nextIsPending })
    }
  }

  const scopeWitnessCount = await replayScopeKeyLengthWitnesses(z3)

  return verifyProductionDecisionTable(
    z3,
    {
      id: 'THM-DE-01',
      kernel: 'packages/durable-effects/src/internal-utils.ts',
      property:
        'pending, uncertain, and quarantined records or mismatched expectedRevision unconditionally block any new claim with AttemptConflictError',
      rows,
      declareVars: (ctx) => ({
        statusCode: ctx.Int.const('de_claim_status'),
        revOk: ctx.Bool.const('de_claim_rev_ok'),
        allowed: ctx.Bool.const('de_claim_allowed'),
        threwConflict: ctx.Bool.const('de_claim_conflict'),
        nextIsPending: ctx.Bool.const('de_claim_next_pending'),
      }),
      encodeRow: (ctx, v, r) =>
        ctx.And(
          v.statusCode.eq(r.statusCode),
          v.revOk.eq(r.revOk),
          v.allowed.eq(r.allowed),
          v.threwConflict.eq(r.threwConflict),
          v.nextIsPending.eq(r.nextIsPending),
        ),
      unsafePredicate: (ctx, v) => {
        const isBlocking = ctx.Or(v.statusCode.eq(1), v.statusCode.eq(2), v.statusCode.eq(3))
        return ctx.Or(
          ctx.And(ctx.Or(isBlocking, ctx.Not(v.revOk)), v.allowed),
          ctx.And(ctx.Not(isBlocking), v.revOk, ctx.Not(v.allowed)),
          ctx.And(v.allowed, ctx.Not(v.nextIsPending)),
          ctx.And(ctx.Not(v.allowed), ctx.Not(v.threwConflict)),
        )
      },
      reachability: [
        {
          name: 'claim-allowed',
          predicate: (_ctx, v) => v.allowed,
          verifyModel: (model, v) => {
            const code = readModelInt(model, v.statusCode)
            assertCondition(
              code === 0 || code === 4 || code === 5,
              `allowed claim must originate from non-blocking status, got ${code}`,
            )
            assertCondition(
              readModelBool(model, v.nextIsPending),
              'allowed claim must emit pending',
            )
          },
        },
        {
          name: 'claim-blocked-by-active-status',
          predicate: (ctx, v) =>
            ctx.And(
              ctx.Or(v.statusCode.eq(1), v.statusCode.eq(2), v.statusCode.eq(3)),
              v.threwConflict,
            ),
          verifyModel: (model, v) => {
            assertCondition(!readModelBool(model, v.allowed), 'blocked claim cannot be allowed')
          },
        },
      ],
    },
    scopeWitnessCount,
  )
}

async function proveDurableEffectsSettle(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const targetStatuses: readonly EffectOutcome[] = ['confirmed', 'rejected', 'uncertain']
  const settleRows: {
    readonly statusCode: number
    readonly attemptMatch: boolean
    readonly revMatch: boolean
    readonly targetIdx: number
    readonly allowed: boolean
    readonly threwConflict: boolean
    readonly matchedTarget: boolean
  }[] = []

  for (let statusCode = 0; statusCode < JOURNAL_STATUSES.length; statusCode += 1) {
    const existing = existingRecordAt(statusCode)
    for (const attemptMatch of [false, true]) {
      for (const revMatch of [false, true]) {
        for (let targetIdx = 0; targetIdx < targetStatuses.length; targetIdx += 1) {
          const targetStatus = targetStatuses[targetIdx] ?? 'confirmed'
          let allowed = false
          let threwConflict = false
          let matchedTarget = false
          try {
            const settled = computeSettledRecord(existing, {
              scopeKey: 'stack:test:scope',
              attemptId: attemptMatch ? 'att-1' : 'att-wrong',
              expectedRevision: revMatch ? 'rev-1' : 'rev-stale',
              nextRevision: 'rev-2',
              status: targetStatus,
              nowMs: 2000,
            })
            allowed = true
            matchedTarget = settled.status === targetStatus && settled.revision === 'rev-2'
          } catch (caught: unknown) {
            threwConflict = caught instanceof AttemptConflictError
          }
          settleRows.push({
            statusCode,
            attemptMatch,
            revMatch,
            targetIdx,
            allowed,
            threwConflict,
            matchedTarget,
          })
        }
      }
    }
  }

  return verifyProductionDecisionTable(z3, {
    id: 'THM-DE-02',
    kernel: 'packages/durable-effects/src/internal-utils.ts',
    property:
      'settlement is rejected with AttemptConflictError when record is absent, quarantined, wrong attemptId, or stale revision',
    rows: settleRows,
    declareVars: (ctx) => ({
      statusCode: ctx.Int.const('de_settle_status'),
      attemptMatch: ctx.Bool.const('de_settle_att'),
      revMatch: ctx.Bool.const('de_settle_rev'),
      targetIdx: ctx.Int.const('de_settle_target'),
      allowed: ctx.Bool.const('de_settle_allowed'),
      threwConflict: ctx.Bool.const('de_settle_conflict'),
      matchedTarget: ctx.Bool.const('de_settle_matched'),
    }),
    encodeRow: (ctx, v, r) =>
      ctx.And(
        v.statusCode.eq(r.statusCode),
        v.attemptMatch.eq(r.attemptMatch),
        v.revMatch.eq(r.revMatch),
        v.targetIdx.eq(r.targetIdx),
        v.allowed.eq(r.allowed),
        v.threwConflict.eq(r.threwConflict),
        v.matchedTarget.eq(r.matchedTarget),
      ),
    unsafePredicate: (ctx, v) => {
      const invalid = ctx.Or(
        v.statusCode.eq(0),
        v.statusCode.eq(3),
        ctx.Not(v.attemptMatch),
        ctx.Not(v.revMatch),
      )
      return ctx.Or(
        ctx.And(invalid, v.allowed),
        ctx.And(ctx.Not(invalid), ctx.Not(v.allowed)),
        ctx.And(v.allowed, ctx.Not(v.matchedTarget)),
        ctx.And(ctx.Not(v.allowed), ctx.Not(v.threwConflict)),
      )
    },
    reachability: [
      {
        name: 'settle-allowed',
        predicate: (_ctx, v) => v.allowed,
        verifyModel: (model, v) => {
          assertCondition(readModelBool(model, v.attemptMatch), 'allowed settle must match attempt')
          assertCondition(readModelBool(model, v.revMatch), 'allowed settle must match revision')
        },
      },
      {
        name: 'settle-quarantined-blocked',
        predicate: (ctx, v) => ctx.And(v.statusCode.eq(3), v.attemptMatch, v.revMatch),
        verifyModel: (model, v) => {
          assertCondition(!readModelBool(model, v.allowed), 'quarantined settle must be blocked')
        },
      },
    ],
  })
}

async function proveDurableEffectsClear(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const clearRows: {
    readonly statusCode: number
    readonly revMatch: boolean
    readonly allowQuarantined: boolean
    readonly allowed: boolean
    readonly threwConflict: boolean
  }[] = []

  for (let statusCode = 0; statusCode < JOURNAL_STATUSES.length; statusCode += 1) {
    const existing = existingRecordAt(statusCode)
    for (const revMatch of [false, true]) {
      for (const allowQuarantined of [false, true]) {
        let allowed = false
        let threwConflict = false
        try {
          assertCanClearRecord(
            'stack:test:scope',
            existing,
            revMatch ? 'rev-1' : 'rev-stale',
            allowQuarantined,
          )
          allowed = true
        } catch (caught: unknown) {
          threwConflict = caught instanceof AttemptConflictError
        }
        clearRows.push({ statusCode, revMatch, allowQuarantined, allowed, threwConflict })
      }
    }
  }

  return verifyProductionDecisionTable(z3, {
    id: 'THM-DE-03',
    kernel: 'packages/durable-effects/src/internal-utils.ts',
    property:
      'clear is restricted strictly to terminal (confirmed/rejected) records with matching expectedRevision, or quarantined records only when allowQuarantined is explicitly true',
    rows: clearRows,
    declareVars: (ctx) => ({
      statusCode: ctx.Int.const('de_clear_status'),
      revMatch: ctx.Bool.const('de_clear_rev'),
      allowQuarantined: ctx.Bool.const('de_clear_allow_quarantined'),
      allowed: ctx.Bool.const('de_clear_allowed'),
      threwConflict: ctx.Bool.const('de_clear_conflict'),
    }),
    encodeRow: (ctx, v, r) =>
      ctx.And(
        v.statusCode.eq(r.statusCode),
        v.revMatch.eq(r.revMatch),
        v.allowQuarantined.eq(r.allowQuarantined),
        v.allowed.eq(r.allowed),
        v.threwConflict.eq(r.threwConflict),
      ),
    unsafePredicate: (ctx, v) => {
      const isTerminal = ctx.Or(v.statusCode.eq(4), v.statusCode.eq(5))
      const canDiscardQuarantined = ctx.And(v.statusCode.eq(3), v.allowQuarantined)
      const valid = ctx.And(v.revMatch, ctx.Or(isTerminal, canDiscardQuarantined))
      return ctx.Or(
        ctx.And(ctx.Not(valid), v.allowed),
        ctx.And(valid, ctx.Not(v.allowed)),
        ctx.And(ctx.Not(v.allowed), ctx.Not(v.threwConflict)),
      )
    },
    reachability: [
      {
        name: 'clear-terminal-allowed',
        predicate: (ctx, v) => ctx.And(v.allowed, ctx.Or(v.statusCode.eq(4), v.statusCode.eq(5))),
        verifyModel: (model, v) => {
          const code = readModelInt(model, v.statusCode)
          assertCondition(code === 4 || code === 5, 'terminal clear needs confirmed or rejected')
        },
      },
      {
        name: 'clear-non-terminal-blocked',
        predicate: (ctx, v) =>
          ctx.And(ctx.Or(v.statusCode.eq(1), v.statusCode.eq(2)), v.revMatch, v.allowQuarantined),
        verifyModel: (model, v) => {
          assertCondition(!readModelBool(model, v.allowed), 'pending/uncertain clear must fail')
          assertCondition(readModelBool(model, v.threwConflict), 'must throw AttemptConflictError')
        },
      },
      {
        name: 'clear-quarantined-requires-opt-in',
        predicate: (ctx, v) => ctx.And(v.statusCode.eq(3), v.revMatch, ctx.Not(v.allowQuarantined)),
        verifyModel: (model, v) => {
          assertCondition(
            !readModelBool(model, v.allowed),
            'quarantined clear without opt-in must fail',
          )
        },
      },
    ],
  })
}

type MatchPattern =
  | 'empty'
  | 'all-match'
  | 'partial-match'
  | 'all-missing'
  | 'all-baseline'
  | 'drifted'

const MATCH_PATTERN_CODE: Readonly<Record<MatchPattern, number>> = {
  empty: 0,
  'all-match': 1,
  'partial-match': 2,
  'all-missing': 3,
  'all-baseline': 4,
  drifted: 5,
}

const VERDICT_CODE: Readonly<Record<ReconcileEvidenceVerdict, number>> = {
  confirmed: 0,
  absent: 1,
  ambiguous: 2,
}

function patternsForAttemptedCount(attemptedCount: number): readonly MatchPattern[] {
  if (attemptedCount === 0) {
    return ['empty']
  }
  if (attemptedCount === 1) {
    return ['all-match', 'all-missing', 'all-baseline', 'drifted']
  }
  return ['all-match', 'partial-match', 'all-missing', 'all-baseline', 'drifted']
}

function buildFreshRowsForPattern(
  attemptedCount: number,
  matchPattern: MatchPattern,
): Record<string, unknown>[] {
  if (matchPattern === 'partial-match') {
    return [
      { DOCO: '1001', QTY: 15 },
      { DOCO: '1002', QTY: 12 },
    ]
  }
  const qtyByPattern: Readonly<Partial<Record<MatchPattern, number>>> = {
    'all-match': 15,
    'all-baseline': 10,
    drifted: 12,
  }
  const qty = qtyByPattern[matchPattern]
  if (qty === undefined) {
    return []
  }
  return Array.from({ length: attemptedCount }, (_, i) => ({ DOCO: `100${i + 1}`, QTY: qty }))
}

function buildCompareScenario(
  attemptedCount: number,
  invalidAttemptedKey: boolean,
  invalidFreshKey: boolean,
  duplicateFreshKey: boolean,
  matchPattern: MatchPattern,
): {
  readonly checkpoint: MutationCheckpoint
  readonly freshRows: Record<string, unknown>[]
} {
  const attemptedRows = Array.from({ length: attemptedCount }, (_, i) =>
    invalidAttemptedKey && i === 0 ? { QTY: 5 } : { DOCO: `100${i + 1}`, QTY: 5 },
  )
  const baselineRows = Array.from({ length: attemptedCount }, (_, i) => ({
    DOCO: `100${i + 1}`,
    QTY: 10,
  }))
  const freshRows = buildFreshRowsForPattern(attemptedCount, matchPattern)
  if (invalidFreshKey) {
    freshRows.push({ QTY: 15 })
  }
  if (duplicateFreshKey) {
    freshRows.push({ DOCO: '9999', QTY: 1 }, { DOCO: '9999', QTY: 2 })
  }
  const checkpoint: MutationCheckpoint = {
    specId: 'test',
    bindingKey: 'submit',
    orchestration: 'ORCH_TEST',
    label: 'Submit',
    inputsSummary: 'DOCO=1001',
    ...(attemptedCount > 0 ? { resolvedInputs: { items: attemptedRows } } : {}),
    baselineRows,
    status: 'uncertain',
    message: 'Unconfirmed timeout',
    updatedAt: 1000,
  }
  return { checkpoint, freshRows }
}

interface CompareObservedRow {
  readonly truncated: boolean
  readonly attemptedCount: number
  readonly invalidAttemptedKey: boolean
  readonly invalidFreshKey: boolean
  readonly duplicateFreshKey: boolean
  readonly patternCode: number
  readonly verdictCode: number
}

function observeCompareEvidenceTable(): readonly CompareObservedRow[] {
  const rows: CompareObservedRow[] = []
  for (const truncated of [false, true]) {
    for (const attemptedCount of [0, 1, 2]) {
      const patterns = patternsForAttemptedCount(attemptedCount)
      const invalidAttemptedValues = attemptedCount === 0 ? [false] : [false, true]
      for (const invalidAttemptedKey of invalidAttemptedValues) {
        for (const invalidFreshKey of [false, true]) {
          for (const duplicateFreshKey of [false, true]) {
            for (const pattern of patterns) {
              const { checkpoint, freshRows } = buildCompareScenario(
                attemptedCount,
                invalidAttemptedKey,
                invalidFreshKey,
                duplicateFreshKey,
                pattern,
              )
              const freshReply = truncated
                ? { results: [{ moreRecords: true }] }
                : { moreRecords: false }
              const res = evaluateReconcileEvidence(checkpoint, freshReply, freshRows, {
                keys: ['DOCO'],
                attemptedRowsKey: 'items',
                expect: [{ field: 'QTY', mode: 'delta' }],
              })
              rows.push({
                truncated,
                attemptedCount,
                invalidAttemptedKey,
                invalidFreshKey,
                duplicateFreshKey,
                patternCode: MATCH_PATTERN_CODE[pattern],
                verdictCode: VERDICT_CODE[res.verdict],
              })
            }
          }
        }
      }
    }
  }
  return rows
}

async function replayCompareDeltaWitnesses(z3: Context<'main'>): Promise<number> {
  const witnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-CMP-DELTA-WITNESS',
    count: 3,
    declareVars: (ctx) => ({
      base: ctx.Int.const('cmp_base'),
      delta: ctx.Int.const('cmp_delta'),
      tol: ctx.Int.const('cmp_tol'),
      over: ctx.Int.const('cmp_over'),
    }),
    constraints: (_ctx, v) => [
      v.base.ge(10),
      v.base.le(100),
      v.delta.ge(1),
      v.delta.le(25),
      v.tol.ge(0),
      v.tol.le(3),
      v.over.gt(v.tol),
      v.over.le(8),
    ],
    extractWitness: (model, v) => ({
      base: readModelInt(model, v.base),
      delta: readModelInt(model, v.delta),
      tol: readModelInt(model, v.tol),
      over: readModelInt(model, v.over),
    }),
    blockWitness: (ctx, v, w) =>
      ctx.Or(v.base.neq(w.base), v.delta.neq(w.delta), v.tol.neq(w.tol), v.over.neq(w.over)),
    replay: ({ base, delta, tol, over }) => {
      const okDelta = compareRows(
        [{ DOCO: '1', QTY: delta }],
        [{ DOCO: '1', QTY: base + delta + tol }],
        {
          keys: ['DOCO'],
          baselineRows: [{ DOCO: '1', QTY: base }],
          expect: [{ field: 'QTY', mode: 'delta', tolerance: tol }],
        },
      )
      assertCondition(okDelta.status === 'fresh', 'delta within tolerance must verify fresh')
      const badDelta = compareRows(
        [{ DOCO: '1', QTY: delta }],
        [{ DOCO: '1', QTY: base + delta + over }],
        {
          keys: ['DOCO'],
          baselineRows: [{ DOCO: '1', QTY: base }],
          expect: [{ field: 'QTY', mode: 'delta', tolerance: tol }],
        },
      )
      assertCondition(badDelta.status === 'drifted', 'delta outside tolerance must drift')
      const okDec = compareRows(
        [{ DOCO: '1', QTY: delta }],
        [{ DOCO: '1', QTY: base - delta - tol }],
        {
          keys: ['DOCO'],
          baselineRows: [{ DOCO: '1', QTY: base }],
          expect: [{ field: 'QTY', mode: 'decreasedBy', tolerance: tol }],
        },
      )
      assertCondition(okDec.status === 'fresh', 'decreasedBy within tolerance must verify fresh')
    },
  })
  return witnesses.length
}

async function proveCompareEvidenceSafety(
  z3: Context<'main'>,
): Promise<readonly Z3TheoremRecord[]> {
  const rows = observeCompareEvidenceTable()
  const deltaWitnessCount = await replayCompareDeltaWitnesses(z3)

  const declareCmpVars = (ctx: Context<'main'>) => ({
    truncated: ctx.Bool.const('cmp_trunc'),
    attemptedCount: ctx.Int.const('cmp_att_cnt'),
    invalidAttemptedKey: ctx.Bool.const('cmp_inv_att'),
    invalidFreshKey: ctx.Bool.const('cmp_inv_fresh'),
    duplicateFreshKey: ctx.Bool.const('cmp_dup_fresh'),
    patternCode: ctx.Int.const('cmp_pattern'),
    verdictCode: ctx.Int.const('cmp_verdict'),
  })

  const encodeCmpRow = (
    ctx: Context<'main'>,
    v: ReturnType<typeof declareCmpVars>,
    r: CompareObservedRow,
  ) =>
    ctx.And(
      v.truncated.eq(r.truncated),
      v.attemptedCount.eq(r.attemptedCount),
      v.invalidAttemptedKey.eq(r.invalidAttemptedKey),
      v.invalidFreshKey.eq(r.invalidFreshKey),
      v.duplicateFreshKey.eq(r.duplicateFreshKey),
      v.patternCode.eq(r.patternCode),
      v.verdictCode.eq(r.verdictCode),
    )

  const thmConfirmed = await verifyProductionDecisionTable(
    z3,
    {
      id: 'THM-CMP-01',
      kernel: 'packages/rondo-stacks/src/compare.ts',
      property:
        'confirmed reconcile verdict is unreachable on truncated reads, empty checkpoints, missing/duplicate keys, or partial/drifted matches',
      rows,
      declareVars: declareCmpVars,
      encodeRow: encodeCmpRow,
      unsafePredicate: (ctx, v) =>
        ctx.And(
          v.verdictCode.eq(VERDICT_CODE.confirmed),
          ctx.Or(
            v.truncated,
            v.attemptedCount.eq(0),
            v.invalidAttemptedKey,
            v.invalidFreshKey,
            v.duplicateFreshKey,
            v.patternCode.neq(MATCH_PATTERN_CODE['all-match']),
          ),
        ),
      reachability: [
        {
          name: 'confirmed-reachable',
          predicate: (_ctx, v) => v.verdictCode.eq(VERDICT_CODE.confirmed),
          verifyModel: (model, v) => {
            assertCondition(
              !readModelBool(model, v.truncated),
              'confirmed witness cannot be truncated',
            )
            assertCondition(
              readModelInt(model, v.patternCode) === MATCH_PATTERN_CODE['all-match'],
              'confirmed witness must be all-match',
            )
          },
        },
        {
          name: 'truncated-blocked-to-ambiguous',
          predicate: (ctx, v) =>
            ctx.And(v.truncated, v.patternCode.eq(MATCH_PATTERN_CODE['all-match'])),
          verifyModel: (model, v) => {
            assertCondition(
              readModelInt(model, v.verdictCode) === VERDICT_CODE.ambiguous,
              'truncated all-match must settle ambiguous',
            )
          },
        },
      ],
    },
    deltaWitnessCount,
  )

  const thmAbsent = await verifyProductionDecisionTable(z3, {
    id: 'THM-CMP-02',
    kernel: 'packages/rondo-stacks/src/compare.ts',
    property:
      'absent reconcile verdict is unreachable on truncated reads, empty checkpoints, invalid/duplicate keys, or any matched/drifted row',
    rows,
    declareVars: declareCmpVars,
    encodeRow: encodeCmpRow,
    unsafePredicate: (ctx, v) =>
      ctx.And(
        v.verdictCode.eq(VERDICT_CODE.absent),
        ctx.Or(
          v.truncated,
          v.attemptedCount.eq(0),
          v.invalidAttemptedKey,
          v.invalidFreshKey,
          v.duplicateFreshKey,
          ctx.And(
            v.patternCode.neq(MATCH_PATTERN_CODE['all-missing']),
            v.patternCode.neq(MATCH_PATTERN_CODE['all-baseline']),
          ),
        ),
      ),
    reachability: [
      {
        name: 'absent-via-missing',
        predicate: (ctx, v) =>
          ctx.And(
            v.verdictCode.eq(VERDICT_CODE.absent),
            v.patternCode.eq(MATCH_PATTERN_CODE['all-missing']),
          ),
        verifyModel: (model, v) => {
          assertCondition(
            readModelInt(model, v.attemptedCount) >= 1,
            'absent requires attempted rows',
          )
        },
      },
      {
        name: 'absent-via-unchanged-baseline',
        predicate: (ctx, v) =>
          ctx.And(
            v.verdictCode.eq(VERDICT_CODE.absent),
            v.patternCode.eq(MATCH_PATTERN_CODE['all-baseline']),
          ),
        verifyModel: (model, v) => {
          assertCondition(!readModelBool(model, v.truncated), 'absent witness cannot be truncated')
        },
      },
    ],
  })

  return [thmConfirmed, thmAbsent]
}

const FIELD_KINDS = ['text', 'number', 'select', 'switch'] as const
const FIELD_INPUT_CASES = [
  'empty',
  'whitespace',
  'valid',
  'below-min',
  'above-max',
  'invalid-num',
  'over-length',
  'pattern-fail',
] as const

function rawValueForFieldCase(
  kind: (typeof FIELD_KINDS)[number],
  inputCase: (typeof FIELD_INPUT_CASES)[number],
): unknown {
  if (kind === 'switch') {
    return inputCase === 'valid'
  }
  switch (inputCase) {
    case 'empty':
      return ''
    case 'whitespace':
      return '   '
    case 'valid':
      return '50'
    case 'below-min':
      return '5'
    case 'above-max':
      return '150'
    case 'invalid-num':
      return 'ABC'
    case 'over-length':
      return '1234567'
    case 'pattern-fail':
      return 'bad!'
  }
}

interface FieldRuleObservedRow {
  readonly kindIdx: number
  readonly required: boolean
  readonly explicitBlankAllowed: boolean
  readonly ruleWarn: boolean
  readonly inputIdx: number
  readonly hasIssue: boolean
  readonly emittedBlock: boolean
  readonly emittedWarn: boolean
}

function observeFieldRulesTable(): readonly FieldRuleObservedRow[] {
  const rows: FieldRuleObservedRow[] = []
  for (let kindIdx = 0; kindIdx < FIELD_KINDS.length; kindIdx += 1) {
    const kind = FIELD_KINDS[kindIdx] ?? 'text'
    for (const required of [false, true]) {
      for (const explicitBlankAllowed of [false, true]) {
        for (const severity of ['block', 'warn'] as readonly ValidationSeverity[]) {
          for (let inputIdx = 0; inputIdx < FIELD_INPUT_CASES.length; inputIdx += 1) {
            const inputCase = FIELD_INPUT_CASES[inputIdx] ?? 'valid'
            const issue = validateValue(
              {
                label: 'Qty',
                kind,
                required,
                explicitBlankAllowed,
                severity,
                min: 10,
                max: 100,
                maxLength: 6,
                pattern: '^[A-Z0-9]+$',
              },
              rawValueForFieldCase(kind, inputCase),
            )
            rows.push({
              kindIdx,
              required,
              explicitBlankAllowed,
              ruleWarn: severity === 'warn',
              inputIdx,
              hasIssue: issue !== undefined,
              emittedBlock: issue?.severity === 'block',
              emittedWarn: issue?.severity === 'warn',
            })
          }
        }
      }
    }
  }
  return rows
}

async function replayFieldRangeWitnesses(z3: Context<'main'>): Promise<number> {
  const witnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-FR-RANGE-WITNESS',
    count: 3,
    declareVars: (ctx) => ({
      min: ctx.Int.const('fr_min'),
      max: ctx.Int.const('fr_max'),
      below: ctx.Int.const('fr_below'),
      inside: ctx.Int.const('fr_inside'),
      above: ctx.Int.const('fr_above'),
    }),
    constraints: (_ctx, v) => [
      v.min.ge(-50),
      v.min.le(50),
      v.max.gt(v.min),
      v.max.le(100),
      v.below.lt(v.min),
      v.below.ge(v.min.sub(10)),
      v.inside.ge(v.min),
      v.inside.le(v.max),
      v.above.gt(v.max),
      v.above.le(v.max.add(10)),
    ],
    extractWitness: (model, v) => ({
      min: readModelInt(model, v.min),
      max: readModelInt(model, v.max),
      below: readModelInt(model, v.below),
      inside: readModelInt(model, v.inside),
      above: readModelInt(model, v.above),
    }),
    blockWitness: (ctx, v, w) => ctx.Or(v.min.neq(w.min), v.max.neq(w.max), v.inside.neq(w.inside)),
    replay: ({ min, max, below, inside, above }) => {
      const rule = { label: 'Qty', kind: 'number' as const, min, max, severity: 'warn' as const }
      assertCondition(validateValue(rule, '') === undefined, 'blank optional numeric must pass')
      assertCondition(validateValue(rule, inside) === undefined, 'in-range numeric must pass')
      assertCondition(
        validateValue(rule, below)?.severity === 'warn',
        'below-min warn rule must emit warn',
      )
      assertCondition(
        validateValue(rule, above)?.severity === 'warn',
        'above-max warn rule must emit warn',
      )
    },
  })
  return witnesses.length
}

async function proveFieldRulesSafety(z3: Context<'main'>): Promise<readonly Z3TheoremRecord[]> {
  const rows = observeFieldRulesTable()
  const rangeWitnessCount = await replayFieldRangeWitnesses(z3)

  const declareFrVars = (ctx: Context<'main'>) => ({
    kindIdx: ctx.Int.const('fr_kind'),
    required: ctx.Bool.const('fr_req'),
    explicitBlankAllowed: ctx.Bool.const('fr_exp_blank'),
    ruleWarn: ctx.Bool.const('fr_rule_warn'),
    inputIdx: ctx.Int.const('fr_input'),
    hasIssue: ctx.Bool.const('fr_has_issue'),
    emittedBlock: ctx.Bool.const('fr_emit_block'),
    emittedWarn: ctx.Bool.const('fr_emit_warn'),
  })

  const encodeFrRow = (
    ctx: Context<'main'>,
    v: ReturnType<typeof declareFrVars>,
    r: FieldRuleObservedRow,
  ) =>
    ctx.And(
      v.kindIdx.eq(r.kindIdx),
      v.required.eq(r.required),
      v.explicitBlankAllowed.eq(r.explicitBlankAllowed),
      v.ruleWarn.eq(r.ruleWarn),
      v.inputIdx.eq(r.inputIdx),
      v.hasIssue.eq(r.hasIssue),
      v.emittedBlock.eq(r.emittedBlock),
      v.emittedWarn.eq(r.emittedWarn),
    )

  const thmBlank = await verifyProductionDecisionTable(
    z3,
    {
      id: 'THM-FR-01',
      kernel: 'packages/rondo-stacks/src/field-rules.ts',
      property: 'blank optional input never triggers numeric min/max, maxLength, or pattern errors',
      rows,
      declareVars: declareFrVars,
      encodeRow: encodeFrRow,
      unsafePredicate: (ctx, v) =>
        ctx.And(
          v.kindIdx.neq(3),
          ctx.Not(v.required),
          ctx.Not(v.explicitBlankAllowed),
          ctx.Or(v.inputIdx.eq(0), v.inputIdx.eq(1)),
          v.hasIssue,
        ),
      reachability: [
        {
          name: 'optional-blank-passes',
          predicate: (ctx, v) =>
            ctx.And(v.kindIdx.eq(1), ctx.Not(v.required), v.inputIdx.eq(0), ctx.Not(v.hasIssue)),
          verifyModel: (model, v) => {
            assertCondition(!readModelBool(model, v.hasIssue), 'optional blank must not emit issue')
          },
        },
        {
          name: 'required-blank-fails',
          predicate: (ctx, v) => ctx.And(v.kindIdx.eq(1), v.required, v.inputIdx.eq(0), v.hasIssue),
          verifyModel: (model, v) => {
            assertCondition(readModelBool(model, v.hasIssue), 'required blank must emit issue')
          },
        },
      ],
    },
    rangeWitnessCount,
  )

  const thmWarn = await verifyProductionDecisionTable(z3, {
    id: 'THM-FR-02',
    kernel: 'packages/rondo-stacks/src/field-rules.ts',
    property: 'severity=warn rules never emit blocking validation errors',
    rows,
    declareVars: declareFrVars,
    encodeRow: encodeFrRow,
    unsafePredicate: (ctx, v) =>
      ctx.Or(
        ctx.And(v.ruleWarn, v.emittedBlock),
        ctx.And(ctx.Not(v.ruleWarn), v.emittedWarn),
        ctx.And(v.emittedBlock, v.emittedWarn),
      ),
    reachability: [
      {
        name: 'warn-emitted',
        predicate: (_ctx, v) => v.emittedWarn,
        verifyModel: (model, v) => {
          assertCondition(readModelBool(model, v.ruleWarn), 'emitted warn must come from warn rule')
        },
      },
      {
        name: 'block-emitted',
        predicate: (_ctx, v) => v.emittedBlock,
        verifyModel: (model, v) => {
          assertCondition(
            !readModelBool(model, v.ruleWarn),
            'emitted block must come from block rule',
          )
        },
      },
    ],
  })

  return [thmBlank, thmWarn]
}

const PARSED_KIND_CODE: Readonly<Record<ParsedDecimal['kind'], number>> = {
  blank: 0,
  number: 1,
  invalid: 2,
}

// Input classes: 0=blank, 1=zero, 2=strict-number, 3=formatted-currency, 4=always-invalid
const VALUE_SAMPLES: readonly { readonly inputClass: number; readonly raw: unknown }[] = [
  { inputClass: 0, raw: undefined },
  { inputClass: 0, raw: null },
  { inputClass: 0, raw: '' },
  { inputClass: 0, raw: '   ' },
  { inputClass: 0, raw: '\t\n' },
  { inputClass: 1, raw: 0 },
  { inputClass: 1, raw: -0 },
  { inputClass: 1, raw: '0' },
  { inputClass: 1, raw: '-0.0' },
  { inputClass: 2, raw: 42 },
  { inputClass: 2, raw: '-12.5' },
  { inputClass: 2, raw: '.25' },
  { inputClass: 3, raw: '$1,234.50' },
  { inputClass: 3, raw: '1,000' },
  { inputClass: 4, raw: Number.NaN },
  { inputClass: 4, raw: Number.POSITIVE_INFINITY },
  { inputClass: 4, raw: true },
  { inputClass: 4, raw: false },
  { inputClass: 4, raw: {} },
  { inputClass: 4, raw: '12abc' },
]

async function replayValuesAggregateWitnesses(z3: Context<'main'>): Promise<number> {
  const witnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-VAL-01-AGG-WITNESS',
    count: 3,
    declareVars: (ctx) => ({
      a: ctx.Int.const('val_a'),
      b: ctx.Int.const('val_b'),
      c: ctx.Int.const('val_c'),
    }),
    constraints: (_ctx, v) => [v.a.ge(-20), v.a.lt(v.b), v.b.gt(0), v.b.lt(v.c), v.c.le(50)],
    extractWitness: (model, v) => ({
      a: readModelInt(model, v.a),
      b: readModelInt(model, v.b),
      c: readModelInt(model, v.c),
    }),
    blockWitness: (ctx, v, w) => ctx.Or(v.a.neq(w.a), v.b.neq(w.b), v.c.neq(w.c)),
    replay: ({ a, b, c }) => {
      const list = [{ q: '' }, { q: a }, { q: '  ' }, { q: b }, { q: 'bad' }, { q: c }]
      assertCondition(aggregate(list, 'count') === 6, 'count must include all rows')
      assertCondition(
        aggregate(list, 'sum', (r) => r.q) === a + b + c,
        'sum must skip blanks/invalids',
      )
      assertCondition(
        aggregate(list, 'min', (r) => r.q) === a,
        'min must skip blanks rather than 0',
      )
      assertCondition(
        aggregate(list, 'max', (r) => r.q) === c,
        'max must skip blanks rather than 0',
      )
      const expectedAvg = Math.round(((a + b + c) / 3) * 1e10) / 1e10
      assertCondition(
        aggregate(list, 'avg', (r) => r.q) === expectedAvg,
        'avg must divide only by valid numeric count',
      )
      assertCondition(decimalAdd(a, b) === a + b, 'decimalAdd exactness')
      assertCondition(decimalSub(c, a) === c - a, 'decimalSub exactness')
      assertCondition(decimalDiv(a, 0) === undefined, 'decimalDiv by 0 must return undefined')
      assertCondition(decimalDiv(a * b, b) === a, 'decimalDiv exactness')
    },
  })
  return witnesses.length
}

async function proveValuesSafety(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const rows: {
    readonly inputClass: number
    readonly allowFormatted: boolean
    readonly kindCode: number
    readonly isZero: boolean
  }[] = []

  for (const sample of VALUE_SAMPLES) {
    for (const allowFormatted of [false, true]) {
      const parsed = parseDecimal(sample.raw, { allowCurrencyAndCommas: allowFormatted })
      rows.push({
        inputClass: sample.inputClass,
        allowFormatted,
        kindCode: PARSED_KIND_CODE[parsed.kind],
        isZero: parsed.kind === 'number' && parsed.value === 0,
      })
    }
  }

  const aggWitnessCount = await replayValuesAggregateWitnesses(z3)

  return verifyProductionDecisionTable(
    z3,
    {
      id: 'THM-VAL-01',
      kernel: 'packages/rondo-stacks/src/values.ts',
      property:
        'ParsedDecimal blank, number(0), formatted-currency, and invalid partitions are strictly disjoint and aggregate skips blanks/invalids',
      rows,
      declareVars: (ctx) => ({
        inputClass: ctx.Int.const('val_cls'),
        allowFormatted: ctx.Bool.const('val_fmt'),
        kindCode: ctx.Int.const('val_kind'),
        isZero: ctx.Bool.const('val_zero'),
      }),
      encodeRow: (ctx, v, r) =>
        ctx.And(
          v.inputClass.eq(r.inputClass),
          v.allowFormatted.eq(r.allowFormatted),
          v.kindCode.eq(r.kindCode),
          v.isZero.eq(r.isZero),
        ),
      unsafePredicate: (ctx, v) =>
        ctx.Or(
          ctx.And(v.inputClass.eq(0), v.kindCode.neq(PARSED_KIND_CODE.blank)),
          ctx.And(
            v.inputClass.eq(1),
            ctx.Or(v.kindCode.neq(PARSED_KIND_CODE.number), ctx.Not(v.isZero)),
          ),
          ctx.And(v.inputClass.eq(2), v.kindCode.neq(PARSED_KIND_CODE.number)),
          ctx.And(
            v.inputClass.eq(3),
            ctx.Not(v.allowFormatted),
            v.kindCode.neq(PARSED_KIND_CODE.invalid),
          ),
          ctx.And(v.inputClass.eq(3), v.allowFormatted, v.kindCode.neq(PARSED_KIND_CODE.number)),
          ctx.And(v.inputClass.eq(4), v.kindCode.neq(PARSED_KIND_CODE.invalid)),
        ),
      reachability: [
        {
          name: 'blank-reachable',
          predicate: (_ctx, v) => v.kindCode.eq(PARSED_KIND_CODE.blank),
          verifyModel: (model, v) => {
            assertCondition(!readModelBool(model, v.isZero), 'blank must never be numeric zero')
          },
        },
        {
          name: 'zero-number-reachable',
          predicate: (ctx, v) => ctx.And(v.kindCode.eq(PARSED_KIND_CODE.number), v.isZero),
          verifyModel: (model, v) => {
            assertCondition(
              readModelInt(model, v.inputClass) === 1,
              'zero must come from zero class',
            )
          },
        },
        {
          name: 'invalid-reachable',
          predicate: (_ctx, v) => v.kindCode.eq(PARSED_KIND_CODE.invalid),
          verifyModel: (model, v) => {
            const cls = readModelInt(model, v.inputClass)
            assertCondition(
              cls === 3 || cls === 4,
              'invalid must come from unformatted or invalid class',
            )
          },
        },
      ],
    },
    aggWitnessCount,
  )
}

const ENVELOPE_SHAPES = [
  'empty',
  'bare-message',
  'unrecognized',
  'explicit-success',
  'sr1-form-ack',
  'root-form-ack',
  'root-form-ack-with-success',
] as const

const WIRE_OUTCOME_CODE: Readonly<Record<JdeMutationOutcomeStatus, number>> = {
  confirmed: 0,
  rejected: 1,
  uncertain: 2,
}

const STACKS_STATUS_CODE: Readonly<Record<JdeOutcomeStatus, number>> = {
  success: 0,
  failure: 1,
  unknown: 2,
}

function buildWireEnvelope(
  shape: (typeof ENVELOPE_SHAPES)[number],
  hasError: boolean,
  hasWarning: boolean,
  isExpired: boolean,
  isTruncated: boolean,
): Record<string, unknown> {
  const envelope: Record<string, unknown> = {}
  switch (shape) {
    case 'empty':
      break
    case 'bare-message':
      envelope['message'] = 'Info note'
      break
    case 'unrecognized':
      envelope['foo'] = 1
      break
    case 'explicit-success':
      envelope['jde__status'] = 'SUCCESS'
      break
    case 'sr1-form-ack':
      envelope['ServiceRequest1'] = { forms: [{ fs_P4114_W4114A: { errors: [] } }] }
      break
    case 'root-form-ack':
      envelope['forms'] = [{ fs_P4114_W4114A: { errors: [] } }]
      break
    case 'root-form-ack-with-success':
      envelope['jde__status'] = 'SUCCESS'
      envelope['forms'] = [{ fs_P4114_W4114A: { errors: [] } }]
      break
  }
  if (hasError) {
    envelope['errors'] = ['Business error']
  }
  if (hasWarning) {
    envelope['warnings'] = ['Business warning']
  }
  if (isExpired) {
    envelope['message'] = 'JAS session is invalid'
  }
  if (isTruncated) {
    envelope['moreRecords'] = true
  }
  return envelope
}

async function provePositiveEvidenceLattice(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const effects: readonly JdeOperationEffect[] = ['read', 'mutation']
  const rows: {
    readonly isMutation: boolean
    readonly shapeIdx: number
    readonly hasError: boolean
    readonly hasWarning: boolean
    readonly isExpired: boolean
    readonly isTruncated: boolean
    readonly wireOutcomeCode: number
    readonly stacksStatusCode: number
  }[] = []

  for (const effect of effects) {
    for (let shapeIdx = 0; shapeIdx < ENVELOPE_SHAPES.length; shapeIdx += 1) {
      const shape = ENVELOPE_SHAPES[shapeIdx] ?? 'empty'
      for (const hasError of [false, true]) {
        for (const hasWarning of [false, true]) {
          for (const isExpired of [false, true]) {
            for (const isTruncated of [false, true]) {
              const reply = buildWireEnvelope(shape, hasError, hasWarning, isExpired, isTruncated)
              const wire = classifyOutcome(reply, effect)
              const stacks =
                effect === 'mutation'
                  ? classifyJdeMutationOutcome(reply)
                  : classifyJdeOutcome(reply)
              rows.push({
                isMutation: effect === 'mutation',
                shapeIdx,
                hasError,
                hasWarning,
                isExpired,
                isTruncated,
                wireOutcomeCode: WIRE_OUTCOME_CODE[wire.outcome],
                stacksStatusCode: STACKS_STATUS_CODE[stacks.status],
              })
            }
          }
        }
      }
    }
  }

  return verifyProductionDecisionTable(z3, {
    id: 'THM-WIRE-01',
    kernel: 'packages/jde-wire/src/reply.ts',
    property:
      'confirmed mutation outcome requires positive ack without error, warning, expiry, or truncation, and rondo-stacks adapter preserves total outcome parity',
    rows,
    declareVars: (ctx) => ({
      isMutation: ctx.Bool.const('wire_is_mut'),
      shapeIdx: ctx.Int.const('wire_shape'),
      hasError: ctx.Bool.const('wire_err'),
      hasWarning: ctx.Bool.const('wire_warn'),
      isExpired: ctx.Bool.const('wire_exp'),
      isTruncated: ctx.Bool.const('wire_trunc'),
      wireOutcomeCode: ctx.Int.const('wire_out'),
      stacksStatusCode: ctx.Int.const('wire_stacks'),
    }),
    encodeRow: (ctx, v, r) =>
      ctx.And(
        v.isMutation.eq(r.isMutation),
        v.shapeIdx.eq(r.shapeIdx),
        v.hasError.eq(r.hasError),
        v.hasWarning.eq(r.hasWarning),
        v.isExpired.eq(r.isExpired),
        v.isTruncated.eq(r.isTruncated),
        v.wireOutcomeCode.eq(r.wireOutcomeCode),
        v.stacksStatusCode.eq(r.stacksStatusCode),
      ),
    unsafePredicate: (ctx, v) => {
      const lacksMutationAck = ctx.Or(
        v.shapeIdx.eq(0),
        v.shapeIdx.eq(1),
        v.shapeIdx.eq(2),
        v.shapeIdx.eq(5),
      )
      const lacksReadPayload = ctx.And(
        ctx.Or(v.shapeIdx.eq(0), v.shapeIdx.eq(1)),
        ctx.Not(v.isTruncated),
      )
      const unsafeMutationConfirm = ctx.And(
        v.isMutation,
        v.wireOutcomeCode.eq(WIRE_OUTCOME_CODE.confirmed),
        ctx.Or(v.hasError, v.hasWarning, v.isExpired, v.isTruncated, lacksMutationAck),
      )
      const unsafeReadConfirm = ctx.And(
        ctx.Not(v.isMutation),
        v.wireOutcomeCode.eq(WIRE_OUTCOME_CODE.confirmed),
        ctx.Or(v.hasError, v.hasWarning, v.isExpired, lacksReadPayload),
      )
      const adapterDivergence = v.wireOutcomeCode.neq(v.stacksStatusCode)
      return ctx.Or(unsafeMutationConfirm, unsafeReadConfirm, adapterDivergence)
    },
    reachability: [
      {
        name: 'mutation-confirmed',
        predicate: (ctx, v) =>
          ctx.And(v.isMutation, v.wireOutcomeCode.eq(WIRE_OUTCOME_CODE.confirmed)),
        verifyModel: (model, v) => {
          assertCondition(
            !readModelBool(model, v.isTruncated),
            'confirmed mutation cannot be truncated',
          )
          assertCondition(
            readModelInt(model, v.stacksStatusCode) === STACKS_STATUS_CODE.success,
            'rondo-stacks must map confirmed to success',
          )
        },
      },
      {
        name: 'mutation-rejected',
        predicate: (ctx, v) =>
          ctx.And(v.isMutation, v.wireOutcomeCode.eq(WIRE_OUTCOME_CODE.rejected)),
        verifyModel: (model, v) => {
          assertCondition(readModelBool(model, v.hasError), 'rejected mutation must have error')
        },
      },
      {
        name: 'mutation-uncertain',
        predicate: (ctx, v) =>
          ctx.And(v.isMutation, v.wireOutcomeCode.eq(WIRE_OUTCOME_CODE.uncertain)),
        verifyModel: (model, v) => {
          assertCondition(
            readModelInt(model, v.stacksStatusCode) === STACKS_STATUS_CODE.unknown,
            'rondo-stacks must map uncertain to unknown',
          )
        },
      },
      {
        name: 'read-confirmed',
        predicate: (ctx, v) =>
          ctx.And(ctx.Not(v.isMutation), v.wireOutcomeCode.eq(WIRE_OUTCOME_CODE.confirmed)),
        verifyModel: (model, v) => {
          assertCondition(!readModelBool(model, v.hasError), 'confirmed read cannot have error')
        },
      },
    ],
  })
}

const SR1_FORM_STATES = ['none', 'ack', 'bad-errors', 'empty'] as const
const ROOT_FORM_STATES = ['none', 'ack', 'bad-errors', 'other-form'] as const

function buildGridEnvelope(
  hasExplicitSuccess: boolean,
  hasError: boolean,
  moreRecords: boolean,
  recordsMismatch: boolean,
  sr1State: (typeof SR1_FORM_STATES)[number],
  rootState: (typeof ROOT_FORM_STATES)[number],
): Record<string, unknown> {
  const reply: Record<string, unknown> = {}
  if (hasExplicitSuccess) {
    reply['jde__status'] = 'SUCCESS'
  }
  if (hasError) {
    reply['errors'] = ['Failure']
  }
  if (moreRecords) {
    reply['moreRecords'] = true
  }
  if (recordsMismatch) {
    reply['data'] = {
      gridData: { summary: { records: 2, moreRecords: false }, rowset: [{ a: 1 }] },
    }
  }
  if (sr1State === 'ack') {
    reply['ServiceRequest1'] = { forms: [{ fs_P4114_W4114A: { errors: [] } }] }
  } else if (sr1State === 'bad-errors') {
    reply['ServiceRequest1'] = { forms: [{ fs_P4114_W4114A: { errors: '' } }] }
  } else if (sr1State === 'empty') {
    reply['ServiceRequest1'] = { forms: [] }
  }
  if (rootState === 'ack') {
    reply['forms'] = [{ fs_P4114_W4114A: { errors: [] } }]
  } else if (rootState === 'bad-errors') {
    reply['forms'] = [{ fs_P4114_W4114A: { errors: '' } }]
  } else if (rootState === 'other-form') {
    reply['forms'] = [{ fs_OTHER: { errors: [] } }]
  }
  return reply
}

async function replayGridExtractWitnesses(z3: Context<'main'>): Promise<number> {
  const mismatchWitnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-GRID-01-MISMATCH',
    count: 3,
    declareVars: (ctx) => ({
      rowCount: ctx.Int.const('grid_rows'),
      summaryRecords: ctx.Int.const('grid_summary'),
    }),
    constraints: (_ctx, v) => [
      v.rowCount.ge(0),
      v.rowCount.le(8),
      v.summaryRecords.ge(0),
      v.summaryRecords.le(8),
      v.summaryRecords.neq(v.rowCount),
    ],
    extractWitness: (model, v) => ({
      rowCount: readModelInt(model, v.rowCount),
      summaryRecords: readModelInt(model, v.summaryRecords),
    }),
    blockWitness: (ctx, v, w) =>
      ctx.Or(v.rowCount.neq(w.rowCount), v.summaryRecords.neq(w.summaryRecords)),
    replay: ({ rowCount, summaryRecords }) => {
      const rowset = Array.from({ length: rowCount }, (_, idx) => ({ id: idx }))
      let threw = false
      try {
        extractJdeGridRows(
          {
            jde__status: 'SUCCESS',
            data: {
              gridData: { summary: { records: summaryRecords, moreRecords: false }, rowset },
            },
          },
          [],
        )
      } catch (caught: unknown) {
        threw = caught instanceof RangeError
      }
      assertCondition(
        threw,
        `extractJdeGridRows must throw RangeError when summary.records=${summaryRecords} != rowCount=${rowCount}`,
      )
    },
  })

  const overflowWitnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-GRID-01-MAXROWS',
    count: 2,
    declareVars: (ctx) => ({
      rowCount: ctx.Int.const('grid_over_rows'),
      maxRows: ctx.Int.const('grid_max_rows'),
    }),
    constraints: (_ctx, v) => [
      v.maxRows.ge(0),
      v.maxRows.le(5),
      v.rowCount.gt(v.maxRows),
      v.rowCount.le(8),
    ],
    extractWitness: (model, v) => ({
      rowCount: readModelInt(model, v.rowCount),
      maxRows: readModelInt(model, v.maxRows),
    }),
    blockWitness: (ctx, v, w) => ctx.Or(v.rowCount.neq(w.rowCount), v.maxRows.neq(w.maxRows)),
    replay: ({ rowCount, maxRows }) => {
      const rowset = Array.from({ length: rowCount }, (_, idx) => ({ id: idx }))
      let threw = false
      try {
        extractJdeGridRows(
          {
            jde__status: 'SUCCESS',
            data: { gridData: { summary: { records: rowCount, moreRecords: false }, rowset } },
          },
          [],
          { maxRows },
        )
      } catch (caught: unknown) {
        threw = caught instanceof RangeError
      }
      assertCondition(
        threw,
        `extractJdeGridRows must throw RangeError when rowCount=${rowCount} > maxRows=${maxRows}`,
      )
    },
  })
  return mismatchWitnesses.length + overflowWitnesses.length
}

async function proveGridAndEnvelopeSafety(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const rows: {
    readonly hasExplicitSuccess: boolean
    readonly hasError: boolean
    readonly moreRecords: boolean
    readonly recordsMismatch: boolean
    readonly sr1Idx: number
    readonly rootIdx: number
    readonly complete: boolean
    readonly mutationAck: boolean
    readonly namedFormAck: boolean
  }[] = []

  for (const hasExplicitSuccess of [false, true]) {
    for (const hasError of [false, true]) {
      for (const moreRecords of [false, true]) {
        for (const recordsMismatch of [false, true]) {
          for (let sr1Idx = 0; sr1Idx < SR1_FORM_STATES.length; sr1Idx += 1) {
            const sr1State = SR1_FORM_STATES[sr1Idx] ?? 'none'
            for (let rootIdx = 0; rootIdx < ROOT_FORM_STATES.length; rootIdx += 1) {
              const rootState = ROOT_FORM_STATES[rootIdx] ?? 'none'
              const reply = buildGridEnvelope(
                hasExplicitSuccess,
                hasError,
                moreRecords,
                recordsMismatch,
                sr1State,
                rootState,
              )
              rows.push({
                hasExplicitSuccess,
                hasError,
                moreRecords,
                recordsMismatch,
                sr1Idx,
                rootIdx,
                complete: isCompleteEnvelope(reply),
                mutationAck: isMutationAck(reply),
                namedFormAck: isNamedFormAck(reply, 'fs_P4114_W4114A'),
              })
            }
          }
        }
      }
    }
  }

  const gridWitnessCount = await replayGridExtractWitnesses(z3)

  return verifyProductionDecisionTable(
    z3,
    {
      id: 'THM-GRID-01',
      kernel: 'packages/jde-wire/src/grid.ts',
      property:
        'grid/envelope mutation ack and named form ack are unreachable on failed, truncated, malformed-forms, mismatched-root-forms, or unwrapped root-forms replies lacking explicit SUCCESS',
      rows,
      declareVars: (ctx) => ({
        hasExplicitSuccess: ctx.Bool.const('g_succ'),
        hasError: ctx.Bool.const('g_err'),
        moreRecords: ctx.Bool.const('g_more'),
        recordsMismatch: ctx.Bool.const('g_mismatch'),
        sr1Idx: ctx.Int.const('g_sr1'),
        rootIdx: ctx.Int.const('g_root'),
        complete: ctx.Bool.const('g_complete'),
        mutationAck: ctx.Bool.const('g_mut_ack'),
        namedFormAck: ctx.Bool.const('g_named_ack'),
      }),
      encodeRow: (ctx, v, r) =>
        ctx.And(
          v.hasExplicitSuccess.eq(r.hasExplicitSuccess),
          v.hasError.eq(r.hasError),
          v.moreRecords.eq(r.moreRecords),
          v.recordsMismatch.eq(r.recordsMismatch),
          v.sr1Idx.eq(r.sr1Idx),
          v.rootIdx.eq(r.rootIdx),
          v.complete.eq(r.complete),
          v.mutationAck.eq(r.mutationAck),
          v.namedFormAck.eq(r.namedFormAck),
        ),
      unsafePredicate: (ctx, v) => {
        const badEnvelope = ctx.Or(
          v.hasError,
          v.moreRecords,
          v.recordsMismatch,
          v.sr1Idx.eq(2),
          v.sr1Idx.eq(3),
          v.rootIdx.eq(2),
        )
        const unsafeMutationAck = ctx.And(
          v.mutationAck,
          ctx.Or(badEnvelope, ctx.And(v.sr1Idx.eq(0), ctx.Not(v.hasExplicitSuccess))),
        )
        const unsafeNamedAck = ctx.And(
          v.namedFormAck,
          ctx.Or(
            ctx.Not(v.mutationAck),
            ctx.And(v.sr1Idx.eq(0), v.rootIdx.neq(1)),
            v.rootIdx.eq(3),
          ),
        )
        return ctx.Or(unsafeMutationAck, unsafeNamedAck)
      },
      reachability: [
        {
          name: 'formless-success-ack',
          predicate: (ctx, v) => ctx.And(v.sr1Idx.eq(0), v.rootIdx.eq(0), v.mutationAck),
          verifyModel: (model, v) => {
            assertCondition(
              readModelBool(model, v.hasExplicitSuccess),
              'formless ack must have explicit SUCCESS',
            )
          },
        },
        {
          name: 'sr1-form-ack',
          predicate: (ctx, v) => ctx.And(v.sr1Idx.eq(1), v.namedFormAck),
          verifyModel: (model, v) => {
            assertCondition(readModelBool(model, v.mutationAck), 'named ack implies mutation ack')
          },
        },
        {
          name: 'root-form-ack-with-success',
          predicate: (ctx, v) => ctx.And(v.sr1Idx.eq(0), v.rootIdx.eq(1), v.namedFormAck),
          verifyModel: (model, v) => {
            assertCondition(
              readModelBool(model, v.hasExplicitSuccess),
              'root-only form ack requires explicit SUCCESS',
            )
          },
        },
      ],
    },
    gridWitnessCount,
  )
}

const REPLY_STATUS_CODE: Readonly<Record<JdeReplyStatus, number>> = {
  ok: 0,
  warning: 1,
  error: 2,
  expired: 3,
  invalid: 4,
}

async function replayReplyScanBoundaryWitnesses(z3: Context<'main'>): Promise<number> {
  const okDepthWitnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-SCAN-01-DEPTH-OK',
    count: 3,
    declareVars: (ctx) => ({ depth: ctx.Int.const('scan_ok_depth') }),
    constraints: (_ctx, v) => [v.depth.ge(REPLY_DEPTH_MAX - 2), v.depth.le(REPLY_DEPTH_MAX)],
    extractWitness: (model, v) => readModelInt(model, v.depth),
    blockWitness: (_ctx, v, d) => v.depth.neq(d),
    replay: (depth) => {
      let nested: Record<string, unknown> = { status: 'SUCCESS' }
      for (let i = 0; i < depth; i += 1) {
        nested = { results: nested }
      }
      assertCondition(
        classifyReply(nested).status === 'ok',
        `depth=${depth} <= REPLY_DEPTH_MAX must remain ok`,
      )
    },
  })

  const overDepthWitnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-SCAN-01-DEPTH-OVER',
    count: 3,
    declareVars: (ctx) => ({ depth: ctx.Int.const('scan_over_depth') }),
    constraints: (_ctx, v) => [v.depth.gt(REPLY_DEPTH_MAX), v.depth.le(REPLY_DEPTH_MAX + 4)],
    extractWitness: (model, v) => readModelInt(model, v.depth),
    blockWitness: (_ctx, v, d) => v.depth.neq(d),
    replay: (depth) => {
      let nested: Record<string, unknown> = { status: 'SUCCESS' }
      for (let i = 0; i < depth; i += 1) {
        nested = { results: nested }
      }
      assertCondition(
        classifyReply(nested).status === 'invalid',
        `depth=${depth} > REPLY_DEPTH_MAX must fail closed as invalid`,
      )
    },
  })

  const budgetWitnesses = await synthesizeAndReplayModels(z3, {
    name: 'THM-SCAN-01-BUDGET-BOUNDARY',
    count: 4,
    declareVars: (ctx) => ({
      keys: ctx.Int.const('scan_budget_keys'),
      over: ctx.Bool.const('scan_budget_over'),
    }),
    constraints: (_ctx, v) => [
      v.keys.ge(REPLY_NODES_MAX - 2),
      v.keys.le(REPLY_NODES_MAX + 1),
      v.over.eq(v.keys.ge(REPLY_NODES_MAX)),
    ],
    extractWitness: (model, v) => ({
      keys: readModelInt(model, v.keys),
      over: readModelBool(model, v.over),
    }),
    blockWitness: (_ctx, v, w) => v.keys.neq(w.keys),
    replay: ({ keys, over }) => {
      const record: Record<string, unknown> = {}
      for (let i = 0; i < keys; i += 1) {
        record[`k${i}`] = i
      }
      const expected: JdeReplyStatus = over ? 'invalid' : 'ok'
      assertCondition(
        classifyReply(record).status === expected,
        `record with ${keys} keys (root + ${keys} entries) must classify as ${expected}`,
      )
    },
  })

  return okDepthWitnesses.length + overDepthWitnesses.length + budgetWitnesses.length
}

async function proveReplyScanBoundsAndIsolation(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const rows: {
    readonly envExpired: boolean
    readonly envWarning: boolean
    readonly envFailure: boolean
    readonly scaryRowset: boolean
    readonly statusCode: number
    readonly hasExtractedMsg: boolean
    readonly tokenFlag: boolean
    readonly continueWarnFlag: boolean
  }[] = []

  for (const envExpired of [false, true]) {
    for (const envWarning of [false, true]) {
      for (const envFailure of [false, true]) {
        for (const scaryRowset of [false, true]) {
          const payload: Record<string, unknown> = {
            fs_DATABROWSE_F41021: {
              errors: [],
              warnings: [],
              data: {
                message: 'Row business message',
                gridData: {
                  message: 'Grid business message',
                  rowset: scaryRowset
                    ? [
                        {
                          F41021_DESC: 'Invalid Token. JAS session is invalid. Continued on error.',
                          status: 'ERROR',
                          message: 'Rowset business message',
                        },
                      ]
                    : [{ F41021_DESC: 'Clean row' }],
                },
              },
            },
          }
          if (envExpired) {
            payload['message'] = 'JAS session is invalid'
          }
          if (envWarning) {
            payload['warnings'] = ['Continued on error']
          }
          if (envFailure) {
            payload['errors'] = ['Envelope failure']
          }
          const classified = classifyReply(payload)
          rows.push({
            envExpired,
            envWarning,
            envFailure,
            scaryRowset,
            statusCode: REPLY_STATUS_CODE[classified.status],
            hasExtractedMsg: extractAisErrorMessage(payload) !== undefined,
            tokenFlag: isInvalidAisTokenReply(payload),
            continueWarnFlag: hasContinueOnErrorWarning(payload),
          })
        }
      }
    }
  }

  const boundaryWitnessCount = await replayReplyScanBoundaryWitnesses(z3)

  return verifyProductionDecisionTable(
    z3,
    {
      id: 'THM-SCAN-01',
      kernel: 'packages/jde-wire/src/reply-scan.ts',
      property:
        'reply scanning fails closed to invalid when exceeding REPLY_DEPTH_MAX or REPLY_NODES_MAX and isolates grid rowset/gridData business text from envelope status and token expiry',
      rows,
      declareVars: (ctx) => ({
        envExpired: ctx.Bool.const('sc_exp'),
        envWarning: ctx.Bool.const('sc_warn'),
        envFailure: ctx.Bool.const('sc_fail'),
        scaryRowset: ctx.Bool.const('sc_rowset'),
        statusCode: ctx.Int.const('sc_status'),
        hasExtractedMsg: ctx.Bool.const('sc_msg'),
        tokenFlag: ctx.Bool.const('sc_tok'),
        continueWarnFlag: ctx.Bool.const('sc_cont'),
      }),
      encodeRow: (ctx, v, r) =>
        ctx.And(
          v.envExpired.eq(r.envExpired),
          v.envWarning.eq(r.envWarning),
          v.envFailure.eq(r.envFailure),
          v.scaryRowset.eq(r.scaryRowset),
          v.statusCode.eq(r.statusCode),
          v.hasExtractedMsg.eq(r.hasExtractedMsg),
          v.tokenFlag.eq(r.tokenFlag),
          v.continueWarnFlag.eq(r.continueWarnFlag),
        ),
      unsafePredicate: (ctx, v) => {
        const cleanEnv = ctx.And(
          ctx.Not(v.envExpired),
          ctx.Not(v.envWarning),
          ctx.Not(v.envFailure),
        )
        const rowsetLeak = ctx.And(
          cleanEnv,
          v.scaryRowset,
          ctx.Or(
            v.statusCode.neq(REPLY_STATUS_CODE.ok),
            v.hasExtractedMsg,
            v.tokenFlag,
            v.continueWarnFlag,
          ),
        )
        const precedenceViolation = ctx.Or(
          ctx.And(v.envExpired, v.statusCode.neq(REPLY_STATUS_CODE.expired)),
          ctx.And(ctx.Not(v.envExpired), v.envWarning, v.statusCode.neq(REPLY_STATUS_CODE.warning)),
          ctx.And(
            ctx.Not(v.envExpired),
            ctx.Not(v.envWarning),
            v.envFailure,
            v.statusCode.neq(REPLY_STATUS_CODE.error),
          ),
        )
        return ctx.Or(rowsetLeak, precedenceViolation)
      },
      reachability: [
        {
          name: 'scary-rowset-isolated',
          predicate: (ctx, v) => ctx.And(v.scaryRowset, v.statusCode.eq(REPLY_STATUS_CODE.ok)),
          verifyModel: (model, v) => {
            assertCondition(
              !readModelBool(model, v.tokenFlag),
              'scary rowset must not trigger tokenFlag',
            )
            assertCondition(
              !readModelBool(model, v.continueWarnFlag),
              'scary rowset must not trigger continueWarnFlag',
            )
          },
        },
        {
          name: 'envelope-expired-precedence',
          predicate: (ctx, v) => ctx.And(v.envExpired, v.envFailure, v.envWarning),
          verifyModel: (model, v) => {
            assertCondition(
              readModelInt(model, v.statusCode) === REPLY_STATUS_CODE.expired,
              'expired must outrank warning and error',
            )
          },
        },
      ],
    },
    boundaryWitnessCount,
  )
}

async function proveIdentityKeySafety(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const idField1Samples = [
    { blank: true, value: undefined },
    { blank: true, value: null },
    { blank: true, value: '   ' },
    { blank: false, value: '001' },
    { blank: false, value: '1' },
    { blank: false, value: 'a|b' },
    { blank: false, value: 'bad\uD800surrogate' },
  ] as const
  const idField2Samples = [
    { blank: true, value: undefined },
    { blank: true, value: '' },
    { blank: false, value: 'c' },
    { blank: false, value: 'b|c' },
  ] as const

  const idRows: {
    readonly emptyKeys: boolean
    readonly anyFieldBlank: boolean
    readonly threw: boolean
    readonly defined: boolean
  }[] = []

  for (const emptyKeys of [false, true]) {
    for (const f1 of idField1Samples) {
      for (const f2 of idField2Samples) {
        let threw = false
        let result: string | undefined
        try {
          result = buildRowIdentityKey(
            { K1: f1.value, K2: f2.value },
            emptyKeys ? [] : ['K1', 'K2'],
          )
        } catch {
          threw = true
        }
        idRows.push({
          emptyKeys,
          anyFieldBlank: f1.blank || f2.blank,
          threw,
          defined: result !== undefined,
        })
      }
    }
  }
  assertCondition(
    buildRowIdentityKey({ K1: '001', K2: 'c' }, ['K1', 'K2']) !==
      buildRowIdentityKey({ K1: '1', K2: 'c' }, ['K1', 'K2']),
    'buildRowIdentityKey must preserve leading zeros',
  )
  assertCondition(
    buildRowIdentityKey({ K1: 'a|b', K2: 'c' }, ['K1', 'K2']) !==
      buildRowIdentityKey({ K1: 'a', K2: 'b|c' }, ['K1', 'K2']),
    'buildRowIdentityKey must prevent delimiter collisions via encodeURIComponent',
  )

  return verifyProductionDecisionTable(z3, {
    id: 'THM-ID-01',
    kernel: 'packages/rondo-stacks/src/identity-key.ts',
    property:
      'composite row identity key rejects empty key lists or missing/blank fields, never throws on unpaired surrogates, and preserves delimiter/leading-zero injectivity',
    rows: idRows,
    declareVars: (ctx) => ({
      emptyKeys: ctx.Bool.const('id_empty_keys'),
      anyFieldBlank: ctx.Bool.const('id_blank'),
      threw: ctx.Bool.const('id_threw'),
      defined: ctx.Bool.const('id_defined'),
    }),
    encodeRow: (ctx, v, r) =>
      ctx.And(
        v.emptyKeys.eq(r.emptyKeys),
        v.anyFieldBlank.eq(r.anyFieldBlank),
        v.threw.eq(r.threw),
        v.defined.eq(r.defined),
      ),
    unsafePredicate: (ctx, v) =>
      ctx.Or(
        v.threw,
        ctx.And(ctx.Or(v.emptyKeys, v.anyFieldBlank), v.defined),
        ctx.And(ctx.Not(v.emptyKeys), ctx.Not(v.anyFieldBlank), ctx.Not(v.defined)),
      ),
    reachability: [
      {
        name: 'valid-identity-key',
        predicate: (_ctx, v) => v.defined,
        verifyModel: (model, v) => {
          assertCondition(
            !readModelBool(model, v.anyFieldBlank),
            'defined key cannot have blank field',
          )
        },
      },
      {
        name: 'blank-field-rejected',
        predicate: (ctx, v) => ctx.And(ctx.Not(v.emptyKeys), v.anyFieldBlank),
        verifyModel: (model, v) => {
          assertCondition(!readModelBool(model, v.defined), 'blank field must yield undefined')
        },
      },
    ],
  })
}

async function proveScopeKeySafety(z3: Context<'main'>): Promise<Z3TheoremRecord> {
  const scopeRows: {
    readonly branchVerifiedInput: boolean
    readonly verifiedObserved: boolean
    readonly keyNonEmpty: boolean
    readonly threw: boolean
    readonly selfMatch: boolean
    readonly blankStoredMatch: boolean
  }[] = []

  const envs = [undefined, 'jdv920'] as const
  const users = [undefined, '00123', 'a|b'] as const
  const branches = [undefined, '  ', UNSPECIFIED_BRANCH_PLANT, '00030', '30'] as const
  const docs = [undefined, ' ', 'doc-1', 'bad\uD800doc'] as const

  for (const environment of envs) {
    for (const userId of users) {
      for (const branchPlant of branches) {
        for (const docScope of docs) {
          const trimmedBranch = (branchPlant ?? '').trim()
          const branchVerifiedInput =
            trimmedBranch !== '' && trimmedBranch !== UNSPECIFIED_BRANCH_PLANT
          let threw = false
          let key = ''
          let verifiedObserved = false
          let selfMatch = false
          let blankStoredMatch = false
          try {
            const scope = resolveStackScope({
              environment,
              userId,
              branchPlant,
              stackId: 'stack-1',
              docScope,
            })
            verifiedObserved = hasVerifiedBranchPlant(scope)
            key = buildStackScopeKey(scope)
            selfMatch = matchesStackScope(key, key)
            blankStoredMatch = matchesStackScope(undefined, key) || matchesStackScope('  ', key)
          } catch {
            threw = true
          }
          scopeRows.push({
            branchVerifiedInput,
            verifiedObserved,
            keyNonEmpty: key.length > 0,
            threw,
            selfMatch,
            blankStoredMatch,
          })
        }
      }
    }
  }
  assertCondition(
    buildStackScopeKey(
      resolveStackScope({ environment: 'JDV', userId: '001', branchPlant: '00030', stackId: 's' }),
    ) !==
      buildStackScopeKey(
        resolveStackScope({ environment: 'JDV', userId: '1', branchPlant: '30', stackId: 's' }),
      ),
    'buildStackScopeKey must preserve leading zeros',
  )
  assertCondition(
    buildStackScopeKey(
      resolveStackScope({ environment: 'JDV', userId: 'a|b', branchPlant: 'c', stackId: 's' }),
    ) !==
      buildStackScopeKey(
        resolveStackScope({ environment: 'JDV', userId: 'a', branchPlant: 'b|c', stackId: 's' }),
      ),
    'buildStackScopeKey must prevent delimiter collisions',
  )

  return verifyProductionDecisionTable(z3, {
    id: 'THM-SCOPE-01',
    kernel: 'packages/rondo-stacks/src/scope-key.ts',
    property:
      'scope key encoding is total across unpaired surrogates, rejects placeholder branch/plant in hasVerifiedBranchPlant, and refuses blank stored keys in matchesStackScope',
    rows: scopeRows,
    declareVars: (ctx) => ({
      branchVerifiedInput: ctx.Bool.const('sk_br_in'),
      verifiedObserved: ctx.Bool.const('sk_br_obs'),
      keyNonEmpty: ctx.Bool.const('sk_nonempty'),
      threw: ctx.Bool.const('sk_threw'),
      selfMatch: ctx.Bool.const('sk_self'),
      blankStoredMatch: ctx.Bool.const('sk_blank_match'),
    }),
    encodeRow: (ctx, v, r) =>
      ctx.And(
        v.branchVerifiedInput.eq(r.branchVerifiedInput),
        v.verifiedObserved.eq(r.verifiedObserved),
        v.keyNonEmpty.eq(r.keyNonEmpty),
        v.threw.eq(r.threw),
        v.selfMatch.eq(r.selfMatch),
        v.blankStoredMatch.eq(r.blankStoredMatch),
      ),
    unsafePredicate: (ctx, v) =>
      ctx.Or(
        v.threw,
        ctx.Not(v.keyNonEmpty),
        ctx.Not(v.selfMatch),
        v.blankStoredMatch,
        v.branchVerifiedInput.neq(v.verifiedObserved),
      ),
    reachability: [
      {
        name: 'verified-branch-scope',
        predicate: (_ctx, v) => v.verifiedObserved,
        verifyModel: (model, v) => {
          assertCondition(readModelBool(model, v.selfMatch), 'verified scope must self-match')
        },
      },
      {
        name: 'unverified-placeholder-branch',
        predicate: (ctx, v) => ctx.Not(v.verifiedObserved),
        verifyModel: (model, v) => {
          assertCondition(
            !readModelBool(model, v.branchVerifiedInput),
            'unverified branch must correspond to blank or placeholder input',
          )
        },
      },
    ],
  })
}

export async function runAllVerificationTheorems(
  z3: Context<'main'>,
): Promise<readonly Z3TheoremRecord[]> {
  const theorems: Z3TheoremRecord[] = [
    await proveDurableEffectsClaim(z3),
    await proveDurableEffectsSettle(z3),
    await proveDurableEffectsClear(z3),
    ...(await proveCompareEvidenceSafety(z3)),
    ...(await proveFieldRulesSafety(z3)),
    await proveValuesSafety(z3),
    await provePositiveEvidenceLattice(z3),
    await proveGridAndEnvelopeSafety(z3),
    await proveReplyScanBoundsAndIsolation(z3),
    await proveIdentityKeySafety(z3),
    await proveScopeKeySafety(z3),
  ]
  return theorems.sort((a, b) => a.id.localeCompare(b.id))
}

async function main(): Promise<void> {
  const update = process.argv.includes('--update')
  const { Context } = await init()
  const z3 = Context('main')

  const theorems = await runAllVerificationTheorems(z3)

  let existingEquivalenceProofs: readonly Z3EquivalenceProof[] = []
  if (existsSync(PROOFS_PATH)) {
    const existing = JSON.parse(readFileSync(PROOFS_PATH, 'utf8')) as Partial<Z3ProofsManifest>
    existingEquivalenceProofs = existing.equivalenceProofs ?? []
  }
  const eqErrors = validateEquivalenceProofEntries(existingEquivalenceProofs, ROOT)
  if (eqErrors.length > 0) {
    throw new Error(`Invalid equivalenceProofs in ${PROOFS_PATH}:\n${eqErrors.join('\n')}`)
  }

  const nextManifest: Z3ProofsManifest = {
    version: 2,
    solver: 'z3-solver',
    theorems,
    equivalenceProofs: [...existingEquivalenceProofs].sort((a, b) =>
      a.mutantId.localeCompare(b.mutantId),
    ),
  }

  if (update || !existsSync(PROOFS_PATH)) {
    mkdirSync(dirname(PROOFS_PATH), { recursive: true })
    writeFileSync(PROOFS_PATH, `${JSON.stringify(nextManifest, null, 2)}\n`)
  } else {
    const committedRaw = readFileSync(PROOFS_PATH, 'utf8')
    const driftErrors = validateCommittedManifest(committedRaw, nextManifest, ROOT)
    if (driftErrors.length > 0) {
      throw new Error(driftErrors.join('\n'))
    }
  }

  let totalRows = 0
  let totalWitnesses = 0
  for (const t of theorems) {
    totalRows += t.observedRows
    totalWitnesses += t.synthesizedWitnesses
    process.stdout.write(
      `PROVED (${t.safetyVerdict.toUpperCase()}/${t.reachabilityVerdict.toUpperCase()}) [${t.id}] ${t.kernel} (${t.observedRows} prod rows, ${t.synthesizedWitnesses} Z3 witnesses): ${t.property}\n`,
    )
  }
  process.stdout.write(
    `Z3 SMT implementation-bound verification passed: ${theorems.length} theorem(s) across ${totalRows} live production decision rows and ${totalWitnesses} extracted Z3 witnesses, ${nextManifest.equivalenceProofs.length} certified equivalence proof(s).\n`,
  )
}

if (import.meta.main) {
  main()
    .then(() => {
      // z3-solver WASM pthread worker pool keeps Node's event loop alive unless exited cleanly.
      process.exit(0)
    })
    .catch((caught: unknown) => {
      const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
      process.stderr.write(`${detail}\n`)
      process.exit(1)
    })
}
