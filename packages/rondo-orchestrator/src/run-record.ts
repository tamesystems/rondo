import { assert } from '@tamesystems/rondo-host'
import type { FlowStepTiming } from './golden-trace.ts'
import { computeSourceFingerprint } from './graph-ir.ts'
import { validateAndSimulateContract } from './impact.ts'
import type { StepKey } from './step-index.ts'
import { canonicalPayloadKey, type OrchestrationTestCase } from './test-suites.ts'
import * as wb from './workbench-doc.ts'

type Doc = wb.OrchestrationWorkbenchDoc
type LocalInputs = Pick<OrchestrationTestCase, 'payload' | 'ruleOverrides'>
type RunInputs = LocalInputs | readonly OrchestrationTestCase[]
export type RunRecordStamp = ReturnType<typeof stampRun>

function fingerprint(doc: Doc) {
  const draft = wb.viewOrchestrationDraft(doc)
  const keys = wb.stepNodeKeyMap(draft, doc.stepIndex)
  const steps = [...keys].map(([s, key]) => {
    const arms = [s.trueActions, s.falseActions].map((arm) => arm.map((node) => keys.get(node)))
    return [key, s.id, s.name, s.type, s.udoName, s.iterateOver, s.transformations, arms]
  })
  return computeSourceFingerprint({ inputs: draft.inputs, steps })
}

export function stampRun(doc: Doc, ticket: wb.WorkbenchAsyncTicket, inputs: RunInputs) {
  const { omwObjectName } = doc.server
  const run = wb.captureWorkbenchRunStamp(doc, ticket)
  const draftFingerprint = fingerprint(doc)
  return { omwObjectName, draftFingerprint, inputs: canonicalPayloadKey(inputs), run }
}

export function checkRunRecordFreshness(
  doc: Doc,
  stamp: RunRecordStamp | undefined,
  currentInputs: RunInputs | undefined,
  context: wb.WorkbenchEditContext,
): wb.WorkbenchRunFreshness {
  const state = wb.workbenchRunFreshness(doc, stamp?.run, context)
  if (state !== 'current' || !stamp) {
    return state
  }
  const sameInputs = currentInputs && stamp.inputs === canonicalPayloadKey(currentInputs)
  return sameInputs && stamp.draftFingerprint === fingerprint(doc) ? 'current' : 'out-of-date'
}

const latency: Readonly<Record<string, number>> = {
  DataRequest: 24,
  Rule: 6,
  LogicExtension: 18,
  Custom: 42,
  FormRequest: 480,
  Connector: 620,
  Report: 910,
  Notification: 65,
  Message: 55,
  Orchestration: 210,
  ServiceRequest: 140,
  Watchlist: 35,
  Attachment: 110,
  CrossReference: 14,
  WhiteList: 9,
  Pause: 5,
}

export function executeLocalDryRun(
  doc: Doc,
  ticket: wb.WorkbenchAsyncTicket,
  inputs: LocalInputs,
  kind: 'dry-run' | 'failed-run-replay',
  failure?: string,
) {
  const draft = wb.viewOrchestrationDraft(doc)
  const keys = wb.stepNodeKeyMap(draft, doc.stepIndex)
  const { payload, ruleOverrides } = inputs
  const result = validateAndSimulateContract(draft, payload, ruleOverrides, (s) => keys.get(s))
  const stepKeys = result.trace.map(({ stepKey, stepId }) => {
    assert(stepKey !== undefined, `Traced step ${stepId} has no StepKey`)
    return stepKey
  })
  const matches = [...keys].filter(([step]) => step.id === failure)
  const unique = matches.length === 1 ? matches[0]?.[1] : undefined
  const failed = [...keys.values()].find((key) => key === failure) ?? unique
  const stop = failure === undefined ? stepKeys.length : stepKeys.findIndex((k) => k === failed)
  const spans = result.trace.map(({ stepType }, i) => (i > stop ? 0 : (latency[stepType] ?? 30)))
  const total = spans.reduce((sum, ms) => sum + ms, 0)
  const stepTimings: ReadonlyMap<StepKey, FlowStepTiming> = new Map(
    stepKeys.map((key, i) => {
      const durationMs = spans[i] ?? 0
      const reached = i === stop ? 'error' : 'ok'
      const status = i > stop ? 'skipped' : reached
      const bottleneck = durationMs >= 400 || (spans.length > 1 && durationMs / total >= 0.48)
      return [key, { durationMs, status, bottleneck }]
    }),
  )
  return { kind, result, stepKeys, stepTimings, stamp: stampRun(doc, ticket, inputs) }
}
