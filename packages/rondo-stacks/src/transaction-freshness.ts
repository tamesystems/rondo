import { classifyJdeOutcome } from './classify.ts'
import { compareRows, extractRowsForCompare, isTruncatedJdeReply } from './compare.ts'
import { evaluateExpr, evaluateText, readPath } from './eval.ts'
import {
  commitJournalRunAsync,
  updateJournalStep,
  type JournalRunRecord,
} from './mutation-journal.ts'
import type { TransactionStepSpec } from './spec.ts'
import type { StepExecResult } from './transaction-foreach.ts'
import type { TransactionExecutionHooks } from './transaction-runner.ts'

// Read-only pre-dispatch freshness verification step for durable transactions.
// Kept separate from mutation dispatchers so mutation modules never import read-reply classifiers.

type FreshnessStep = Extract<TransactionStepSpec, { kind: 'freshness' }>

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
    { status: 'confirmed', message: compared.summary },
    { currentStepIndex: stepIndex + 1, stepOutputs: nextOutputs },
    hooks.env.now(),
  )
  const committed = await commitJournalRunAsync(succeeded, hooks.env, {
    expectedRevision: run.revision,
  })
  hooks.onRunUpdated(committed.run, committed.activeRuns)
  return { run: committed.run, ok: true }
}
