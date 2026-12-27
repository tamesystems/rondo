import { computeSourceFingerprint } from '@tamesystems/jde-orchestrator'

import { isWriteAllowedEnvironment } from './studio-write-client.ts'
import type { OrchestrationDocument } from './graph-ir.ts'
import type { StepKey } from './step-index.ts'
import {
  runContractTestSuiteFile,
  type OrchestrationTestCase,
  type TestCaseRunResult,
} from './test-suites.ts'

// GC-13.2 (SOL-12): True 3-way GitOps merge/absorb/apply engine with schema-declared list merge
// keys, STALE_PLAN fingerprint abort, DV-only guard, durable apply journal, and 4-profile
// contract CI runner (`dry-run`, `fixture`, `live-read`, `live-write`).

export interface ThreeWayMergeConflict {
  readonly path: string
  readonly base: unknown
  readonly desired: unknown
  readonly live: unknown
  readonly message: string
}

export interface ThreeWayGitOpsPlan {
  readonly status: 'clean' | 'conflict'
  readonly baseFingerprint: string
  readonly desiredFingerprint: string
  readonly liveFingerprint: string
  readonly merged: Record<string, unknown>
  readonly gitChangedPaths: readonly string[]
  readonly liveAbsorbedPaths: readonly string[]
  readonly conflicts: readonly ThreeWayMergeConflict[]
}

export interface PlanThreeWayGitOpsOptions {
  readonly base: Readonly<Record<string, unknown>>
  readonly desired: Readonly<Record<string, unknown>>
  readonly live: Readonly<Record<string, unknown>>
  /** Schema-declared item identity keys used to merge arrays cleanly instead of positional overwrite. */
  readonly listMergeKeys?: Readonly<Record<string, string>> | undefined
}

const DEFAULT_LIST_MERGE_KEYS: Readonly<Record<string, string>> = {
  orchestrationSteps: 'omwObjectName',
  steps: 'id',
  inputs: 'name',
  orchestrationInputs: 'name',
  ruleConditions: 'id',
  formActions: 'controlId',
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableCanonicalString(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalString(item)).join(',')}]`
  }
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableCanonicalString(rec[k])}`).join(',')}}`
}

function canonicalEquals(a: unknown, b: unknown): boolean {
  return stableCanonicalString(a) === stableCanonicalString(b)
}

interface MergeContext {
  readonly listMergeKeys: Readonly<Record<string, string>>
  readonly gitChangedPaths: string[]
  readonly liveAbsorbedPaths: string[]
  readonly conflicts: ThreeWayMergeConflict[]
}

function resolveArrayMergeKey(
  path: string,
  arrays: readonly (readonly unknown[])[],
  listMergeKeys: Readonly<Record<string, string>>,
): string | undefined {
  const leaf = path.split('.').pop() ?? path
  const configured = listMergeKeys[path] ?? listMergeKeys[leaf] ?? DEFAULT_LIST_MERGE_KEYS[leaf]
  if (configured === undefined) {
    return undefined
  }
  const allItems = arrays.flat()
  if (allItems.length === 0) {
    return configured
  }
  return allItems.every(
    (item) =>
      isPlainRecord(item) && typeof item[configured] === 'string' && item[configured] !== '',
  )
    ? configured
    : undefined
}

function indexByMergeKey(
  items: readonly unknown[],
  keyField: string,
): {
  readonly order: readonly string[]
  readonly map: ReadonlyMap<string, Record<string, unknown>>
} {
  const order: string[] = []
  const map = new Map<string, Record<string, unknown>>()
  for (const item of items) {
    if (isPlainRecord(item) && typeof item[keyField] === 'string') {
      const k = item[keyField]
      if (!map.has(k)) {
        order.push(k)
      }
      map.set(k, item)
    }
  }
  return { order, map }
}

function mergeKeyedArrays(
  path: string,
  base: readonly unknown[],
  desired: readonly unknown[],
  live: readonly unknown[],
  keyField: string,
  ctx: MergeContext,
): unknown[] {
  const b = indexByMergeKey(base, keyField)
  const d = indexByMergeKey(desired, keyField)
  const l = indexByMergeKey(live, keyField)
  const allKeys: string[] = []
  for (const k of [...d.order, ...l.order, ...b.order]) {
    if (!allKeys.includes(k)) {
      allKeys.push(k)
    }
  }
  const merged: unknown[] = []
  for (const k of allKeys) {
    const itemPath = `${path}[${keyField}=${k}]`
    const bv = b.map.get(k)
    const dv = d.map.get(k)
    const lv = l.map.get(k)
    const result = mergeNode(itemPath, bv, dv, lv, ctx)
    if (result !== undefined) {
      merged.push(result)
    }
  }
  return merged
}

function mergePlainRecords(
  path: string,
  base: Record<string, unknown>,
  desired: Record<string, unknown>,
  live: Record<string, unknown>,
  ctx: MergeContext,
): Record<string, unknown> {
  const keys = [...new Set([...Object.keys(base), ...Object.keys(desired), ...Object.keys(live)])]
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    const childPath = path === '' ? key : `${path}.${key}`
    const mergedVal = mergeNode(childPath, base[key], desired[key], live[key], ctx)
    if (mergedVal !== undefined) {
      out[key] = mergedVal
    }
  }
  return out
}

function mergeNode(
  path: string,
  base: unknown,
  desired: unknown,
  live: unknown,
  ctx: MergeContext,
): unknown {
  if (canonicalEquals(desired, live)) {
    if (!canonicalEquals(base, desired)) {
      ctx.gitChangedPaths.push(path)
    }
    return desired
  }
  if (canonicalEquals(base, live)) {
    ctx.gitChangedPaths.push(path)
    return desired
  }
  if (canonicalEquals(base, desired)) {
    ctx.liveAbsorbedPaths.push(path)
    return live
  }
  if (isPlainRecord(base) && isPlainRecord(desired) && isPlainRecord(live)) {
    return mergePlainRecords(path, base, desired, live, ctx)
  }
  if (Array.isArray(base) && Array.isArray(desired) && Array.isArray(live)) {
    const keyField = resolveArrayMergeKey(path, [base, desired, live], ctx.listMergeKeys)
    if (keyField !== undefined) {
      return mergeKeyedArrays(path, base, desired, live, keyField, ctx)
    }
  }
  ctx.conflicts.push({
    path,
    base,
    desired,
    live,
    message: `Concurrent edit conflict at "${path}": Git and live Studio both modified this value differently.`,
  })
  return live
}

/**
 * Computes a 3-way GitOps merge plan across `base` (last synced), `desired` (Git), and `live`
 * (current Oracle Studio read). Auto-merges non-overlapping edits and flags same-field conflicts.
 */
export function planThreeWayGitOpsMerge(options: PlanThreeWayGitOpsOptions): ThreeWayGitOpsPlan {
  const ctx: MergeContext = {
    listMergeKeys: options.listMergeKeys ?? {},
    gitChangedPaths: [],
    liveAbsorbedPaths: [],
    conflicts: [],
  }
  const merged = mergePlainRecords('', options.base, options.desired, options.live, ctx)
  return {
    status: ctx.conflicts.length === 0 ? 'clean' : 'conflict',
    baseFingerprint: computeSourceFingerprint(options.base),
    desiredFingerprint: computeSourceFingerprint(options.desired),
    liveFingerprint: computeSourceFingerprint(options.live),
    merged,
    gitChangedPaths: ctx.gitChangedPaths,
    liveAbsorbedPaths: ctx.liveAbsorbedPaths,
    conflicts: ctx.conflicts,
  }
}

function applyConflictResolutionFromLive(
  merged: Record<string, unknown>,
  conflicts: readonly ThreeWayMergeConflict[],
): Record<string, unknown> {
  const next: Record<string, unknown> = structuredClone(merged)
  for (const conflict of conflicts) {
    const segs = conflict.path.split('.').filter(Boolean)
    if (segs.length === 0) {
      continue
    }
    let cursor: Record<string, unknown> = next
    for (let i = 0; i < segs.length - 1; i += 1) {
      const seg = segs[i]
      if (seg === undefined) {
        continue
      }
      const child = cursor[seg]
      if (!isPlainRecord(child)) {
        cursor[seg] = {}
      }
      cursor = cursor[seg] as Record<string, unknown>
    }
    const leaf = segs.at(-1)
    if (leaf === undefined) {
      continue
    }
    if (conflict.live === undefined) {
      delete cursor[leaf]
    } else {
      cursor[leaf] = structuredClone(conflict.live)
    }
  }
  return next
}

/**
 * Explicit `--absorb` resolution pulling live Oracle Studio edits into the Git desired document
 * while preserving non-conflicting Git edits.
 */
export function absorbLiveStudioEdits(
  plan: ThreeWayGitOpsPlan,
  live: Readonly<Record<string, unknown>>,
): {
  readonly nextBase: Readonly<Record<string, unknown>>
  readonly nextDesired: Readonly<Record<string, unknown>>
  readonly absorbedPaths: readonly string[]
} {
  const nextDesired =
    plan.status === 'clean'
      ? plan.merged
      : applyConflictResolutionFromLive(plan.merged, plan.conflicts)
  return {
    nextBase: live,
    nextDesired,
    absorbedPaths: [...plan.liveAbsorbedPaths, ...plan.conflicts.map((conflict) => conflict.path)],
  }
}

export interface GitOpsApplyJournal {
  recordPending(entry: { readonly planId: string; readonly liveFingerprint: string }): Promise<void>
  recordSettled(entry: {
    readonly planId: string
    readonly outcome: 'confirmed' | 'uncertain' | 'aborted'
    readonly message: string
  }): Promise<void>
}

export type GitOpsApplyResult =
  | {
      readonly ok: true
      readonly status: 'confirmed'
      readonly planId: string
      readonly message: string
    }
  | {
      readonly ok: false
      readonly status: 'blocked' | 'uncertain'
      readonly code: 'CONFLICT' | 'ENVIRONMENT_BLOCKED' | 'STALE_PLAN' | 'AMBIGUOUS_SAVE'
      readonly message: string
    }

/**
 * Applies a clean 3-way GitOps plan with DV-only guard, STALE_PLAN live fingerprint check,
 * and durable apply journal semantics (never replaying an ambiguous save).
 */
export async function applyThreeWayGitOpsPlan(options: {
  readonly planId: string
  readonly plan: ThreeWayGitOpsPlan
  readonly environment: string
  readonly currentLiveFingerprint: string
  readonly write: (merged: Readonly<Record<string, unknown>>) => Promise<void>
  readonly journal: GitOpsApplyJournal
}): Promise<GitOpsApplyResult> {
  if (!isWriteAllowedEnvironment(options.environment)) {
    return {
      ok: false,
      status: 'blocked',
      code: 'ENVIRONMENT_BLOCKED',
      message: `GitOps apply is restricted to DV environments; refusing write to "${options.environment || 'unknown'}".`,
    }
  }
  if (options.plan.status === 'conflict' || options.plan.conflicts.length > 0) {
    return {
      ok: false,
      status: 'blocked',
      code: 'CONFLICT',
      message: `Cannot apply plan with ${options.plan.conflicts.length} unresolved conflict(s); run --absorb or resolve conflicts first.`,
    }
  }
  if (options.currentLiveFingerprint !== options.plan.liveFingerprint) {
    return {
      ok: false,
      status: 'blocked',
      code: 'STALE_PLAN',
      message: 'STALE_PLAN: live Studio UDO changed after planning. Re-plan before applying.',
    }
  }
  await options.journal.recordPending({
    planId: options.planId,
    liveFingerprint: options.plan.liveFingerprint,
  })
  try {
    await options.write(options.plan.merged)
    await options.journal.recordSettled({
      planId: options.planId,
      outcome: 'confirmed',
      message: 'Applied merged 3-way GitOps plan to DV Studio.',
    })
    return {
      ok: true,
      status: 'confirmed',
      planId: options.planId,
      message: 'Applied merged 3-way GitOps plan to DV Studio.',
    }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    await options.journal.recordSettled({
      planId: options.planId,
      outcome: 'uncertain',
      message: `Ambiguous save outcome (${detail}); verify in Studio before retrying.`,
    })
    return {
      ok: false,
      status: 'uncertain',
      code: 'AMBIGUOUS_SAVE',
      message: `Save outcome is uncertain (${detail}). Do not replay blindly; inspect Studio first.`,
    }
  }
}

export type ContractCiProfile = 'dry-run' | 'fixture' | 'live-read' | 'live-write'

export interface ContractProfileRunOptions {
  readonly profile: ContractCiProfile
  readonly doc: OrchestrationDocument
  readonly suite: { readonly version: 1; readonly cases: readonly OrchestrationTestCase[] }
  readonly stepKeyOf?: ((step: { readonly id: string }) => StepKey) | undefined
  /** Required for `fixture` profile to detect stale golden fixtures. */
  readonly fixtureFingerprint?: string | undefined
  /** Required for `live-read` profile; non-read-only orchestrations fail closed. */
  readonly mustReadOnly?: boolean | undefined
  /** Required for `live-write` profile (DV-only guard + ticket + durable journal). */
  readonly environment?: string | undefined
  readonly hasDurableJournal?: boolean | undefined
  readonly ticketId?: string | undefined
}

export interface ContractProfileRunReport {
  readonly profile: ContractCiProfile
  readonly passed: boolean
  readonly blockedReason?: string | undefined
  readonly executedAssertions: number
  readonly skippedAssertions: number
  readonly results: readonly TestCaseRunResult[]
}

function blockedContractReport(
  profile: ContractCiProfile,
  blockedReason: string,
): ContractProfileRunReport {
  return {
    profile,
    passed: false,
    blockedReason,
    executedAssertions: 0,
    skippedAssertions: 0,
    results: [],
  }
}

function checkFixtureProfilePreconditions(
  options: ContractProfileRunOptions,
): ContractProfileRunReport | undefined {
  const missingFixture = options.suite.cases.find((c) => c.pinnedOutput === undefined)
  if (missingFixture !== undefined) {
    return blockedContractReport(
      'fixture',
      `Profile "fixture" failed: case "${missingFixture.id}" is missing pinnedOutput.`,
    )
  }
  const currentFp = computeSourceFingerprint(options.doc.rawSnapshot)
  if (
    options.fixtureFingerprint !== undefined &&
    options.fixtureFingerprint.trim() !== '' &&
    options.fixtureFingerprint !== currentFp
  ) {
    return blockedContractReport(
      'fixture',
      'Profile "fixture" failed: pinned fixture fingerprint is stale against the current UDO definition.',
    )
  }
  return undefined
}

function checkContractProfilePreconditions(
  options: ContractProfileRunOptions,
): ContractProfileRunReport | undefined {
  if (options.profile === 'live-read' && options.mustReadOnly !== true) {
    return blockedContractReport(
      'live-read',
      'Profile "live-read" refuses orchestrations that are not verified read-only (mustReadOnly=false).',
    )
  }
  if (options.profile === 'live-write') {
    const envOk = isWriteAllowedEnvironment(options.environment ?? '')
    if (!envOk || options.hasDurableJournal !== true || !options.ticketId?.trim()) {
      return blockedContractReport(
        'live-write',
        'Profile "live-write" requires a DV environment, durable journal, and an execution ticket.',
      )
    }
  }
  if (options.profile === 'fixture') {
    return checkFixtureProfilePreconditions(options)
  }
  return undefined
}

/**
 * Runs a `.contract.test.json` suite under one of the 4 explicit CI profiles:
 * - `dry-run`: static validation + simulation; fails closed if all assertions were skipped.
 * - `fixture`: zero network; fails closed on missing `pinnedOutput` or stale `fixtureFingerprint`.
 * - `live-read`: fails closed unless `mustReadOnly === true`.
 * - `live-write`: fails closed unless DV environment + durable journal + ticket are provided.
 */
export function runContractSuiteWithProfile(
  options: ContractProfileRunOptions,
): ContractProfileRunReport {
  const blocked = checkContractProfilePreconditions(options)
  if (blocked !== undefined) {
    return blocked
  }
  const raw = runContractTestSuiteFile(
    options.doc,
    {
      schema: 'rondo-orch-contract-suite-v1',
      omwObjectName: options.doc.omwObjectName,
      orchestrationName: options.doc.name,
      cases: options.suite.cases,
    },
    (step) => (options.stepKeyOf ? options.stepKeyOf(step) : (step.id as StepKey)),
  )
  let executedAssertions = 0
  let skippedAssertions = 0
  for (const res of raw.results) {
    for (const assertion of res.assertions) {
      if (assertion.skipped === true) {
        skippedAssertions += 1
      } else {
        executedAssertions += 1
      }
    }
  }
  if (executedAssertions === 0) {
    return {
      profile: options.profile,
      passed: false,
      blockedReason: `Profile "${options.profile}" cannot pass with zero executed assertions (${skippedAssertions} skipped).`,
      executedAssertions,
      skippedAssertions,
      results: raw.results,
    }
  }
  return {
    profile: options.profile,
    passed: raw.passed,
    executedAssertions,
    skippedAssertions,
    results: raw.results,
  }
}
