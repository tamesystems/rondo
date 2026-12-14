import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Bool, Context, Model } from 'z3-solver'

// Implementation-bound SMT verification engine for Tier-0 safety kernels.
//
// Zero tautological `P ∧ ¬P` formulas:
// 1. `verifyProductionDecisionTable` executes the REAL production kernel across a complete
//    finite input matrix, encodes the observed `(input, actualOutput)` truth table directly into
//    Z3 as the transition relation `Obs(vars)`, and verifies:
//      - Safety: `Obs(vars) ∧ unsafePredicate(vars)` is `unsat` (any broken production branch
//        changes `Obs` so Z3 immediately returns `sat` with the exact counterexample row).
//      - Non-vacuity: every required `reachability` predicate is `sat` over `Obs(vars)`, and
//        the concrete Z3 `model` is extracted and inspected via `verifyModel` (never discarded).
// 2. `synthesizeAndReplayModels` runs Z3 All-SAT (via blocking clauses) to synthesize distinct
//    concrete witnesses over unbounded integer/boundary domains, extracts every model via
//    `model.eval(...)`, and replays each concrete witness directly against production code.

export type Z3SolverVerdict = 'sat' | 'unsat' | 'unknown'

export type VerificationMethod = 'production-table-smt' | 'production-table-and-witness-smt'

export interface Z3TheoremRecord {
  readonly id: string
  readonly kernel: string
  readonly property: string
  readonly method: VerificationMethod
  readonly safetyVerdict: Z3SolverVerdict
  readonly reachabilityVerdict: Z3SolverVerdict
  readonly observedRows: number
  readonly synthesizedWitnesses: number
}

export interface Z3EquivalenceProof {
  readonly mutantId: string
  readonly proofId: string
  readonly file: string
  readonly domain: string
  readonly rationale: string
}

export interface Z3ProofsManifest {
  readonly version: 2
  readonly solver: 'z3-solver'
  readonly theorems: readonly Z3TheoremRecord[]
  readonly equivalenceProofs: readonly Z3EquivalenceProof[]
}

export interface ReachabilityCheck<Vars> {
  readonly name: string
  readonly predicate: (z3: Context<'main'>, vars: Vars) => Bool<'main'>
  readonly verifyModel: (model: Model<'main'>, vars: Vars) => void
}

export interface ProductionTableSpec<Row, Vars> {
  readonly id: string
  readonly kernel: string
  readonly property: string
  readonly rows: readonly Row[]
  readonly declareVars: (z3: Context<'main'>) => Vars
  readonly encodeRow: (z3: Context<'main'>, vars: Vars, row: Row) => Bool<'main'>
  readonly unsafePredicate: (z3: Context<'main'>, vars: Vars) => Bool<'main'>
  readonly reachability: readonly ReachabilityCheck<Vars>[]
}

export interface WitnessSynthesisSpec<Vars, Witness> {
  readonly name: string
  readonly count: number
  readonly declareVars: (z3: Context<'main'>) => Vars
  readonly constraints: (z3: Context<'main'>, vars: Vars) => readonly Bool<'main'>[]
  readonly extractWitness: (model: Model<'main'>, vars: Vars) => Witness
  readonly blockWitness: (z3: Context<'main'>, vars: Vars, witness: Witness) => Bool<'main'>
  readonly replay: (witness: Witness) => void
}

export function assertCondition(condition: boolean, detail: string): void {
  if (!condition) {
    throw new Error(`Verification assertion failed: ${detail}`)
  }
}

export function readModelBool(model: Model<'main'>, expr: Bool<'main'>): boolean {
  const evaluated = model.eval(expr, true).sexpr()
  if (evaluated === 'true') {
    return true
  }
  if (evaluated === 'false') {
    return false
  }
  throw new Error(`Expected Z3 boolean model value, received "${evaluated}".`)
}

export function readModelInt(
  model: Model<'main'>,
  expr: ReturnType<Context<'main'>['Int']['const']>,
): number {
  const raw = model.eval(expr, true).sexpr().trim()
  const negativeMatch = /^\(\s*-\s*(\d+)\s*\)$/.exec(raw)
  const parsed = negativeMatch ? -Number(negativeMatch[1]) : Number(raw)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Expected Z3 safe integer model value, received "${raw}".`)
  }
  return parsed
}

/**
 * Encodes an observed production-executed decision table into Z3, proves the independent
 * `unsafePredicate` is UNSAT over the observed table, and proves every reachability predicate
 * is SAT with explicit Z3 model extraction (zero discarded models, zero hardcoded verdicts).
 */
export async function verifyProductionDecisionTable<Row, Vars>(
  z3: Context<'main'>,
  spec: ProductionTableSpec<Row, Vars>,
  extraSynthesizedWitnesses = 0,
): Promise<Z3TheoremRecord> {
  assertCondition(spec.rows.length > 0, `${spec.id}: observed production table cannot be empty`)
  assertCondition(
    spec.reachability.length > 0,
    `${spec.id}: at least one non-vacuity reachability check is required`,
  )

  const vars = spec.declareVars(z3)
  const [firstClause, ...restClauses] = spec.rows.map((row) => spec.encodeRow(z3, vars, row))
  if (firstClause === undefined) {
    throw new Error(`${spec.id}: missing encoded production table clause`)
  }
  const tableRelation = restClauses.length === 0 ? firstClause : z3.Or(firstClause, ...restClauses)

  const safetySolver = new z3.Solver()
  safetySolver.add(tableRelation)
  safetySolver.add(spec.unsafePredicate(z3, vars))
  const safetyVerdict: Z3SolverVerdict = await safetySolver.check()
  if (safetyVerdict !== 'unsat') {
    const counterexample =
      safetyVerdict === 'sat' ? `\nCounterexample model:\n${safetySolver.model().sexpr()}` : ''
    throw new Error(
      `${spec.id} (${spec.kernel}): production table violated safety invariant (verdict=${safetyVerdict}).${counterexample}`,
    )
  }

  let reachabilityVerdict: Z3SolverVerdict = 'sat'
  for (const check of spec.reachability) {
    const reachSolver = new z3.Solver()
    reachSolver.add(tableRelation)
    reachSolver.add(check.predicate(z3, vars))
    const verdict: Z3SolverVerdict = await reachSolver.check()
    if (verdict !== 'sat') {
      reachabilityVerdict = verdict
      throw new Error(
        `${spec.id} (${spec.kernel}): reachability check "${check.name}" was ${verdict} (vacuous table).`,
      )
    }
    const model = reachSolver.model()
    check.verifyModel(model, vars)
  }

  const totalSynthesized = spec.reachability.length + extraSynthesizedWitnesses
  return {
    id: spec.id,
    kernel: spec.kernel,
    property: spec.property,
    method:
      extraSynthesizedWitnesses > 0 ? 'production-table-and-witness-smt' : 'production-table-smt',
    safetyVerdict,
    reachabilityVerdict,
    observedRows: spec.rows.length,
    synthesizedWitnesses: totalSynthesized,
  }
}

/**
 * Synthesizes `spec.count` distinct concrete witnesses using Z3 All-SAT blocking clauses,
 * extracts each model's concrete values, and replays them directly against production code.
 */
export async function synthesizeAndReplayModels<Vars, Witness>(
  z3: Context<'main'>,
  spec: WitnessSynthesisSpec<Vars, Witness>,
): Promise<readonly Witness[]> {
  assertCondition(spec.count >= 1, `${spec.name}: witness count must be >= 1`)
  const vars = spec.declareVars(z3)
  const solver = new z3.Solver()
  for (const constraint of spec.constraints(z3, vars)) {
    solver.add(constraint)
  }

  const witnesses: Witness[] = []
  for (let i = 0; i < spec.count; i += 1) {
    const verdict = await solver.check()
    if (verdict !== 'sat') {
      throw new Error(
        `${spec.name}: Z3 could only synthesize ${i}/${spec.count} distinct witness(es) (verdict=${verdict}).`,
      )
    }
    const model = solver.model()
    const witness = spec.extractWitness(model, vars)
    spec.replay(witness)
    witnesses.push(witness)
    solver.add(spec.blockWitness(z3, vars, witness))
  }
  return witnesses
}

export function validateEquivalenceProofEntries(
  entries: readonly Z3EquivalenceProof[],
  rootDir: string,
): string[] {
  const failures: string[] = []
  const seenIds = new Set<string>()
  for (const entry of entries) {
    if (entry.mutantId.trim() === '' || entry.proofId.trim() === '') {
      failures.push('equivalenceProofs entry has blank mutantId or proofId')
      continue
    }
    if (seenIds.has(entry.mutantId)) {
      failures.push(`duplicate equivalenceProofs entry for mutantId "${entry.mutantId}"`)
    }
    seenIds.add(entry.mutantId)
    if (entry.domain.trim() === '' || entry.rationale.trim() === '') {
      failures.push(`equivalenceProofs "${entry.mutantId}" is missing domain or rationale`)
    }
    if (entry.file.trim() === '' || !existsSync(resolve(rootDir, entry.file))) {
      failures.push(`equivalenceProofs "${entry.mutantId}" references missing file "${entry.file}"`)
    }
  }
  return failures
}

/**
 * Validates complete deep equality of the committed `docs/verifiability/z3-proofs.json` ledger
 * against the freshly computed manifest (every field of every theorem + equivalenceProofs).
 */
export function validateCommittedManifest(
  committedRaw: string,
  computed: Z3ProofsManifest,
  rootDir: string,
): string[] {
  const failures: string[] = []
  let committed: Partial<Z3ProofsManifest>
  try {
    committed = JSON.parse(committedRaw) as Partial<Z3ProofsManifest>
  } catch (caught: unknown) {
    return [`z3-proofs.json is invalid JSON: ${String(caught)}`]
  }

  if (committed.version !== computed.version) {
    failures.push(
      `version mismatch: committed=${String(committed.version)} computed=${String(computed.version)}`,
    )
  }
  if (committed.solver !== computed.solver) {
    failures.push(
      `solver mismatch: committed=${String(committed.solver)} computed=${String(computed.solver)}`,
    )
  }
  failures.push(...validateEquivalenceProofEntries(committed.equivalenceProofs ?? [], rootDir))

  const expectedJson = `${JSON.stringify(computed, null, 2)}\n`
  const actualCanonical = `${JSON.stringify(committed, null, 2)}\n`
  if (actualCanonical !== expectedJson) {
    failures.push(
      'docs/verifiability/z3-proofs.json drifted from live verification output. Re-run `node scripts/z3-verify.ts --update`.',
    )
  }
  return failures
}
