import { sha256 } from '@noble/hashes/sha2.js'
import { canonicalJson } from '@tamesystems/durable-effects'
import { assertNever, type EnterpriseOne } from '@tamesystems/rondo-host'

import {
  extractBindingExprRefs as eRef,
  extractTemplateRefs as tRef,
  type TemplateTokenRef,
} from './binding-refs.ts'
import { resolveStackScope } from './scope-key.ts'
import type {
  BindingExpr,
  OrchestrationBinding,
  OrchestrationMode,
  StackSpec,
  TagBindingSpec,
  TransactionSpec,
  TransactionStepSpec,
} from './spec.ts'

// Unified immutable execution envelopes built once on `SessionWorkTicket` (R6.2a / R6.4b).
// Binds user, environment, branch/plant, host-provided target identity (e.g., Ignition connection
// profile or AIS server target), stack ID, spec version, and contract hashes so deferred/resumed
// work is NEVER replayed across users, environments, branches, target profiles, spec versions,
// remapped bindings, or altered transaction plans.

export const EXECUTION_ENVELOPE_SCHEMA_VERSION = 2 as const
export const DEFAULT_TARGET_IDENTITY = 'default'
const DEFAULT_ROLE = '*ALL'

/** Canonical session execution context built once on `SessionWorkTicket` before the first `await`. */
export interface SessionExecutionEnvelope {
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly environment: string
  readonly userId: string
  readonly role?: string | undefined
  readonly branchPlant: string
  readonly targetIdentity: string
  readonly specId: string
  readonly specVersion: string
}

export interface OfflineExecutionEnvelope {
  readonly kind: 'offline-command'
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly environment: string
  readonly userId: string
  readonly role?: string | undefined
  readonly branchPlant: string
  readonly targetIdentity?: string | undefined
  readonly specId: string
  readonly specVersion: string
  readonly bindingKey: string
  readonly bindingHash: string
  readonly orchestration: string
  readonly mode: OrchestrationMode
}

export interface TransactionExecutionEnvelope {
  readonly kind: 'transaction'
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly environment: string
  readonly userId: string
  readonly role?: string | undefined
  readonly branchPlant: string
  readonly targetIdentity?: string | undefined
  readonly specId: string
  readonly specVersion: string
  readonly transactionId: string
  readonly planHash: string
}

export type ExecutionEnvelopeVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reasons: readonly string[]; readonly message: string }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : undefined
}

/**
 * Resolves a deterministic host target identity binding (such as an Ignition connection profile
 * or AIS server endpoint) so profile switches with identical display user/environment never collide.
 */
export function resolveTargetIdentity(options: {
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly targetIdentity?: string | undefined
}): string {
  const explicit = readOptionalTrimmedString(options.targetIdentity)
  if (explicit !== undefined) {
    return explicit
  }
  const e1 = options.enterpriseOne as
    | (EnterpriseOne & {
        readonly targetIdentity?: unknown
        readonly connectionProfile?: unknown
        readonly stationKey?: unknown
      })
    | undefined
  if (e1 !== undefined) {
    const e1Target = readOptionalTrimmedString(e1.targetIdentity)
    if (e1Target !== undefined) {
      return e1Target
    }
    const profile = readOptionalTrimmedString(e1.connectionProfile)
    if (profile !== undefined) {
      const station = readOptionalTrimmedString(e1.stationKey)
      return station !== undefined ? `ignition:${profile}|${station}` : `ignition:${profile}`
    }
  }
  return DEFAULT_TARGET_IDENTITY
}

function resolveSpecVersion(spec: StackSpec): string {
  return String(spec.version)
}

/** Builds a frozen `SessionExecutionEnvelope` capturing the live session's full execution context. */
export function buildSessionExecutionEnvelope(options: {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly branchPlant?: string | undefined
  readonly targetIdentity?: string | undefined
}): SessionExecutionEnvelope {
  const scope = resolveStackScope({
    enterpriseOne: options.enterpriseOne,
    environment: options.environment,
    branchPlant: options.branchPlant,
    stackId: options.spec.meta.id,
  })
  const role =
    readOptionalTrimmedString(options.role) ??
    readOptionalTrimmedString(options.enterpriseOne.user.role) ??
    readOptionalTrimmedString(options.enterpriseOne.user.roles?.[0])
  return Object.freeze({
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    environment: scope.environment,
    userId: scope.userId,
    ...(role !== undefined ? { role } : {}),
    branchPlant: scope.branchPlant,
    targetIdentity: resolveTargetIdentity({
      enterpriseOne: options.enterpriseOne,
      targetIdentity: options.targetIdentity,
    }),
    specId: scope.stackId,
    specVersion: resolveSpecVersion(options.spec),
  })
}

/** Produces a canonical identity string for session context-change detection (user/role/env/branch/target). */
export function sessionEnvelopeIdentityKey(envelope: SessionExecutionEnvelope): string {
  return canonicalJson({
    environment: envelope.environment,
    userId: envelope.userId,
    role: readOptionalTrimmedString(envelope.role) ?? DEFAULT_ROLE,
    branchPlant: envelope.branchPlant,
    targetIdentity: envelope.targetIdentity,
  })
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

function sha256CanonicalDigest(value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(value))
  const digest = sha256(bytes)
  let hex = ''
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return `sha256:${hex}`
}

/** Computes a deterministic SHA-256 JCS digest of an orchestration binding's execution contract. */
export function computeBindingContractHash(binding: OrchestrationBinding): string {
  return sha256CanonicalDigest(canonicalBindingContract(binding))
}

/**
 * Computes a Clear-Confirm SHA-256 JCS digest over a session execution envelope and bound
 * operation payload (M3 / SOL-06) so confirmations bind deterministically to destination and inputs.
 */
export function computeConfirmationEnvelopeDigest(
  envelope: SessionExecutionEnvelope,
  payload: unknown,
): string {
  return sha256CanonicalDigest({ envelope, payload })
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

type DerivedMap = Readonly<Record<string, BindingExpr>>
type TagMap = Readonly<Record<string, TagBindingSpec>>
type Ref = TemplateTokenRef
const readOwn = <T>(r: Readonly<Record<string, T>> | undefined, k: string) =>
  r !== undefined && Object.hasOwn(r, k) ? r[k] : undefined
const mapRefs = (m?: DerivedMap) => (m ? Object.values(m).flatMap(eRef) : [])
const rootPaths = (...ps: readonly (string | undefined)[]) =>
  ps.map(readOptionalTrimmedString).flatMap((p) => (p ? [p.split('.')[0] ?? ''] : []))
const mkRefs = (refs: readonly Ref[], stateKeys: readonly string[] = [], parentStepId?: string) =>
  ({ refs, stateKeys, parentStepId }) as const

/** Extracts direct expression refs, state root paths, and parent step ID from a transaction step. */
export function extractRawTransactionStepRefs(s: TransactionStepSpec) {
  if (s.kind === 'mediaUpload') {
    return mkRefs(s.keyInputs.flatMap(eRef))
  } else if (s.kind === 'printLabel') {
    return mkRefs([...tRef(s.zplTemplate), ...eRef(s.copies), ...eRef(s.printerEndpoint)])
  } else if (s.kind === 'freshness') {
    return mkRefs([...mapRefs(s.inputs), ...eRef(s.message)], rootPaths(s.stagedRowsPath))
  } else if (s.kind === 'forEach') {
    const sk = rootPaths(s.rowsPath, s.childRowsPath)
    const p = readOptionalTrimmedString(s.parentStepId)
    return mkRefs([...mapRefs(s.inputs), ...mapRefs(s.repeatingInputs)], sk, p)
  } else if (s.kind === 'orchestration') {
    const rc = s.reconcile
    const t = rc?.summaryTemplate ? tRef(rc.summaryTemplate) : []
    const r = [...mapRefs(s.inputs), ...mapRefs(s.repeatingInputs), ...mapRefs(rc?.inputs), ...t]
    return mkRefs(r, rootPaths(s.repeatingRowsPath, rc?.baselineRowsPath))
  }
  return assertNever(s)
}

/** Transitively expands `$derived` / `{{derived.*}}` references with cycle protection. */
export function expandDerivedTokenRefs(
  refs: readonly Ref[],
  defs?: DerivedMap,
  seen: ReadonlySet<string> = new Set(),
): readonly Ref[] {
  return !defs
    ? refs
    : refs.flatMap((r) => {
        const d = r.kind === 'derived' && !seen.has(r.name) ? readOwn(defs, r.name) : undefined
        const next = r.kind === 'derived' ? new Set([...seen, r.name]) : seen
        return d === undefined ? [r] : [r, ...expandDerivedTokenRefs(eRef(d), defs, next)]
      })
}

const pickOwn = <T>(src: Readonly<Record<string, T>> | undefined, ks: ReadonlySet<string>) =>
  Object.fromEntries(
    [...ks].flatMap((k) => (readOwn(src, k) !== undefined ? [[k, readOwn(src, k)]] : [])),
  ) as Readonly<Record<string, T>>

/** Collects transitively referenced `derived` defs and `tagSpecs` across all transaction steps. */
export function collectTransactionFrozenSpecRefs(
  steps: readonly TransactionStepSpec[],
  derived?: DerivedMap,
  tags?: TagMap,
) {
  const exp = steps.flatMap((s) =>
    expandDerivedTokenRefs(extractRawTransactionStepRefs(s).refs, derived),
  )
  const dKeys = new Set(exp.flatMap((r) => (r.kind === 'derived' ? [r.name] : [])))
  const tKeys = new Set(
    exp.flatMap((r) => (r.kind === 'tag' || r.kind === 'tagQuality' ? [r.key] : [])),
  )
  return { derivedDefs: pickOwn(derived, dKeys), tagSpecs: pickOwn(tags, tKeys) }
}

/** Computes a deterministic hash of a transaction's ordered step plan and bound orchestrations. */
export function computeTransactionPlanHash(
  spec: StackSpec,
  transactionId: string,
  transaction: TransactionSpec,
): string {
  const { derivedDefs, tagSpecs } = collectTransactionFrozenSpecRefs(
    transaction.steps,
    spec.derived,
    spec.tags,
  )
  return sha256CanonicalDigest({
    transactionId,
    offlineQueueable: transaction.offlineQueueable === true,
    steps: transaction.steps.map((step) => canonicalTransactionStepContract(spec, step)),
    derivedDefs,
    tagSpecs,
  })
}

type EnvelopeSourceOptions =
  | {
      readonly envelope: SessionExecutionEnvelope
    }
  | {
      readonly spec: StackSpec
      readonly enterpriseOne: EnterpriseOne
      readonly branchPlant?: string | undefined
      readonly targetIdentity?: string | undefined
    }

function resolveSessionEnvelopeSource(options: EnvelopeSourceOptions): SessionExecutionEnvelope {
  if ('envelope' in options) {
    return options.envelope
  }
  return buildSessionExecutionEnvelope(options)
}

/** Builds an immutable execution envelope for a queued offline orchestration command. */
export function buildOfflineExecutionEnvelope(
  options: EnvelopeSourceOptions & {
    readonly bindingKey: string
    readonly binding: OrchestrationBinding
  },
): OfflineExecutionEnvelope {
  const base = resolveSessionEnvelopeSource(options)
  return Object.freeze({
    kind: 'offline-command',
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    environment: base.environment,
    userId: base.userId,
    ...(base.role !== undefined ? { role: base.role } : {}),
    branchPlant: base.branchPlant,
    targetIdentity: base.targetIdentity,
    specId: base.specId,
    specVersion: base.specVersion,
    bindingKey: options.bindingKey,
    bindingHash: computeBindingContractHash(options.binding),
    orchestration: options.binding.name,
    mode: options.binding.mode,
  })
}

/** Builds an immutable execution envelope for a durable multi-step transaction run. */
export function buildTransactionExecutionEnvelope(
  options: EnvelopeSourceOptions & {
    readonly spec: StackSpec
    readonly transactionId: string
    readonly transaction: TransactionSpec
  },
): TransactionExecutionEnvelope {
  const base = resolveSessionEnvelopeSource(options)
  return Object.freeze({
    kind: 'transaction',
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    environment: base.environment,
    userId: base.userId,
    ...(base.role !== undefined ? { role: base.role } : {}),
    branchPlant: base.branchPlant,
    targetIdentity: base.targetIdentity,
    specId: base.specId,
    specVersion: base.specVersion,
    transactionId: options.transactionId,
    planHash: computeTransactionPlanHash(options.spec, options.transactionId, options.transaction),
  })
}

function hasNonEmptyStringFields(raw: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof raw[key] === 'string' && raw[key].trim() !== '')
}

function hasValidOptionalString(raw: Record<string, unknown>, key: string): boolean {
  return raw[key] === undefined || (typeof raw[key] === 'string' && raw[key].trim() !== '')
}

const SESSION_ENVELOPE_STRING_FIELDS: readonly string[] = [
  'environment',
  'userId',
  'branchPlant',
  'targetIdentity',
  'specId',
  'specVersion',
]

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

/** Validates a deserialized `SessionExecutionEnvelope` shape. */
export function isSessionExecutionEnvelope(raw: unknown): raw is SessionExecutionEnvelope {
  if (!isPlainRecord(raw)) {
    return false
  }
  return (
    raw['schemaVersion'] === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
    hasNonEmptyStringFields(raw, SESSION_ENVELOPE_STRING_FIELDS) &&
    hasValidOptionalString(raw, 'role')
  )
}

/** Validates a deserialized `OfflineExecutionEnvelope` shape. */
export function isOfflineExecutionEnvelope(raw: unknown): raw is OfflineExecutionEnvelope {
  if (!isPlainRecord(raw)) {
    return false
  }
  return (
    raw['kind'] === 'offline-command' &&
    raw['schemaVersion'] === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
    hasNonEmptyStringFields(raw, OFFLINE_ENVELOPE_STRING_FIELDS) &&
    hasValidOptionalString(raw, 'targetIdentity') &&
    hasValidOptionalString(raw, 'role') &&
    (raw['mode'] === 'mutation' || raw['mode'] === 'query')
  )
}

/** Validates a deserialized `TransactionExecutionEnvelope` shape. */
export function isTransactionExecutionEnvelope(raw: unknown): raw is TransactionExecutionEnvelope {
  if (!isPlainRecord(raw)) {
    return false
  }
  return (
    raw['kind'] === 'transaction' &&
    raw['schemaVersion'] === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
    hasNonEmptyStringFields(raw, TX_ENVELOPE_STRING_FIELDS) &&
    hasValidOptionalString(raw, 'targetIdentity') &&
    hasValidOptionalString(raw, 'role')
  )
}

export type SessionContextEnvelopeLike = Pick<
  SessionExecutionEnvelope,
  'environment' | 'userId' | 'branchPlant' | 'specId' | 'specVersion'
> & { readonly targetIdentity?: string | undefined; readonly role?: string | undefined }

function collectSharedContextMismatches(
  persisted: SessionContextEnvelopeLike,
  expected: SessionExecutionEnvelope,
): string[] {
  const reasons: string[] = []
  if (persisted.environment !== expected.environment) {
    reasons.push(`environment (${persisted.environment} != ${expected.environment})`)
  }
  if (persisted.userId !== expected.userId) {
    reasons.push(`user (${persisted.userId} != ${expected.userId})`)
  }
  const persistedRole = readOptionalTrimmedString(persisted.role) ?? DEFAULT_ROLE
  const expectedRole = readOptionalTrimmedString(expected.role) ?? DEFAULT_ROLE
  if (persistedRole !== expectedRole) {
    reasons.push(`role (${persistedRole} != ${expectedRole})`)
  }
  if (persisted.branchPlant !== expected.branchPlant) {
    reasons.push(`branch (${persisted.branchPlant} != ${expected.branchPlant})`)
  }
  const persistedTarget = persisted.targetIdentity ?? DEFAULT_TARGET_IDENTITY
  if (persistedTarget !== expected.targetIdentity) {
    reasons.push(`target (${persistedTarget} != ${expected.targetIdentity})`)
  }
  if (persisted.specId !== expected.specId) {
    reasons.push(`stack (${persisted.specId} != ${expected.specId})`)
  }
  if (persisted.specVersion !== expected.specVersion) {
    reasons.push(`spec version (${persisted.specVersion} != ${expected.specVersion})`)
  }
  return reasons
}

function missingEnvelopeFailure(noun: string): ExecutionEnvelopeVerification {
  return {
    ok: false,
    reasons: ['missing execution envelope'],
    message: `Paused ${noun} (not-sent): missing persisted execution envelope. Verify in JD Edwards before discarding or re-entering.`,
  }
}

/**
 * Verifies that a persisted session execution envelope (on a single-mutation checkpoint,
 * bulk ledger, transaction run, or offline command) matches the live `SessionWorkTicket.envelope`.
 */
export function verifySessionExecutionEnvelope(options: {
  readonly persisted: SessionContextEnvelopeLike | undefined
  readonly currentEnvelope: SessionExecutionEnvelope
  readonly noun?: string | undefined
}): ExecutionEnvelopeVerification {
  const noun = options.noun ?? 'record'
  if (options.persisted === undefined) {
    return missingEnvelopeFailure(noun)
  }
  const reasons = collectSharedContextMismatches(options.persisted, options.currentEnvelope)
  if (reasons.length > 0) {
    return {
      ok: false,
      reasons,
      message: `Paused ${noun} (not-sent): execution context mismatch (${reasons.join(', ')}).`,
    }
  }
  return { ok: true }
}

/**
 * Verifies that a queued offline command's persisted execution envelope matches the live session's
 * `ticket.envelope` (user, environment, branch/plant, target identity, spec, and binding contract)
 * BEFORE any transport call occurs.
 */
export function verifyOfflineExecutionEnvelope(options: {
  readonly persisted: OfflineExecutionEnvelope | undefined
  readonly bindingKey: string
  readonly spec: StackSpec
  readonly currentEnvelope: SessionExecutionEnvelope
}): ExecutionEnvelopeVerification {
  const { persisted, bindingKey, spec, currentEnvelope } = options
  if (persisted === undefined) {
    return missingEnvelopeFailure('offline command')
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
    envelope: currentEnvelope,
    bindingKey,
    binding,
  })
  const reasons = collectSharedContextMismatches(persisted, currentEnvelope)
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

/**
 * Verifies that a persisted transaction run's execution envelope matches the live session's
 * `ticket.envelope` (user, environment, branch/plant, target identity, spec, and step plan)
 * BEFORE any transport call occurs.
 */
export function verifyTransactionExecutionEnvelope(options: {
  readonly persisted: TransactionExecutionEnvelope | undefined
  readonly transactionId: string
  readonly spec: StackSpec
  readonly currentEnvelope: SessionExecutionEnvelope
}): ExecutionEnvelopeVerification {
  const { persisted, transactionId, spec, currentEnvelope } = options
  const transaction = spec.transactions?.[transactionId]
  if (transaction === undefined) {
    return {
      ok: false,
      reasons: [`missing transaction "${transactionId}"`],
      message: `Paused transaction (not-sent): transaction "${transactionId}" no longer exists in Stack "${spec.meta.id}".`,
    }
  }
  if (persisted === undefined) {
    return missingEnvelopeFailure('transaction')
  }
  const expected = buildTransactionExecutionEnvelope({
    envelope: currentEnvelope,
    spec,
    transactionId,
    transaction,
  })
  const reasons = collectSharedContextMismatches(persisted, currentEnvelope)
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
