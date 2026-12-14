import {
  AttemptConflictError,
  isBlockingStatus,
  runDurableEffect,
  type DispatchResult,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { OutcomeUnknownError } from '@tamesystems/rondo-host'

import { classifyJdeMutationOutcome } from './classify.ts'
import { extractRowsForCompare } from './compare.ts'
import { evaluateExpr, evaluateText, formatDisplayValue, readPath } from './eval.ts'
import { buildRowIdentityKey } from './identity-key.ts'
import { clampLabelCopies, renderZplLabel } from './label-print.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import {
  commitJournalRunAsync,
  isJournalStepInFlight,
  transactionSubUnitScopeKey,
  updateJournalStep,
  type JournalRunRecord,
  type JournalSubUnitRecord,
} from './mutation-journal.ts'
import { buildOrchestrationPayload, validateRepeatingPayloadLimits } from './payload.ts'
import { freezeJsonClone } from './prepared-dispatch.ts'
import type { OrchestrationBinding, TransactionStepSpec } from './spec.ts'
import type { TransactionExecutionHooks } from './transaction-runner.ts'

// Bounded `forEach` (with parent container keys & temp->server ID mapping) and independently
// recoverable `printLabel` steps for durable transactions (Wave 2.3 / R5.3).
// Every `forEach` sub-unit claims a durable `JournalRecord` via `@tamesystems/durable-effects`
// before sending and updates the run index with compare-and-swap revision checks.

const DEFAULT_MAX_FOREACH_ITEMS = 200

type ForEachStep = Extract<TransactionStepSpec, { kind: 'forEach' }>
type PrintLabelStep = Extract<TransactionStepSpec, { kind: 'printLabel' }>

export type StepExecResult = { readonly run: JournalRunRecord; readonly ok: boolean }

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

function buildForEachStepOutput(subUnits: readonly JournalSubUnitRecord[]): {
  readonly units: readonly {
    readonly unitKey: string
    readonly tempId?: string | undefined
    readonly serverId?: string | undefined
    readonly status: string
  }[]
  readonly idMap: Readonly<Record<string, string>>
} {
  const idMap: Record<string, string> = {}
  const units = subUnits.map((u) => {
    if (u.tempId !== undefined && u.serverId !== undefined && u.serverId !== '') {
      idMap[u.tempId] = u.serverId
    }
    return {
      unitKey: u.unitKey,
      ...(u.tempId !== undefined ? { tempId: u.tempId } : {}),
      ...(u.serverId !== undefined ? { serverId: u.serverId } : {}),
      status: u.status,
    }
  })
  return { units, idMap }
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

async function bestEffortClearUnitClaim(
  store: JournalStore,
  scopeKey: string,
  revision: string,
): Promise<void> {
  try {
    await store.clear(scopeKey, revision)
  } catch {
    // Settled `confirmed`/`rejected` records are non-blocking.
  }
}

function buildSubUnitTokenFields(
  tokenPatch:
    | {
        readonly scopeKey?: string | undefined
        readonly attemptId?: string | undefined
        readonly revision?: string | undefined
      }
    | undefined,
): Partial<Pick<JournalSubUnitRecord, 'scopeKey' | 'attemptId' | 'revision'>> {
  if (tokenPatch === undefined) {
    return {}
  }
  return {
    ...(tokenPatch.scopeKey !== undefined ? { scopeKey: tokenPatch.scopeKey } : {}),
    ...(tokenPatch.attemptId !== undefined ? { attemptId: tokenPatch.attemptId } : {}),
    ...(tokenPatch.revision !== undefined ? { revision: tokenPatch.revision } : {}),
  }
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
  readonly tokenPatch?:
    | {
        readonly scopeKey?: string | undefined
        readonly attemptId?: string | undefined
        readonly revision?: string | undefined
      }
    | undefined
}): Promise<StepExecResult> {
  const { run, stepIndex, step, subUnits, unitIndex, isUnknown, message, hooks, tokenPatch } =
    options
  const now = hooks.env.now()
  const unitStatus = isUnknown ? 'uncertain' : 'rejected'
  const updatedUnits = patchSubUnit(
    subUnits,
    unitIndex,
    { status: unitStatus, message, ...buildSubUnitTokenFields(tokenPatch) },
    now,
  )
  const nextOutputs = { ...run.stepOutputs, [step.id]: buildForEachStepOutput(updatedUnits) }
  const stepAttempt = isUnknown
    ? (tokenPatch?.attemptId ?? run.steps[stepIndex]?.attemptId)
    : undefined
  const halted = updateJournalStep(
    run,
    stepIndex,
    {
      status: unitStatus,
      subUnits: updatedUnits,
      message,
      ...(stepAttempt ? { attemptId: stepAttempt } : {}),
    },
    {
      status: isUnknown ? 'paused_unconfirmed' : 'paused_failed',
      currentStepIndex: stepIndex,
      stepOutputs: nextOutputs,
    },
    now,
  )
  try {
    const committed = await commitJournalRunAsync(halted, hooks.env, {
      expectedRevision: run.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: false }
  } catch {
    hooks.onRunUpdated(halted, [halted])
    return { run: halted, ok: false }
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
  readonly message: string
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
    message,
    hooks,
  } = options
  try {
    const serverId = step.serverIdPath?.trim()
      ? formatDisplayValue(readPath(reply, step.serverIdPath.trim())).trim() || undefined
      : undefined
    const settledUnits = patchSubUnit(
      dispatchedUnits,
      unitIndex,
      {
        status: 'confirmed',
        message,
        ...(serverId !== undefined ? { serverId } : {}),
      },
      hooks.env.now(),
    )
    const nextOutputs = {
      ...dispatchedRun.stepOutputs,
      [step.id]: buildForEachStepOutput(settledUnits),
    }
    const cleanStepRun = updateJournalStep(
      dispatchedRun,
      stepIndex,
      { status: 'pending', attemptId: undefined, subUnits: settledUnits, message },
      { stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    const committed = await commitJournalRunAsync(cleanStepRun, hooks.env, {
      expectedRevision: dispatchedRun.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: true,
      message: `EnterpriseOne confirmed unit "${unit.unitKey}", but saving the local journal failed (${detail}). Verify in JD Edwards before continuing.`,
      hooks,
    })
  }
}

async function handleForEachUnitClaimConflict(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly subUnits: readonly JournalSubUnitRecord[]
  readonly unitIndex: number
  readonly scopeKey: string
  readonly store: JournalStore
  readonly caught: unknown
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> {
  const { run, stepIndex, step, subUnits, unitIndex, scopeKey, store, caught, hooks } = options
  const message = caught instanceof Error ? caught.message : String(caught)
  if (caught instanceof AttemptConflictError) {
    let blockingToken:
      | { readonly scopeKey: string; readonly attemptId: string; readonly revision: string }
      | undefined
    try {
      const existing = await store.read(scopeKey)
      if (existing !== null && isBlockingStatus(existing.status)) {
        blockingToken = {
          scopeKey: existing.scopeKey,
          attemptId: existing.attemptId,
          revision: existing.revision,
        }
      }
    } catch {
      // Keep fail-closed halt without sending.
    }
    return haltSubUnitRun({
      run,
      stepIndex,
      step,
      subUnits,
      unitIndex,
      isUnknown: true,
      message,
      hooks,
      tokenPatch: blockingToken,
    })
  }
  return haltSubUnitRun({
    run,
    stepIndex,
    step,
    subUnits,
    unitIndex,
    isUnknown: false,
    message,
    hooks,
  })
}

function classifyForEachUnitReply(reply: unknown): DispatchResult<unknown> {
  const outcome = classifyJdeMutationOutcome(reply)
  if (outcome.status === 'success') {
    return { outcome: 'confirmed', output: reply, message: outcome.message }
  }
  if (outcome.status === 'failure') {
    return { outcome: 'rejected', dispatch: 'sent', message: outcome.message }
  }
  return { outcome: 'uncertain', message: outcome.message }
}

async function applyForEachUnitEffectResult(options: {
  readonly effectResult: Awaited<ReturnType<typeof runDurableEffect<unknown, unknown>>>
  readonly store: JournalStore
  readonly scopeKey: string
  readonly dispatchedRun: JournalRunRecord
  readonly dispatchedUnits: readonly JournalSubUnitRecord[]
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly unit: JournalSubUnitRecord
  readonly unitIndex: number
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> {
  const {
    effectResult,
    store,
    scopeKey,
    dispatchedRun,
    dispatchedUnits,
    stepIndex,
    step,
    unit,
    unitIndex,
    hooks,
  } = options
  if (effectResult.outcome === 'rejected') {
    await bestEffortClearUnitClaim(store, scopeKey, effectResult.record.revision)
    return haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: false,
      message: effectResult.message ?? `Unit "${unit.unitKey}" was rejected by EnterpriseOne.`,
      hooks,
    })
  }
  if (effectResult.outcome === 'uncertain') {
    return haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: true,
      message: effectResult.message ?? `Unit "${unit.unitKey}" was not confirmed by EnterpriseOne.`,
      hooks,
      tokenPatch: {
        scopeKey: effectResult.record.scopeKey,
        attemptId: effectResult.record.attemptId,
        revision: effectResult.record.revision,
      },
    })
  }
  await bestEffortClearUnitClaim(store, scopeKey, effectResult.record.revision)
  return settleConfirmedForEachUnit({
    dispatchedRun,
    dispatchedUnits,
    stepIndex,
    step,
    unit,
    unitIndex,
    reply: effectResult.output,
    message: effectResult.message ?? 'OK',
    hooks,
  })
}

async function dispatchSingleForEachUnit(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly binding: OrchestrationBinding
  readonly unitIndex: number
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> {
  const { run, stepIndex, step, binding, unitIndex, hooks } = options
  const subUnits = run.steps[stepIndex]?.subUnits ?? []
  const unit = subUnits[unitIndex]
  if (unit === undefined || unit.status === 'confirmed') {
    return { run, ok: true }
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

  const store = createStackMutationJournalStore(hooks.env)
  const scopeKey = transactionSubUnitScopeKey(run.specId, run.runId, step.id, unit.unitKey)
  let dispatchedRun = run
  let dispatchedUnits = subUnits

  try {
    const effectResult = await runDurableEffect({
      store,
      scopeKey,
      attemptId: createUniqueToken('txu'),
      payload: {
        runId: run.runId,
        stepId: step.id,
        unitKey: unit.unitKey,
        resolvedInputs: unit.resolvedInputs,
        mappedPayload: unit.mappedPayload,
      },
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      clock: hooks.env.now,
      createId: () => createUniqueToken('txu-rev'),
      isRejectedError: (error) => !(error instanceof OutcomeUnknownError),
      dispatch: async (attempt): Promise<DispatchResult<unknown>> => {
        const now = hooks.env.now()
        const claimedUnits = patchSubUnit(
          subUnits,
          unitIndex,
          {
            status: 'pending',
            attempts: unit.attempts + 1,
            scopeKey: attempt.scopeKey,
            attemptId: attempt.attemptId,
            revision: attempt.revision,
            message: undefined,
          },
          now,
        )
        const claimedRun = updateJournalStep(
          run,
          stepIndex,
          { status: 'pending', attemptId: attempt.attemptId, subUnits: claimedUnits },
          { status: 'running', currentStepIndex: stepIndex },
          now,
        )
        try {
          const committed = await commitJournalRunAsync(claimedRun, hooks.env, {
            expectedRevision: run.revision,
          })
          dispatchedRun = committed.run
          dispatchedUnits = claimedUnits
          hooks.onRunUpdated(committed.run, committed.activeRuns)
        } catch (commitError: unknown) {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: commitError,
            message: commitError instanceof Error ? commitError.message : String(commitError),
          }
        }
        const res = await hooks.invokeStepBinding(binding, unit.resolvedInputs, unit.mappedPayload)
        return classifyForEachUnitReply(res.reply)
      },
    })
    return applyForEachUnitEffectResult({
      effectResult,
      store,
      scopeKey,
      dispatchedRun,
      dispatchedUnits,
      stepIndex,
      step,
      unit,
      unitIndex,
      hooks,
    })
  } catch (caught: unknown) {
    return handleForEachUnitClaimConflict({
      run,
      stepIndex,
      step,
      subUnits,
      unitIndex,
      scopeKey,
      store,
      caught,
      hooks,
    })
  }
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
  const staged = updateJournalStep(
    run,
    stepIndex,
    { status: 'pending', attemptId: undefined, subUnits: prepared.subUnits, message: undefined },
    { status: 'running', currentStepIndex: stepIndex },
    hooks.env.now(),
  )
  try {
    const committed = await commitJournalRunAsync(staged, hooks.env, {
      expectedRevision: run.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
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
    const unitRes = await dispatchSingleForEachUnit({
      run: currentRun,
      stepIndex,
      step,
      binding,
      unitIndex: u,
      hooks,
    })
    currentRun = unitRes.run
    if (!unitRes.ok) {
      return { run: currentRun, ok: false }
    }
  }

  const finalUnits = currentRun.steps[stepIndex]?.subUnits ?? []
  const nextOutputs = { ...currentRun.stepOutputs, [step.id]: buildForEachStepOutput(finalUnits) }
  const succeeded = updateJournalStep(
    currentRun,
    stepIndex,
    {
      status: 'confirmed',
      attemptId: undefined,
      subUnits: finalUnits,
      message: `Completed ${finalUnits.length} unit(s) for ${step.label}.`,
    },
    { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
    hooks.env.now(),
  )
  const committed = await commitJournalRunAsync(succeeded, hooks.env, {
    expectedRevision: currentRun.revision,
  })
  hooks.onRunUpdated(committed.run, committed.activeRuns)
  return { run: committed.run, ok: true }
}

/** Executes an independently recoverable `printLabel` step (reprintable on failure without re-posting JDE writes). */
export async function executePrintLabelStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: PrintLabelStep,
  hooks: TransactionExecutionHooks,
  haltStep: (
    run: JournalRunRecord,
    stepIndex: number,
    isUnknown: boolean,
    message: string,
    hooks: TransactionExecutionHooks,
  ) => Promise<{ readonly run: JournalRunRecord; readonly ok: false }>,
): Promise<StepExecResult> {
  const ctx = hooks.getEvalContext(run.stepOutputs)
  const copies = step.copies !== undefined ? clampLabelCopies(evaluateExpr(step.copies, ctx)) : 1
  const endpoint = step.printerEndpoint ? evaluateText(step.printerEndpoint, ctx).trim() : undefined
  const zpl = renderZplLabel(step.zplTemplate, ctx, copies)
  const prevAttempts = run.steps[stepIndex]?.attempts ?? 0

  const printer = hooks.env.labelPrinter
  try {
    if (printer !== undefined) {
      await printer.printZpl({ label: step.label, zpl, copies, endpoint })
    }
    const nextOutputs = {
      ...run.stepOutputs,
      [step.id]: { printed: printer !== undefined, copies, zpl },
    }
    const succeeded = updateJournalStep(
      run,
      stepIndex,
      {
        status: 'confirmed',
        attempts: prevAttempts + 1,
        message:
          printer !== undefined
            ? `Printed ${copies} label copy/copies for "${step.label}".`
            : `Rendered ${copies} ZPL label preview copy/copies for "${step.label}".`,
      },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    const committed = await commitJournalRunAsync(succeeded, hooks.env, {
      expectedRevision: run.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    const attemptedRun = updateJournalStep(
      run,
      stepIndex,
      { attempts: prevAttempts + 1 },
      {},
      hooks.env.now(),
    )
    return haltStep(
      attemptedRun,
      stepIndex,
      false,
      `Label print failed (${detail}). JD Edwards updates remain confirmed; retry to reprint without re-posting.`,
      hooks,
    )
  }
}
