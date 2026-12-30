export const EXECUTION_ENVELOPE_SCHEMA_VERSION = 2 as const
export const DEFAULT_TARGET_IDENTITY = 'default'
export const DEFAULT_ROLE = '*ALL'

export type SessionContextEnvelopeLike = {
  readonly environment: string
  readonly userId: string
  readonly role?: string | undefined
  readonly branchPlant: string
  readonly targetIdentity?: string | undefined
  readonly specId: string
  readonly specVersion: string
}

/** Canonical session execution context built once on `SessionWorkTicket` before the first `await`. */
export interface SessionExecutionEnvelope extends SessionContextEnvelopeLike {
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly targetIdentity: string
}

export interface OfflineExecutionEnvelope extends SessionContextEnvelopeLike {
  readonly kind: 'offline-command'
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly bindingKey: string
  readonly bindingHash: string
  readonly orchestration: string
  readonly mode: 'query' | 'mutation'
}

export interface TransactionExecutionEnvelope extends SessionContextEnvelopeLike {
  readonly kind: 'transaction'
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly transactionId: string
  readonly planHash: string
}

export type ExecutionEnvelopeVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reasons: readonly string[]; readonly message: string }

export function readOptionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  return String(value).trim() || undefined
}

function hasValidOptionalString(value: unknown): boolean {
  return value === undefined || readOptionalTrimmedString(value) !== undefined
}

const contextFields = ['environment', 'userId', 'branchPlant', 'specId', 'specVersion']
const offlineModes: readonly unknown[] = ['mutation', 'query']

function hasEnvelopeShape(
  raw: unknown,
  requiredFields: readonly string[],
  kind?: OfflineExecutionEnvelope['kind'] | TransactionExecutionEnvelope['kind'],
): boolean {
  const record = (raw ?? Object.create(null)) as Record<string, unknown>
  return (
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (kind === undefined || record['kind'] === kind) &&
    record['schemaVersion'] === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
    requiredFields.every((key) => readOptionalTrimmedString(record[key]) !== undefined) &&
    (kind === undefined || hasValidOptionalString(record['targetIdentity'])) &&
    hasValidOptionalString(record['role']) &&
    (kind !== 'offline-command' || offlineModes.includes(record['mode']))
  )
}

export function isSessionExecutionEnvelope(raw: unknown): raw is SessionExecutionEnvelope {
  return hasEnvelopeShape(raw, [...contextFields, 'targetIdentity'])
}

export function isOfflineExecutionEnvelope(raw: unknown): raw is OfflineExecutionEnvelope {
  return hasEnvelopeShape(
    raw,
    [...contextFields, 'bindingKey', 'bindingHash', 'orchestration'],
    'offline-command',
  )
}

export function isTransactionExecutionEnvelope(raw: unknown): raw is TransactionExecutionEnvelope {
  return hasEnvelopeShape(raw, [...contextFields, 'transactionId', 'planHash'], 'transaction')
}

export function collectSharedContextMismatches(
  persisted: SessionContextEnvelopeLike,
  expected: SessionExecutionEnvelope,
): string[] {
  const persistedRole = readOptionalTrimmedString(persisted.role) ?? DEFAULT_ROLE
  const expectedRole = readOptionalTrimmedString(expected.role) ?? DEFAULT_ROLE
  const fields = [
    ['environment', persisted.environment, expected.environment],
    ['user', persisted.userId, expected.userId],
    ['role', persistedRole, expectedRole],
    ['branch', persisted.branchPlant, expected.branchPlant],
    ['target', persisted.targetIdentity ?? DEFAULT_TARGET_IDENTITY, expected.targetIdentity],
    ['stack', persisted.specId, expected.specId],
    ['spec version', persisted.specVersion, expected.specVersion],
  ]
  return fields.flatMap(([label, saved, live]) =>
    saved === live ? [] : [`${label} (${saved} != ${live})`],
  )
}

export function missingEnvelopeFailure(noun: string): ExecutionEnvelopeVerification {
  return {
    ok: false,
    reasons: ['missing execution envelope'],
    message: `Paused ${noun} (not-sent): missing persisted execution envelope. Verify in JD Edwards before discarding or re-entering.`,
  }
}

/** Verifies a persisted execution context against the live `SessionWorkTicket.envelope`. */
export function verifySessionExecutionEnvelope(options: {
  readonly persisted: SessionContextEnvelopeLike | undefined
  readonly currentEnvelope: SessionExecutionEnvelope
  readonly noun?: string | undefined
}): ExecutionEnvelopeVerification {
  const noun = options.noun ?? 'record'
  switch (options.persisted) {
    case undefined:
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
