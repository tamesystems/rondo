import { OutcomeUnknownError } from '@tamesystems/rondo-host'

import { classifyJdeOutcome } from './classify.ts'
import { buildRowIdentityKey } from './identity-key.ts'
import { compareRows, extractRowsForCompare, isTruncatedJdeReply } from './compare.ts'
import { evaluateExpr, evaluateText, formatDisplayValue, readPath } from './eval.ts'
import { clampLabelCopies, renderZplLabel } from './label-print.ts'
import {
  updateJournalStep,
  upsertJournalRunAsync,
  type JournalRunRecord,
  type JournalSubUnitRecord,
} from './mutation-journal.ts'
import { buildOrchestrationPayload, validateRepeatingPayloadLimits } from './payload.ts'
import { freezeJsonClone } from './prepared-dispatch.ts'
import type { OrchestrationBinding, TransactionStepSpec } from './spec.ts'
import type { TransactionExecutionHooks } from './transaction-runner.ts'

// Bounded `forEach` (with parent container keys & temp->server ID mapping), independently
// recoverable `printLabel`, and pre-dispatch `freshness` steps for durable transactions (Wave 2.3).

const DEFAULT_MAX_FOREACH_ITEMS = 200

type ForEachStep = Extract<TransactionStepSpec, { kind: 'forEach' }>
type PrintLabelStep = Extract<TransactionStepSpec, { kind: 'printLabel' }>
type FreshnessStep = Extract<TransactionStepSpec, { kind: 'freshness' }>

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

async function haltSubUnitRun(options: {
  readonly run: JournalRunRecord
  readonly stepIndex: number
  readonly step: ForEachStep
  readonly subUnits: readonly JournalSubUnitRecord[]
  readonly unitIndex: number
  readonly isUnknown: boolean
  readonly message: string
  readonly hooks: TransactionExecutionHooks
}): Promise<StepExecResult> {
  const { run, stepIndex, step, subUnits, unitIndex, isUnknown, message, hooks } = options
  const now = hooks.env.now()
  const updatedUnits = patchSubUnit(
    subUnits,
    unitIndex,
    { status: isUnknown ? 'unconfirmed' : 'failed', message },
    now,
  )
  const nextOutputs = { ...run.stepOutputs, [step.id]: buildForEachStepOutput(updatedUnits) }
  const halted = updateJournalStep(
    run,
    stepIndex,
    { status: isUnknown ? 'unconfirmed' : 'failed', subUnits: updatedUnits, message },
    {
      status: isUnknown ? 'paused_unconfirmed' : 'paused_failed',
      currentStepIndex: stepIndex,
      stepOutputs: nextOutputs,
    },
    now,
  )
  try {
    hooks.onRunUpdated(halted, await upsertJournalRunAsync(halted, hooks.env))
  } catch {
    hooks.onRunUpdated(halted, [halted])
  }
  return { run: halted, ok: false }
}

async function settleSucceededForEachUnit(options: {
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
        status: 'succeeded',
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
      { status: 'pending', subUnits: settledUnits, message },
      { stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    hooks.onRunUpdated(cleanStepRun, await upsertJournalRunAsync(cleanStepRun, hooks.env))
    return { run: cleanStepRun, ok: true }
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
  if (unit === undefined || unit.status === 'succeeded') {
    return { run, ok: true }
  }
  if (unit.status === 'dispatched' || unit.status === 'unconfirmed') {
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

  const now = hooks.env.now()
  const dispatchedUnits = patchSubUnit(
    subUnits,
    unitIndex,
    { status: 'dispatched', attempts: unit.attempts + 1, message: undefined },
    now,
  )
  const dispatchedRun = updateJournalStep(
    run,
    stepIndex,
    { status: 'dispatched', subUnits: dispatchedUnits },
    { status: 'running', currentStepIndex: stepIndex },
    now,
  )
  hooks.onRunUpdated(dispatchedRun, await upsertJournalRunAsync(dispatchedRun, hooks.env))

  let reply: unknown
  try {
    const res = await hooks.invokeStepBinding(binding, unit.resolvedInputs, unit.mappedPayload)
    reply = res.reply
  } catch (caught: unknown) {
    const msg = caught instanceof Error ? caught.message : String(caught)
    return haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: caught instanceof OutcomeUnknownError,
      message: msg,
      hooks,
    })
  }

  const outcome = classifyJdeOutcome(reply)
  if (outcome.status !== 'success') {
    return haltSubUnitRun({
      run: dispatchedRun,
      stepIndex,
      step,
      subUnits: dispatchedUnits,
      unitIndex,
      isUnknown: outcome.status === 'unknown',
      message: outcome.message,
      hooks,
    })
  }

  return settleSucceededForEachUnit({
    dispatchedRun,
    dispatchedUnits,
    stepIndex,
    step,
    unit,
    unitIndex,
    reply,
    message: outcome.message,
    hooks,
  })
}

/** Executes a bounded `forEach` step using frozen per-unit journal records. */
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

  let currentRun = run
  const existingUnits = currentRun.steps[stepIndex]?.subUnits
  if (existingUnits === undefined) {
    const prepared = prepareForEachSubUnits(step, binding, currentRun, hooks)
    if (!prepared.ok) {
      return haltStep(currentRun, stepIndex, false, prepared.reason, hooks)
    }
    currentRun = updateJournalStep(
      currentRun,
      stepIndex,
      { status: 'pending', subUnits: prepared.subUnits, message: undefined },
      { status: 'running', currentStepIndex: stepIndex },
      hooks.env.now(),
    )
    hooks.onRunUpdated(currentRun, await upsertJournalRunAsync(currentRun, hooks.env))
  }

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
      status: 'succeeded',
      subUnits: finalUnits,
      message: `Completed ${finalUnits.length} unit(s) for ${step.label}.`,
    },
    { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
    hooks.env.now(),
  )
  hooks.onRunUpdated(succeeded, await upsertJournalRunAsync(succeeded, hooks.env))
  return { run: succeeded, ok: true }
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
        status: 'succeeded',
        attempts: prevAttempts + 1,
        message:
          printer !== undefined
            ? `Printed ${copies} label copy/copies for "${step.label}".`
            : `Rendered ${copies} ZPL label preview copy/copies for "${step.label}".`,
      },
      { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
      hooks.env.now(),
    )
    hooks.onRunUpdated(succeeded, await upsertJournalRunAsync(succeeded, hooks.env))
    return { run: succeeded, ok: true }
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

/** Executes a pre-dispatch `freshness` verification step inside a transaction (halts cleanly as `not-sent` on drift/truncation). */
export async function executeFreshnessStep(
  run: JournalRunRecord,
  stepIndex: number,
  step: FreshnessStep,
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
  if (binding === undefined || binding.mode !== 'query') {
    return haltStep(
      run,
      stepIndex,
      false,
      `Freshness step "${step.label}" requires a read-only (mode: "query") binding.`,
      hooks,
    )
  }
  const ctx = hooks.getEvalContext(run.stepOutputs)
  const resolvedInputs: Record<string, unknown> = {}
  for (const [key, expr] of Object.entries(step.inputs)) {
    resolvedInputs[key] = evaluateExpr(expr, ctx)
  }
  let reply: unknown
  let extracted: unknown
  try {
    const res = await hooks.invokeStepBinding(binding, resolvedInputs)
    reply = res.reply
    extracted = res.extracted
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return haltStep(
      run,
      stepIndex,
      false,
      `Live freshness check failed (${detail}) — transaction aborted before posting.`,
      hooks,
    )
  }
  const outcome = classifyJdeOutcome(reply)
  if (outcome.status !== 'success') {
    return haltStep(
      run,
      stepIndex,
      false,
      `Live freshness check failed (${outcome.message}) — transaction aborted before posting.`,
      hooks,
    )
  }
  const stagedRows = extractRowsForCompare(readPath(ctx.state, step.stagedRowsPath))
  const freshRows = extractRowsForCompare(extracted)
  const compared = compareRows(stagedRows, freshRows, {
    keys: step.keys,
    expect: step.expect,
    truncated: isTruncatedJdeReply(reply),
  })
  if (compared.status !== 'fresh') {
    const custom = step.message !== undefined ? evaluateText(step.message, ctx).trim() : ''
    const reason = custom !== '' ? `${custom} (${compared.summary})` : compared.summary
    return haltStep(run, stepIndex, false, `${reason} Nothing was posted to JD Edwards.`, hooks)
  }
  const nextOutputs = {
    ...run.stepOutputs,
    [step.id]: { fresh: true, verified: compared.matchedCount },
  }
  const succeeded = updateJournalStep(
    run,
    stepIndex,
    { status: 'succeeded', message: compared.summary },
    { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
    hooks.env.now(),
  )
  hooks.onRunUpdated(succeeded, await upsertJournalRunAsync(succeeded, hooks.env))
  return { run: succeeded, ok: true }
}
