import { SERVICE_VERSION_2, type EnterpriseOne } from '@tamesystems/rondo-host'

import { classifyJdeOutcome } from './classify.ts'
import { AIS_DATA_SERVICE, buildDataServicePayload, buildOrchestrationPayload } from './payload.ts'
import { detectReplyShape, type DetectedColumn } from './reply-inspect.ts'
import type { OrchestrationBinding, StackSpec } from './spec.ts'
import { compileStackIR } from './stack-ir.ts'

// Live JD Edwards binding health & schema drift verifier.
// Dry-runs every read-only (`mode: 'query'`) binding against the connected EnterpriseOne host
// and compares returned columns against every bound table on the Stack.

export type BindingDriftStatus = 'ok' | 'drift' | 'error'

export interface BoundTableExpectation {
  readonly cardId: string
  readonly cardTitle: string
  readonly tableId: string
  readonly tableTitle: string
  readonly columnKeys: readonly string[]
}

export interface BindingDriftReport {
  readonly bindingKey: string
  readonly orchestrationName: string
  readonly label: string
  readonly isDataService: boolean
  readonly status: BindingDriftStatus
  readonly latencyMs: number
  readonly rowCount: number
  readonly missingColumns: readonly string[]
  readonly newColumns: readonly DetectedColumn[]
  readonly affectedTables: readonly BoundTableExpectation[]
  readonly errorMessage?: string | undefined
}

const AUDIT_KEY_RE = /(?:^|_)(?:USER|PID|JOBN|UPMJ|UPMT|TDAY|TORG|MKEY|ENTJ)(?:$|_)/i

function findAffectedTables(spec: StackSpec, bindingKey: string): BoundTableExpectation[] {
  const ir = compileStackIR(spec)
  const targetKeys = new Set<string>()
  for (const call of ir.orchestrationCalls) {
    if (call.bindingKey === bindingKey && call.targetStateKey) {
      targetKeys.add(call.targetStateKey)
    }
  }
  if (targetKeys.size === 0) {
    return []
  }
  return ir.tables
    .filter((t) => targetKeys.has(t.block.rowsPath))
    .map((t) => ({
      cardId: t.cardId,
      cardTitle: t.cardTitle,
      tableId: t.block.id,
      tableTitle: t.block.title || t.block.id,
      columnKeys: t.block.columns
        .filter((c) => c.formula === undefined && !c.template)
        .map((c) => c.key),
    }))
}

function defaultInputsForBinding(
  spec: StackSpec,
  binding: OrchestrationBinding,
): Record<string, unknown> {
  const inputs: Record<string, unknown> = {}
  for (const inp of binding.declaredInputs ?? []) {
    inputs[inp.name] = ''
  }
  for (const cond of binding.dataService?.queryConditions ?? []) {
    inputs[cond.valueInput] = spec.initialState[cond.valueInput] ?? ''
  }
  return inputs
}

async function invokeReadBinding(
  binding: OrchestrationBinding,
  inputs: Readonly<Record<string, unknown>>,
  enterpriseOne: EnterpriseOne,
): Promise<unknown> {
  if (binding.dataService !== undefined) {
    if (enterpriseOne.client.callAISService === undefined) {
      throw new Error('AIS Data Service (/dataservice.ais) is not exposed in this environment.')
    }
    const payload = buildDataServicePayload(binding.dataService, inputs)
    return enterpriseOne.client.callAISService(AIS_DATA_SERVICE, payload, {
      version: SERVICE_VERSION_2,
    })
  }
  const payload = buildOrchestrationPayload(binding, inputs)
  return enterpriseOne.client.invoke(binding.name, payload)
}

async function checkSingleQueryBinding(
  spec: StackSpec,
  bindingKey: string,
  binding: OrchestrationBinding,
  enterpriseOne: EnterpriseOne,
): Promise<BindingDriftReport> {
  const affectedTables = findAffectedTables(spec, bindingKey)
  const started = Date.now()
  try {
    const reply = await invokeReadBinding(
      binding,
      defaultInputsForBinding(spec, binding),
      enterpriseOne,
    )
    const latencyMs = Date.now() - started
    const outcome = classifyJdeOutcome(reply)
    if (outcome.status === 'failure') {
      return {
        bindingKey,
        orchestrationName: binding.dataService?.targetName ?? binding.name,
        label: binding.label,
        isDataService: binding.dataService !== undefined,
        status: 'error',
        latencyMs,
        rowCount: 0,
        missingColumns: [],
        newColumns: [],
        affectedTables,
        errorMessage: outcome.message,
      }
    }
    const shape = detectReplyShape(reply)
    const returnedSet = new Set(shape.columns.map((c) => c.key))
    const expectedKeys = new Set(affectedTables.flatMap((t) => t.columnKeys))
    const missingColumns =
      shape.rowCount > 0 ? [...expectedKeys].filter((k) => !returnedSet.has(k)) : []
    const newColumns = shape.columns.filter(
      (c) => !expectedKeys.has(c.key) && !AUDIT_KEY_RE.test(c.key),
    )
    return {
      bindingKey,
      orchestrationName: binding.dataService?.targetName ?? binding.name,
      label: binding.label,
      isDataService: binding.dataService !== undefined,
      status: missingColumns.length > 0 ? 'drift' : 'ok',
      latencyMs,
      rowCount: shape.rowCount,
      missingColumns,
      newColumns,
      affectedTables,
    }
  } catch (caught: unknown) {
    return {
      bindingKey,
      orchestrationName: binding.dataService?.targetName ?? binding.name,
      label: binding.label,
      isDataService: binding.dataService !== undefined,
      status: 'error',
      latencyMs: Date.now() - started,
      rowCount: 0,
      missingColumns: [],
      newColumns: [],
      affectedTables,
      errorMessage: caught instanceof Error ? caught.message : String(caught),
    }
  }
}

/** Verifies every read-only orchestration and AIS Data Service binding live against EnterpriseOne. */
export async function checkStackBindingDrift(
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
): Promise<BindingDriftReport[]> {
  const queryEntries = Object.entries(spec.orchestrations).filter(
    ([, binding]) => binding.mode === 'query',
  )
  const reports: BindingDriftReport[] = []
  for (const [key, binding] of queryEntries) {
    reports.push(await checkSingleQueryBinding(spec, key, binding, enterpriseOne))
  }
  return reports
}
