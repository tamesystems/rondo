import { sha256 } from '@noble/hashes/sha2.js'
import {
  AttemptConflictError,
  CheckpointWriteError,
  DurabilityPolicyError,
  runDurableEffect,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { toInputs, type OrchestrationClient } from '@tamesystems/rondo-host'

import type { MutationCheckpointToken, StackRuntimeEnv } from './bulk-recovery.ts'
import {
  classifyJdeMutationOutcome,
  classifyJdeOutcome,
  isThrownNotSentRejection,
  type JdeOutcomeStatus,
} from './classify.ts'
import { acquireDurableScopeAdmissionLock } from './durable-domain.ts'
import { compileOrchestrationWriteIntent, executeIntent } from './durable-write-capability.ts'
import {
  DEFAULT_TARGET_IDENTITY,
  resolveTargetIdentity,
  verifySessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import { compileExecutablePlanAsync } from './compiled-plan.ts'
import { hasLintErrors, lintStackSpecDeep } from './lint.ts'
import {
  createStackMutationJournalStore,
  createUniqueToken,
  findBlockingScopeClaimAsync,
} from './mutation-checkpoint-journal.ts'
import { effectScopeKey } from './scope-key.ts'
import { type StackSpec } from './spec.ts'
import {
  deriveEd25519PublicKeyHex,
  isNonProductionJdeEnvironment,
  signStackSpecEd25519,
  stackSignatureRequired,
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

/** Durable journal port required for catalog publish and rollback single-flight claims. */
export type CatalogJournalPort =
  | {
      /** Runtime environment whose durable journal store records the catalog claim. */
      readonly env: StackRuntimeEnv
      /** Optional explicit durable `JournalStore` override for catalog claim/single-flight control. */
      readonly journalStore?: JournalStore | undefined
    }
  | {
      /** Optional runtime environment providing target identity, clock, and durability policy. */
      readonly env?: StackRuntimeEnv | undefined
      /** Explicit durable `JournalStore` for catalog claim/single-flight control. */
      readonly journalStore: JournalStore
    }

interface PublishStackBaseOptions {
  readonly category: string
  readonly role: string
  readonly version?: string | undefined
  readonly environment?: string | undefined
  readonly status?: 'draft' | 'published' | undefined
  readonly notes?: string | undefined
  readonly signing?: StackSigningConfig | undefined
  readonly orchestrationName?: string | undefined
  /** Optional synchronous admission predicate checked right before transport handoff. */
  readonly admit?: (() => boolean) | undefined
  /** Optional displayed execution envelope expected by the operator command. */
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  /** Optional live session execution envelope verified against `expectedEnvelope` before claim. */
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
  /** Exact raw live Stack text reviewed by the operator, or null when reviewed as absent. */
  readonly reviewedLiveText: string | null
  /** Optional Ed25519 trust verification policy enforced against the target rollback archive. */
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
}

export type PublishStackOptions = PublishStackBaseOptions & CatalogJournalPort

interface RollbackStackBaseOptions {
  readonly stackId: string
  readonly targetVersion: string
  readonly role: string
  readonly reason?: string | undefined
  readonly environment?: string | undefined
  readonly orchestrationName?: string | undefined
  /** Optional synchronous admission predicate checked right before transport handoff. */
  readonly admit?: (() => boolean) | undefined
  /** Optional displayed execution envelope expected by the operator command. */
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  /** Optional live session execution envelope verified against `expectedEnvelope` before claim. */
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
  /** Exact raw live Stack text reviewed by the operator, or null when reviewed as absent. */
  readonly reviewedLiveText: string | null
  /** Optional Ed25519 trust verification policy enforced against the target rollback archive. */
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
}

export type RollbackStackOptions = RollbackStackBaseOptions & CatalogJournalPort

export interface LoadedJdeStackRevision {
  readonly present: boolean
  readonly rawText: string | null
  readonly spec?: StackSpec | undefined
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
  readonly touches?: string | undefined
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
  const touches = readText(row, ['F55STACKS_OBJ', 'touches', 'OBJECTS'])
  return {
    id,
    title,
    subtitle,
    category,
    mediaObjectKey,
    mutating,
    ...(touches !== '' ? { touches } : {}),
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

function normalizeExplicitRoles(roles: readonly string[] | undefined): string[] {
  if (roles === undefined || roles.length === 0) {
    return []
  }
  return [...new Set(roles.map((r) => r.trim()).filter((r) => r !== ''))]
}

/** Loads the deduplicated, sorted list of Stack catalog entries authorized for `userId`. */
export async function loadJdeStackCatalog(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  userId: string,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
  fallbackRole?: string,
): Promise<LoadedStackCatalog> {
  return loadJdeStackCatalogWithRoles(client, userId, config, fallbackRole)
}

/** Internal host-controller helper that honors an explicit host/reauth role list when supplied. */
export async function loadJdeStackCatalogWithRoles(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  userId: string,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
  fallbackRole?: string,
  explicitRoles?: readonly string[],
): Promise<LoadedStackCatalog> {
  const readClient = '__readOnlyClientBrand' in client ? client : toReadOnlyClient(client)
  const overrideRoles = normalizeExplicitRoles(explicitRoles)
  const roles =
    overrideRoles.length > 0
      ? overrideRoles
      : await resolveCatalogRoles(readClient, userId, config, fallbackRole)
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

function extractF00950ObjectGrants(reply: unknown): string[] {
  let directRows = extractBrowseRows(reply, 'fs_DATABROWSE_F00950')
  if (directRows.length === 0 && isRecord(reply)) {
    directRows = extractBrowseRows({ ServiceRequest1: reply }, 'fs_DATABROWSE_F00950')
  }
  const granted: string[] = []
  for (const row of directRows) {
    const obnm = readText(row, ['F00950_FSOBNM', 'FSOBNM']).toUpperCase()
    const runFlag = readText(row, ['F00950_FSRUN', 'FSRUN']).toUpperCase()
    const viewFlag = readText(row, ['F00950_FSVIEW', 'FSVIEW']).toUpperCase()
    if (obnm !== '' && (runFlag === '' || runFlag === 'Y' || runFlag === '1' || viewFlag === 'Y')) {
      granted.push(obnm)
    }
  }
  return granted
}

async function fetchF00950Entitlements(
  readClient: ReadOnlyOrchestrationClient,
  principals: readonly string[],
): Promise<readonly string[]> {
  const grants: string[] = []
  for (const principal of principals.slice(0, 6)) {
    try {
      const reply = await readClient.callDataService({
        targetName: 'F00950',
        targetType: 'table',
        dataServiceType: 'BROWSE',
        outputType: 'GRID_DATA',
        maxPageSize: '200',
        returnControlIDs: 'F00950.FSUSER|F00950.FSOBNM|F00950.FSRUN|F00950.FSVIEW',
        query: {
          matchType: 'MATCH_ALL',
          condition: [
            {
              controlId: 'F00950.FSUSER',
              operator: 'EQUAL',
              value: [{ content: principal, specialValueId: 'LITERAL' }],
            },
          ],
        },
      })
      grants.push(...extractF00950ObjectGrants(reply))
    } catch {
      // Least-privilege roles without F00950 browse access fall back to F95921 role entitlements.
    }
  }
  return grants
}

async function loadRoleEntitlementSet(
  readClient: ReadOnlyOrchestrationClient,
  userId: string,
  cfg: StackCatalogConfig,
  fallbackRole?: string,
  explicitRoles?: readonly string[],
): Promise<Set<string>> {
  const entitlements = new Set<string>()
  const overrideRoles = normalizeExplicitRoles(explicitRoles)
  if (overrideRoles.length > 0) {
    for (const role of overrideRoles) {
      entitlements.add(role.toUpperCase())
    }
    return entitlements
  }
  try {
    const roles = await resolveCatalogRoles(readClient, userId, cfg, fallbackRole)
    for (const role of roles) {
      entitlements.add(role.trim().toUpperCase())
    }
  } catch {
    const fallback = fallbackRole?.trim().toUpperCase() ?? ''
    if (fallback !== '') {
      entitlements.add(fallback)
    }
  }
  return entitlements
}

/**
 * Loads JD Edwards user entitlements from `F95921` roles and optional `F00950` security records
 * (read-only) so Mode A hosts enforce `requiredEntitlements` consistently across Classic Pages,
 * Android handhelds, and Ignition HMIs (M6 / GC-3.2).
 */
export async function loadJdeUserEntitlements(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  userId: string,
  options?: {
    readonly config?: StackCatalogConfig | undefined
    readonly fallbackRole?: string | undefined
    readonly includeF00950?: boolean | undefined
  },
): Promise<readonly string[]> {
  return loadJdeUserEntitlementsWithRoles(client, userId, options)
}

/** Internal host-controller helper that honors an explicit host/reauth role list when supplied. */
export async function loadJdeUserEntitlementsWithRoles(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  userId: string,
  options?: {
    readonly config?: StackCatalogConfig | undefined
    readonly fallbackRole?: string | undefined
    readonly explicitRoles?: readonly string[] | undefined
    readonly includeF00950?: boolean | undefined
  },
): Promise<readonly string[]> {
  const readClient = '__readOnlyClientBrand' in client ? client : toReadOnlyClient(client)
  const cfg = options?.config ?? DEFAULT_STACK_CATALOG_CONFIG
  const entitlements = await loadRoleEntitlementSet(
    readClient,
    userId,
    cfg,
    options?.fallbackRole,
    options?.explicitRoles,
  )
  if (options?.includeF00950 === true && readClient.hasServiceSupport) {
    const principals = [userId.trim(), ...entitlements].filter((p) => p !== '')
    for (const obj of await fetchF00950Entitlements(readClient, principals)) {
      entitlements.add(obj)
    }
  }
  return [...entitlements]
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

async function readCatalogText(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  mediaObjectKey: string,
  config: StackCatalogConfig,
): Promise<string | null> {
  const readClient = '__readOnlyClientBrand' in client ? client : toReadOnlyClient(client)
  const reply = await readClient.invokeReadOrchestration(
    config.stackSpecOrchestration,
    toInputs({ [config.stackSpecInput]: mediaObjectKey }),
  )
  const rawText = extractSpecText(reply)
  return rawText === undefined || rawText.trim() === '' ? null : rawText
}

function parseCatalogRevision(rawText: string, mediaObjectKey: string): unknown {
  if (rawText.length > SPEC_TEXT_CHARS_MAX) {
    throw new Error(`Stack definition "${mediaObjectKey}" exceeds the size limit.`)
  }
  try {
    return JSON.parse(rawText)
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    throw new Error(`Stack definition "${mediaObjectKey}" is not valid JSON: ${detail}`)
  }
}

interface LoadedJdeStackSpec {
  readonly spec: StackSpec
  readonly version?: string | undefined
}

async function verifyCatalogRevision(
  raw: unknown,
  mediaObjectKey: string,
  verifyOptions?: VerifyStackEnvelopeOptions,
): Promise<LoadedJdeStackSpec> {
  const verified = await verifySignedStackEnvelope(raw, verifyOptions ?? { requireSignature: true })
  if (!verified.ok) {
    throw new Error(`Stack definition "${mediaObjectKey}" failed verification: ${verified.error}`)
  }
  const findings = await lintStackSpecDeep(verified.spec)
  if (hasLintErrors(findings)) {
    const errors = findings
      .filter((finding) => finding.severity === 'error')
      .map((finding) => `${finding.code} (${finding.location}): ${finding.message}`)
    throw new Error(
      `Stack "${verified.spec.meta.title}" failed safety preflight: ${errors.join(' ')}`,
    )
  }
  return {
    spec: verified.spec,
    ...(verified.version !== undefined ? { version: verified.version } : {}),
  }
}

/** Loads the exact raw live Stack revision and its verified StackSpec, if present. */
export async function loadJdeStackRevision(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  mediaObjectKey: string,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
  verifyOptions?: VerifyStackEnvelopeOptions,
): Promise<LoadedJdeStackRevision> {
  const rawText = await readCatalogText(client, mediaObjectKey, config)
  if (rawText === null) {
    return { present: false, rawText: null }
  }
  const raw = parseCatalogRevision(rawText, mediaObjectKey)
  const loaded = await verifyCatalogRevision(raw, mediaObjectKey, verifyOptions)
  return { present: true, rawText, spec: loaded.spec }
}

async function loadVerifiedJdeStackSpec(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  mediaObjectKey: string,
  config: StackCatalogConfig,
  verifyOptions?: VerifyStackEnvelopeOptions,
): Promise<LoadedJdeStackSpec> {
  const rawText = await readCatalogText(client, mediaObjectKey, config)
  if (rawText === null) {
    throw new Error(`EnterpriseOne returned no Stack definition for "${mediaObjectKey}".`)
  }
  const raw = parseCatalogRevision(rawText, mediaObjectKey)
  return verifyCatalogRevision(raw, mediaObjectKey, verifyOptions)
}

/** Fetches a StackSpec JSON from a JDE Media Object orchestration, verifying signature & lint at the edge. */
export async function loadJdeStackSpec(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  mediaObjectKey: string,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
  verifyOptions?: VerifyStackEnvelopeOptions,
): Promise<StackSpec> {
  const loaded = await loadVerifiedJdeStackSpec(client, mediaObjectKey, config, verifyOptions)
  return loaded.spec
}

/**
 * Loads a StackSpec for a catalog entry and refuses it when its verified identity does not match
 * the entry the operator opened (ID, and signed envelope version when both sides name one).
 */
export async function loadJdeStackSpecForCatalogEntry(
  client: OrchestrationClient | ReadOnlyOrchestrationClient,
  entry: CatalogStackEntry,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
  verifyOptions?: VerifyStackEnvelopeOptions,
): Promise<StackSpec> {
  const loaded = await loadVerifiedJdeStackSpec(client, entry.mediaObjectKey, config, verifyOptions)
  if (loaded.spec.meta.id !== entry.id) {
    throw new Error(
      `Catalog entry "${entry.id}" does not match loaded Stack "${loaded.spec.meta.id}"; the Stack was refused.`,
    )
  }
  const entryVersion = entry.version?.trim() ?? ''
  const loadedVersion = loaded.version?.trim() ?? ''
  if (loadedVersion !== '' && entryVersion === '') {
    throw new Error(
      `Catalog entry "${entry.id}" is missing a version (F55STACKS_VER) to bind against signed Stack version "${loadedVersion}"; the Stack was refused.`,
    )
  }
  if (entryVersion !== '' && loadedVersion !== '' && entryVersion !== loadedVersion) {
    throw new Error(
      `Catalog entry "${entry.id}" version "${entryVersion}" does not match loaded Stack version "${loadedVersion}"; the Stack was refused.`,
    )
  }
  return loaded.spec
}

function sha256TextHex(text: string | null): string {
  if (text === null) {
    return ''
  }
  const digest = sha256(new TextEncoder().encode(text))
  let hex = ''
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

function stackHasMutations(spec: StackSpec): boolean {
  return (
    Object.values(spec.orchestrations).some((entry) => entry.mode === 'mutation') ||
    Object.values(spec.scripts ?? {}).some((script) => script.mutates === true)
  )
}

function buildPublishInputs(
  spec: StackSpec,
  options: PublishStackOptions,
  version: string,
  serialized: string,
) {
  return toInputs({
    STACK_ID: spec.meta.id,
    STACK_TITLE: spec.meta.title,
    STACK_DESC: spec.meta.description ?? spec.meta.subtitle ?? '',
    CATEGORY: options.category.trim() || 'General',
    ROLE: options.role.trim() || '*ALL',
    VERSION: version,
    MODE: stackHasMutations(spec) ? 'MUTATION' : 'QUERY',
    STATUS: options.status === 'draft' ? 'DRAFT' : 'PUBLISHED',
    NOTES: options.notes?.trim() ?? '',
    EXPECTED_LIVE_SHA256: sha256TextHex(options.reviewedLiveText),
    SPEC_JSON: serialized,
  })
}

const CAS_CONFLICT_TOKENS: ReadonlySet<string> = new Set([
  'CONFLICT',
  'CAS_CONFLICT',
  'EXPECTED_LIVE_SHA256_MISMATCH',
])

function isCatalogCasConflictRecord(rec: Readonly<Record<string, unknown>>): boolean {
  if (rec['casConflict'] === true || rec['staleHead'] === true) {
    return true
  }
  const status = typeof rec['casStatus'] === 'string' ? rec['casStatus'].toUpperCase() : ''
  const code = typeof rec['errorCode'] === 'string' ? rec['errorCode'].toUpperCase() : ''
  return CAS_CONFLICT_TOKENS.has(status) || CAS_CONFLICT_TOKENS.has(code)
}

function extractCatalogCasConflictMessage(reply: unknown): string | undefined {
  if (typeof reply !== 'object' || reply === null || Array.isArray(reply)) {
    return undefined
  }
  const rec = reply as Readonly<Record<string, unknown>>
  if (!isCatalogCasConflictRecord(rec)) {
    return undefined
  }
  const rawMessage = rec['message']
  return typeof rawMessage === 'string' && rawMessage.trim() !== ''
    ? rawMessage.trim()
    : 'The live catalog head changed concurrently (EXPECTED_LIVE_SHA256 mismatch). Refresh the live revision and retry.'
}

function classifyCatalogDispatchReply(reply: unknown): {
  readonly status: 'success' | 'failure' | 'unknown'
  readonly message: string
} {
  const casConflict = extractCatalogCasConflictMessage(reply)
  if (casConflict !== undefined) {
    return { status: 'failure', message: casConflict }
  }
  return classifyJdeMutationOutcome(reply)
}

function resolvePublishOrch(options: PublishStackOptions, config: StackCatalogConfig): string {
  const custom = options.orchestrationName?.trim()
  if (custom) {
    return custom
  }
  return config.publishOrchestration ?? 'E1STACKS_ORCH_PUBLISH'
}

interface CatalogDestination {
  readonly environment: string
  readonly targetIdentity: string
}

type CatalogJournalResolution =
  | {
      readonly ok: true
      readonly store: JournalStore
      readonly allowBestEffort: boolean
      readonly clock: () => number
    }
  | { readonly ok: false; readonly message: string }

function resolveCatalogJournal(
  env?: StackRuntimeEnv,
  journalStore?: JournalStore,
): CatalogJournalResolution {
  if (journalStore !== undefined) {
    return {
      ok: true,
      store: journalStore,
      allowBestEffort: env?.mutationDurability === 'accept-best-effort',
      clock: env?.now ?? Date.now,
    }
  }
  if (env !== undefined && (env.journalStore !== undefined || env.storage() !== undefined)) {
    return {
      ok: true,
      store: createStackMutationJournalStore(env),
      allowBestEffort: env.mutationDurability === 'accept-best-effort',
      clock: env.now,
    }
  }
  return {
    ok: false,
    message:
      'Catalog publish and rollback require durable journal storage, but none is available. Nothing was sent to JD Edwards.',
  }
}

function normalizeCatalogEnvironment(raw: string | undefined): string {
  const clean = raw?.trim() ?? ''
  return clean === '' ? '' : clean.toUpperCase()
}

type CatalogDestinationResolution =
  | { readonly ok: true; readonly destination: CatalogDestination }
  | { readonly ok: false; readonly message: string }

interface CatalogDestinationOptions {
  readonly environment?: string | undefined
  readonly targetIdentity?: string | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
  readonly scopeTag: 'publish' | 'rollback'
}

function catalogEnvelopeEnvironment(options: CatalogDestinationOptions): string | undefined {
  return options.currentEnvelope?.environment ?? options.expectedEnvelope?.environment
}

function catalogEnvironmentFailure(
  options: CatalogDestinationOptions,
  envelopeEnvironment: string | undefined,
): string | undefined {
  const explicitEnvironment = normalizeCatalogEnvironment(options.environment)
  if (
    explicitEnvironment !== '' &&
    envelopeEnvironment !== undefined &&
    normalizeCatalogEnvironment(envelopeEnvironment) !== explicitEnvironment
  ) {
    return `Catalog ${options.scopeTag} refused: target environment "${options.environment?.trim()}" does not match the connected session environment "${envelopeEnvironment}". Nothing was sent to JD Edwards.`
  }
  const environment = explicitEnvironment || normalizeCatalogEnvironment(envelopeEnvironment)
  if (environment === '') {
    return `Catalog ${options.scopeTag} requires a confirmed target environment. Nothing was sent to JD Edwards.`
  }
  return undefined
}

function catalogTargetFailure(
  options: CatalogDestinationOptions,
  envelopeTarget: string | undefined,
  explicitTarget: string,
): string | undefined {
  if (
    options.targetIdentity === undefined ||
    options.targetIdentity.trim() === '' ||
    envelopeTarget === undefined ||
    explicitTarget === envelopeTarget
  ) {
    return undefined
  }
  return `Catalog ${options.scopeTag} refused: target connection "${explicitTarget}" does not match the connected session target "${envelopeTarget}". Nothing was sent to JD Edwards.`
}

function resolveCatalogDestination(
  options: CatalogDestinationOptions,
): CatalogDestinationResolution {
  const envelopeEnvironment = catalogEnvelopeEnvironment(options)
  const environmentFailure = catalogEnvironmentFailure(options, envelopeEnvironment)
  if (environmentFailure !== undefined) {
    return { ok: false, message: environmentFailure }
  }
  const envelopeTarget =
    options.currentEnvelope?.targetIdentity ?? options.expectedEnvelope?.targetIdentity
  const explicitTarget =
    options.targetIdentity === undefined
      ? DEFAULT_TARGET_IDENTITY
      : resolveTargetIdentity({ targetIdentity: options.targetIdentity })
  const targetFailure = catalogTargetFailure(options, envelopeTarget, explicitTarget)
  if (targetFailure !== undefined) {
    return { ok: false, message: targetFailure }
  }
  return {
    ok: true,
    destination: {
      environment:
        normalizeCatalogEnvironment(options.environment) ||
        normalizeCatalogEnvironment(envelopeEnvironment),
      targetIdentity: envelopeTarget ?? explicitTarget,
    },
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

function errorDetail(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

async function verifyReviewedLiveOrFail(options: {
  readonly client: OrchestrationClient
  readonly stackId: string
  readonly scopeTag: 'publish' | 'rollback'
  readonly config: StackCatalogConfig
  readonly reviewedLiveText: string | null
}): Promise<PublishStackResult | undefined> {
  let liveText: string | null
  try {
    liveText = await readCatalogText(options.client, options.stackId, options.config)
  } catch (caught: unknown) {
    return {
      status: 'failure',
      message: `Could not read the live revision for "${options.stackId}" before catalog ${options.scopeTag}: ${errorDetail(caught)}. Nothing was sent to JD Edwards.`,
    }
  }
  if (liveText !== options.reviewedLiveText) {
    return {
      status: 'failure',
      message: `Refused catalog ${options.scopeTag} for "${options.stackId}": the live revision changed since review. Reload the live Stack and review it again before retrying. Nothing was sent to JD Edwards.`,
    }
  }
  return undefined
}

async function readAndCompareCatalogBytes(options: {
  readonly client: OrchestrationClient
  readonly key: string
  readonly expectedText: string
  readonly scopeTag: 'publish' | 'rollback'
  readonly config: StackCatalogConfig
  readonly subject: string
}): Promise<string | undefined> {
  let actualText: string | null
  try {
    actualText = await readCatalogText(options.client, options.key, options.config)
  } catch (caught: unknown) {
    return `EnterpriseOne acknowledged the catalog ${options.scopeTag}, but reading ${options.subject} failed: ${errorDetail(caught)}. Verify in JD Edwards before retrying.`
  }
  if (actualText !== options.expectedText) {
    return `EnterpriseOne acknowledged the catalog ${options.scopeTag}, but ${options.subject} did not match the bytes written. Verify in JD Edwards before retrying.`
  }
  return undefined
}

async function verifyCatalogRowReadback(options: {
  readonly client: OrchestrationClient
  readonly stackId: string
  readonly readbackKey: string
  readonly expectedVersion: string
  readonly readbackRole: string
  readonly expectedText: string
  readonly scopeTag: 'publish' | 'rollback'
  readonly config: StackCatalogConfig
}): Promise<string | undefined> {
  const { client, stackId, readbackKey, expectedVersion, readbackRole, expectedText, scopeTag } =
    options
  const listed = await loadStacksForRole(toReadOnlyClient(client), readbackRole, options.config)
  if (!listed.ok) {
    return `EnterpriseOne acknowledged the catalog ${scopeTag}, but verifying the Player catalog (F55STACKS) failed: ${listed.warning}. Verify in JD Edwards before retrying.`
  }
  const row = listed.entries.find((entry) => entry.id === stackId)
  if (row === undefined) {
    return `EnterpriseOne acknowledged the catalog ${scopeTag}, but "${stackId}" is missing from the Player catalog (F55STACKS). Verify in JD Edwards before retrying.`
  }
  const rowVersion = row.version?.trim() ?? ''
  if (rowVersion !== expectedVersion) {
    return `EnterpriseOne acknowledged the catalog ${scopeTag}, but the Player catalog (F55STACKS) reports version "${rowVersion || 'unknown'}" instead of "${expectedVersion}". Verify in JD Edwards before retrying.`
  }
  const expectedVersionKey = `${stackId}_v${expectedVersion}`
  if (row.mediaObjectKey !== expectedVersionKey && row.mediaObjectKey !== stackId) {
    return `EnterpriseOne acknowledged the catalog ${scopeTag}, but the Player catalog (F55STACKS) points to Media Object "${row.mediaObjectKey}" instead of "${expectedVersionKey}". Verify in JD Edwards before retrying.`
  }
  const rowBytesError = await readAndCompareCatalogBytes({
    client,
    key: row.mediaObjectKey,
    expectedText,
    scopeTag,
    config: options.config,
    subject: `the Player catalog Media Object "${row.mediaObjectKey}"`,
  })
  if (
    rowBytesError !== undefined ||
    scopeTag === 'rollback' ||
    row.mediaObjectKey === readbackKey
  ) {
    return rowBytesError
  }
  return readAndCompareCatalogBytes({
    client,
    key: readbackKey,
    expectedText,
    scopeTag,
    config: options.config,
    subject: 'the stack read back',
  })
}

async function verifyCatalogReadback(options: {
  readonly client: OrchestrationClient
  readonly stackId: string
  readonly readbackKey: string
  readonly expectedVersion: string
  readonly readbackRole: string
  readonly verifyCatalogRow: boolean
  readonly expectedText: string
  readonly scopeTag: 'publish' | 'rollback'
  readonly config: StackCatalogConfig
}): Promise<string | undefined> {
  if (options.verifyCatalogRow) {
    return verifyCatalogRowReadback(options)
  }
  return readAndCompareCatalogBytes({
    client: options.client,
    key: options.readbackKey,
    expectedText: options.expectedText,
    scopeTag: options.scopeTag,
    config: options.config,
    subject: 'the stack read back',
  })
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

type CatalogReadback =
  | { readonly failure: PublishStackResult }
  | {
      readonly expectedText: string
      readonly extraPayloadInputs?: Readonly<Record<string, string>> | undefined
    }

interface CatalogOrchestrationOptions {
  readonly client: OrchestrationClient
  readonly config: StackCatalogConfig
  readonly stackId: string
  readonly scopeTag: 'publish' | 'rollback'
  readonly orchestration: string
  readonly payload: ReturnType<typeof toInputs>
  readonly readbackKey: string
  readonly expectedVersion: string
  readonly readbackRole: string
  readonly verifyCatalogRow: boolean
  readonly expectedReadbackText?: string | undefined
  readonly prepareReadback?: (() => Promise<CatalogReadback>) | undefined
  readonly environment?: string | undefined
  readonly env?: StackRuntimeEnv | undefined
  readonly journalStore?: JournalStore | undefined
  readonly admit?: (() => boolean) | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly currentEnvelope?: SessionExecutionEnvelope | undefined
  readonly reviewedLiveText: string | null
}

type PreparedCatalogRun =
  | {
      readonly ok: true
      readonly journal: Extract<CatalogJournalResolution, { readonly ok: true }>
      readonly destination: CatalogDestination
      readonly expectedReadbackText: string
      readonly extraPayloadInputs?: Readonly<Record<string, string>> | undefined
    }
  | { readonly ok: false; readonly result: PublishStackResult }

async function resolveExpectedReadback(
  options: CatalogOrchestrationOptions,
): Promise<CatalogReadback | undefined> {
  if (options.expectedReadbackText !== undefined) {
    return { expectedText: options.expectedReadbackText }
  }
  if (options.prepareReadback === undefined) {
    return undefined
  }
  return options.prepareReadback()
}

async function prepareCatalogRun(
  options: CatalogOrchestrationOptions,
): Promise<PreparedCatalogRun> {
  const journal = resolveCatalogJournal(options.env, options.journalStore)
  if (!journal.ok) {
    return { ok: false, result: { status: 'failure', message: journal.message } }
  }
  const envelopeFailure = verifyCatalogEnvelopeOrFail(
    options.scopeTag,
    options.expectedEnvelope,
    options.currentEnvelope,
  )
  if (envelopeFailure !== undefined) {
    return { ok: false, result: envelopeFailure }
  }
  const destination = resolveCatalogDestination({
    environment: options.environment,
    targetIdentity: options.env?.targetIdentity,
    expectedEnvelope: options.expectedEnvelope,
    currentEnvelope: options.currentEnvelope,
    scopeTag: options.scopeTag,
  })
  if (!destination.ok) {
    return { ok: false, result: { status: 'failure', message: destination.message } }
  }
  const reviewFailure = await verifyReviewedLiveOrFail({
    client: options.client,
    stackId: options.stackId,
    scopeTag: options.scopeTag,
    config: options.config,
    reviewedLiveText: options.reviewedLiveText,
  })
  if (reviewFailure !== undefined) {
    return { ok: false, result: reviewFailure }
  }
  const expectedReadback = await resolveExpectedReadback(options)
  if (expectedReadback === undefined) {
    return {
      ok: false,
      result: {
        status: 'failure',
        message: 'Catalog change requires expected read-back bytes before dispatch.',
      },
    }
  }
  if ('failure' in expectedReadback) {
    return { ok: false, result: expectedReadback.failure }
  }
  return {
    ok: true,
    journal,
    destination: destination.destination,
    expectedReadbackText: expectedReadback.expectedText,
    ...(expectedReadback.extraPayloadInputs !== undefined
      ? { extraPayloadInputs: expectedReadback.extraPayloadInputs }
      : {}),
  }
}

function mapCatalogThrownFailure(
  caught: unknown,
  durabilityPolicyMessage: string | undefined,
): PublishStackResult | undefined {
  if (caught instanceof AttemptConflictError) {
    return {
      status: 'failure',
      message: `Another catalog change for this Stack and environment is unresolved or in progress (${caught.message}). Check JD Edwards for uncertain work before retrying.`,
    }
  }
  if (caught instanceof DurabilityPolicyError) {
    return { status: 'failure', message: durabilityPolicyMessage ?? caught.message }
  }
  if (caught instanceof CheckpointWriteError) {
    return { status: 'failure', message: caught.message }
  }
  return undefined
}

function mergeCatalogPayloadInputs(
  basePayload: ReturnType<typeof toInputs>,
  extraInputs: Readonly<Record<string, string>> | undefined,
): ReturnType<typeof toInputs> {
  if (extraInputs === undefined) {
    return basePayload
  }
  const entries = Object.entries(extraInputs)
  if (entries.length === 0) {
    return basePayload
  }
  return {
    inputs: [...basePayload.inputs, ...entries.map(([name, value]) => ({ name, value }))],
  }
}

async function runDurableCatalogOrchestration(
  options: CatalogOrchestrationOptions,
): Promise<PublishStackResult> {
  const prepared = await prepareCatalogRun(options)
  if (!prepared.ok) {
    return prepared.result
  }
  const finalPayload = mergeCatalogPayloadInputs(options.payload, prepared.extraPayloadInputs)
  const intent = compileOrchestrationWriteIntent(options.orchestration, finalPayload)
  const stackScope = { stackId: options.stackId }
  const scopeKey = effectScopeKey(
    'mutation-checkpoint',
    stackScope,
    'catalog',
    prepared.destination.environment,
    prepared.destination.targetIdentity,
  )
  const executionEnvelope = options.currentEnvelope ?? options.expectedEnvelope
  const admissionLease = await acquireDurableScopeAdmissionLock(
    prepared.journal.store,
    options.env,
    stackScope,
  )
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  try {
    const blocking = await findBlockingScopeClaimAsync(
      prepared.journal.store,
      stackScope,
      scopeKey,
      {
        environment: prepared.destination.environment,
        targetIdentity: prepared.destination.targetIdentity,
        includeAnyBranchPlant: true,
      },
    )
    if (blocking !== undefined) {
      releaseAdmission()
      return {
        status: 'failure',
        message: `Another tab or earlier publish has an unresolved ${blocking.status} claim ("${blocking.scopeKey}") for this Stack. Reconcile before publishing again.`,
      }
    }
    const effect = await runDurableEffect<
      {
        readonly intent: typeof intent
        readonly executionEnvelope?: SessionExecutionEnvelope | undefined
      },
      PublishStackResult
    >({
      store: prepared.journal.store,
      scopeKey,
      attemptId: createUniqueToken(`cat-${options.scopeTag}`),
      payload: {
        intent,
        ...(executionEnvelope !== undefined ? { executionEnvelope } : {}),
      },
      admit: () => {
        releaseAdmission()
        return options.admit !== undefined ? options.admit() : true
      },
      allowBestEffortMutations: prepared.journal.allowBestEffort,
      terminal: 'release',
      clock: prepared.journal.clock,
      createId: () => createUniqueToken('cat-rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt) => {
        const executed = await executeIntent(attempt, {
          client: options.client,
          effectMode: 'live',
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
        const outcome = classifyCatalogDispatchReply(executed.reply)
        if (outcome.status === 'failure') {
          return { outcome: 'rejected', dispatch: 'sent', message: outcome.message }
        }
        if (outcome.status !== 'success') {
          return { outcome: 'uncertain', message: outcome.message }
        }
        const readbackFailure = await verifyCatalogReadback({
          client: options.client,
          stackId: options.stackId,
          readbackKey: options.readbackKey,
          expectedVersion: options.expectedVersion,
          readbackRole: options.readbackRole,
          verifyCatalogRow: options.verifyCatalogRow,
          expectedText: prepared.expectedReadbackText,
          scopeTag: options.scopeTag,
          config: options.config,
        })
        if (readbackFailure !== undefined) {
          return { outcome: 'uncertain', message: readbackFailure }
        }
        return {
          outcome: 'confirmed',
          output: { status: 'success', message: outcome.message },
          message: outcome.message,
        }
      },
    })
    return mapCatalogEffectResult(effect)
  } catch (caught: unknown) {
    const mapped = mapCatalogThrownFailure(caught, options.env?.durabilityPolicyMessage)
    if (mapped !== undefined) {
      return mapped
    }
    throw caught
  } finally {
    releaseAdmission()
  }
}

function isSigningKeyExpired(
  notAfter: string | undefined,
  trustedTimestampAt: string | undefined,
): boolean {
  if (notAfter === undefined) {
    return false
  }
  const expiryMs = Date.parse(notAfter)
  const nowMs = Date.parse(trustedTimestampAt ?? new Date().toISOString())
  return Number.isFinite(expiryMs) && Number.isFinite(nowMs) && nowMs > expiryMs
}

function checkPublishSigningPinMatch(
  signing: StackSigningConfig,
  publicKeys: Readonly<Record<string, string>> | undefined,
  environment: string,
): string | undefined {
  const hasPins = publicKeys !== undefined && Object.keys(publicKeys).length > 0
  if (!hasPins) {
    if (stackSignatureRequired(environment)) {
      return `Publishing to ${environment} requires a pinned Ed25519 trust manifest (publicKeys) matching what Players enforce. Nothing was sent to JD Edwards.`
    }
    return undefined
  }
  const keyId = signing.keyId.trim()
  const pinned = publicKeys[keyId]?.trim().toLowerCase()
  if (pinned === undefined || pinned === '') {
    return `Signing key "${keyId}" is not pinned in the trusted manifest and cannot sign catalog publishes. Nothing was sent to JD Edwards.`
  }
  try {
    const derived = deriveEd25519PublicKeyHex(signing.privateKeyHex).trim().toLowerCase()
    if (derived !== pinned) {
      return `Signing key "${keyId}" does not match the pinned public key in the trusted manifest. Nothing was sent to JD Edwards.`
    }
  } catch (caught: unknown) {
    return `Ed25519 signing key "${keyId}" is invalid: ${errorDetail(caught)} Nothing was sent to JD Edwards.`
  }
  return undefined
}

function checkPublishAllowedEnvironments(
  environment: string,
  allowedEnvironments: readonly string[] | undefined,
): string | undefined {
  if (allowedEnvironments === undefined || allowedEnvironments.length === 0) {
    return undefined
  }
  const cleanEnv = environment.trim().toUpperCase()
  const allowed = allowedEnvironments.some((entry) => entry.trim().toUpperCase() === cleanEnv)
  if (!allowed) {
    return `Trust manifest does not allow publishing to environment "${environment}" (allowed: ${allowedEnvironments.join(', ')}). Nothing was sent to JD Edwards.`
  }
  return undefined
}

function checkPublishSigningKeyState(
  keyId: string,
  verifyOptions: VerifyStackEnvelopeOptions | undefined,
): string | undefined {
  if (verifyOptions === undefined) {
    return undefined
  }
  if (verifyOptions.revokedKeyIds?.includes(keyId) === true) {
    return `Signing key "${keyId}" is revoked and cannot sign new catalog publishes. Nothing was sent to JD Edwards.`
  }
  const keyState = verifyOptions.keyStates?.[keyId]
  const blockedState = keyState?.state
  if (blockedState === 'retired' || blockedState === 'compromised') {
    return `Signing key "${keyId}" is marked "${blockedState}" and cannot sign new catalog publishes. Nothing was sent to JD Edwards.`
  }
  const notAfter = keyState?.notAfter ?? verifyOptions.keyNotAfter?.[keyId]
  if (isSigningKeyExpired(notAfter, verifyOptions.trustedTimestampAt)) {
    return `Signing key "${keyId}" expired at ${notAfter} and cannot sign new catalog publishes. Nothing was sent to JD Edwards.`
  }
  return undefined
}

function checkPublishSigningKeyLifecycle(
  signing: StackSigningConfig,
  verifyOptions: VerifyStackEnvelopeOptions | undefined,
  environment: string,
): string | undefined {
  const allowedErr = checkPublishAllowedEnvironments(
    environment,
    verifyOptions?.allowedEnvironments,
  )
  if (allowedErr !== undefined) {
    return allowedErr
  }
  const stateErr = checkPublishSigningKeyState(signing.keyId.trim(), verifyOptions)
  if (stateErr !== undefined) {
    return stateErr
  }
  return checkPublishSigningPinMatch(signing, verifyOptions?.publicKeys, environment)
}

function resolvePublishPayload(
  spec: StackSpec,
  options: PublishStackOptions,
  version: string,
  environment: string,
):
  | { readonly ok: true; readonly serialized: string }
  | { readonly ok: false; readonly message: string } {
  const signing = options.signing
  if (signing === undefined) {
    if (stackSignatureRequired(environment)) {
      return {
        ok: false,
        message: `Publishing to ${environment} requires an Ed25519 signing private key and key ID. Nothing was sent to JD Edwards.`,
      }
    }
    return { ok: true, serialized: JSON.stringify(spec) }
  }
  if (signing.privateKeyHex.trim() === '' || signing.keyId.trim() === '') {
    return {
      ok: false,
      message:
        'Ed25519 signing requires both a 64-character hex private key and a key ID. Nothing was sent to JD Edwards.',
    }
  }
  const keyLifecycleErr = checkPublishSigningKeyLifecycle(
    signing,
    options.verifyOptions,
    environment,
  )
  if (keyLifecycleErr !== undefined) {
    return { ok: false, message: keyLifecycleErr }
  }
  try {
    return {
      ok: true,
      serialized: JSON.stringify(
        signStackSpecEd25519(spec, {
          ...signing,
          version,
          releaseNotes: options.notes,
          environment,
        }),
      ),
    }
  } catch (caught: unknown) {
    return {
      ok: false,
      message: `Ed25519 signing failed: ${errorDetail(caught)} Nothing was sent to JD Edwards.`,
    }
  }
}

interface PreparedPublishRequest {
  readonly version: string
  readonly environment: string
  readonly serialized: string
}

function preparePublishRequest(
  spec: StackSpec,
  options: PublishStackOptions,
):
  | { readonly ok: true; readonly request: PreparedPublishRequest }
  | {
      readonly ok: false
      readonly result: PublishStackResult
    } {
  const envelopeFailure = verifyCatalogEnvelopeOrFail(
    'publish',
    options.expectedEnvelope,
    options.currentEnvelope,
  )
  if (envelopeFailure !== undefined) {
    return { ok: false, result: envelopeFailure }
  }
  const destination = resolveCatalogDestination({
    environment: options.environment,
    targetIdentity: options.env?.targetIdentity,
    expectedEnvelope: options.expectedEnvelope,
    currentEnvelope: options.currentEnvelope,
    scopeTag: 'publish',
  })
  if (!destination.ok) {
    return { ok: false, result: { status: 'failure', message: destination.message } }
  }
  const version = options.version?.trim() ?? ''
  if (version === '') {
    return {
      ok: false,
      result: {
        status: 'failure',
        message: 'Enter a release version before publishing. Nothing was sent to JD Edwards.',
      },
    }
  }
  const payload = resolvePublishPayload(spec, options, version, destination.destination.environment)
  if (!payload.ok) {
    return { ok: false, result: { status: 'failure', message: payload.message } }
  }
  return {
    ok: true,
    request: {
      version,
      environment: destination.destination.environment,
      serialized: payload.serialized,
    },
  }
}

/** Publishes a safety-checked (and signed) StackSpec to EnterpriseOne Mode A catalog durably. */
export async function publishJdeStackSpec(
  client: OrchestrationClient,
  spec: StackSpec,
  options: PublishStackOptions,
  config: StackCatalogConfig = DEFAULT_STACK_CATALOG_CONFIG,
): Promise<PublishStackResult> {
  const compiled = await compileExecutablePlanAsync(spec)
  if (!compiled.ok) {
    throw new Error(compiled.message)
  }
  const parsedSpec = compiled.plan.spec
  const prepared = preparePublishRequest(parsedSpec, options)
  if (!prepared.ok) {
    return prepared.result
  }
  const { version, serialized } = prepared.request
  if (serialized.length > SPEC_TEXT_CHARS_MAX) {
    throw new Error('Stack definition exceeds the EnterpriseOne Media Object size limit.')
  }
  const versionArchiveKey = `${parsedSpec.meta.id}_v${version}`
  return runDurableCatalogOrchestration({
    client,
    config,
    stackId: parsedSpec.meta.id,
    scopeTag: 'publish',
    orchestration: resolvePublishOrch(options, config),
    payload: buildPublishInputs(parsedSpec, options, version, serialized),
    readbackKey: versionArchiveKey,
    expectedVersion: version,
    readbackRole: options.role.trim() || '*ALL',
    verifyCatalogRow: options.status !== 'draft',
    prepareReadback: async () => {
      let existingArchive: string | null = null
      try {
        existingArchive = await readCatalogText(client, versionArchiveKey, config)
      } catch (caught: unknown) {
        return {
          failure: {
            status: 'failure',
            message: `Could not check version archive "${versionArchiveKey}" before publish: ${errorDetail(caught)}. Nothing was sent to JD Edwards.`,
          },
        }
      }
      if (existingArchive !== null) {
        return {
          failure: {
            status: 'failure',
            message: `Version "${version}" of "${parsedSpec.meta.id}" already exists in the catalog archive ("${versionArchiveKey}"). Increment the version instead of overwriting an immutable release. Nothing was sent to JD Edwards.`,
          },
        }
      }
      return { expectedText: serialized }
    },
    environment: prepared.request.environment,
    env: options.env,
    journalStore: options.journalStore,
    admit: options.admit,
    expectedEnvelope: options.expectedEnvelope,
    currentEnvelope: options.currentEnvelope,
    reviewedLiveText: options.reviewedLiveText,
  })
}

function checkRollbackTargetIdentity(
  verified: LoadedJdeStackSpec,
  targetKey: string,
  stackId: string,
  targetVersion: string,
): PublishStackResult | undefined {
  if (verified.spec.meta.id !== stackId) {
    return {
      status: 'failure',
      message: `Rollback target "${targetKey}" belongs to Stack "${verified.spec.meta.id}" instead of "${stackId}". Nothing was sent to JD Edwards.`,
    }
  }
  const verifiedVersion = verified.version?.trim() ?? ''
  if (verifiedVersion !== '' && verifiedVersion !== targetVersion) {
    return {
      status: 'failure',
      message: `Rollback target "${targetKey}" carries signed version "${verifiedVersion}" instead of "${targetVersion}". Nothing was sent to JD Edwards.`,
    }
  }
  return undefined
}

async function verifyRollbackTargetArchive(options: {
  readonly targetText: string
  readonly targetKey: string
  readonly stackId: string
  readonly targetVersion: string
  readonly environment: string | undefined
  readonly verifyOptions: VerifyStackEnvelopeOptions | undefined
}): Promise<PublishStackResult | undefined> {
  const cleanEnv = options.environment?.trim() ?? ''
  const nonProd = isNonProductionJdeEnvironment(cleanEnv)
  const effectiveVerify: VerifyStackEnvelopeOptions = {
    ...(cleanEnv !== '' ? { environment: cleanEnv } : {}),
    requireSignature: nonProd ? (options.verifyOptions?.requireSignature ?? false) : true,
    ...options.verifyOptions,
    verificationPurpose: 'rollback',
  }
  try {
    const raw = parseCatalogRevision(options.targetText, options.targetKey)
    const verified = await verifyCatalogRevision(raw, options.targetKey, effectiveVerify)
    return checkRollbackTargetIdentity(
      verified,
      options.targetKey,
      options.stackId,
      options.targetVersion,
    )
  } catch (caught: unknown) {
    return {
      status: 'failure',
      message: `Rollback target "${options.targetKey}" failed integrity verification: ${errorDetail(caught)} Nothing was sent to JD Edwards.`,
    }
  }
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
    config,
    stackId,
    scopeTag: 'rollback',
    orchestration: orch,
    payload: toInputs({
      STACK_ID: stackId,
      TARGET_VERSION: targetVersion,
      REASON: options.reason?.trim() ?? '',
      EXPECTED_LIVE_SHA256: sha256TextHex(options.reviewedLiveText),
    }),
    readbackKey: stackId,
    expectedVersion: targetVersion,
    readbackRole: options.role.trim() || '*ALL',
    verifyCatalogRow: true,
    prepareReadback: async () => {
      const targetKey = `${stackId}_v${targetVersion}`
      let targetText: string | null
      try {
        targetText = await readCatalogText(client, targetKey, config)
      } catch (caught: unknown) {
        return {
          failure: {
            status: 'failure',
            message: `Could not read the archived revision "${targetKey}" before rollback: ${errorDetail(caught)}. Nothing was sent to JD Edwards.`,
          },
        }
      }
      if (targetText === null) {
        return {
          failure: {
            status: 'failure',
            message: `Rollback target version "${targetVersion}" was not found in the target catalog archive. Nothing was sent to JD Edwards.`,
          },
        }
      }
      const integrityFailure = await verifyRollbackTargetArchive({
        targetText,
        targetKey,
        stackId,
        targetVersion,
        environment: options.environment ?? options.currentEnvelope?.environment,
        verifyOptions: options.verifyOptions,
      })
      if (integrityFailure !== undefined) {
        return { failure: integrityFailure }
      }
      return {
        expectedText: targetText,
        extraPayloadInputs: { EXPECTED_ARCHIVE_SHA256: sha256TextHex(targetText) },
      }
    },
    environment: options.environment,
    env: options.env,
    journalStore: options.journalStore,
    admit: options.admit,
    expectedEnvelope: options.expectedEnvelope,
    currentEnvelope: options.currentEnvelope,
    reviewedLiveText: options.reviewedLiveText,
  })
}
