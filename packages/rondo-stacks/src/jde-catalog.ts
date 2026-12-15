import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  runDurableEffect,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { toInputs, type OrchestrationClient } from '@tamesystems/rondo-host'

import {
  createMemoryStackRuntimeEnv,
  type MutationCheckpointToken,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  classifyJdeMutationOutcome,
  classifyJdeOutcome,
  isThrownNotSentRejection,
  type JdeOutcomeStatus,
} from './classify.ts'
import { compileOrchestrationWriteIntent, executeIntent } from './durable-write-capability.ts'
import {
  verifySessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import { hasLintErrors, lintStackSpec } from './lint.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import { effectScopeKey } from './scope-key.ts'
import { type StackSpec } from './spec.ts'
import {
  signStackSpecEnvelope,
  verifySignedStackEnvelope,
  type StackSigningConfig,
  type VerifyStackEnvelopeOptions,
} from './spec-signing.ts'
import { toReadOnlyClient, type ReadOnlyOrchestrationClient } from './transport-ports.ts'

// Mode A zero-server JDE Stack catalog loader & durable Studio publisher.
// EnterpriseOne discovery pattern:
//   1. User roles browse (F95921) — read-only port
//   2. Role-scoped Stack list browse (F55 table) — read-only port
//   3. Media Object GetText returning a validated StackSpec JSON — read-only port
//   4. `publishJdeStackSpec` and `rollbackJdeStackVersion` — durable claim-before-send writes
//      dispatched strictly via `runDurableEffect` + `compileOrchestrationWriteIntent` + `executeIntent`.

const ROWSET_MAX = 500
const SPEC_TEXT_CHARS_MAX = 500_000

export interface StackCatalogConfig {
  readonly userRolesOrchestration: string
  readonly userRolesInput: string
  readonly userRolesForm: string
  readonly stackListOrchestration: string
  readonly stackListInput: string
  readonly stackListForm: string
  readonly stackSpecOrchestration: string
  readonly stackSpecInput: string
  readonly publishOrchestration?: string | undefined
  readonly rollbackOrchestration?: string | undefined
}

export const DEFAULT_STACK_CATALOG_CONFIG: StackCatalogConfig = {
  userRolesOrchestration: 'E1STACKS_ORCH_USERROLES',
  userRolesInput: 'USER',
  userRolesForm: 'fs_DATABROWSE_V95921',
  stackListOrchestration: 'E1STACKS_ORCH_STACKLIST',
  stackListInput: 'ROLE',
  stackListForm: 'fs_DATABROWSE_F55STACKS',
  stackSpecOrchestration: 'E1STACKS_ORCH_GETSPEC',
  stackSpecInput: 'NAME',
  publishOrchestration: 'E1STACKS_ORCH_PUBLISH',
  rollbackOrchestration: 'E1STACKS_ORCH_ROLLBACK',
}

export interface PublishStackOptions {
  readonly category: string
  readonly role: string
  readonly version?: string | undefined
  readonly environment?: string | undefined
  readonly status?: 'draft' | 'published' | undefined
  readonly notes?: string | undefined
  readonly signing?: StackSigningConfig | undefined
  readonly orchestrationName?: string | undefined
  /** Optional runtime environment whose durable journal store records the publish claim. */
  readonly env?: StackRuntimeEnv | undefined
  /** Optional explicit durable `JournalStore` override for publish claim/single-flight control. */
  readonly journalStore?: JournalStore | undefined
  /** Optional synchronous admission predicate checked right before transport handoff. */
  readonly admit?: (() => boolean) | undefined
  /** Optional displayed execution envelope expected by the operator command. */
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  /** Optional live session execution envelope verified against `expectedEnvelope` before claim. */
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
}

export interface RollbackStackOptions {
  readonly stackId: string
  readonly targetVersion: string
  readonly reason?: string | undefined
  readonly orchestrationName?: string | undefined
  /** Optional runtime environment whose durable journal store records the rollback claim. */
  readonly env?: StackRuntimeEnv | undefined
  /** Optional explicit durable `JournalStore` override for rollback claim/single-flight control. */
  readonly journalStore?: JournalStore | undefined
  /** Optional synchronous admission predicate checked right before transport handoff. */
  readonly admit?: (() => boolean) | undefined
  /** Optional displayed execution envelope expected by the operator command. */
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  /** Optional live session execution envelope verified against `expectedEnvelope` before claim. */
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
}

export interface PublishStackResult {
  readonly status: JdeOutcomeStatus
  readonly message: string
  /** Immutable durable claim token returned when the publish/rollback settled as `unknown`. */
  readonly token?: MutationCheckpointToken | undefined
}

export interface CatalogStackEntry {
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly category: string
  readonly mediaObjectKey: string
  readonly mutating: boolean
  readonly version?: string | undefined
  readonly status?: 'draft' | 'published' | undefined
}

export interface LoadedStackCatalog {
  readonly stacks: readonly CatalogStackEntry[]
  readonly warnings: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readText(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
    if (typeof value === 'number') {
      return String(value)
    }
  }
  return ''
}

function extractBrowseRows(response: unknown, form: string): Record<string, unknown>[] {
  if (!isRecord(response)) {
    return []
  }
  const sr1 = response.ServiceRequest1
  if (!isRecord(sr1)) {
    return []
  }
  const formNode = sr1[form]
  if (!isRecord(formNode) || !isRecord(formNode.data) || !isRecord(formNode.data.gridData)) {
    return []
  }
  const rowset = formNode.data.gridData.rowset
  if (!Array.isArray(rowset)) {
    return []
  }
  return rowset.slice(0, ROWSET_MAX).filter(isRecord)
}

function parseCatalogStatus(raw: string): 'draft' | 'published' | undefined {
  if (raw === 'DRAFT') {
    return 'draft'
  }
  return raw === 'PUBLISHED' ? 'published' : undefined
}

function parseCatalogRow(row: Record<string, unknown>): CatalogStackEntry | undefined {
  const id = readText(row, ['F55STACKS_KY', 'id', 'STACK_ID'])
  const title = readText(row, ['F55STACKS_DL01', 'title', 'STACK_TITLE']) || id
  const mediaObjectKey = readText(row, ['F55STACKS_OBNM', 'mediaObjectKey', 'MO_KEY']) || id
  if (id === '' || mediaObjectKey === '') {
    return undefined
  }
  const subtitle = readText(row, ['F55STACKS_DESC', 'subtitle', 'DESCRIPTION'])
  const category = readText(row, ['F55STACKS_CAT', 'category', 'CATEGORY']) || 'General'
  const modeFlag = readText(row, ['F55STACKS_MODE', 'mode', 'MUTATING']).toUpperCase()
  const mutating =
    modeFlag === 'MUTATION' || modeFlag === 'Y' || modeFlag === 'TRUE' || modeFlag === '1'
  const status = parseCatalogStatus(
    readText(row, ['F55STACKS_STAT', 'status', 'STATUS']).toUpperCase(),
  )
  const version = readText(row, ['F55STACKS_VER', 'version', 'VERSION'])
  return {
    id,
    title,
    subtitle,
    category,
    mediaObjectKey,
    mutating,
    ...(version !== '' ? { version } : {}),
    ...(status ? { status } : {}),
  }
}

async function resolveCatalogRoles(
  client: ReadOnlyOrchestrationClient,
  userId: string,
  config: StackCatalogConfig,
  fallbackRole?: string,
): Promise<string[]> {
  const roleReply = await client.invokeReadOrchestration(
    config.userRolesOrchestration,
    toInputs({ [config.userRolesInput]: userId }),
  )
  const roleOutcome = classifyJdeOutcome(roleReply)
  if (roleOutcome.status === 'failure') {
    throw new Error(
      roleOutcome.message || `Could not load roles from ${config.userRolesOrchestration}.`,
    )
  }
  const roles = [
    ...new Set(
      extractBrowseRows(roleReply, config.userRolesForm)
        .map((row) => readText(row, ['F95921_FRROLE', 'ROLE']))
        .filter((role) => role !== ''),
    ),
  ]
  const cleanFallback = fallbackRole?.trim() ?? ''
  if (roles.length === 0 && cleanFallback !== '') {
    roles.push(cleanFallback)
  }
  return roles
}

async function loadStacksForRole(
  client: ReadOnlyOrchestrationClient,
  role: string,
  config: StackCatalogConfig,
): Promise<
  | { readonly ok: true; readonly entries: readonly CatalogStackEntry[] }
  | { readonly ok: false; readonly warning: string }
> {
  try {
    const reply = await client.invokeReadOrchestration(
      config.stackListOrchestration,
      toInputs({ [config.stackListInput]: role }),
    )
    const listOutcome = classifyJdeOutcome(reply)
    if (listOutcome.status === 'failure') {
      return {
        ok: false,
        warning: `Could not load Stacks for role ${role}: ${listOutcome.message || 'EnterpriseOne returned an error.'}`,
      }
    }
    const entries: CatalogStackEntry[] = []
    for (const row of extractBrowseRows(reply, config.stackListForm)) {
      const entry = parseCatalogRow(row)
      if (entry !== undefined) {
        entries.push(entry)
      }
    }
    return { ok: true, entries }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return { ok: false, warning: `Could not load Stacks for role ${role}: ${detail}` }
  }
}

/** Loads the deduplicated, sorted list of Stack catalog entries authorized for `userId`. */
export async function loadJdeStackCatalog(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  userId: string,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
  fallbackRole?: string,
): Promise<LoadedStackCatalog> {
  const readClient = '__readOnlyClientBrand' in client ? client : toReadOnlyClient(client)
  const roles = await resolveCatalogRoles(readClient, userId, config, fallbackRole)
  if (roles.length === 0) {
    return { stacks: [], warnings: [] }
  }

  const byId = new Map<string, CatalogStackEntry>()
  const warnings: string[] = []
  let succeededRoles = 0

  for (const role of roles) {
    const result = await loadStacksForRole(readClient, role, config)
    if (!result.ok) {
      warnings.push(result.warning)
      continue
    }
    succeededRoles += 1
    for (const entry of result.entries) {
      if (!byId.has(entry.id)) {
        byId.set(entry.id, entry)
      }
    }
  }

  if (succeededRoles === 0 && warnings.length > 0) {
    throw new Error(warnings[0] ?? 'Could not load the Stack catalog from EnterpriseOne.')
  }

  const stacks = [...byId.values()].sort((left, right) =>
    left.title.localeCompare(right.title, 'en', { numeric: true, sensitivity: 'base' }),
  )
  return { stacks, warnings }
}

function extractSpecText(reply: unknown): string | undefined {
  if (!isRecord(reply)) {
    return undefined
  }
  if (typeof reply.text === 'string') {
    return reply.text
  }
  if (isRecord(reply.spec)) {
    return JSON.stringify(reply.spec)
  }
  return undefined
}

/** Fetches a StackSpec JSON from a JDE Media Object orchestration, verifying signature & lint at the edge. */
export async function loadJdeStackSpec(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  mediaObjectKey: string,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
  verifyOptions?: VerifyStackEnvelopeOptions,
): Promise<StackSpec> {
  const readClient = '__readOnlyClientBrand' in client ? client : toReadOnlyClient(client)
  const reply = await readClient.invokeReadOrchestration(
    config.stackSpecOrchestration,
    toInputs({ [config.stackSpecInput]: mediaObjectKey }),
  )
  const rawText = extractSpecText(reply)
  if (rawText === undefined || rawText.trim() === '') {
    throw new Error(`EnterpriseOne returned no Stack definition for "${mediaObjectKey}".`)
  }
  if (rawText.length > SPEC_TEXT_CHARS_MAX) {
    throw new Error(`Stack definition "${mediaObjectKey}" exceeds the size limit.`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    throw new Error(`Stack definition "${mediaObjectKey}" is not valid JSON: ${detail}`)
  }
  const verified = await verifySignedStackEnvelope(raw, verifyOptions)
  if (!verified.ok) {
    throw new Error(`Stack definition "${mediaObjectKey}" failed verification: ${verified.error}`)
  }
  const findings = lintStackSpec(verified.spec)
  if (hasLintErrors(findings)) {
    const errors = findings
      .filter((finding) => finding.severity === 'error')
      .map((finding) => `${finding.code} (${finding.location}): ${finding.message}`)
    throw new Error(
      `Stack "${verified.spec.meta.title}" failed safety preflight: ${errors.join(' ')}`,
    )
  }
  return verified.spec
}

function stackHasMutations(spec: StackSpec): boolean {
  return (
    Object.values(spec.orchestrations).some((entry) => entry.mode === 'mutation') ||
    Object.values(spec.scripts ?? {}).some((script) => script.mutates === true)
  )
}

function buildPublishInputs(spec: StackSpec, options: PublishStackOptions, serialized: string) {
  return toInputs({
    STACK_ID: spec.meta.id,
    STACK_TITLE: spec.meta.title,
    STACK_DESC: spec.meta.description ?? spec.meta.subtitle ?? '',
    CATEGORY: options.category.trim() || 'General',
    ROLE: options.role.trim() || '*ALL',
    VERSION: options.version?.trim() || '1.0.0',
    MODE: stackHasMutations(spec) ? 'MUTATION' : 'QUERY',
    STATUS: options.status === 'draft' ? 'DRAFT' : 'PUBLISHED',
    NOTES: options.notes?.trim() ?? '',
    SPEC_JSON: serialized,
  })
}

function resolvePublishOrch(options: PublishStackOptions, config: StackCatalogConfig): string {
  const custom = options.orchestrationName?.trim()
  if (custom) {
    return custom
  }
  return config.publishOrchestration ?? 'E1STACKS_ORCH_PUBLISH'
}

// Per-client default durable journal store used when callers do not supply `env` / `journalStore`
// so repeated/concurrent Studio publishes or rollbacks on the same Stack still enforce single-flight
// claims and route strictly through `executeIntent`.
const defaultCatalogStores = new WeakMap<
  OrchestrationClient,
  { readonly env: StackRuntimeEnv; readonly store: JournalStore }
>()

function resolveCatalogJournal(
  client: OrchestrationClient,
  env?: StackRuntimeEnv,
  journalStore?: JournalStore,
): {
  readonly store: JournalStore
  readonly allowBestEffort: boolean
  readonly clock: () => number
} {
  if (journalStore !== undefined) {
    return {
      store: journalStore,
      allowBestEffort: env?.mutationDurability === 'accept-best-effort',
      clock: env?.now ?? Date.now,
    }
  }
  if (env !== undefined) {
    return {
      store: createStackMutationJournalStore(env),
      allowBestEffort: env.mutationDurability === 'accept-best-effort',
      clock: env.now,
    }
  }
  let cached = defaultCatalogStores.get(client)
  if (cached === undefined) {
    const memEnv = createMemoryStackRuntimeEnv('studio-catalog')
    cached = { env: memEnv, store: createStackMutationJournalStore(memEnv) }
    defaultCatalogStores.set(client, cached)
  }
  return {
    store: cached.store,
    allowBestEffort: cached.env.mutationDurability === 'accept-best-effort',
    clock: cached.env.now,
  }
}

function verifyCatalogEnvelopeOrFail(
  scopeTag: 'publish' | 'rollback',
  expectedEnvelope: SessionExecutionEnvelope | undefined,
  currentEnvelope: SessionExecutionEnvelope | undefined,
): PublishStackResult | undefined {
  if (currentEnvelope === undefined || expectedEnvelope === undefined) {
    return undefined
  }
  const check = verifySessionExecutionEnvelope({
    persisted: expectedEnvelope,
    currentEnvelope,
    noun: `catalog ${scopeTag}`,
  })
  return check.ok ? undefined : { status: 'failure', message: check.message }
}

function mapCatalogEffectResult(
  effect: Awaited<ReturnType<typeof runDurableEffect<unknown, PublishStackResult>>>,
): PublishStackResult {
  if (effect.outcome === 'confirmed') {
    return effect.output
  }
  if (effect.outcome === 'rejected') {
    return {
      status: 'failure',
      message: effect.message ?? 'EnterpriseOne rejected the catalog update.',
    }
  }
  return {
    status: 'unknown',
    message: effect.message ?? 'EnterpriseOne did not confirm the catalog update.',
    token: {
      scopeKey: effect.record.scopeKey,
      attemptId: effect.record.attemptId,
      revision: effect.record.revision,
    },
  }
}

async function runDurableCatalogOrchestration(options: {
  readonly client: OrchestrationClient
  readonly stackId: string
  readonly scopeTag: 'publish' | 'rollback'
  readonly version: string
  readonly orchestration: string
  readonly payload: ReturnType<typeof toInputs>
  readonly env?: StackRuntimeEnv | undefined
  readonly journalStore?: JournalStore | undefined
  readonly admit?: (() => boolean) | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
}): Promise<PublishStackResult> {
  const envelopeFailure = verifyCatalogEnvelopeOrFail(
    options.scopeTag,
    options.expectedEnvelope,
    options.currentEnvelope,
  )
  if (envelopeFailure !== undefined) {
    return envelopeFailure
  }
  const { store, allowBestEffort, clock } = resolveCatalogJournal(
    options.client,
    options.env,
    options.journalStore,
  )
  const intent = compileOrchestrationWriteIntent(options.orchestration, options.payload)
  const scopeKey = effectScopeKey(
    'mutation-checkpoint',
    { stackId: options.stackId },
    'catalog',
    options.scopeTag,
    options.version,
  )
  const executionEnvelope = options.currentEnvelope ?? options.expectedEnvelope
  try {
    const effect = await runDurableEffect<
      {
        readonly intent: typeof intent
        readonly executionEnvelope?: SessionExecutionEnvelope | undefined
      },
      PublishStackResult
    >({
      store,
      scopeKey,
      attemptId: createUniqueToken(`cat-${options.scopeTag}`),
      payload: {
        intent,
        ...(executionEnvelope !== undefined ? { executionEnvelope } : {}),
      },
      admit: options.admit,
      allowBestEffortMutations: allowBestEffort,
      terminal: 'release',
      clock,
      createId: () => createUniqueToken('cat-rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt) => {
        const executed = await executeIntent(attempt, {
          client: options.client,
          expectedKind: 'orchestration',
          expectedOrchestration: options.orchestration,
        })
        if (executed.kind !== 'orchestration') {
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            message: `Unexpected catalog write result kind "${executed.kind}".`,
          }
        }
        const outcome = classifyJdeMutationOutcome(executed.reply)
        if (outcome.status === 'success') {
          return {
            outcome: 'confirmed',
            output: { status: 'success', message: outcome.message },
            message: outcome.message,
          }
        }
        if (outcome.status === 'failure') {
          return { outcome: 'rejected', dispatch: 'sent', message: outcome.message }
        }
        return { outcome: 'uncertain', message: outcome.message }
      },
    })
    return mapCatalogEffectResult(effect)
  } catch (caught: unknown) {
    if (
      caught instanceof AttemptConflictError ||
      caught instanceof CheckpointWriteError ||
      caught instanceof DurabilityPolicyError
    ) {
      return { status: 'failure', message: caught.message }
    }
    throw caught
  }
}

/** Publishes a safety-checked (and optionally signed) StackSpec to EnterpriseOne Mode A catalog durably. */
export async function publishJdeStackSpec(
  client: OrchestrationClient,
  spec: StackSpec,
  options: PublishStackOptions,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
): Promise<PublishStackResult> {
  const findings = lintStackSpec(spec)
  if (hasLintErrors(findings)) {
    const first = findings.find((f) => f.severity === 'error')
    throw new Error(
      `Fix preflight errors before publishing: ${first?.message ?? 'invalid StackSpec.'}`,
    )
  }
  const version = options.version?.trim() || '1.0.0'
  const payloadObj = options.signing
    ? await signStackSpecEnvelope(spec, {
        ...options.signing,
        version,
        releaseNotes: options.notes,
        environment: options.environment,
      })
    : spec
  const serialized = JSON.stringify(payloadObj)
  if (serialized.length > SPEC_TEXT_CHARS_MAX) {
    throw new Error('Stack definition exceeds the EnterpriseOne Media Object size limit.')
  }
  return runDurableCatalogOrchestration({
    client,
    stackId: spec.meta.id,
    scopeTag: 'publish',
    version,
    orchestration: resolvePublishOrch(options, config),
    payload: buildPublishInputs(spec, options, serialized),
    env: options.env,
    journalStore: options.journalStore,
    admit: options.admit,
    expectedEnvelope: options.expectedEnvelope,
    currentEnvelope: options.currentEnvelope,
  })
}

/** Rolls back a published Mode A Stack in EnterpriseOne to a previously archived version durably. */
export async function rollbackJdeStackVersion(
  client: OrchestrationClient,
  options: RollbackStackOptions,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
): Promise<PublishStackResult> {
  const stackId = options.stackId.trim()
  const targetVersion = options.targetVersion.trim()
  if (stackId === '' || targetVersion === '') {
    throw new Error('Rollback requires both a Stack ID and target version.')
  }
  const orch =
    options.orchestrationName?.trim() || config.rollbackOrchestration || 'E1STACKS_ORCH_ROLLBACK'
  return runDurableCatalogOrchestration({
    client,
    stackId,
    scopeTag: 'rollback',
    version: targetVersion,
    orchestration: orch,
    payload: toInputs({
      STACK_ID: stackId,
      TARGET_VERSION: targetVersion,
      REASON: options.reason?.trim() ?? '',
    }),
    env: options.env,
    journalStore: options.journalStore,
    admit: options.admit,
    expectedEnvelope: options.expectedEnvelope,
    currentEnvelope: options.currentEnvelope,
  })
}
