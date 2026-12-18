import {
  AttemptConflictError,
  checkClaimedAttemptAuthority,
  isBlockingStatus,
  runDurableEffect,
  type DispatchResult,
  type JournalStore,
} from '@tamesystems/durable-effects'

import { classifyThrown, isThrownNotSentRejection } from './classify.ts'
import { extractRowsForCompare } from './compare.ts'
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
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import {
  buildForEachStepOutput,
  commitJournalRunAsync,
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

function buildHaltedForEachStepPatch(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly updatedUnits: readonly JournalSubUnitRecord[]
  readonly isUnknown: boolean
  readonly message: string
  readonly tokenPatch?:
    | {
        readonly scopeKey?: string | undefined
        readonly attemptId?: string | undefined
        readonly revision?: string | undefined
      }
    | undefined
  readonly outputRepairKind?: 'missing-server-id' | undefined
}) {
  const { run, stepIndex, updatedUnits, isUnknown, message, tokenPatch, outputRepairKind } = options
  const unitStatus = isUnknown ? ('uncertain' as const) : ('rejected' as const)
  const stepToken = isUnknown
    ? buildSubUnitTokenFields({
        scopeKey: tokenPatch?.scopeKey,
        attemptId: tokenPatch?.attemptId ?? run.steps[stepIndex]?.attemptId,
        revision: tokenPatch?.revision,
      })
    : {}
  return {
    status: unitStatus,
    subUnits: updatedUnits,
    message,
    ...stepToken,
    ...(outputRepairKind !== undefined ? { outputRepairKind } : {}),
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
      ...buildSubUnitTokenFields(tokenPatch),
      ...(outputRepairKind !== undefined ? { outputRepairKind } : {}),
    },
    now,
  )
  const nextOutputs = { ...run.stepOutputs, [step.id]: buildForEachStepOutput(updatedUnits) }
  const halted = updateJournalStep(
    run,
    stepIndex,
    buildHaltedForEachStepPatch({
      run,
      stepIndex,
      updatedUnits,
      isUnknown,
      message,
      tokenPatch,
      outputRepairKind,
    }),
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
  readonly store: JournalStore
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
    message,
    store,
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
    const settledUnits = patchSubUnit(
      dispatchedUnits,
      unitIndex,
      {
        status: 'confirmed',
        attemptId: undefined,
        revision: undefined,
        outputRepairKind: undefined,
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
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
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
      message: `EnterpriseOne confirmed unit "${unit.unitKey}", but saving the local journal failed (${detail}). Receipt retained for automatic recovery.`,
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

async function applyForEachUnitEffectResult(options: {
  readonly effectResult: Awaited<
    ReturnType<
      typeof runDurableEffect<
        unknown,
        InvokeBindingReplied & {
          readonly serverId?: string | undefined
          readonly requiresServerId?: boolean | undefined
        }
      >
    >
  >
  readonly dispatchedRun: JournalRunRecord
  readonly dispatchedUnits: readonly JournalSubUnitRecord[]
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly unit: JournalSubUnitRecord
  readonly unitIndex: number
  readonly store: JournalStore
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> {
  const {
    effectResult,
    dispatchedRun,
    dispatchedUnits,
    stepIndex,
    step,
    unit,
    unitIndex,
    store,
    hooks,
  } = options
  const receiptToken = {
    scopeKey: effectResult.record.scopeKey,
    attemptId: effectResult.record.attemptId,
    revision: effectResult.record.revision,
  }
  if (effectResult.outcome === 'rejected') {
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
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
    return halted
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
    message: effectResult.message ?? 'OK',
    store,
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

async function commitClaimedForEachUnitInRun(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly subUnits: readonly JournalSubUnitRecord[]
  readonly unit: JournalSubUnitRecord
  readonly unitIndex: number
  readonly attempt: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  }
  readonly hooks: TransactionExecutionHooks
}): Promise<{ readonly run: JournalRunRecord; readonly units: readonly JournalSubUnitRecord[] }> {
  const { run, stepIndex, subUnits, unit, unitIndex, attempt, hooks } = options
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
  const committed = await commitJournalRunAsync(claimedRun, hooks.env, {
    expectedRevision: run.revision,
  })
  hooks.onRunUpdated(committed.run, committed.activeRuns)
  return { run: committed.run, units: claimedUnits }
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
  const preCheck = preCheckForEachUnit({ run, stepIndex, step, subUnits, unit, unitIndex, hooks })
  if (preCheck !== undefined || unit === undefined) {
    return preCheck ?? { run, ok: true }
  }

  const store = createStackMutationJournalStore(hooks.env)
  const scopeKey = transactionSubUnitScopeKey(
    journalRunEffectScope(run),
    run.runId,
    step.id,
    unit.unitKey,
  )
  let dispatchedRun = run
  let dispatchedUnits = subUnits
  const intent = compileForEachUnitIntent(binding, unit)

  try {
    const effectResult = await runDurableEffect<
      {
        readonly runId: string
        readonly stepId: string
        readonly orchestration: string
        readonly unitKey: string
        readonly resolvedInputs: Readonly<Record<string, unknown>>
        readonly mappedPayload: unknown
        readonly intent?: DurableWriteIntent | undefined
      },
      InvokeBindingReplied & {
        readonly serverId?: string | undefined
        readonly requiresServerId?: boolean | undefined
      }
    >({
      store,
      scopeKey,
      attemptId: createUniqueToken('txu'),
      payload: {
        runId: run.runId,
        stepId: step.id,
        orchestration: binding.name,
        unitKey: unit.unitKey,
        resolvedInputs: unit.resolvedInputs,
        mappedPayload: unit.mappedPayload,
        ...(intent !== undefined ? { intent } : {}),
      },
      admit: hooks.beforeStepSend,
      allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
      terminal: 'retain',
      clock: hooks.env.now,
      createId: () => createUniqueToken('txu-rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (
        attempt,
      ): Promise<
        DispatchResult<
          InvokeBindingReplied & {
            readonly serverId?: string | undefined
            readonly requiresServerId?: boolean | undefined
          }
        >
      > => {
        try {
          const committed = await commitClaimedForEachUnitInRun({
            run,
            stepIndex,
            subUnits,
            unit,
            unitIndex,
            attempt,
            hooks,
          })
          dispatchedRun = committed.run
          dispatchedUnits = committed.units
        } catch (commitError: unknown) {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            error: commitError,
            message: commitError instanceof Error ? commitError.message : String(commitError),
          }
        }
        if (binding.mode !== 'mutation') {
          const authority = checkClaimedAttemptAuthority(attempt)
          if (!authority.ok) {
            return {
              outcome: 'rejected',
              dispatch: 'not-sent',
              error: authority.cause,
              message: authority.detail,
            }
          }
        }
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
    return applyForEachUnitEffectResult({
      effectResult,
      dispatchedRun,
      dispatchedUnits,
      stepIndex,
      step,
      unit,
      unitIndex,
      store,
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

async function handlePrintClaimConflict(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly scopeKey: string
  readonly store: JournalStore
  readonly caught: unknown
  readonly hooks: TransactionExecutionHooks
  readonly haltStep: HaltStepFn
}): Promise<StepExecResult> {
  const { run, stepIndex, scopeKey, store, caught, hooks, haltStep } = options
  const message = caught instanceof Error ? caught.message : String(caught)
  const isConflict = caught instanceof AttemptConflictError
  let blockingToken:
    | { readonly scopeKey: string; readonly attemptId: string; readonly revision: string }
    | undefined
  if (isConflict) {
    const existing = await store.read(scopeKey).catch(() => null)
    if (existing !== null && isBlockingStatus(existing.status)) {
      blockingToken = {
        scopeKey: existing.scopeKey,
        attemptId: existing.attemptId,
        revision: existing.revision,
      }
    }
  }
  return haltStep(run, stepIndex, isConflict, message, hooks, blockingToken)
}

async function commitConfirmedPrintStep(options: {
  readonly dispatchedRun: JournalRunRecord
  readonly stepIndex: number
  readonly step: PrintLabelStep
  readonly copies: number
  readonly output: { readonly printed: true; readonly copies: number; readonly zpl: string }
  readonly message: string | undefined
  readonly store: JournalStore
  readonly receiptToken: {
    readonly scopeKey: string
    readonly attemptId: string
    readonly revision: string
  }
  readonly hooks: TransactionExecutionHooks
  readonly haltStep: HaltStepFn
}): Promise<StepExecResult> {
  const {
    dispatchedRun,
    stepIndex,
    step,
    copies,
    output,
    message,
    store,
    receiptToken,
    hooks,
    haltStep,
  } = options
  try {
    const nextOutputs = {
      ...dispatchedRun.stepOutputs,
      [step.id]: output,
    }
    const succeeded = updateJournalStep(
      dispatchedRun,
      stepIndex,
      {
        status: 'confirmed',
        attemptId: undefined,
        revision: undefined,
        message: message ?? `Printed ${copies} label copy/copies for "${step.label}".`,
      },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    const committed = await commitJournalRunAsync(succeeded, hooks.env, {
      expectedRevision: dispatchedRun.revision,
    })
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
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
  readonly stepIndex: number
  readonly step: PrintLabelStep
  readonly prevAttempts: number
  readonly copies: number
  readonly endpoint: string | undefined
  readonly zpl: string
  readonly printer: NonNullable<TransactionExecutionHooks['env']['labelPrinter']>
  readonly store: JournalStore
  readonly scopeKey: string
  readonly hooks: TransactionExecutionHooks
}) {
  const {
    run,
    stepIndex,
    step,
    prevAttempts,
    copies,
    endpoint,
    zpl,
    printer,
    store,
    scopeKey,
    hooks,
  } = options
  const printIntent = compileLabelPrintIntent({ label: step.label, zpl, copies, endpoint })
  let dispatchedRun = run
  const effectResult = await runDurableEffect<
    {
      readonly runId: string
      readonly stepId: string
      readonly label: string
      readonly copies: number
      readonly endpoint?: string | undefined
      readonly intent: DurableWriteIntent
    },
    { readonly printed: true; readonly copies: number; readonly zpl: string }
  >({
    store,
    scopeKey,
    attemptId: createUniqueToken('txp'),
    payload: {
      runId: run.runId,
      stepId: step.id,
      label: step.label,
      copies,
      ...(endpoint !== undefined ? { endpoint } : {}),
      intent: printIntent,
    },
    admit: hooks.beforeStepSend,
    allowBestEffortMutations: hooks.env.mutationDurability === 'accept-best-effort',
    terminal: 'retain',
    clock: hooks.env.now,
    createId: () => createUniqueToken('txp-rev'),
    isRejectedError: isThrownNotSentRejection,
    dispatch: async (attempt) => {
      const claimed = updateJournalStep(
        run,
        stepIndex,
        {
          status: 'pending',
          attempts: prevAttempts + 1,
          scopeKey: attempt.scopeKey,
          attemptId: attempt.attemptId,
          revision: attempt.revision,
          message: undefined,
        },
        { status: 'running', currentStepIndex: stepIndex },
        hooks.env.now(),
      )
      try {
        const committed = await commitJournalRunAsync(claimed, hooks.env, {
          expectedRevision: run.revision,
        })
        dispatchedRun = committed.run
        hooks.onRunUpdated(committed.run, committed.activeRuns)
      } catch (commitError: unknown) {
        return {
          outcome: 'rejected',
          dispatch: 'not-sent',
          error: commitError,
          message: commitError instanceof Error ? commitError.message : String(commitError),
        }
      }
      try {
        const execution = await executeIntent(attempt, { printer, expectedKind: 'print' })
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
): Promise<StepExecResult> {
  const ctx = hooks.getEvalContext(run.stepOutputs)
  const requested = step.copies !== undefined ? evaluateExpr(step.copies, ctx) : 1
  const job = prepareZplLabel(step.zplTemplate, ctx, requested)
  if ('error' in job) {
    return haltStep(run, stepIndex, false, job.error, hooks)
  }
  const { copies, zpl } = job
  const endpoint = step.printerEndpoint ? evaluateText(step.printerEndpoint, ctx).trim() : undefined
  const prevAttempts = run.steps[stepIndex]?.attempts ?? 0

  const printer = hooks.env.labelPrinter
  if (printer === undefined) {
    const nextOutputs = { ...run.stepOutputs, [step.id]: { printed: false, copies, zpl } }
    const succeeded = updateJournalStep(
      run,
      stepIndex,
      {
        status: 'confirmed',
        attempts: prevAttempts + 1,
        message: `Rendered ${copies} ZPL label preview copy/copies for "${step.label}".`,
      },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    const committed = await commitJournalRunAsync(succeeded, hooks.env, {
      expectedRevision: run.revision,
    })
    hooks.onRunUpdated(committed.run, committed.activeRuns)
    return { run: committed.run, ok: true }
  }

  const store = createStackMutationJournalStore(hooks.env)
  const scopeKey = transactionPrintScopeKey(journalRunEffectScope(run), run.runId, step.id)

  let effectResult: Awaited<ReturnType<typeof dispatchPhysicalPrintEffect>>['effectResult']
  let dispatchedRun: JournalRunRecord
  try {
    const dispatched = await dispatchPhysicalPrintEffect({
      run,
      stepIndex,
      step,
      prevAttempts,
      copies,
      endpoint,
      zpl,
      printer,
      store,
      scopeKey,
      hooks,
    })
    effectResult = dispatched.effectResult
    dispatchedRun = dispatched.dispatchedRun
  } catch (caught: unknown) {
    return handlePrintClaimConflict({ run, stepIndex, scopeKey, store, caught, hooks, haltStep })
  }

  const receiptToken = {
    scopeKey: effectResult.record.scopeKey,
    attemptId: effectResult.record.attemptId,
    revision: effectResult.record.revision,
  }
  if (effectResult.outcome === 'rejected') {
    const halted = await haltStep(
      dispatchedRun,
      stepIndex,
      false,
      effectResult.message ?? 'Label print failed before sending.',
      hooks,
    )
    await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env: hooks.env })
    return halted
  }
  if (effectResult.outcome === 'uncertain') {
    return haltStep(
      dispatchedRun,
      stepIndex,
      true,
      effectResult.message ?? 'Label print was not confirmed.',
      hooks,
      receiptToken,
    )
  }
  return commitConfirmedPrintStep({
    dispatchedRun,
    stepIndex,
    step,
    copies,
    output: effectResult.output,
    message: effectResult.message,
    store,
    receiptToken,
    hooks,
    haltStep,
  })
}
