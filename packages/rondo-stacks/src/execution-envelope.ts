import { assertNever, type EnterpriseOne } from '@tamesystems/rondo-host'

import { resolveEffectScope, resolveStackScope } from './scope-key.ts'
import type {
  OrchestrationBinding,
  OrchestrationMode,
  StackSpec,
  TransactionSpec,
  TransactionStepSpec,
} from './spec.ts'

// Immutable execution envelopes persisted alongside queued offline mutations and durable
// multi-step transactions (R6.2a). Verified before every dispatch so deferred work is NEVER
// replayed across users, environments, branches, spec versions, remapped bindings, or altered
// transaction plans.

export interface OfflineExecutionEnvelope {
  readonly kind: 'offline-command'
  readonly environment: string
  readonly userId: string
  readonly branchPlant: string
  readonly specId: string
  readonly specVersion: string
  readonly bindingKey: string
  readonly bindingHash: string
  readonly orchestration: string
  readonly mode: OrchestrationMode
}

export interface TransactionExecutionEnvelope {
  readonly kind: 'transaction'
  readonly environment: string
  readonly userId: string
  readonly branchPlant: string
  readonly specId: string
  readonly specVersion: string
  readonly transactionId: string
  readonly planHash: string
}

export type ExecutionEnvelopeVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reasons: readonly string[]; readonly message: string }

function fnv1aHex(input: string, seed: number): string {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function stableHash64(canonicalJson: string): string {
  const hi = fnv1aHex(canonicalJson, 0x811c9dc5)
  const lo = fnv1aHex(`r62a|${canonicalJson}`, 0x9e3779b1)
  return `${hi}${lo}`
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item))
  }
  const obj = value as Readonly<Record<string, unknown>>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(obj).sort()) {
    const entry = obj[key]
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry)
    }
  }
  return sorted
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value))
}

function canonicalBindingContract(
  binding: OrchestrationBinding,
): Readonly<Record<string, unknown>> {
  return {
    name: binding.name,
    mode: binding.mode,
    inputFormat: binding.inputFormat,
    ...(binding.resultPath !== undefined ? { resultPath: binding.resultPath } : {}),
    ...(binding.detailName !== undefined ? { detailName: binding.detailName } : {}),
    ...(binding.maxRepeatingRows !== undefined
      ? { maxRepeatingRows: binding.maxRepeatingRows }
      : {}),
    ...(binding.maxPayloadBytes !== undefined ? { maxPayloadBytes: binding.maxPayloadBytes } : {}),
    ...(binding.fileInputs !== undefined ? { fileInputs: binding.fileInputs } : {}),
    ...(binding.fileInputsRequired !== undefined
      ? { fileInputsRequired: binding.fileInputsRequired }
      : {}),
    ...(binding.fileOutputs !== undefined ? { fileOutputs: binding.fileOutputs } : {}),
    ...(binding.formService !== undefined ? { formService: binding.formService } : {}),
    ...(binding.mode === 'query' && binding.dataService !== undefined
      ? { dataService: binding.dataService }
      : {}),
    ...(binding.mode === 'mutation' ? { offlineQueueable: binding.offlineQueueable === true } : {}),
  }
}

/** Computes a deterministic hash of an orchestration binding's execution contract. */
export function computeBindingContractHash(binding: OrchestrationBinding): string {
  return stableHash64(canonicalJson(canonicalBindingContract(binding)))
}

function canonicalOrchStepContract(
  spec: StackSpec,
  step: Extract<TransactionStepSpec, { kind: 'orchestration' }>,
): Readonly<Record<string, unknown>> {
  const binding = spec.orchestrations[step.binding]
  return {
    id: step.id,
    kind: step.kind,
    binding: step.binding,
    bindingContract: binding !== undefined ? canonicalBindingContract(binding) : null,
    inputs: step.inputs,
    repeatingRowsPath: step.repeatingRowsPath,
    repeatingInputs: step.repeatingInputs,
    maxRows: step.maxRows,
    maxBytes: step.maxBytes,
    targetStateKey: step.targetStateKey,
  }
}

function canonicalForEachStepContract(
  spec: StackSpec,
  step: Extract<TransactionStepSpec, { kind: 'forEach' }>,
): Readonly<Record<string, unknown>> {
  const binding = spec.orchestrations[step.binding]
  return {
    id: step.id,
    kind: step.kind,
    rowsPath: step.rowsPath,
    itemKeyFields: step.itemKeyFields,
    maxItems: step.maxItems,
    binding: step.binding,
    bindingContract: binding !== undefined ? canonicalBindingContract(binding) : null,
    inputs: step.inputs,
    parentStepId: step.parentStepId,
    childRowsPath: step.childRowsPath,
    parentKeyField: step.parentKeyField,
    parentIdField: step.parentIdField,
    repeatingInputs: step.repeatingInputs,
    maxRows: step.maxRows,
    maxBytes: step.maxBytes,
    tempIdField: step.tempIdField,
    serverIdPath: step.serverIdPath,
  }
}

function canonicalTransactionStepContract(
  spec: StackSpec,
  step: TransactionStepSpec,
): Readonly<Record<string, unknown>> {
  switch (step.kind) {
    case 'orchestration':
      return canonicalOrchStepContract(spec, step)
    case 'mediaUpload':
      return {
        id: step.id,
        kind: step.kind,
        structure: step.structure,
        keyInputs: step.keyInputs,
        filesStateKey: step.filesStateKey,
      }
    case 'forEach':
      return canonicalForEachStepContract(spec, step)
    case 'printLabel':
      return {
        id: step.id,
        kind: step.kind,
        zplTemplate: step.zplTemplate,
        copies: step.copies,
        printerEndpoint: step.printerEndpoint,
      }
    case 'freshness': {
      const binding = spec.orchestrations[step.binding]
      return {
        id: step.id,
        kind: step.kind,
        binding: step.binding,
        bindingContract: binding !== undefined ? canonicalBindingContract(binding) : null,
        inputs: step.inputs,
        stagedRowsPath: step.stagedRowsPath,
        keys: step.keys,
        expect: step.expect,
      }
    }
    default:
      return assertNever(step)
  }
}

/** Computes a deterministic hash of a transaction's ordered step plan and bound orchestrations. */
export function computeTransactionPlanHash(
  spec: StackSpec,
  transactionId: string,
  transaction: TransactionSpec,
): string {
  return stableHash64(
    canonicalJson({
      transactionId,
      offlineQueueable: transaction.offlineQueueable === true,
      steps: transaction.steps.map((step) => canonicalTransactionStepContract(spec, step)),
    }),
  )
}

function resolveSpecVersion(spec: StackSpec): string {
  return String(spec.version)
}

/** Builds an immutable execution envelope for a queued offline orchestration command. */
export function buildOfflineExecutionEnvelope(options: {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly branchPlant?: string | undefined
  readonly bindingKey: string
  readonly binding: OrchestrationBinding
}): OfflineExecutionEnvelope {
  const scope = resolveStackScope({
    enterpriseOne: options.enterpriseOne,
    branchPlant: options.branchPlant,
    stackId: options.spec.meta.id,
  })
  return Object.freeze({
    kind: 'offline-command',
    environment: scope.environment,
    userId: scope.userId,
    branchPlant: scope.branchPlant,
    specId: scope.stackId,
    specVersion: resolveSpecVersion(options.spec),
    bindingKey: options.bindingKey,
    bindingHash: computeBindingContractHash(options.binding),
    orchestration: options.binding.name,
    mode: options.binding.mode,
  })
}

/** Builds an immutable execution envelope for a durable multi-step transaction run. */
export function buildTransactionExecutionEnvelope(options: {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly branchPlant?: string | undefined
  readonly transactionId: string
  readonly transaction: TransactionSpec
}): TransactionExecutionEnvelope {
  const scope = resolveStackScope({
    enterpriseOne: options.enterpriseOne,
    branchPlant: options.branchPlant,
    stackId: options.spec.meta.id,
  })
  return Object.freeze({
    kind: 'transaction',
    environment: scope.environment,
    userId: scope.userId,
    branchPlant: scope.branchPlant,
    specId: scope.stackId,
    specVersion: resolveSpecVersion(options.spec),
    transactionId: options.transactionId,
    planHash: computeTransactionPlanHash(options.spec, options.transactionId, options.transaction),
  })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasNonEmptyStringFields(raw: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof raw[key] === 'string' && raw[key].trim() !== '')
}

const OFFLINE_ENVELOPE_STRING_FIELDS: readonly string[] = [
  'environment',
  'userId',
  'branchPlant',
  'specId',
  'specVersion',
  'bindingKey',
  'bindingHash',
  'orchestration',
]

const TX_ENVELOPE_STRING_FIELDS: readonly string[] = [
  'environment',
  'userId',
  'branchPlant',
  'specId',
  'specVersion',
  'transactionId',
  'planHash',
]

/** Validates a deserialized `OfflineExecutionEnvelope` shape. */
export function isOfflineExecutionEnvelope(raw: unknown): raw is OfflineExecutionEnvelope {
  if (!isPlainRecord(raw)) {
    return false
  }
  return (
    raw['kind'] === 'offline-command' &&
    hasNonEmptyStringFields(raw, OFFLINE_ENVELOPE_STRING_FIELDS) &&
    (raw['mode'] === 'mutation' || raw['mode'] === 'query')
  )
}

/** Validates a deserialized `TransactionExecutionEnvelope` shape. */
export function isTransactionExecutionEnvelope(raw: unknown): raw is TransactionExecutionEnvelope {
  if (!isPlainRecord(raw)) {
    return false
  }
  return raw['kind'] === 'transaction' && hasNonEmptyStringFields(raw, TX_ENVELOPE_STRING_FIELDS)
}

function collectSharedContextMismatches(
  persisted: {
    readonly environment: string
    readonly userId: string
    readonly branchPlant: string
    readonly specId: string
    readonly specVersion: string
  },
  expected: {
    readonly environment: string
    readonly userId: string
    readonly branchPlant: string
    readonly specId: string
    readonly specVersion: string
  },
): string[] {
  const reasons: string[] = []
  if (persisted.environment !== expected.environment) {
    reasons.push(`environment (${persisted.environment} != ${expected.environment})`)
  }
  if (persisted.userId !== expected.userId) {
    reasons.push(`user (${persisted.userId} != ${expected.userId})`)
  }
  if (persisted.branchPlant !== expected.branchPlant) {
    reasons.push(`branch (${persisted.branchPlant} != ${expected.branchPlant})`)
  }
  if (persisted.specId !== expected.specId) {
    reasons.push(`stack (${persisted.specId} != ${expected.specId})`)
  }
  if (persisted.specVersion !== expected.specVersion) {
    reasons.push(`spec version (${persisted.specVersion} != ${expected.specVersion})`)
  }
  return reasons
}

/**
 * Verifies that a queued offline command's persisted execution envelope matches the live session's
 * user, environment, branch/plant, spec, and binding contract BEFORE any transport call occurs.
 */
export function verifyOfflineExecutionEnvelope(options: {
  readonly persisted: OfflineExecutionEnvelope | undefined
  readonly bindingKey: string
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly branchPlant?: string | undefined
}): ExecutionEnvelopeVerification {
  const { persisted, bindingKey, spec, enterpriseOne, branchPlant } = options
  if (persisted === undefined) {
    return {
      ok: false,
      reasons: ['missing execution envelope'],
      message:
        'Paused offline command (not-sent): missing persisted execution envelope. Verify in JD Edwards before discarding or re-entering.',
    }
  }
  const binding = spec.orchestrations[bindingKey]
  if (binding === undefined) {
    return {
      ok: false,
      reasons: [`missing binding "${bindingKey}"`],
      message: `Paused offline command (not-sent): orchestration binding "${bindingKey}" no longer exists in Stack "${spec.meta.id}".`,
    }
  }
  const expected = buildOfflineExecutionEnvelope({
    spec,
    enterpriseOne,
    branchPlant,
    bindingKey,
    binding,
  })
  const reasons = collectSharedContextMismatches(persisted, expected)
  if (persisted.bindingKey !== expected.bindingKey) {
    reasons.push(`binding key (${persisted.bindingKey} != ${expected.bindingKey})`)
  }
  if (persisted.orchestration !== expected.orchestration) {
    reasons.push(`orchestration (${persisted.orchestration} != ${expected.orchestration})`)
  }
  if (persisted.mode !== expected.mode) {
    reasons.push(`mode (${persisted.mode} != ${expected.mode})`)
  }
  if (persisted.bindingHash !== expected.bindingHash) {
    reasons.push('binding contract changed')
  }
  if (binding.mode !== 'mutation' || binding.offlineQueueable !== true) {
    reasons.push('binding is no longer offlineQueueable mutation')
  }
  if (reasons.length > 0) {
    return {
      ok: false,
      reasons,
      message: `Paused offline command (not-sent): execution context mismatch (${reasons.join(', ')}).`,
    }
  }
  return { ok: true }
}

function verifyLegacyTransactionContext(options: {
  readonly requireEnvelope: boolean
  readonly legacyOwnerIdentity?: string | undefined
  readonly currentOwnerIdentity?: string | undefined
  readonly runSpecId: string
  readonly runBranchPlant?: string | undefined
  readonly spec: StackSpec
  readonly branchPlant?: string | undefined
}): ExecutionEnvelopeVerification {
  if (options.requireEnvelope) {
    return {
      ok: false,
      reasons: ['missing execution envelope'],
      message:
        'Paused queued transaction (not-sent): missing persisted execution envelope. Verify in JD Edwards before discarding or re-entering.',
    }
  }
  const reasons: string[] = []
  const runScope = resolveEffectScope({
    stackId: options.runSpecId,
    branchPlant: options.runBranchPlant,
  })
  const activeScope = resolveEffectScope({
    stackId: options.spec.meta.id,
    branchPlant: options.branchPlant,
  })
  if (runScope.stackId !== activeScope.stackId) {
    reasons.push(`stack (${runScope.stackId} != ${activeScope.stackId})`)
  }
  if (runScope.branchPlant !== activeScope.branchPlant) {
    reasons.push(`branch (${runScope.branchPlant} != ${activeScope.branchPlant})`)
  }
  const hasOwnerMismatch =
    Boolean(options.legacyOwnerIdentity) &&
    options.currentOwnerIdentity !== undefined &&
    options.legacyOwnerIdentity !== options.currentOwnerIdentity
  if (hasOwnerMismatch) {
    reasons.push('operator/environment identity mismatch')
  }
  if (reasons.length > 0) {
    return {
      ok: false,
      reasons,
      message: `Paused transaction (not-sent): execution context mismatch (${reasons.join(', ')}).`,
    }
  }
  return { ok: true }
}

/**
 * Verifies that a persisted transaction run's execution envelope matches the live session's
 * user, environment, branch/plant, spec, and transaction step plan BEFORE any transport call.
 */
export function verifyTransactionExecutionEnvelope(options: {
  readonly persisted: TransactionExecutionEnvelope | undefined
  readonly requireEnvelope: boolean
  readonly legacyOwnerIdentity?: string | undefined
  readonly currentOwnerIdentity?: string | undefined
  readonly runSpecId: string
  readonly runBranchPlant?: string | undefined
  readonly transactionId: string
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly branchPlant?: string | undefined
}): ExecutionEnvelopeVerification {
  const { persisted, transactionId, spec, enterpriseOne, branchPlant } = options
  const transaction = spec.transactions?.[transactionId]
  if (transaction === undefined) {
    return {
      ok: false,
      reasons: [`missing transaction "${transactionId}"`],
      message: `Paused transaction (not-sent): transaction "${transactionId}" no longer exists in Stack "${spec.meta.id}".`,
    }
  }
  if (persisted === undefined) {
    return verifyLegacyTransactionContext(options)
  }
  const expected = buildTransactionExecutionEnvelope({
    spec,
    enterpriseOne,
    branchPlant,
    transactionId,
    transaction,
  })
  const reasons = collectSharedContextMismatches(persisted, expected)
  if (persisted.transactionId !== expected.transactionId) {
    reasons.push(`transaction (${persisted.transactionId} != ${expected.transactionId})`)
  }
  if (persisted.planHash !== expected.planHash) {
    reasons.push('transaction plan changed')
  }
  if (reasons.length > 0) {
    return {
      ok: false,
      reasons,
      message: `Paused transaction (not-sent): execution context mismatch (${reasons.join(', ')}).`,
    }
  }
  return { ok: true }
}
