import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { invokeBinding } from './invoke-binding.ts'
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

async function checkSingleQueryBinding(
  spec: StackSpec,
  bindingKey: string,
  binding: OrchestrationBinding,
  enterpriseOne: EnterpriseOne,
): Promise<BindingDriftReport> {
  const affectedTables = findAffectedTables(spec, bindingKey)
  const started = Date.now()
  const invoked = await invokeBinding(
    enterpriseOne,
    binding,
    defaultInputsForBinding(spec, binding),
  )
  const latencyMs = Date.now() - started
  if (invoked.kind === 'thrown') {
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
      errorMessage: invoked.thrown.message,
    }
  }
  if (invoked.outcome.status === 'failure') {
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
      errorMessage: invoked.outcome.message,
    }
  }
  const shape = detectReplyShape(invoked.reply)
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
