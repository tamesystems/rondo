import { describeError, type AisCapabilities, type EnterpriseOne } from '@tamesystems/rondo-host'

import { invokeQuery } from './invoke-binding.ts'
import {
  loadJdeStackSpecForCatalogEntry,
  type CatalogStackEntry,
  type StackCatalogConfig,
} from './jde-catalog.ts'
import {
  getJdeOrchestrationContract,
  type JdeContractFieldSpec,
  type JdeOrchestrationContract,
} from './jde-contract-registry.ts'
import { detectReplyShape, type DetectedColumn } from './reply-inspect.ts'
import type { VerifyStackEnvelopeOptions } from './spec-signing.ts'
import type { MutationBinding, OrchestrationBinding, QueryBinding, StackSpec } from './spec.ts'
import { compileStackIR } from './stack-ir.ts'

export type BindingDriftStatus = 'ok' | 'drift' | 'version-drift' | 'error'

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
  readonly contractIssues?: readonly string[] | undefined
  readonly errorMessage?: string | undefined
}

export interface ReleaseExpectation {
  readonly minimum?: string | undefined
  readonly expected?: string | undefined
}

export interface DriftVersionRequirements {
  readonly aisVersion?: ReleaseExpectation | undefined
  readonly toolsVersion?: ReleaseExpectation | undefined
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

function defaultInputsForBinding(spec: StackSpec, binding: QueryBinding): Record<string, unknown> {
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
  binding: QueryBinding,
  enterpriseOne: EnterpriseOne,
): Promise<BindingDriftReport> {
  const affectedTables = findAffectedTables(spec, bindingKey)
  const started = Date.now()
  const invoked = await invokeQuery(enterpriseOne, binding, defaultInputsForBinding(spec, binding))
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
  if (invoked.outcome.status !== 'success') {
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

function emptyReport(
  bindingKey: string,
  binding: Pick<OrchestrationBinding, 'name' | 'label' | 'dataService'>,
): BindingDriftReport {
  return {
    bindingKey,
    orchestrationName: binding.dataService?.targetName ?? binding.name,
    label: binding.label,
    isDataService: binding.dataService !== undefined,
    status: 'ok',
    latencyMs: 0,
    rowCount: 0,
    missingColumns: [],
    newColumns: [],
    affectedTables: [],
  }
}

function compareFields(
  kind: 'Input' | 'Output',
  declared: readonly { name: string; type?: string | undefined; required?: boolean | undefined }[],
  fields: readonly JdeContractFieldSpec[],
): string[] {
  const issues: string[] = []
  for (const field of fields) {
    if (field.required && !declared.some(({ name }) => name === field.name)) {
      issues.push(`Required ${kind.toLowerCase()} "${field.name}" is missing.`)
    }
  }
  for (const { name, type, required } of declared) {
    const field = fields.find((entry) => entry.name === name)
    if (field === undefined) {
      issues.push(`${kind} "${name}" is not registered.`)
    } else if (type !== undefined && type.trim().toLowerCase() !== field.type) {
      issues.push(`${kind} "${name}" has type "${type}"; expected "${field.type}".`)
    }
    if (field !== undefined && required !== undefined && required !== field.required) {
      issues.push(`${kind} "${name}" is registered as ${field.required ? 'required' : 'optional'}.`)
    }
  }
  return issues
}

function confirmationFieldIssues(
  required: readonly string[],
  outputs: readonly JdeContractFieldSpec[],
  { expectFields = {}, requiredKeys = [] }: NonNullable<MutationBinding['confirmationEvidence']>,
): string[] {
  const issues: string[] = []
  const keys = new Set(Object.keys(expectFields).concat(requiredKeys))
  for (const key of required) {
    const exact = expectFields[key]
    if (!keys.has(key) || exact === null || (typeof exact === 'string' && exact.trim() === '')) {
      issues.push(`Confirmation evidence must require "${key}".`)
    }
  }
  for (const key of keys) {
    if (!outputs.some(({ name }) => name === key)) {
      issues.push(`Confirmation evidence field "${key}" is not a registered output.`)
    }
  }
  return issues
}

function confirmationContractIssues(binding: MutationBinding, contract: JdeOrchestrationContract) {
  const {
    minAffectedRows: minimum = 0,
    requiredKeys = [],
    requiresReadback,
  } = contract.confirmationEvidence ?? {}
  const evidence = binding.confirmationEvidence ?? {}
  const { minAffectedRows = 0, affectedRowsPath = 'affectedRows', requireReadback } = evidence
  const issues = confirmationFieldIssues(requiredKeys, contract.outputs, evidence)
  if (minAffectedRows < minimum) {
    issues.push(`Confirmation evidence must require at least ${minimum} affected rows.`)
  }
  const rowCountPaths = [
    'affectedRows',
    ...contract.outputs.filter(({ type }) => type === 'number').map(({ name }) => name),
  ]
  if (!rowCountPaths.includes(affectedRowsPath)) {
    issues.push(
      `Confirmation evidence row count "${affectedRowsPath}" is not a registered numeric output.`,
    )
  }
  if (requiresReadback && !(requireReadback && binding.reconcileBinding)) {
    issues.push('Confirmation evidence must require a read-back query.')
  }
  return issues
}

function readRelease(value: string | undefined): readonly number[] | undefined {
  const release = /^(?:EnterpriseOne\s+)?(\d{1,8}(?:\.\d{1,8}){1,3})$/i.exec(
    value?.trim() ?? '',
  )?.[1]
  return release?.split('.').map(Number)
}

function compareRelease(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return 0
}

async function checkVersions(
  enterpriseOne: EnterpriseOne,
  requirements: DriftVersionRequirements,
): Promise<BindingDriftReport[]> {
  const versions = (['aisVersion', 'toolsVersion'] as const).filter(
    (key) => requirements[key]?.minimum !== undefined || requirements[key]?.expected !== undefined,
  )
  if (versions.length === 0) {
    return []
  }
  const baseReport = (key: (typeof versions)[number]) =>
    emptyReport(key, { name: key, label: key === 'aisVersion' ? 'AIS version' : 'Tools version' })
  let capabilities: (AisCapabilities & { readonly toolsVersion?: unknown }) | undefined
  try {
    capabilities = await enterpriseOne.client.capabilities?.()
  } catch (error: unknown) {
    return versions.map((key) => ({
      ...baseReport(key),
      status: 'error',
      errorMessage: describeError(error),
    }))
  }
  return versions.map((key) => {
    const report = baseReport(key)
    const raw = capabilities?.[key]
    const value = typeof raw === 'string' ? raw : undefined
    const release = readRelease(value)
    if (release === undefined) {
      return {
        ...report,
        status: 'error',
        errorMessage: `Host ${report.label} is unreadable (${value ?? 'missing'}).`,
      }
    }
    const { minimum, expected } = requirements[key] ?? {}
    const issues: string[] = []
    for (const [kind, declared] of [
      ['minimum', minimum],
      ['expected', expected],
    ] as const) {
      if (declared === undefined) {
        continue
      }
      const target = readRelease(declared)
      if (target === undefined) {
        return {
          ...report,
          status: 'error',
          errorMessage: `Declared ${kind} ${report.label} is unreadable (${declared}).`,
        }
      }
      const difference = compareRelease(release, target)
      if (kind === 'minimum' ? difference < 0 : difference !== 0) {
        issues.push(
          `Host ${report.label} ${String(value)} does not match the ${kind} release ${declared}.`,
        )
      }
    }
    return issues.length === 0
      ? report
      : { ...report, status: 'version-drift', errorMessage: issues.join(' ') }
  })
}

/** Checks live reads, registered mutation contracts, and any declared host releases. */
export async function checkStackBindingDrift(
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  versions: DriftVersionRequirements = {},
): Promise<BindingDriftReport[]> {
  const reports = await checkVersions(enterpriseOne, versions)
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    const contract =
      binding.formService || binding.dataService
        ? undefined
        : getJdeOrchestrationContract(binding.name)
    if (contract !== undefined && contract.mode !== binding.mode) {
      reports.push({
        ...emptyReport(key, binding),
        status: 'drift',
        contractIssues: [
          `Registry declares this service as ${contract.mode}; the binding declares ${binding.mode}.`,
        ],
      })
    } else if (binding.mode === 'query') {
      reports.push(await checkSingleQueryBinding(spec, key, binding, enterpriseOne))
    } else if (contract !== undefined) {
      const contractIssues = [
        ...compareFields('Input', binding.declaredInputs ?? [], contract.inputs),
        ...compareFields('Output', binding.declaredOutputs ?? [], contract.outputs),
        ...confirmationContractIssues(binding, contract),
      ]
      reports.push({
        ...emptyReport(key, binding),
        status: contractIssues.length === 0 ? 'ok' : 'drift',
        contractIssues,
      })
    }
  }
  return reports
}

export type CatalogDriftReport = {
  readonly entry: CatalogStackEntry
} & (
  | { readonly status: 'checked'; readonly reports: readonly BindingDriftReport[] }
  | { readonly status: 'error'; readonly errorMessage: string }
)

/** Loads each catalog entry through its identity and signature checks before checking its bindings. */
export async function checkCatalogDrift(
  entries: readonly CatalogStackEntry[],
  enterpriseOne: EnterpriseOne,
  options: {
    readonly config?: StackCatalogConfig | undefined
    readonly verify: VerifyStackEnvelopeOptions
    readonly versions?: DriftVersionRequirements | undefined
  },
): Promise<CatalogDriftReport[]> {
  const results: CatalogDriftReport[] = []
  for (const entry of entries) {
    try {
      const spec = await loadJdeStackSpecForCatalogEntry(
        enterpriseOne.client,
        entry,
        options.config,
        options.verify,
      )
      const reports = await checkStackBindingDrift(spec, enterpriseOne, options.versions)
      results.push({ entry, status: 'checked', reports })
    } catch (error: unknown) {
      results.push({ entry, status: 'error', errorMessage: describeError(error) })
    }
  }
  return results
}
