import {
  runDurableEffect,
  type AttemptToken,
  type DispatchResult,
  type JournalStore,
} from '@tamesystems/durable-effects'

import { classifyThrown } from './classify.ts'
import { extractRowsForCompare } from './compare.ts'
import { acquireDurableScopeAdmissionLock } from './durable-domain.ts'
import {
  compileLabelPrintIntent,
  executeIntent,
  type DurableWriteIntent,
} from './durable-write-capability.ts'
import { evaluateExpr, evaluateText, formatDisplayValue, readPath } from './eval.ts'
import { buildRowIdentityKey } from './identity-key.ts'
import {
  bindingResultToDispatchResult,
  compileBindingWriteIntent,
  type InvokeBindingReplied,
} from './invoke-binding.ts'
import { prepareZplLabel } from './label-print.ts'
import {
  createStackMutationJournalStore,
  findBlockingScopeClaimAsync,
} from './mutation-checkpoint-journal.ts'
import {
  buildForEachStepOutput,
  isJournalStepInFlight,
  journalRunEffectScope,
  transactionPrintScopeKey,
  transactionSubUnitScopeKey,
  updateJournalStep,
  type JournalRunRecord,
  type JournalSubUnitRecord,
} from './mutation-journal.ts'
import { buildOrchestrationPayload, validateRepeatingPayloadLimits } from './payload.ts'
import { freezeJsonClone } from './prepared-dispatch.ts'
import { runChildEffect, type RunChildEffectResult } from './run-child-effect.ts'
import * as RS from './run-store.ts'
import type { OrchestrationBinding, TransactionStepSpec } from './spec.ts'
import { verifyHookEffectCommitment, type TransactionExecutionHooks } from './transaction-runner.ts'

// Bounded `forEach` (with parent container keys & temp->server ID mapping) and independently
// recoverable `printLabel` steps for durable transactions (Wave 2.3 / R5.3).
// Every `forEach` sub-unit claims a durable `JournalRecord` via `@tamesystems/durable-effects`
// before sending and updates the run index with compare-and-swap revision checks.

const DEFAULT_MAX_FOREACH_ITEMS = 200

const runRetainedEffect: typeof runDurableEffect = (opts) =>
  runDurableEffect({ ...opts, terminal: 'retain' })

const isUnsettled = (
  r: RunChildEffectResult<unknown, unknown>,
): r is Extract<RunChildEffectResult<unknown, unknown>, { readonly kind: 'conflict' | 'error' }> =>
  r.kind === 'conflict' || r.kind === 'error'
const blockingTokenOf = (r: RunChildEffectResult<unknown, unknown>) =>
  r.kind === 'conflict' ? r.blockingToken : undefined

type ForEachStep = Extract<TransactionStepSpec, { kind: 'forEach' }>
type PrintLabelStep = Extract<TransactionStepSpec, { kind: 'printLabel' }>

export type StepExecResult = { readonly run: JournalRunRecord; readonly ok: boolean }

type Run = JournalRunRecord
type H = TransactionExecutionHooks
const { recordLocalStepOutcomeAsync: putLoc, stageForEachUnitManifestAsync: stageUnits } = RS
const lastScopeRuns = new WeakMap<H, readonly Run[]>()
const isLiveRun = (e: Run) => e.status !== 'completed' && e.status !== 'discarded'
function mergeRun(existing: readonly Run[], target: Run): readonly Run[] {
  const kept = existing.filter(isLiveRun)
  if (!isLiveRun(target)) {
    return kept.filter((e) => e.runId !== target.runId)
  }
  const idx = kept.findIndex((e) => e.runId === target.runId)
  return idx >= 0 ? kept.map((e, i) => (i === idx ? target : e)) : [...kept, target]
}
export function notifyHaltedRunFallback(halted: Run, h: H) {
  const merged = mergeRun(h.getActiveRuns?.() ?? lastScopeRuns.get(h) ?? [], halted)
  return (
    lastScopeRuns.set(h, merged),
    h.onRunUpdated(halted, merged),
    { run: halted, ok: false as const }
  )
}
export async function syncProjectedRunUpdate(run: Run, h: H) {
  const { runs } = await RS.projectScopeRunsAsync(journalRunEffectScope(run), h.env, 'live')
  const live = runs.filter(isLiveRun)
  lastScopeRuns.set(h, live)
  const next = runs.find((e) => e.runId === run.runId)
  if (!next) {
    throw new Error(`Persisted run plan "${run.runId}" could not be projected.`)
  }
  return (h.onRunUpdated(next, live), next)
}
export async function assertRunHeadAndSync(run: Run, epoch: number, store: JournalStore, h: H) {
  const scope = journalRunEffectScope(run)
  await RS.assertRunHeadRunningAsync(scope, run.runId, epoch, store)
  const synced = await syncProjectedRunUpdate(run, h)
  await RS.assertRunHeadRunningAsync(scope, run.runId, epoch, store)
  return synced
}
export async function syncHaltedRun(run: Run, i: number, unk: boolean, _tok: boolean, h: H) {
  const scope = journalRunEffectScope(run)
  const head = await RS.readRunHeadAsync(scope, run.runId, createStackMutationJournalStore(h.env))
  const headRunning = head === null || (head !== 'corrupt' && head.head.state === 'running')
  const s = !unk && headRunning ? run.steps[i] : undefined
  if (s !== undefined) {
    const rec = {
      status: 'rejected' as const,
      output: run.stepOutputs[s.stepId],
      message: s.message,
    }
    await putLoc(scope, run.runId, s.stepId, rec, h.env)
  }
  const { runs } = await RS.projectScopeRunsAsync(scope, h.env, 'live')
  const [live, next] = [runs.filter(isLiveRun), runs.find((e) => e.runId === run.runId)]
  if (next !== undefined && (next.status === 'discarded' || next.status === run.status)) {
    return (
      lastScopeRuns.set(h, live), h.onRunUpdated(next, live), { run: next, ok: false as const }
    )
  }
  const active = !headRunning && next === undefined ? live : mergeRun(live, run)
  return (lastScopeRuns.set(h, active), h.onRunUpdated(run, active), { run, ok: false as const })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readParentIdMap(
  stepOutputs: Readonly<Record<string, unknown>>,
  parentStepId: string | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!parentStepId?.trim()) {
    return undefined
  }
  const output = stepOutputs[parentStepId.trim()]
  if (!isPlainRecord(output) || !isPlainRecord(output['idMap'])) {
    return undefined
  }
  const out: Record<string, string> = {}
  for (const [key, val] of Object.entries(output['idMap'])) {
    const text = formatDisplayValue(val).trim()
    if (text !== '') {
      out[key] = text
    }
  }
  return out
}

function enrichItemWithParentServerId(
  item: Readonly<Record<string, unknown>>,
  step: ForEachStep,
  parentIdMap: Readonly<Record<string, string>> | undefined,
):
  | { readonly ok: true; readonly item: Record<string, unknown> }
  | { readonly ok: false; readonly reason: string } {
  if (step.parentStepId === undefined || step.parentStepId.trim() === '') {
    return { ok: true, item: { ...item } }
  }
  const refField = step.parentKeyField?.trim()
  if (!refField) {
    return { ok: true, item: { ...item } }
  }
  const tempKey = formatDisplayValue(item[refField]).trim()
  if (tempKey === '') {
    return { ok: false, reason: `Row is missing parent container key "${refField}".` }
  }
  const serverId = parentIdMap?.[tempKey]
  if (serverId === undefined) {
    return {
      ok: false,
      reason: `Parent container "${tempKey}" from step "${step.parentStepId}" has no confirmed JD Edwards ID.`,
    }
  }
  return { ok: true, item: { ...item, __parentServerId: serverId } }
}

function resolveChildRowsForParent(
  step: ForEachStep,
  parentItem: Readonly<Record<string, unknown>>,
  allChildRows: readonly Readonly<Record<string, unknown>>[],
  hooks: TransactionExecutionHooks,
  stepOutputs: Readonly<Record<string, unknown>>,
): readonly Readonly<Record<string, unknown>>[] | undefined {
  if (!step.childRowsPath?.trim() || step.repeatingInputs === undefined) {
    return undefined
  }
  const parentIdField = step.parentIdField?.trim() || step.itemKeyFields[0]?.trim() || ''
  const parentKeyField = step.parentKeyField?.trim() || parentIdField
  const parentVal = formatDisplayValue(parentItem[parentIdField]).trim()
  const matched =
    parentIdField !== '' && parentKeyField !== ''
      ? allChildRows.filter(
          (child) => formatDisplayValue(child[parentKeyField]).trim() === parentVal,
        )
      : allChildRows
  const baseCtx = hooks.getEvalContext(stepOutputs)
  return matched.map((child) => {
    const mapped: Record<string, unknown> = {}
    const childCtx = {
      ...baseCtx,
      item: { ...child, __parentServerId: parentItem['__parentServerId'] },
    }
    for (const [key, expr] of Object.entries(step.repeatingInputs ?? {})) {
      mapped[key] = evaluateExpr(expr, childCtx)
    }
    return mapped
  })
}

function buildSingleForEachUnit(options: {
  readonly step: ForEachStep
  readonly binding: OrchestrationBinding
  readonly rawItem: Readonly<Record<string, unknown>>
  readonly allChildRows: readonly Readonly<Record<string, unknown>>[]
  readonly parentIdMap: Readonly<Record<string, string>> | undefined
  readonly hooks: TransactionExecutionHooks
  readonly stepOutputs: Readonly<Record<string, unknown>>
  readonly seenKeys: Set<string>
  readonly now: number
}):
  | { readonly ok: true; readonly unit: JournalSubUnitRecord }
  | { readonly ok: false; readonly reason: string } {
  const { step, binding, rawItem, allChildRows, parentIdMap, hooks, stepOutputs, seenKeys, now } =
    options
  const identityKey = buildRowIdentityKey(rawItem, step.itemKeyFields)
  if (identityKey === undefined) {
    return {
      ok: false,
      reason: `forEach item is missing required key field(s): ${step.itemKeyFields.join(', ')}.`,
    }
  }
  const unitKey = `${step.id}::${identityKey}`
  if (seenKeys.has(unitKey)) {
    return {
      ok: false,
      reason: `Duplicate forEach identity key "${identityKey}" in "${step.label}".`,
    }
  }
  seenKeys.add(unitKey)

  const enriched = enrichItemWithParentServerId(rawItem, step, parentIdMap)
  if (!enriched.ok) {
    return enriched
  }
  const ctx = { ...hooks.getEvalContext(stepOutputs), item: enriched.item }
  const resolvedInputs: Record<string, unknown> = {}
  for (const [key, expr] of Object.entries(step.inputs)) {
    resolvedInputs[key] = evaluateExpr(expr, ctx)
  }
  const childRows = resolveChildRowsForParent(step, enriched.item, allChildRows, hooks, stepOutputs)
  const mappedPayload = buildOrchestrationPayload(binding, resolvedInputs, childRows)
  const limits = validateRepeatingPayloadLimits({
    binding,
    payload: mappedPayload,
    rowCount: childRows?.length,
    maxRows: step.maxRows,
    maxBytes: step.maxBytes,
  })
  if (!limits.ok) {
    return {
      ok: false,
      reason: `Unit "${identityKey}": ${limits.reason ?? 'Exceeds payload limit.'}`,
    }
  }

  const tempId = step.tempIdField?.trim()
    ? formatDisplayValue(rawItem[step.tempIdField.trim()]).trim() || undefined
    : undefined
  return {
    ok: true,
    unit: {
      unitKey,
      status: 'pending',
      attempts: 0,
      resolvedInputs: freezeJsonClone(resolvedInputs),
      mappedPayload: freezeJsonClone(mappedPayload),
      ...(tempId !== undefined ? { tempId } : {}),
      updatedAt: now,
    },
  }
}

/** Freezes all bounded `forEach` dispatch units and checks `maxItems` / `maxRows` / `maxBytes` BEFORE unit 0 sends. */
export function prepareForEachSubUnits(
  step: ForEachStep,
  binding: OrchestrationBinding,
  run: JournalRunRecord,
  hooks: TransactionExecutionHooks,
):
  | { readonly ok: true; readonly subUnits: readonly JournalSubUnitRecord[] }
  | { readonly ok: false; readonly reason: string } {
  const ctx = hooks.getEvalContext(run.stepOutputs)
  const items = extractRowsForCompare(readPath(ctx.state, step.rowsPath))
  const maxItems = step.maxItems ?? DEFAULT_MAX_FOREACH_ITEMS
  if (items.length > maxItems) {
    return {
      ok: false,
      reason: `Step "${step.label}" has ${items.length} items, exceeding the bounded limit of ${maxItems}.`,
    }
  }
  const allChildRows = step.childRowsPath?.trim()
    ? extractRowsForCompare(readPath(ctx.state, step.childRowsPath.trim()))
    : []
  const parentIdMap = readParentIdMap(run.stepOutputs, step.parentStepId)
  const seenKeys = new Set<string>()
  const subUnits: JournalSubUnitRecord[] = []
  const now = hooks.env.now()

  for (const rawItem of items) {
    const built = buildSingleForEachUnit({
      step,
      binding,
      rawItem,
      allChildRows,
      parentIdMap,
      hooks,
      stepOutputs: run.stepOutputs,
      seenKeys,
      now,
    })
    if (!built.ok) {
      return built
    }
    subUnits.push(built.unit)
  }
  return { ok: true, subUnits }
}

function patchSubUnit(
  subUnits: readonly JournalSubUnitRecord[],
  unitIndex: number,
  patch: Partial<JournalSubUnitRecord>,
  now: number,
): readonly JournalSubUnitRecord[] {
  return subUnits.map((unit, idx) =>
    idx === unitIndex ? { ...unit, ...patch, updatedAt: now } : unit,
  )
}

async function haltSubUnitRun(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly subUnits: readonly JournalSubUnitRecord[]
  readonly unitIndex: number
  readonly isUnknown: boolean
  readonly message: string
  readonly hooks: TransactionExecutionHooks
  readonly tokenPatch?: AttemptToken | undefined
  readonly outputRepairKind?: 'missing-server-id' | undefined
}): Promise<StepExecResult> {
  const {
    run,
    stepIndex,
    step,
    subUnits,
    unitIndex,
    isUnknown,
    message,
    hooks,
    tokenPatch,
    outputRepairKind,
  } = options
  const now = hooks.env.now()
  const unitStatus = isUnknown ? 'uncertain' : 'rejected'
  const updatedUnits = patchSubUnit(
    subUnits,
    unitIndex,
    {
      status: unitStatus,
      message,
      ...tokenPatch,
      ...(outputRepairKind !== undefined ? { outputRepairKind } : {}),
    },
    now,
  )
  const nextOutputs = { ...run.stepOutputs, [step.id]: buildForEachStepOutput(updatedUnits) }
  const priorAttemptId = run.steps[stepIndex]?.attemptId
  const fallbackToken = priorAttemptId !== undefined ? { attemptId: priorAttemptId } : {}
  const stepToken = isUnknown ? (tokenPatch ?? fallbackToken) : {}
  const repair = outputRepairKind !== undefined ? { outputRepairKind } : {}
  const halted = updateJournalStep(
    run,
    stepIndex,
    { status: unitStatus, subUnits: updatedUnits, message, ...stepToken, ...repair },
    {
      status: isUnknown ? 'paused_unconfirmed' : 'paused_failed',
      currentStepIndex: stepIndex,
      stepOutputs: nextOutputs,
    },
    now,
  )
  try {
    return await syncHaltedRun(halted, stepIndex, true, true, hooks)
  } catch {
    return notifyHaltedRunFallback(halted, hooks)
  }
}

async function settleConfirmedForEachUnit(options: {
  readonly dispatchedRun: JournalRunRecord
  readonly dispatchedUnits: readonly JournalSubUnitRecord[]
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly unit: JournalSubUnitRecord
  readonly unitIndex: number
  readonly reply: unknown
  readonly receiptToken: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  }
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> {
  const {
    dispatchedRun,
    dispatchedUnits,
    stepIndex,
    step,
    unit,
    unitIndex,
    reply,
    receiptToken,
    hooks,
  } = options
  try {
    const trimmedServerIdPath = step.serverIdPath?.trim() ?? ''
    const requiresServerId = trimmedServerIdPath !== ''
    const serverId = requiresServerId
      ? formatDisplayValue(readPath(reply, trimmedServerIdPath)).trim() || undefined
      : undefined
    if (requiresServerId && serverId === undefined) {
      // EnterpriseOne confirmed this unit, but the required serverId was absent.
      // Retain the durable 'confirmed' receipt (NEVER release it) and enter an explicit
      // no-resend output-repair state bound to this exact receipt token.
      return haltSubUnitRun({
        run: dispatchedRun,
        stepIndex,
        step,
        subUnits: dispatchedUnits,
        unitIndex,
        isUnknown: true,
        outputRepairKind: 'missing-server-id',
        tokenPatch: receiptToken,
        message: `JD Edwards confirmed item "${unit.unitKey}", but did not return its document number. Enter the confirmed number from JD Edwards to continue without resending.`,
        hooks,
      })
    }
    const committed = await syncProjectedRunUpdate(dispatchedRun, hooks)
    return { run: committed, ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: true,
      message: `EnterpriseOne confirmed unit "${unit.unitKey}", but saving the local journal failed (${detail}). Receipt retained for automatic recovery.`,
      hooks,
    })
  }
}

async function applyForEachUnitEffectResult(options: {
  readonly effectResult: RunChildEffectResult<unknown, InvokeBindingReplied>
  readonly dispatchedRun: JournalRunRecord
  readonly dispatchedUnits: readonly JournalSubUnitRecord[]
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly unit: JournalSubUnitRecord
  readonly unitIndex: number
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> {
  const { effectResult, dispatchedRun, dispatchedUnits, stepIndex, step, unit, unitIndex, hooks } =
    options
  if (isUnsettled(effectResult)) {
    const isUnknown = effectResult.kind === 'conflict'
    const tokenPatch = blockingTokenOf(effectResult)
    const base = {
      ...options,
      run: dispatchedRun,
      subUnits: dispatchedUnits,
      isUnknown,
      tokenPatch,
    }
    return haltSubUnitRun({ ...base, message: effectResult.message })
  }
  const receiptToken = effectResult.token
  if (effectResult.kind === 'rejected') {
    const halted = await haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: false,
      message: effectResult.message ?? `Unit "${unit.unitKey}" was rejected by EnterpriseOne.`,
      hooks,
    })
    return halted
  }
  if (effectResult.kind === 'uncertain') {
    return haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: true,
      message: effectResult.message ?? `Unit "${unit.unitKey}" was not confirmed by EnterpriseOne.`,
      hooks,
      tokenPatch: receiptToken,
    })
  }
  return settleConfirmedForEachUnit({
    dispatchedRun,
    dispatchedUnits,
    stepIndex,
    step,
    unit,
    unitIndex,
    reply: effectResult.output.reply,
    receiptToken,
    hooks,
  })
}

function attachForEachServerIdReceipt<T extends { readonly reply: unknown }>(
  dispatched: DispatchResult<T>,
  serverIdPath: string | undefined,
): DispatchResult<
  T & { readonly serverId?: string | undefined; readonly requiresServerId?: boolean | undefined }
> {
  if (dispatched.outcome !== 'confirmed') {
    return dispatched
  }
  const trimmedPath = serverIdPath?.trim() ?? ''
  if (trimmedPath === '') {
    return dispatched
  }
  const serverId =
    formatDisplayValue(readPath(dispatched.output.reply, trimmedPath)).trim() || undefined
  return {
    ...dispatched,
    output: {
      ...dispatched.output,
      ...(serverId !== undefined ? { serverId } : {}),
      requiresServerId: true,
    },
  }
}

function compileForEachUnitIntent(
  binding: OrchestrationBinding,
  unit: JournalSubUnitRecord,
): DurableWriteIntent | undefined {
  if (binding.mode !== 'mutation') {
    return undefined
  }
  return compileBindingWriteIntent(binding, unit.resolvedInputs, {
    preparedPayload: unit.mappedPayload as ReturnType<typeof buildOrchestrationPayload>,
  })
}

function preCheckForEachUnit(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly subUnits: readonly JournalSubUnitRecord[]
  readonly unit: JournalSubUnitRecord | undefined
  readonly unitIndex: number
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> | undefined {
  const { run, stepIndex, step, subUnits, unit, unitIndex, hooks } = options
  if (unit === undefined || unit.status === 'confirmed') {
    return Promise.resolve({ run, ok: true })
  }
  if (unit.outputRepairKind !== undefined) {
    const tokenPatch =
      unit.scopeKey && unit.attemptId && unit.revision
        ? { scopeKey: unit.scopeKey, attemptId: unit.attemptId, revision: unit.revision }
        : undefined
    return haltSubUnitRun({
      run,
      stepIndex,
      step,
      subUnits,
      unitIndex,
      isUnknown: true,
      outputRepairKind: 'missing-server-id',
      tokenPatch,
      message:
        unit.message ??
        `JD Edwards already confirmed item "${unit.unitKey}", but its document number is missing. Enter the confirmed number from JD Edwards to continue without resending.`,
      hooks,
    })
  }
  if (unit.status === 'uncertain' || isJournalStepInFlight(unit)) {
    return haltSubUnitRun({
      run,
      stepIndex,
      step,
      subUnits,
      unitIndex,
      isUnknown: true,
      message: `Unit "${unit.unitKey}" is still unconfirmed. Verify in JD Edwards before continuing.`,
      hooks,
    })
  }
  return undefined
}

function buildForEachUnitClaimPayload(
  run: JournalRunRecord,
  step: ForEachStep,
  binding: OrchestrationBinding,
  unit: NonNullable<NonNullable<JournalRunRecord['steps'][number]>['subUnits']>[number],
  intent: DurableWriteIntent | undefined,
): Record<string, unknown> {
  return {
    runId: run.runId,
    stepId: step.id,
    orchestration: binding.name,
    unitKey: unit.unitKey,
    resolvedInputs: unit.resolvedInputs,
    mappedPayload: unit.mappedPayload,
    ...(intent !== undefined ? { intent } : {}),
    ...(run.executionEnvelope !== undefined ? { executionEnvelope: run.executionEnvelope } : {}),
  }
}

async function dispatchSingleForEachUnit(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly binding: OrchestrationBinding
  readonly unitIndex: number
  readonly hooks: TransactionExecutionHooks
  readonly headEpoch: number
}): Promise<StepExecResult> {
  const { run, stepIndex, step, binding, unitIndex, hooks, headEpoch } = options
  const subUnits = run.steps[stepIndex]?.subUnits ?? []
  const unit = subUnits[unitIndex]
  const preCheck = preCheckForEachUnit({ run, stepIndex, step, subUnits, unit, unitIndex, hooks })
  if (preCheck !== undefined || unit === undefined) {
    return preCheck ?? { run, ok: true }
  }

  const store = createStackMutationJournalStore(hooks.env)
  const runScope = journalRunEffectScope(run)
  const scopeKey = transactionSubUnitScopeKey(runScope, run.runId, step.id, unit.unitKey)
  let dispatchedRun = run
  const intent = compileForEachUnitIntent(binding, unit)
  const payload = buildForEachUnitClaimPayload(run, step, binding, unit, intent)

  const admissionLease =
    binding.mode === 'mutation'
      ? await acquireDurableScopeAdmissionLock(store, hooks.env, runScope)
      : undefined
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased && admissionLease !== undefined) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  let effectResult: RunChildEffectResult<unknown, InvokeBindingReplied<'mutation' | 'query'>>
  try {
    if (binding.mode === 'mutation') {
      const destFilter =
        run.executionEnvelope !== undefined
          ? {
              environment: run.executionEnvelope.environment,
              targetIdentity: run.executionEnvelope.targetIdentity,
            }
          : undefined
      const crossBlocking = await findBlockingScopeClaimAsync(store, runScope, scopeKey, destFilter)
      if (crossBlocking !== undefined) {
        releaseAdmission()
        return haltSubUnitRun({
          run,
          stepIndex,
          step,
          subUnits,
          unitIndex,
          isUnknown: false,
          message: `Another tab or earlier action has an unresolved ${crossBlocking.status} claim ("${crossBlocking.scopeKey}") in this Stack. Refresh and reconcile before continuing.`,
          hooks,
        })
      }
    }
    effectResult = await runChildEffect({
      store,
      scopeKey,
      attemptPrefix: 'txu',
      runEffect: runRetainedEffect,
      payload,
      admit: () => {
        releaseAdmission()
        return hooks.beforeStepSend !== undefined ? hooks.beforeStepSend() : true
      },
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      clock: hooks.env.now,
      onClaimed: async () => {
        dispatchedRun = await assertRunHeadAndSync(run, headEpoch, store, hooks)
      },
      dispatch: async (attempt) => {
        const invoked =
          binding.mode === 'mutation'
            ? await hooks.invokeMutationStep(binding, attempt)
            : await hooks.invokeQueryStep(binding, unit.resolvedInputs, unit.mappedPayload)
        return attachForEachServerIdReceipt(
          bindingResultToDispatchResult(invoked),
          step.serverIdPath,
        )
      },
    })
  } finally {
    releaseAdmission()
  }
  const dispatchedUnits = dispatchedRun.steps[stepIndex]?.subUnits ?? subUnits
  const settled = { ...options, effectResult, dispatchedRun, dispatchedUnits, unit }
  return applyForEachUnitEffectResult(settled)
}

async function ensureForEachUnitsStaged(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly binding: OrchestrationBinding
  readonly hooks: TransactionExecutionHooks
  readonly haltStep: (
    run: JournalRunRecord,
    stepIndex: number,
    isUnknown: boolean,
    message: string,
    hooks: TransactionExecutionHooks,
  ) => Promise<{ readonly run: JournalRunRecord; readonly ok: false }>
}): Promise<StepExecResult> {
  const { run, stepIndex, step, binding, hooks, haltStep } = options
  if (run.steps[stepIndex]?.subUnits !== undefined) {
    return { run, ok: true }
  }
  const prepared = prepareForEachSubUnits(step, binding, run, hooks)
  if (!prepared.ok) {
    return haltStep(run, stepIndex, false, prepared.reason, hooks)
  }
  try {
    await stageUnits(journalRunEffectScope(run), run.runId, step.id, prepared.subUnits, hooks.env)
    return { run: await syncProjectedRunUpdate(run, hooks), ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltStep(run, stepIndex, false, detail, hooks)
  }
}

/** Executes a bounded `forEach` step using frozen per-unit durable claims. */
export async function executeForEachStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: ForEachStep,
  hooks: TransactionExecutionHooks,
  haltStep: (
    run: JournalRunRecord,
    stepIndex: number,
    isUnknown: boolean,
    message: string,
    hooks: TransactionExecutionHooks,
  ) => Promise<{ readonly run: JournalRunRecord; readonly ok: false }>,
  headEpoch: number,
): Promise<StepExecResult> {
  const binding = hooks.spec.orchestrations[step.binding]
  if (binding === undefined) {
    return haltStep(
      run,
      stepIndex,
      false,
      `Orchestration binding "${step.binding}" is not declared.`,
      hooks,
    )
  }

  const staged = await ensureForEachUnitsStaged({ run, stepIndex, step, binding, hooks, haltStep })
  if (!staged.ok) {
    return staged
  }
  let currentRun = staged.run

  const total = currentRun.steps[stepIndex]?.subUnits?.length ?? 0
  for (let u = 0; u < total; u += 1) {
    if (hooks.beforeStepSend !== undefined && !hooks.beforeStepSend()) {
      return haltStep(currentRun, stepIndex, false, 'Session changed before sending.', hooks)
    }
    const unitRes = await dispatchSingleForEachUnit({
      run: currentRun,
      stepIndex,
      step,
      binding,
      unitIndex: u,
      hooks,
      headEpoch,
    })
    currentRun = unitRes.run
    if (!unitRes.ok) {
      return { run: currentRun, ok: false }
    }
  }

  return { run: await syncProjectedRunUpdate(currentRun, hooks), ok: true }
}

type HaltStepFn = (
  run: JournalRunRecord,
  stepIndex: number,
  isUnknown: boolean,
  message: string,
  hooks: TransactionExecutionHooks,
  tokenPatch?: {
    readonly scopeKey?: string | undefined
    readonly attemptId?: string | undefined
    readonly revision?: string | undefined
  },
) => Promise<{ readonly run: JournalRunRecord; readonly ok: false }>

async function commitConfirmedPrintStep(
  dispatchedRun: JournalRunRecord,
  stepIndex: number,
  step: PrintLabelStep,
  hooks: TransactionExecutionHooks,
  haltStep: HaltStepFn,
): Promise<StepExecResult> {
  try {
    const committed = await syncProjectedRunUpdate(dispatchedRun, hooks)
    return { run: committed, ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltStep(
      dispatchedRun,
      stepIndex,
      true,
      `Printed "${step.label}", but saving the local journal failed (${detail}). Receipt retained for automatic recovery.`,
      hooks,
    )
  }
}

async function dispatchPhysicalPrintEffect(options: {
  readonly run: JournalRunRecord
  readonly step: PrintLabelStep
  readonly copies: number
  readonly endpoint: string | undefined
  readonly zpl: string
  readonly printer: NonNullable<TransactionExecutionHooks['env']['labelPrinter']>
  readonly store: JournalStore
  readonly scopeKey: string
  readonly hooks: TransactionExecutionHooks
  readonly headEpoch: number
}) {
  const { run, step, copies, endpoint, zpl, printer, store, scopeKey, hooks, headEpoch } = options
  const printIntent = compileLabelPrintIntent({ label: step.label, zpl, copies, endpoint })
  let dispatchedRun = run
  const runScope = journalRunEffectScope(run)
  const admissionLease = await acquireDurableScopeAdmissionLock(store, hooks.env, runScope)
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  try {
    const destFilter =
      run.executionEnvelope !== undefined
        ? {
            environment: run.executionEnvelope.environment,
            targetIdentity: run.executionEnvelope.targetIdentity,
          }
        : undefined
    const crossBlocking = await findBlockingScopeClaimAsync(store, runScope, scopeKey, destFilter)
    if (crossBlocking !== undefined) {
      releaseAdmission()
      const msg = `Another tab or earlier action has an unresolved ${crossBlocking.status} claim ("${crossBlocking.scopeKey}") in this Stack. Refresh and reconcile before continuing.`
      return {
        dispatchedRun,
        effectResult: {
          kind: 'error' as const,
          message: msg,
          error: new Error(msg),
        },
      }
    }
    const effectResult = await runChildEffect<
      {
        readonly runId: string
        readonly stepId: string
        readonly label: string
        readonly copies: number
        readonly endpoint?: string | undefined
        readonly intent: DurableWriteIntent
        readonly executionEnvelope?: JournalRunRecord['executionEnvelope']
      },
      { readonly printed: true; readonly copies: number; readonly zpl: string }
    >({
      store,
      scopeKey,
      attemptPrefix: 'txp',
      runEffect: runRetainedEffect,
      payload: {
        runId: run.runId,
        stepId: step.id,
        label: step.label,
        copies,
        ...(endpoint !== undefined ? { endpoint } : {}),
        intent: printIntent,
        ...(run.executionEnvelope !== undefined
          ? { executionEnvelope: run.executionEnvelope }
          : {}),
      },
      admit: () => {
        releaseAdmission()
        return hooks.beforeStepSend !== undefined ? hooks.beforeStepSend() : true
      },
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      clock: hooks.env.now,
      onClaimed: async () => {
        dispatchedRun = await assertRunHeadAndSync(run, headEpoch, store, hooks)
      },
      dispatch: async (attempt) => {
        const verified = verifyHookEffectCommitment(hooks, {
          commitmentKey: step.id,
          destination: endpoint ?? 'printer',
          canonicalPayload: {
            label: step.label,
            copies,
            ...(endpoint !== undefined ? { endpoint } : {}),
            zpl,
          },
          title: step.label,
        })
        if (!verified.ok) {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            message: verified.reason,
          }
        }
        try {
          const execution = await executeIntent(attempt, {
            printer,
            expectedKind: 'print',
            effectMode: hooks.env.effectMode,
          })
          if (execution.kind !== 'print' || execution.receipt.acknowledged !== true) {
            return {
              outcome: 'uncertain',
              message: `Sent to printer (not confirmed): sent ${copies} label copy/copies for "${step.label}". Printer acceptance is not confirmed.`,
            }
          }
          return {
            outcome: 'confirmed',
            output: { printed: true, copies, zpl },
            message: `Printed ${copies} label copy/copies for "${step.label}".`,
          }
        } catch (caught: unknown) {
          const thrown = classifyThrown(caught)
          if (thrown.outcome === 'rejected') {
            return {
              outcome: 'rejected',
              dispatch: 'not-sent',
              error: caught,
              message: `Label print failed before sending (${thrown.message}). JD Edwards updates remain confirmed; retry to reprint without re-posting.`,
            }
          }
          return {
            outcome: 'uncertain',
            error: caught,
            message: `Label print outcome is unconfirmed (${thrown.message}). Check the printer before confirming or reprinting.`,
          }
        }
      },
    })
    return { effectResult, dispatchedRun }
  } finally {
    releaseAdmission()
  }
}

/**
 * Executes a `printLabel` step. When a physical `labelPrinter` is connected, applies strict
 * claim-before-send via `@tamesystems/durable-effects` `runDurableEffect` (`terminal: 'retain'`)
 * so uncertain socket/Bluetooth disconnects halt as `paused_unconfirmed` instead of silently
 * reprinting duplicate physical labels.
 */
export async function executePrintLabelStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: PrintLabelStep,
  hooks: TransactionExecutionHooks,
  haltStep: HaltStepFn,
  headEpoch: number,
): Promise<StepExecResult> {
  const ctx = hooks.getEvalContext(run.stepOutputs)
  const requested = step.copies !== undefined ? evaluateExpr(step.copies, ctx) : 1
  const job = prepareZplLabel(step.zplTemplate, ctx, requested)
  if ('error' in job) {
    return haltStep(run, stepIndex, false, job.error, hooks)
  }
  const { copies, zpl } = job
  const endpoint = step.printerEndpoint ? evaluateText(step.printerEndpoint, ctx).trim() : undefined
  const printer = hooks.env.labelPrinter
  if (printer === undefined) {
    if (hooks.env.effectMode === 'live') {
      return haltStep(
        run,
        stepIndex,
        false,
        `No physical label printer is connected for live print step "${step.label}". Connect a printer before retrying.`,
        hooks,
      )
    }
    const outcome = {
      status: 'confirmed' as const,
      output: { printed: false, copies, zpl },
      message: `Rendered ${copies} ZPL label preview copy/copies for "${step.label}" (simulated).`,
    }
    await putLoc(journalRunEffectScope(run), run.runId, step.id, outcome, hooks.env)
    return { run: await syncProjectedRunUpdate(run, hooks), ok: true }
  }

  const store = createStackMutationJournalStore(hooks.env)
  const scopeKey = transactionPrintScopeKey(journalRunEffectScope(run), run.runId, step.id)

  const printArgs = { run, step, copies, endpoint, zpl, printer, store, scopeKey, hooks, headEpoch }
  const { effectResult, dispatchedRun } = await dispatchPhysicalPrintEffect(printArgs)
  if (isUnsettled(effectResult)) {
    const isConflict = effectResult.kind === 'conflict'
    const tok = blockingTokenOf(effectResult)
    return haltStep(dispatchedRun, stepIndex, isConflict, effectResult.message, hooks, tok)
  }
  const receiptToken = effectResult.token
  if (effectResult.kind === 'rejected') {
    const halted = await haltStep(
      dispatchedRun,
      stepIndex,
      false,
      effectResult.message ?? 'Label print failed before sending.',
      hooks,
    )
    return halted
  }
  if (effectResult.kind === 'uncertain') {
    return haltStep(
      dispatchedRun,
      stepIndex,
      true,
      effectResult.message ?? 'Label print was not confirmed.',
      hooks,
      receiptToken,
    )
  }
  return commitConfirmedPrintStep(dispatchedRun, stepIndex, step, hooks, haltStep)
}
