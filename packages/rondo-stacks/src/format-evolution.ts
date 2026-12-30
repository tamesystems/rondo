// R13.A5 format-evolution seam: released persisted format versions, forward-migration
// registry, and fail-closed upcast for records written by older or newer runtimes.

export const FORMAT_EVOLUTION_VERSIONS = {
  'stack-spec': 1,
  'execution-envelope': 2,
  'journal-record': 1,
  'persisted-run-plan': 2,
  'offline-queue-entry': 2,
} as const

export type FormatFamily = keyof typeof FORMAT_EVOLUTION_VERSIONS
export type FormatVersionField = 'version' | 'schemaVersion'

export const FORMAT_VERSION_FIELDS: Readonly<Record<FormatFamily, FormatVersionField>> =
  Object.freeze({
    'stack-spec': 'version',
    'execution-envelope': 'schemaVersion',
    'journal-record': 'schemaVersion',
    'persisted-run-plan': 'schemaVersion',
    'offline-queue-entry': 'schemaVersion',
  })

export interface FormatMigration {
  readonly fromVersion: number
  readonly toVersion: number
  readonly migrate: (
    record: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>> | undefined
}

export type FormatMigrationRegistry = Readonly<
  Partial<Record<FormatFamily, readonly FormatMigration[]>>
>

// Empty until the next released format bump. Before bumping a version, register one
// `fromVersion -> fromVersion + 1` step per family and commit a fixture of the released version.
export const FORMAT_MIGRATIONS: FormatMigrationRegistry = Object.freeze({
  'stack-spec': Object.freeze([]),
  'execution-envelope': Object.freeze([]),
  'journal-record': Object.freeze([]),
  'persisted-run-plan': Object.freeze([]),
  'offline-queue-entry': Object.freeze([]),
})

export type FormatMigrationFailure =
  | 'not-record'
  | 'invalid-version'
  | 'future-version'
  | 'missing-migration'
  | 'migration-failed'

export type FormatMigrationResult =
  | {
      readonly ok: true
      readonly record: Record<string, unknown>
      readonly fromVersion: number
      readonly toVersion: number
    }
  | {
      readonly ok: false
      readonly reason: FormatMigrationFailure
      readonly message?: string | undefined
    }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readVersion(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

type MigrationStepResult =
  | { readonly ok: true; readonly record: Record<string, unknown> }
  | { readonly ok: false; readonly message: string }

function runMigrationStep(
  step: FormatMigration,
  record: Record<string, unknown>,
  field: FormatVersionField,
  expectedFrom: number,
): MigrationStepResult {
  if (step.fromVersion !== expectedFrom || step.toVersion !== expectedFrom + 1) {
    return {
      ok: false,
      message: `Migration step must advance ${expectedFrom} to ${expectedFrom + 1}.`,
    }
  }
  try {
    const migrated = step.migrate({ ...record })
    if (!isRecord(migrated)) {
      return {
        ok: false,
        message: `Migration ${step.fromVersion}->${step.toVersion} did not return a record.`,
      }
    }
    return { ok: true, record: { ...migrated, [field]: step.toVersion } }
  } catch (caught: unknown) {
    return {
      ok: false,
      message: `Migration ${step.fromVersion}->${step.toVersion} failed: ${caught instanceof Error ? caught.message : String(caught)}`,
    }
  }
}

function applyMigrationSteps(options: {
  readonly field: FormatVersionField
  readonly fromVersion: number
  readonly currentVersion: number
  readonly migrations: readonly FormatMigration[]
  readonly initial: Record<string, unknown>
}): FormatMigrationResult {
  let version = options.fromVersion
  let record: Record<string, unknown> = { ...options.initial }
  while (version < options.currentVersion) {
    const step = options.migrations.find((candidate) => candidate.fromVersion === version)
    if (step === undefined) {
      return { ok: false, reason: 'missing-migration' }
    }
    const next = runMigrationStep(step, record, options.field, version)
    if (!next.ok) {
      return { ok: false, reason: 'migration-failed', message: next.message }
    }
    record = next.record
    version = step.toVersion
  }
  return {
    ok: true,
    record,
    fromVersion: options.fromVersion,
    toVersion: options.currentVersion,
  }
}

/**
 * Migrates a persisted record from its stored version to the current (or supplied) version.
 * Unknown future versions, version gaps, and failed migration steps fail closed with a reason.
 */
export function migrateFormatRecord(
  family: FormatFamily,
  raw: unknown,
  options?: {
    readonly currentVersion?: number | undefined
    readonly migrations?: FormatMigrationRegistry | undefined
  },
): FormatMigrationResult {
  if (!isRecord(raw)) {
    return { ok: false, reason: 'not-record' }
  }
  const field = FORMAT_VERSION_FIELDS[family]
  const fromVersion = readVersion(raw[field])
  if (fromVersion === undefined) {
    return { ok: false, reason: 'invalid-version' }
  }
  const currentVersion = options?.currentVersion ?? FORMAT_EVOLUTION_VERSIONS[family]
  if (!Number.isSafeInteger(currentVersion) || currentVersion < 1) {
    return { ok: false, reason: 'invalid-version' }
  }
  if (fromVersion > currentVersion) {
    return { ok: false, reason: 'future-version' }
  }
  const migrations = (options?.migrations ?? FORMAT_MIGRATIONS)[family] ?? []
  return applyMigrationSteps({
    field,
    fromVersion,
    currentVersion,
    migrations,
    initial: raw,
  })
}
