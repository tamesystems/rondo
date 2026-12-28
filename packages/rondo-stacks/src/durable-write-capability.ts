import {
  checkClaimedAttemptAuthority,
  consumeClaimedAttempt,
  parseWireJsonValue,
  runDurableEffect,
  stableBytesDigest,
  type ClaimedAttempt,
  type ClaimedAttemptAuthorityCheck,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { assertNever, isJdeError, JdeConfigurationError, JdeError } from '@tamesystems/jde-wire'
import {
  addMediaObjectText,
  bytesToBase64,
  callAisFormService,
  isOutcomeUnknownError,
  openGitPullRequest,
  OutcomeUnknownError,
  pushIgnitionProjectToGateway,
  submitUbeReport,
  uploadMediaObjectFile,
  type AisFormServiceRequest,
  type AisFormServiceResult,
  type EnterpriseOne,
  type GitProviderKind,
  type IgnitionGatewayPushOptions,
  type IgnitionGatewayPushResult,
  type MediaObjectUploadResult,
  type OpenGitPullRequestInput,
  type OpenGitPullRequestResult,
  type OrchestrationClient,
  type OrchestrationDispatchOptions,
  type OrchestrationPayload,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import { assertWritePermittedEffectMode, type StackEffectMode } from './bulk-recovery.ts'
import { hasNotSentEvidence } from './classify.ts'
import {
  verifyEffectCommitment,
  type EffectCommitment,
  type EffectCommitmentAuthority,
} from './effect-commitment.ts'
import { isOfflineMockEnterpriseOne, isReadOnlyHost } from './effect-realm.ts'
import { assertDestinationAllowsWrite, type WriteDestinationPolicy } from './identity-provenance.ts'
import { isTagWriteResult, type StackTagBridge, type TagWriteResult } from './ignition-tags.ts'
import type { LabelPrinterDriver, LabelPrintReceipt, LabelPrintRequest } from './label-print.ts'
import {
  assertNoTransitionStudioClaim,
  resolveStudioDurableJournalStore,
} from './studio-durable-journal.ts'

// Single intent-bound, single-use live-permit write capability for all durable remote writes
// (Guarantee 2 / R6.4b / R6.4d-0). Every mutating orchestration, mutating Form Service, Media
// Object text note or binary upload, UBE batch submission, catalog publish/rollback, and physical
// ZPL label print MUST compile a bounded, validated, deep-frozen `DurableWriteIntent` BEFORE
// claiming a durable checkpoint, persist `{ intent }` on the claim payload, and dispatch strictly
// via `executeIntent(attempt, transports)`.
//
// Invariants enforced at transport handoff:
// 1. `checkClaimedAttemptAuthority(attempt)` must hold before preparation AND again synchronously
//    at the actual transport handoff (`beforeSend`), checking live permit membership, active lock
//    lease `signal`, and claim-bound `admit()` predicate (`ticket.isCurrent()`).
// 2. `attempt.payload` MUST carry a valid `{ intent: DurableWriteIntent }` record (single shape).
// 3. `moUpload` and `studioImportStage` intents verify `transports.mediaUploadBytes` against `intent.byteLength` and
//    `intent.bytesDigest` before handoff.
// 4. `consumeClaimedAttempt(attempt)` atomically consumes the single-use permit immediately before
//    handing the request to `fetch` / `AISProxy` / `printer.printZpl`, threading explicit
//    `attempt.fence` so concurrent leases never cross-fence writes.
// 5. Execution switches exhaustively on `intent.kind` ending in `assertNever(intent)` using ONLY
//    the frozen claimed intent fields (never caller-supplied unfrozen request arguments).

/** Canonical claim payload envelope carrying a frozen `DurableWriteIntent`. */
export interface DurableWriteIntentEnvelope {
  readonly intent: DurableWriteIntent
}

export interface OrchestrationWriteIntent {
  readonly kind: 'orchestration'
  readonly orchestration: string
  readonly payload: OrchestrationPayload
}

export interface FormServiceWriteIntent {
  readonly kind: 'formService'
  readonly orchestration: string
  readonly request: AisFormServiceRequest
}

export interface MediaObjectTextWriteIntent {
  readonly kind: 'moText'
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly inputText: string
}

export interface MediaObjectUploadWriteIntent {
  readonly kind: 'moUpload'
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly fileName: string
  readonly mimeType: string
  readonly byteLength: number
  readonly bytesDigest: string
}

export interface UbeSubmitWriteIntent {
  readonly kind: 'ube'
  readonly request: UbeSubmitRequest
}

export interface LabelPrintWriteIntent {
  readonly kind: 'print'
  readonly request: LabelPrintRequest
}

export interface TagWriteWriteIntent {
  readonly kind: 'tag'
  readonly tagKey: string
  readonly tagPath: string
  readonly value: unknown
}

export interface StudioImportStageReceipt {
  readonly uniqueId: string
  readonly uploadComplete: boolean
  readonly fileList: readonly string[]
}

export interface StudioImportTransport {
  stageImportFile(
    fileName: string,
    uniqueId: string,
    base64: string,
  ): Promise<StudioImportStageReceipt>
  commitStagedImport(uniqueId: string, selectedFiles: readonly string[]): Promise<readonly string[]>
}

const debugControls = ['start', 'stepNext', 'continueToBreakpoint', 'stop'] as const
const debugActions: ReadonlySet<unknown> = new Set(debugControls)
export type StudioDebugAction = (typeof debugControls)[number]

export interface StudioDebugStepTransport {
  dispatchStep(action: StudioDebugAction): Promise<unknown>
}

const workflowControls = ['create', 'activate', 'deactivate'] as const
const workflowActions: ReadonlySet<unknown> = new Set(workflowControls)
export type StudioWorkflowAction = (typeof workflowControls)[number]

export interface StudioWorkflowActionReceipt {
  readonly action: StudioWorkflowAction
  readonly processName: string
  readonly version: string
  readonly omwObjectName?: string | undefined
  readonly active?: boolean | undefined
  readonly message?: string | undefined
}

export interface StudioWorkflowActionTransport {
  readonly supportsDispatchBarrier?: true | undefined
  dispatchWorkflowAction(
    request: Omit<StudioWorkflowActionWriteIntent, 'kind' | 'environment'> & {
      readonly beforeSend?: (() => void) | undefined
    },
  ): Promise<StudioWorkflowActionReceipt>
}

const lifecycleMethods = {
  reserve: 'reserveUdo',
  unreserve: 'unreserveUdo',
  save: 'saveUdo',
  saveAs: 'saveAsUdo',
  publish: 'requestPublish',
  updateNote: 'updateNote',
  deleteNote: 'deleteNote',
} as const
const lifecycleActions: ReadonlySet<unknown> = new Set(Object.keys(lifecycleMethods))
export type StudioLifecycleMethods = typeof lifecycleMethods
export type StudioLifecycleAction = keyof StudioLifecycleMethods
type LifecycleMethod = StudioLifecycleMethods[StudioLifecycleAction]

export interface StudioLifecycleTransport {
  readonly client: Readonly<Record<LifecycleMethod, (...args: never) => Promise<unknown>>> & {
    readonly supportsDispatchBarrier?: true | undefined
  }
  /** Built from the same draft as the intent; never persisted. */
  readonly args: readonly unknown[]
  /** True only for errors that prove Studio never received the write. */
  readonly isNotSent: (error: unknown) => boolean
}

/** Omits the request body: a UDO can exceed the payload bounds and a connection carries secrets. */
export interface StudioLifecycleWriteIntent {
  readonly kind: 'studioLifecycleWrite'
  readonly action: StudioLifecycleAction
  readonly udoType: string
  readonly omwObjectName: string
  readonly environment: string
  readonly draftFingerprint: string
}

export interface StudioImportStageWriteIntent {
  readonly kind: 'studioImportStage'
  readonly fileName: string
  readonly uniqueId: string
  readonly byteLength: number
  readonly bytesDigest: string
}

export interface StudioImportCommitWriteIntent {
  readonly kind: 'studioImportCommit'
  readonly uniqueId: string
  readonly selectedFiles: readonly string[]
}

export interface StudioDebugStepWriteIntent {
  readonly kind: 'studioDebugStep'
  readonly omwObjectName: string
  readonly environment: string
  readonly action: StudioDebugAction
}

export interface StudioWorkflowActionWriteIntent {
  readonly kind: 'studioWorkflowAction'
  readonly action: StudioWorkflowAction
  readonly processName: string
  readonly version: string
  readonly environment: string
  readonly omwObjectName?: string | undefined
  readonly sourceFingerprint?: string | undefined
  readonly description?: string | undefined
  readonly productCode?: string | undefined
  readonly tokenProjectName?: string | undefined
  readonly metaData?: Readonly<Record<string, unknown>> | undefined
}

const gitProviders: ReadonlySet<unknown> = new Set(['github', 'gitlab', 'azure-devops'])

export interface StudioGitPullRequestTransport {
  /** Transient request including memory-only PAT/OAuth token; never persisted in the journal. */
  readonly input: OpenGitPullRequestInput
  readonly opener?:
    | ((input: OpenGitPullRequestInput) => Promise<OpenGitPullRequestResult>)
    | undefined
}

/** Omits the operator Git token and full file bodies; persists only target identity and files digest. */
export interface StudioGitPullRequestWriteIntent {
  readonly kind: 'studioGitPullRequest'
  readonly provider: GitProviderKind
  readonly apiBaseUrl?: string | undefined
  readonly repository: string
  readonly baseBranch: string
  readonly headBranch: string
  readonly stackId: string
  readonly version: string
  readonly environment: string
  readonly filesDigest: string
}

export interface IgnitionProjectPushTransport {
  /** Transient push options including memory-only RBAC API token; never persisted in the journal. */
  readonly gatewayUrl: string
  readonly apiToken: string
  readonly projectName: string
  readonly allowInsecureHttp?: boolean | undefined
  readonly verifyReadback?: boolean | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly pusher?:
    | ((options: IgnitionGatewayPushOptions) => Promise<IgnitionGatewayPushResult>)
    | undefined
}

/** Omits the Ignition RBAC API token and ZIP body; persists only Gateway URL, project name, and ZIP digest. */
export interface IgnitionProjectPushWriteIntent {
  readonly kind: 'ignitionProjectPush'
  readonly gatewayUrl: string
  readonly projectName: string
  readonly byteLength: number
  readonly bytesDigest: string
  readonly allowInsecureHttp?: boolean | undefined
  readonly verifyReadback?: boolean | undefined
}

type StudioWriteIntent =
  | StudioImportStageWriteIntent
  | StudioImportCommitWriteIntent
  | StudioDebugStepWriteIntent
  | StudioWorkflowActionWriteIntent
  | StudioLifecycleWriteIntent
  | StudioGitPullRequestWriteIntent
  | IgnitionProjectPushWriteIntent

export type DurableWriteIntent =
  | StudioWriteIntent
  | OrchestrationWriteIntent
  | FormServiceWriteIntent
  | MediaObjectTextWriteIntent
  | MediaObjectUploadWriteIntent
  | UbeSubmitWriteIntent
  | LabelPrintWriteIntent
  | TagWriteWriteIntent

export interface DurableWriteTransports {
  readonly client?: OrchestrationClient | undefined
  readonly e1?: EnterpriseOne | undefined
  readonly printer?: LabelPrinterDriver | undefined
  readonly tagBridge?: StackTagBridge | undefined
  readonly studioImport?: StudioImportTransport | undefined
  readonly studioDebug?: StudioDebugStepTransport | undefined
  readonly studioWorkflow?: StudioWorkflowActionTransport | undefined
  readonly studioLifecycle?: StudioLifecycleTransport | undefined
  readonly studioGitPullRequest?: StudioGitPullRequestTransport | undefined
  readonly ignitionProjectPush?: IgnitionProjectPushTransport | undefined
  /** Binary bytes for Media Object uploads, Studio ZIP staging, and Ignition project push, verified before handoff. */
  readonly mediaUploadBytes?: Uint8Array | undefined
  /** Optional expected intent kind guard (fails closed before consuming permit on mismatch). */
  readonly expectedKind?: DurableWriteIntent['kind'] | undefined
  /** Optional expected orchestration name guard for `orchestration` / `formService` intents. */
  readonly expectedOrchestration?: string | undefined
  /** Optional host execution mode guard enforced before preparation or transport handoff (R10.2). */
  readonly effectMode?: StackEffectMode | undefined
  /** Always pass `beforeSend` and require transport confirmation before resolving `orchestration`. */
  readonly requireDispatchBarrier?: true | undefined
  /** Optional callback invoked synchronously at the exact moment transport handoff is authorized. */
  readonly onHandoffCommitted?: (() => void) | undefined
  /** Optional WYSIWYS cryptographic commitment re-verified synchronously before transport handoff (GC-10.2). */
  readonly commitment?: EffectCommitment | undefined
  /** Live authority tuple compared against `commitment` immediately before transport handoff (GC-10.2). */
  readonly currentAuthority?: EffectCommitmentAuthority | undefined
  /** Optional destination write policy enforced fail-closed before dispatch (GC-10.2). */
  readonly destinationPolicy?: WriteDestinationPolicy | undefined
}

export type DurableWriteExecutionResult =
  | { readonly kind: 'studioImportStage'; readonly receipt: StudioImportStageReceipt }
  | { readonly kind: 'studioImportCommit'; readonly result: readonly string[] }
  | { readonly kind: 'studioDebugStep'; readonly reply: unknown }
  | { readonly kind: 'studioWorkflowAction'; readonly receipt: StudioWorkflowActionReceipt }
  | { readonly kind: 'studioLifecycleWrite'; readonly result: unknown }
  | { readonly kind: 'studioGitPullRequest'; readonly result: OpenGitPullRequestResult }
  | { readonly kind: 'ignitionProjectPush'; readonly result: IgnitionGatewayPushResult }
  | {
      readonly kind: 'orchestration'
      readonly reply: unknown
      readonly payload: OrchestrationPayload
    }
  | { readonly kind: 'formService'; readonly result: AisFormServiceResult }
  | { readonly kind: 'moText'; readonly reply: unknown }
  | { readonly kind: 'moUpload'; readonly result: MediaObjectUploadResult }
  | { readonly kind: 'ube'; readonly result: UbeSubmitResult }
  | { readonly kind: 'print'; readonly receipt: LabelPrintReceipt }
  | { readonly kind: 'tag'; readonly result: TagWriteResult }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function freezeValidatedIntent<T extends DurableWriteIntent>(intent: T): T {
  try {
    return parseWireJsonValue(intent) as unknown as T
  } catch (caught: unknown) {
    throw new JdeConfigurationError(
      caught instanceof Error
        ? caught.message
        : 'DurableWriteIntent is not a valid JSON wire value.',
      { cause: caught },
    )
  }
}

/** Compiles a canonical, bounded, deep-frozen `orchestration` write intent before durable claim. */
export function compileOrchestrationWriteIntent(
  orchestration: string,
  payload: OrchestrationPayload,
): OrchestrationWriteIntent {
  const cleanName = orchestration.trim()
  if (cleanName === '') {
    throw new JdeConfigurationError('Orchestration write intent requires a non-empty name.')
  }
  return freezeValidatedIntent<OrchestrationWriteIntent>({
    kind: 'orchestration',
    orchestration: cleanName,
    payload,
  })
}

/** Compiles a canonical, bounded, deep-frozen `formService` write intent before durable claim. */
export function compileFormServiceWriteIntent(
  orchestration: string,
  request: AisFormServiceRequest,
): FormServiceWriteIntent {
  const cleanName = orchestration.trim()
  if (cleanName === '' || !isNonEmptyString(request.formName)) {
    throw new JdeConfigurationError(
      'Form Service write intent requires non-empty orchestration and formName.',
    )
  }
  return freezeValidatedIntent<FormServiceWriteIntent>({
    kind: 'formService',
    orchestration: cleanName,
    request,
  })
}

/** Compiles a canonical, bounded, deep-frozen Media Object text note write intent before durable claim. */
export function compileMediaObjectTextIntent(options: {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly inputText: string
}): MediaObjectTextWriteIntent {
  const moStructure = options.moStructure.trim()
  if (moStructure === '') {
    throw new JdeConfigurationError('Media Object text intent requires a non-empty moStructure.')
  }
  return freezeValidatedIntent<MediaObjectTextWriteIntent>({
    kind: 'moText',
    moStructure,
    moKey: [...options.moKey],
    inputText: options.inputText,
  })
}

/**
 * Compiles a canonical, bounded, deep-frozen Media Object binary upload write intent before durable claim,
 * binding the exact attachment byte length and content digest (`bytesDigest`).
 */
export function compileMediaObjectUploadIntent(options: {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}): MediaObjectUploadWriteIntent {
  const moStructure = options.moStructure.trim()
  const fileName = options.fileName.trim()
  if (moStructure === '' || fileName === '') {
    throw new JdeConfigurationError(
      'Media Object upload intent requires non-empty moStructure and fileName.',
    )
  }
  return freezeValidatedIntent<MediaObjectUploadWriteIntent>({
    kind: 'moUpload',
    moStructure,
    moKey: [...options.moKey],
    fileName,
    mimeType: options.mimeType,
    byteLength: options.bytes.byteLength,
    bytesDigest: stableBytesDigest(options.bytes),
  })
}

/** Compiles a canonical, bounded, deep-frozen UBE batch submission write intent before durable claim. */
export function compileUbeSubmitIntent(request: UbeSubmitRequest): UbeSubmitWriteIntent {
  if (!isNonEmptyString(request.reportName)) {
    throw new JdeConfigurationError('UBE write intent requires a non-empty reportName.')
  }
  return freezeValidatedIntent<UbeSubmitWriteIntent>({
    kind: 'ube',
    request,
  })
}

/** Compiles a canonical, bounded, deep-frozen ZPL label print write intent before durable claim. */
export function compileLabelPrintIntent(request: LabelPrintRequest): LabelPrintWriteIntent {
  if (
    !isNonEmptyString(request.label) ||
    typeof request.zpl !== 'string' ||
    typeof request.copies !== 'number' ||
    !Number.isFinite(request.copies) ||
    request.copies < 1
  ) {
    throw new JdeConfigurationError(
      'Label print write intent requires a non-empty label, ZPL string, and positive copies count.',
    )
  }
  return freezeValidatedIntent<LabelPrintWriteIntent>({
    kind: 'print',
    request,
  })
}

/** Compiles a canonical, frozen PLC tag write intent before durable claim. */
export function compileTagWriteIntent(options: {
  readonly tagKey: string
  readonly tagPath: string
  readonly value: unknown
}): TagWriteWriteIntent {
  const tagKey = options.tagKey.trim()
  const tagPath = options.tagPath.trim()
  if (tagKey === '' || tagPath === '') {
    throw new JdeConfigurationError('Tag write intent requires a non-empty tag key and tag path.')
  }
  return freezeValidatedIntent<TagWriteWriteIntent>({
    kind: 'tag',
    tagKey,
    tagPath,
    value: options.value,
  })
}

function isStudioWorkflowActionIntent(value: Record<string, unknown>): boolean {
  return (
    workflowActions.has(value['action']) &&
    isNonEmptyString(value['processName']) &&
    isNonEmptyString(value['version']) &&
    isNonEmptyString(value['environment']) &&
    isOptionalString(value['omwObjectName']) &&
    isOptionalString(value['description']) &&
    isOptionalString(value['productCode']) &&
    isOptionalString(value['tokenProjectName']) &&
    (value['metaData'] === undefined || isPlainRecord(value['metaData']))
  )
}

function isStudioLifecycleIntent(value: Record<string, unknown>): boolean {
  const fields = ['udoType', 'omwObjectName', 'environment', 'draftFingerprint']
  return (
    lifecycleActions.has(value['action']) && fields.every((key) => isNonEmptyString(value[key]))
  )
}

function isStudioGitPullRequestIntent(value: Record<string, unknown>): boolean {
  const fields = [
    'repository',
    'baseBranch',
    'headBranch',
    'stackId',
    'version',
    'environment',
    'filesDigest',
  ]
  return (
    gitProviders.has(value['provider']) &&
    isOptionalString(value['apiBaseUrl']) &&
    fields.every((key) => isNonEmptyString(value[key]))
  )
}

function isStudioImportStageIntent(value: Record<string, unknown>): boolean {
  return (
    isNonEmptyString(value['fileName']) &&
    isNonEmptyString(value['uniqueId']) &&
    isPositiveLength(value['byteLength']) &&
    isNonEmptyString(value['bytesDigest'])
  )
}

function isStudioDebugStepIntent(value: Record<string, unknown>): boolean {
  return (
    isNonEmptyString(value['omwObjectName']) &&
    isNonEmptyString(value['environment']) &&
    debugActions.has(value['action'])
  )
}

function isIgnitionProjectPushIntent(value: Record<string, unknown>): boolean {
  return (
    isNonEmptyString(value['gatewayUrl']) &&
    isNonEmptyString(value['projectName']) &&
    isPositiveLength(value['byteLength']) &&
    isNonEmptyString(value['bytesDigest']) &&
    (value['allowInsecureHttp'] === undefined || typeof value['allowInsecureHttp'] === 'boolean') &&
    (value['verifyReadback'] === undefined || typeof value['verifyReadback'] === 'boolean')
  )
}

function isStudioIntent(value: Record<string, unknown>): boolean {
  switch (value['kind']) {
    case 'studioImportStage':
      return isStudioImportStageIntent(value)
    case 'studioImportCommit':
      return isNonEmptyString(value['uniqueId']) && hasStudioFiles(value['selectedFiles'])
    case 'studioDebugStep':
      return isStudioDebugStepIntent(value)
    case 'studioWorkflowAction':
      return isStudioWorkflowActionIntent(value)
    case 'studioLifecycleWrite':
      return isStudioLifecycleIntent(value)
    case 'studioGitPullRequest':
      return isStudioGitPullRequestIntent(value)
    case 'ignitionProjectPush':
      return isIgnitionProjectPushIntent(value)
    default:
      return false
  }
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isPositiveLength(length: unknown): boolean {
  return typeof length === 'number' && Number.isSafeInteger(length) && length > 0
}

function hasStudioFiles(files: unknown): boolean {
  return Array.isArray(files) && files.length > 0 && files.every(isNonEmptyString)
}

function compileStudioIntent<T extends StudioWriteIntent>(intent: T): T {
  const frozen = freezeValidatedIntent(intent)
  if (!isDurableWriteIntent(frozen)) {
    throw new JdeConfigurationError('Check the Studio target and request details before sending.')
  }
  return frozen
}

export function compileStudioImportStageIntent(options: {
  readonly fileName: string
  readonly uniqueId: string
  readonly bytes: Uint8Array
}): StudioImportStageWriteIntent {
  const { fileName, uniqueId, bytes } = options
  return compileStudioIntent({
    kind: 'studioImportStage',
    fileName,
    uniqueId,
    byteLength: bytes.byteLength,
    bytesDigest: stableBytesDigest(bytes),
  })
}

export function compileStudioImportCommitIntent({
  uniqueId,
  selectedFiles,
}: Omit<StudioImportCommitWriteIntent, 'kind'>): StudioImportCommitWriteIntent {
  return compileStudioIntent({ kind: 'studioImportCommit', uniqueId, selectedFiles })
}

export function compileStudioDebugStepIntent({
  omwObjectName,
  environment,
  action,
}: Omit<StudioDebugStepWriteIntent, 'kind'>): StudioDebugStepWriteIntent {
  return compileStudioIntent({ kind: 'studioDebugStep', omwObjectName, environment, action })
}

export function compileStudioWorkflowActionIntent({
  action,
  processName,
  version,
  environment,
  omwObjectName,
  sourceFingerprint,
  description,
  productCode,
  tokenProjectName,
  metaData,
}: Omit<StudioWorkflowActionWriteIntent, 'kind'>): StudioWorkflowActionWriteIntent {
  return compileStudioIntent({
    kind: 'studioWorkflowAction',
    action,
    processName: typeof processName === 'string' ? processName.trim() : processName,
    version: typeof version === 'string' ? version.trim() : version,
    environment: typeof environment === 'string' ? environment.trim() : environment,
    omwObjectName:
      typeof omwObjectName === 'string' ? omwObjectName.trim() || undefined : omwObjectName,
    sourceFingerprint:
      typeof sourceFingerprint === 'string'
        ? sourceFingerprint.trim() || undefined
        : sourceFingerprint,
    description,
    productCode,
    tokenProjectName,
    metaData,
  })
}

function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1
  }
  return a > b ? 1 : 0
}

function digestGitBundleFiles(files: Readonly<Record<string, string>>): string {
  const entries = Object.entries(files).toSorted(([a], [b]) => compareStrings(a, b))
  return stableBytesDigest(new TextEncoder().encode(JSON.stringify(entries)))
}

export function compileIgnitionProjectPushIntent(options: {
  readonly gatewayUrl: string
  readonly projectName: string
  readonly bytes: Uint8Array
  readonly allowInsecureHttp?: boolean | undefined
  readonly verifyReadback?: boolean | undefined
}): IgnitionProjectPushWriteIntent {
  const cleanUrl = options.gatewayUrl.trim().replace(/\/+$/, '')
  if (
    !cleanUrl.startsWith('https://') &&
    !(options.allowInsecureHttp && cleanUrl.startsWith('http://'))
  ) {
    throw new JdeConfigurationError(
      'Ignition Gateway URL must use https:// (set allowInsecureHttp only on non-prod dev Gateways).',
    )
  }
  return compileStudioIntent({
    kind: 'ignitionProjectPush',
    gatewayUrl: cleanUrl,
    projectName: options.projectName.trim(),
    byteLength: options.bytes.byteLength,
    bytesDigest: stableBytesDigest(options.bytes),
    ...(options.allowInsecureHttp !== undefined
      ? { allowInsecureHttp: options.allowInsecureHttp }
      : {}),
    ...(options.verifyReadback !== undefined ? { verifyReadback: options.verifyReadback } : {}),
  })
}

export function compileStudioGitPullRequestIntent(options: {
  readonly provider: GitProviderKind
  readonly apiBaseUrl?: string | undefined
  readonly repository: string
  readonly baseBranch: string
  readonly headBranch: string
  readonly stackId: string
  readonly version: string
  readonly environment: string
  readonly files: Readonly<Record<string, string>>
}): StudioGitPullRequestWriteIntent {
  const apiBaseUrl =
    typeof options.apiBaseUrl === 'string' ? options.apiBaseUrl.trim() || undefined : undefined
  return compileStudioIntent({
    kind: 'studioGitPullRequest',
    provider: options.provider,
    ...(apiBaseUrl !== undefined ? { apiBaseUrl } : {}),
    repository: options.repository.trim(),
    baseBranch: options.baseBranch.trim(),
    headBranch: options.headBranch.trim(),
    stackId: options.stackId.trim(),
    version: options.version.trim(),
    environment: options.environment.trim(),
    filesDigest: digestGitBundleFiles(options.files),
  })
}

function isOrchestrationIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  return isNonEmptyString(raw['orchestration']) && isPlainRecord(raw['payload'])
}

function isFormServiceIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const req = raw['request']
  return (
    isNonEmptyString(raw['orchestration']) &&
    isPlainRecord(req) &&
    isNonEmptyString(req['formName'])
  )
}

function isMoTextIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  return (
    isNonEmptyString(raw['moStructure']) &&
    isStringArray(raw['moKey']) &&
    typeof raw['inputText'] === 'string'
  )
}

function isMoUploadIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const byteLength = raw['byteLength']
  return (
    isNonEmptyString(raw['moStructure']) &&
    isStringArray(raw['moKey']) &&
    isNonEmptyString(raw['fileName']) &&
    typeof raw['mimeType'] === 'string' &&
    typeof byteLength === 'number' &&
    Number.isInteger(byteLength) &&
    byteLength >= 0 &&
    isNonEmptyString(raw['bytesDigest'])
  )
}

function isUbeIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const req = raw['request']
  return isPlainRecord(req) && isNonEmptyString(req['reportName'])
}

function isPrintIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const req = raw['request']
  return (
    isPlainRecord(req) &&
    isNonEmptyString(req['label']) &&
    typeof req['zpl'] === 'string' &&
    typeof req['copies'] === 'number' &&
    Number.isFinite(req['copies']) &&
    req['copies'] >= 1
  )
}

function isTagIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  return (
    isNonEmptyString(raw['tagKey']) &&
    isNonEmptyString(raw['tagPath']) &&
    raw['value'] !== undefined
  )
}

/** Validates that `value` is a well-formed discriminated `DurableWriteIntent`. */
export function isDurableWriteIntent(value: unknown): value is DurableWriteIntent {
  if (!isPlainRecord(value) || typeof value['kind'] !== 'string') {
    return false
  }
  switch (value['kind']) {
    case 'orchestration':
      return isOrchestrationIntent(value)
    case 'formService':
      return isFormServiceIntent(value)
    case 'moText':
      return isMoTextIntent(value)
    case 'moUpload':
      return isMoUploadIntent(value)
    case 'ube':
      return isUbeIntent(value)
    case 'print':
      return isPrintIntent(value)
    case 'tag':
      return isTagIntent(value)
    default:
      return isStudioIntent(value)
  }
}

/** Extracts the frozen `DurableWriteIntent` stored on a claimed attempt payload envelope (`{ intent }`). */
export function extractClaimedWriteIntent(payload: unknown): DurableWriteIntent | undefined {
  if (isPlainRecord(payload) && isDurableWriteIntent(payload['intent'])) {
    return payload['intent']
  }
  return undefined
}

function requireClient(
  transports: DurableWriteTransports,
  kind: DurableWriteIntent['kind'],
): OrchestrationClient {
  const client = transports.client ?? transports.e1?.client
  if (client === undefined) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${kind}" intent without an EnterpriseOne OrchestrationClient transport.`,
    )
  }
  return client
}

function verifyAndCopyUploadBytes(
  intent:
    | MediaObjectUploadWriteIntent
    | StudioImportStageWriteIntent
    | IgnitionProjectPushWriteIntent,
  rawBytes: Uint8Array | undefined,
): Uint8Array {
  const label = intent.kind === 'ignitionProjectPush' ? intent.projectName : intent.fileName
  if (!(rawBytes instanceof Uint8Array)) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${intent.kind}" intent for "${label}" without binary attachment bytes.`,
    )
  }
  const snapshot = new Uint8Array(rawBytes)
  if (
    snapshot.byteLength !== intent.byteLength ||
    stableBytesDigest(snapshot) !== intent.bytesDigest
  ) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${intent.kind}" intent for "${label}": attachment bytes do not match claimed digest.`,
    )
  }
  return snapshot
}

type PreparedStudioExecution =
  | (StudioImportStageWriteIntent & { transport: StudioImportTransport; base64: string })
  | (StudioImportCommitWriteIntent & { transport: StudioImportTransport })
  | (StudioDebugStepWriteIntent & { transport: StudioDebugStepTransport })
  | (StudioWorkflowActionWriteIntent & { transport: StudioWorkflowActionTransport })
  | (StudioLifecycleWriteIntent & { transport: StudioLifecycleTransport })
  | (StudioGitPullRequestWriteIntent & { transport: StudioGitPullRequestTransport })
  | (IgnitionProjectPushWriteIntent & {
      transport: IgnitionProjectPushTransport
      zipBytes: Uint8Array
    })

type PreparedIntentExecution =
  | PreparedStudioExecution
  | {
      readonly kind: 'orchestration'
      readonly intent: OrchestrationWriteIntent
      readonly client: OrchestrationClient
      readonly requireDispatchBarrier?: true | undefined
    }
  | {
      readonly kind: 'formService'
      readonly intent: FormServiceWriteIntent
      readonly client: OrchestrationClient
    }
  | {
      readonly kind: 'moText'
      readonly intent: MediaObjectTextWriteIntent
      readonly client: OrchestrationClient
    }
  | {
      readonly kind: 'moUpload'
      readonly intent: MediaObjectUploadWriteIntent
      readonly client: OrchestrationClient
      readonly uploadBytes: Uint8Array
    }
  | {
      readonly kind: 'ube'
      readonly intent: UbeSubmitWriteIntent
      readonly client: OrchestrationClient
    }
  | {
      readonly kind: 'print'
      readonly intent: LabelPrintWriteIntent
      readonly printer: LabelPrinterDriver
    }
  | {
      readonly kind: 'tag'
      readonly intent: TagWriteWriteIntent
      readonly tagBridge: StackTagBridge
    }

function isStudioWrite(intent: DurableWriteIntent): intent is StudioWriteIntent {
  return (
    intent.kind === 'studioImportStage' ||
    intent.kind === 'studioImportCommit' ||
    intent.kind === 'studioDebugStep' ||
    intent.kind === 'studioLifecycleWrite' ||
    intent.kind === 'studioWorkflowAction' ||
    intent.kind === 'studioGitPullRequest' ||
    intent.kind === 'ignitionProjectPush'
  )
}

function prepareIgnitionProjectPush(
  intent: IgnitionProjectPushWriteIntent,
  transport: IgnitionProjectPushTransport | undefined,
  mediaUploadBytes: Uint8Array | undefined,
): IgnitionProjectPushWriteIntent & {
  transport: IgnitionProjectPushTransport
  zipBytes: Uint8Array
} {
  if (!transport) {
    throw new JdeConfigurationError('Provide Ignition Gateway push details before sending.')
  }
  const cleanUrl = transport.gatewayUrl.trim().replace(/\/+$/, '')
  if (
    cleanUrl !== intent.gatewayUrl ||
    transport.projectName.trim() !== intent.projectName ||
    transport.allowInsecureHttp !== intent.allowInsecureHttp ||
    transport.verifyReadback !== intent.verifyReadback
  ) {
    throw new JdeConfigurationError(
      'Refusing to push Ignition project: request details do not match the claimed durable intent.',
    )
  }
  const zipBytes = verifyAndCopyUploadBytes(intent, mediaUploadBytes)
  return { ...intent, transport, zipBytes }
}

function prepareStudioGitPullRequest(
  intent: StudioGitPullRequestWriteIntent,
  transport: StudioGitPullRequestTransport | undefined,
): StudioGitPullRequestWriteIntent & { transport: StudioGitPullRequestTransport } {
  if (!transport) {
    throw new JdeConfigurationError('Provide Git pull request details before sending.')
  }
  const { input } = transport
  const actualApi = input.apiBaseUrl?.trim() || undefined
  if (
    input.provider !== intent.provider ||
    actualApi !== intent.apiBaseUrl ||
    input.repository.trim() !== intent.repository ||
    input.baseBranch.trim() !== intent.baseBranch ||
    input.headBranch.trim() !== intent.headBranch ||
    digestGitBundleFiles(input.files) !== intent.filesDigest
  ) {
    throw new JdeConfigurationError(
      'Refusing to open pull request: request details do not match the claimed durable intent.',
    )
  }
  return { ...intent, transport }
}

function prepareStudioIntent(
  intent: StudioWriteIntent,
  transports: DurableWriteTransports,
): PreparedStudioExecution {
  if (intent.kind === 'studioDebugStep') {
    const transport = transports.studioDebug
    if (!transport) {
      throw new JdeConfigurationError('Connect to Studio before debugging.')
    }
    return { ...intent, transport }
  }
  if (intent.kind === 'studioWorkflowAction') {
    const transport = transports.studioWorkflow
    if (!transport) {
      throw new JdeConfigurationError('Connect to Studio before updating a workflow.')
    }
    return { ...intent, transport }
  }
  if (intent.kind === 'studioLifecycleWrite') {
    const transport = transports.studioLifecycle
    if (!transport) {
      throw new JdeConfigurationError('Connect to Studio before changing this object.')
    }
    return { ...intent, transport }
  }
  if (intent.kind === 'studioGitPullRequest') {
    return prepareStudioGitPullRequest(intent, transports.studioGitPullRequest)
  }
  if (intent.kind === 'ignitionProjectPush') {
    return prepareIgnitionProjectPush(
      intent,
      transports.ignitionProjectPush,
      transports.mediaUploadBytes,
    )
  }
  const transport = transports.studioImport
  if (!transport) {
    throw new JdeConfigurationError('Connect to Studio before importing files.')
  }
  if (intent.kind === 'studioImportCommit') {
    return { ...intent, transport }
  }
  const base64 = bytesToBase64(verifyAndCopyUploadBytes(intent, transports.mediaUploadBytes))
  return { ...intent, transport, base64 }
}

function prepareIntentExecution(
  intent: DurableWriteIntent,
  transports: DurableWriteTransports,
): PreparedIntentExecution {
  if (isStudioWrite(intent)) {
    return prepareStudioIntent(intent, transports)
  }
  switch (intent.kind) {
    case 'orchestration':
      return {
        kind: 'orchestration',
        intent,
        client: requireClient(transports, intent.kind),
        ...(transports.requireDispatchBarrier === true ? { requireDispatchBarrier: true } : {}),
      }
    case 'formService':
      return { kind: 'formService', intent, client: requireClient(transports, intent.kind) }
    case 'moText':
      return { kind: 'moText', intent, client: requireClient(transports, intent.kind) }
    case 'ube':
      return { kind: 'ube', intent, client: requireClient(transports, intent.kind) }
    case 'moUpload':
      return {
        kind: 'moUpload',
        intent,
        client: requireClient(transports, intent.kind),
        uploadBytes: verifyAndCopyUploadBytes(intent, transports.mediaUploadBytes),
      }
    case 'print': {
      if (transports.printer === undefined) {
        throw new JdeConfigurationError(
          `Refusing to execute durable "print" intent for "${intent.request.label}" without a LabelPrinterDriver transport.`,
        )
      }
      return { kind: 'print', intent, printer: transports.printer }
    }
    case 'tag': {
      if (transports.tagBridge === undefined) {
        throw new JdeConfigurationError(
          `Refusing to execute durable "tag" intent for "${intent.tagPath}" without a StackTagBridge transport.`,
        )
      }
      return { kind: 'tag', intent, tagBridge: transports.tagBridge }
    }
    default:
      return assertNever(intent)
  }
}

function throwAuthorityDenied(
  check: Exclude<ClaimedAttemptAuthorityCheck, { readonly ok: true }>,
): never {
  if (check.reason === 'lease-lost') {
    throw new JdeError('rejected', {
      message: check.detail,
      status: 409,
      domainCode: 'LOCK_LOST',
      dispatch: 'not-sent',
      cause: check.cause,
    })
  }
  if (check.reason === 'aborted' || check.reason === 'not-admitted') {
    throw new JdeError('rejected', {
      message: check.detail,
      domainCode: check.reason === 'aborted' ? 'ABORTED' : 'SESSION_CHANGED',
      dispatch: 'not-sent',
      cause: check.cause,
    })
  }
  throw new JdeConfigurationError(check.detail, { cause: check.cause })
}

function assertExpectedOrchestration(
  intent: DurableWriteIntent,
  expectedOrchestration: string | undefined,
): void {
  if (expectedOrchestration === undefined) {
    return
  }
  if (
    (intent.kind === 'orchestration' || intent.kind === 'formService') &&
    intent.orchestration !== expectedOrchestration
  ) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${intent.kind}" intent: ClaimedAttempt is bound to orchestration "${intent.orchestration}", not "${expectedOrchestration}".`,
    )
  }
}

function buildHandoffDispatchOptions(
  attempt: ClaimedAttempt,
  client: OrchestrationClient,
  onHandoffCommitted: (() => void) | undefined,
  requireDispatchBarrier?: true,
): OrchestrationDispatchOptions | undefined {
  const commitHandoff = () => {
    const authority = checkClaimedAttemptAuthority(attempt)
    if (!authority.ok) {
      throwAuthorityDenied(authority)
    }
    if (!consumeClaimedAttempt(attempt)) {
      throw new JdeConfigurationError(
        'Refusing to execute durable write: ClaimedAttempt permit was already consumed or revoked.',
      )
    }
    onHandoffCommitted?.()
  }
  if (client.supportsDispatchBarrier === true || requireDispatchBarrier === true) {
    return {
      beforeSend: commitHandoff,
      mode: 'mutation',
      ...(attempt.fence !== undefined ? { fence: attempt.fence } : {}),
    }
  }
  // Custom minimal test doubles without async preparation execute synchronously right after consume.
  commitHandoff()
  return attempt.fence !== undefined ? { mode: 'mutation', fence: attempt.fence } : undefined
}

function consumeAttemptForDirectTransport(
  attempt: ClaimedAttempt,
  kind: 'print' | 'tag' | StudioWriteIntent['kind'],
  onHandoffCommitted: (() => void) | undefined,
): void {
  const authority = checkClaimedAttemptAuthority(attempt)
  if (!authority.ok) {
    throwAuthorityDenied(authority)
  }
  if (!consumeClaimedAttempt(attempt)) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${kind}" intent: ClaimedAttempt permit was already consumed or revoked.`,
    )
  }
  onHandoffCommitted?.()
}

function parsePrintReceipt(receipt: unknown): LabelPrintReceipt {
  if (isPlainRecord(receipt)) {
    const { acknowledged, detail } = receipt
    if (typeof acknowledged === 'boolean' && (detail === undefined || typeof detail === 'string')) {
      return { acknowledged, ...(detail !== undefined ? { detail } : {}) }
    }
  }
  throw new Error(
    'The printer returned an unreadable receipt. Check the printer before reprinting.',
  )
}

function confirmStudioWorkflowReceipt(
  receipt: StudioWorkflowActionReceipt,
  request: Omit<StudioWorkflowActionWriteIntent, 'kind' | 'environment'>,
): StudioWorkflowActionReceipt {
  const activeMismatch =
    receipt?.active !== undefined &&
    request.action !== 'create' &&
    receipt.active !== (request.action === 'activate')
  if (
    !isPlainRecord(receipt) ||
    receipt.action !== request.action ||
    receipt.processName !== request.processName ||
    receipt.version !== request.version ||
    (request.omwObjectName !== undefined &&
      receipt.omwObjectName !== undefined &&
      receipt.omwObjectName !== request.omwObjectName) ||
    activeMismatch
  ) {
    throw new OutcomeUnknownError(
      'Studio did not confirm the workflow action. Check JD Edwards before retrying.',
    )
  }
  return receipt
}

const LIFECYCLE_OPTS_IDX = new Map<StudioLifecycleAction, number>([
  ['saveAs', 0],
  ['deleteNote', 2],
  ['publish', 4],
])

async function dispatchStudioLifecycle(
  attempt: ClaimedAttempt,
  prepared: Extract<PreparedStudioExecution, { readonly kind: 'studioLifecycleWrite' }>,
  onHandoffCommitted: (() => void) | undefined,
): Promise<DurableWriteExecutionResult> {
  const { client, args } = prepared.transport
  const commit = () =>
    consumeAttemptForDirectTransport(attempt, 'studioLifecycleWrite', onHandoffCommitted)
  let dispatchArgs = args
  if (client.supportsDispatchBarrier === true) {
    const idx = LIFECYCLE_OPTS_IDX.get(prepared.action) ?? 3
    const next = Array.from({ length: Math.max(args.length, idx + 1) }, (_, i) => args[i])
    next[idx] = isPlainRecord(next[idx])
      ? { ...next[idx], beforeSend: commit }
      : { beforeSend: commit }
    dispatchArgs = next
  } else {
    commit()
  }
  const result: unknown = await Reflect.apply(
    client[lifecycleMethods[prepared.action]],
    client,
    dispatchArgs,
  )
  return { kind: prepared.kind, result }
}

async function dispatchStudioImportStage(
  prepared: Extract<PreparedStudioExecution, { readonly kind: 'studioImportStage' }>,
): Promise<DurableWriteExecutionResult> {
  const { fileName, uniqueId } = prepared
  const receipt = await prepared.transport.stageImportFile(fileName, uniqueId, prepared.base64)
  if (
    receipt.uniqueId !== uniqueId ||
    receipt.uploadComplete !== true ||
    !hasStudioFiles(receipt.fileList)
  ) {
    throw new OutcomeUnknownError(
      'Studio did not confirm the upload. Check JD Edwards before retrying.',
    )
  }
  return { kind: prepared.kind, receipt }
}

async function dispatchStudioImportCommit(
  prepared: Extract<PreparedStudioExecution, { readonly kind: 'studioImportCommit' }>,
): Promise<DurableWriteExecutionResult> {
  const { uniqueId, selectedFiles } = prepared
  const result = await prepared.transport.commitStagedImport(uniqueId, selectedFiles)
  const selected = new Set(selectedFiles)
  if (result.length !== selectedFiles.length || result.some((file) => !selected.delete(file))) {
    throw new OutcomeUnknownError(
      'Studio did not confirm the import. Check JD Edwards before retrying.',
    )
  }
  return { kind: prepared.kind, result }
}

async function dispatchStudioGitPullRequest(
  prepared: Extract<PreparedStudioExecution, { readonly kind: 'studioGitPullRequest' }>,
): Promise<DurableWriteExecutionResult> {
  const run = prepared.transport.opener ?? openGitPullRequest
  const result = await run(prepared.transport.input)
  if (
    !isPlainRecord(result) ||
    !isNonEmptyString(result['url']) ||
    typeof result['number'] !== 'number' ||
    !Number.isFinite(result['number'])
  ) {
    throw new OutcomeUnknownError(
      'Git provider did not confirm the pull request. Check the repository before retrying.',
    )
  }
  return { kind: prepared.kind, result }
}

async function dispatchIgnitionProjectPush(
  prepared: Extract<PreparedStudioExecution, { readonly kind: 'ignitionProjectPush' }>,
): Promise<DurableWriteExecutionResult> {
  const run = prepared.transport.pusher ?? pushIgnitionProjectToGateway
  const result = await run({
    gatewayUrl: prepared.gatewayUrl,
    apiToken: prepared.transport.apiToken,
    projectName: prepared.projectName,
    zipBytes: prepared.zipBytes,
    allowInsecureHttp: prepared.allowInsecureHttp,
    verifyReadback: prepared.verifyReadback,
    fetch: prepared.transport.fetch,
  })
  if (
    !isPlainRecord(result) ||
    !isNonEmptyString(result['gatewayUrl']) ||
    result['projectName'] !== prepared.projectName ||
    typeof result['statusCode'] !== 'number' ||
    !Number.isFinite(result['statusCode'])
  ) {
    throw new OutcomeUnknownError(
      'Ignition Gateway did not confirm the project push. Check the Gateway before retrying.',
    )
  }
  return { kind: prepared.kind, result }
}

async function dispatchStudioIntent(
  attempt: ClaimedAttempt,
  prepared: PreparedStudioExecution,
  onHandoffCommitted: (() => void) | undefined,
): Promise<DurableWriteExecutionResult> {
  if (prepared.kind === 'studioWorkflowAction') {
    const { kind: _kind, environment: _environment, transport, ...request } = prepared
    const commitHandoff = () =>
      consumeAttemptForDirectTransport(attempt, 'studioWorkflowAction', onHandoffCommitted)
    const dispatchReq =
      transport.supportsDispatchBarrier === true
        ? { ...request, beforeSend: commitHandoff }
        : (commitHandoff(), request)
    const receipt = confirmStudioWorkflowReceipt(
      await transport.dispatchWorkflowAction(dispatchReq),
      request,
    )
    return { kind: prepared.kind, receipt }
  }
  if (prepared.kind === 'studioLifecycleWrite') {
    return dispatchStudioLifecycle(attempt, prepared, onHandoffCommitted)
  }
  consumeAttemptForDirectTransport(attempt, prepared.kind, onHandoffCommitted)
  switch (prepared.kind) {
    case 'studioImportStage':
      return dispatchStudioImportStage(prepared)
    case 'studioImportCommit':
      return dispatchStudioImportCommit(prepared)
    case 'studioDebugStep':
      return { kind: prepared.kind, reply: await prepared.transport.dispatchStep(prepared.action) }
    case 'studioGitPullRequest':
      return dispatchStudioGitPullRequest(prepared)
    case 'ignitionProjectPush':
      return dispatchIgnitionProjectPush(prepared)
    default:
      return assertNever(prepared)
  }
}

async function dispatchOrchestrationIntent(
  attempt: ClaimedAttempt,
  prepared: Extract<PreparedIntentExecution, { readonly kind: 'orchestration' }>,
  onHandoffCommitted: (() => void) | undefined,
): Promise<DurableWriteExecutionResult> {
  let committed = false
  const dispatchOptions = buildHandoffDispatchOptions(
    attempt,
    prepared.client,
    () => {
      committed = true
      onHandoffCommitted?.()
    },
    prepared.requireDispatchBarrier,
  )
  const reply = await (dispatchOptions !== undefined
    ? prepared.client.invoke(
        prepared.intent.orchestration,
        prepared.intent.payload,
        dispatchOptions,
      )
    : prepared.client.invoke(prepared.intent.orchestration, prepared.intent.payload))
  if (prepared.requireDispatchBarrier === true && !committed) {
    throw new OutcomeUnknownError(
      'The connection did not confirm dispatch. Check EnterpriseOne before running again.',
    )
  }
  return { kind: 'orchestration', reply, payload: prepared.intent.payload }
}

async function dispatchPreparedIntent(
  attempt: ClaimedAttempt,
  prepared: PreparedIntentExecution,
  onHandoffCommitted: (() => void) | undefined,
): Promise<DurableWriteExecutionResult> {
  if ('transport' in prepared) {
    return dispatchStudioIntent(attempt, prepared, onHandoffCommitted)
  }
  switch (prepared.kind) {
    case 'orchestration':
      return dispatchOrchestrationIntent(attempt, prepared, onHandoffCommitted)
    case 'formService': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const result = await callAisFormService(
        prepared.client,
        prepared.intent.request,
        dispatchOptions,
      )
      return { kind: 'formService', result }
    }
    case 'moText': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const reply = await addMediaObjectText(
        prepared.client,
        prepared.intent.moStructure,
        prepared.intent.moKey,
        prepared.intent.inputText,
        dispatchOptions,
      )
      return { kind: 'moText', reply }
    }
    case 'moUpload': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const result = await uploadMediaObjectFile(
        prepared.client,
        {
          moStructure: prepared.intent.moStructure,
          moKey: prepared.intent.moKey,
          fileName: prepared.intent.fileName,
          mimeType: prepared.intent.mimeType,
          bytes: prepared.uploadBytes,
        },
        dispatchOptions,
      )
      return { kind: 'moUpload', result }
    }
    case 'ube': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const result = await submitUbeReport(
        prepared.client,
        prepared.intent.request,
        dispatchOptions,
      )
      return { kind: 'ube', result }
    }
    case 'print': {
      consumeAttemptForDirectTransport(attempt, 'print', onHandoffCommitted)
      const receipt: unknown = await prepared.printer.printZpl(prepared.intent.request)
      return { kind: 'print', receipt: parsePrintReceipt(receipt) }
    }
    case 'tag': {
      consumeAttemptForDirectTransport(attempt, 'tag', onHandoffCommitted)
      const raw = await prepared.tagBridge.writeTag(prepared.intent.tagKey, prepared.intent.value, {
        scopeKey: attempt.scopeKey,
        attemptId: attempt.attemptId,
      })
      const result: TagWriteResult = isTagWriteResult(raw)
        ? raw
        : {
            status: 'uncertain',
            message: 'PLC tag bridge did not report a Gateway result for this write.',
          }
      return { kind: 'tag', result }
    }
    default:
      return assertNever(prepared)
  }
}

/**
 * Executes the frozen `DurableWriteIntent` bound inside a live `ClaimedAttempt` permit through
 * the single exhaustive transport switch. Checks live dispatch authority (`!signal.aborted && admit()`)
 * before preparation and atomically consumes the single-use permit synchronously at the transport
 * handoff boundary, threading `attempt.fence` explicitly. Rejects forged, revoked, consumed,
 * stale, lease-lost, missing-intent, wrong-kind, or digest-mismatched calls with `dispatch: 'not-sent'`
 * and zero transport calls.
 */
function describeStudioIntentTarget(intent: StudioWriteIntent): string {
  switch (intent.kind) {
    case 'studioImportStage':
      return intent.fileName
    case 'studioImportCommit':
      return intent.uniqueId
    case 'studioDebugStep':
    case 'studioLifecycleWrite':
      return intent.omwObjectName
    case 'studioWorkflowAction':
      return intent.processName
    case 'studioGitPullRequest':
      return `${intent.repository} (${intent.headBranch})`
    case 'ignitionProjectPush':
      return intent.projectName
    default:
      return assertNever(intent)
  }
}

function describeIntentTarget(intent: DurableWriteIntent): string {
  if (isStudioWrite(intent)) {
    return describeStudioIntentTarget(intent)
  }
  switch (intent.kind) {
    case 'orchestration':
    case 'formService':
      return intent.orchestration
    case 'moText':
      return `${intent.moStructure} note`
    case 'moUpload':
      return intent.fileName
    case 'ube':
      return intent.request.reportName
    case 'print':
      return intent.request.label
    case 'tag':
      return intent.tagPath
    default:
      return assertNever(intent)
  }
}

function boundIntentPayloadFields(intent: DurableWriteIntent): {
  readonly canonicalPayload: unknown
} {
  if (intent.kind === 'orchestration') {
    return { canonicalPayload: intent.payload }
  }
  if (intent.kind === 'formService') {
    return { canonicalPayload: intent.request }
  }
  return { canonicalPayload: intent }
}

function verifyLiveIntentCommitment(
  intent: DurableWriteIntent,
  transports: DurableWriteTransports,
): void {
  if (transports.commitment === undefined) {
    return
  }
  if (transports.currentAuthority === undefined) {
    throw new JdeConfigurationError(
      'Refusing write dispatch: currentAuthority is required when verifying an EffectCommitment.',
      { domainCode: 'COMMITMENT_MISMATCH' },
    )
  }
  const boundAuthority: EffectCommitmentAuthority = {
    ...transports.currentAuthority,
    ...(transports.e1 !== undefined
      ? {
          userId: transports.e1.user.userId,
          environment: transports.e1.user.environment ?? '',
          ...(transports.e1.targetIdentity !== undefined
            ? { targetIdentity: transports.e1.targetIdentity }
            : {}),
        }
      : {}),
    destination: describeIntentTarget(intent),
    ...boundIntentPayloadFields(intent),
  }
  verifyEffectCommitment(transports.commitment, transports.currentAuthority)
  verifyEffectCommitment(transports.commitment, boundAuthority)
}

function assertIntentTransportGuards(
  intent: DurableWriteIntent,
  transports: DurableWriteTransports,
): void {
  if (isReadOnlyHost(transports.e1) || isReadOnlyHost(transports.client)) {
    throw new JdeConfigurationError(
      `Refusing write dispatch for "${describeIntentTarget(intent)}": ReadOnlyHost membrane cannot execute state-changing intents.`,
      { domainCode: 'EFFECT_MODE_BLOCKED' },
    )
  }
  if (transports.effectMode !== undefined) {
    assertWritePermittedEffectMode(
      transports.effectMode,
      intent.kind,
      describeIntentTarget(intent),
      undefined,
      isOfflineMockEnterpriseOne(transports.e1 ?? transports.client),
    )
  }
  if (transports.destinationPolicy !== undefined) {
    assertDestinationAllowsWrite(
      transports.e1?.user.environment ?? transports.currentAuthority?.environment,
      transports.destinationPolicy,
      describeIntentTarget(intent),
    )
  }
  verifyLiveIntentCommitment(intent, transports)
}

export async function executeIntent(
  attempt: ClaimedAttempt,
  transports: DurableWriteTransports,
): Promise<DurableWriteExecutionResult> {
  const initialAuthority = checkClaimedAttemptAuthority(attempt)
  if (!initialAuthority.ok) {
    throwAuthorityDenied(initialAuthority)
  }
  const intent = extractClaimedWriteIntent(attempt.payload)
  if (intent === undefined) {
    throw new JdeConfigurationError(
      'Refusing to execute durable write: ClaimedAttempt payload is missing a valid frozen { intent } DurableWriteIntent.',
    )
  }
  assertIntentTransportGuards(intent, transports)
  if (transports.expectedKind !== undefined && intent.kind !== transports.expectedKind) {
    throw new JdeConfigurationError(
      `Refusing to execute durable write: ClaimedAttempt is bound to "${intent.kind}", not "${transports.expectedKind}".`,
    )
  }
  assertExpectedOrchestration(intent, transports.expectedOrchestration)
  const prepared = prepareIntentExecution(intent, transports)
  return dispatchPreparedIntent(attempt, prepared, () => {
    verifyLiveIntentCommitment(intent, transports)
    transports.onHandoffCommitted?.()
  })
}

function unconfirmedStudioError(cause: unknown): OutcomeUnknownError {
  const reason = cause instanceof Error ? ` ${cause.message}` : ''
  return new OutcomeUnknownError(
    `Studio did not confirm the outcome. Check JD Edwards before retrying.${reason}`,
    { cause },
  )
}

/** A settled receipt that was never cleared must not lock a scope the caller reuses. */
async function settledRevision(store: JournalStore, scopeKey: string): Promise<string | undefined> {
  const record = await store.read(scopeKey)
  const settled = record?.status === 'confirmed' || record?.status === 'rejected'
  return settled ? record.revision : undefined
}

/** Use a canonical `studioScopeKey()` and persistent CAS `journalStore`; never falls back to memory. */
export async function runStudioDurableIntent(options: {
  readonly scopeKey: string
  readonly intent: StudioWriteIntent
  readonly transports: DurableWriteTransports
  readonly journalStore?: JournalStore | undefined
  readonly admit?: (() => boolean) | undefined
  readonly releaseOnTerminal?: boolean | undefined
}): Promise<DurableWriteExecutionResult> {
  const { scopeKey, transports, admit } = options
  const intent = compileStudioIntent(options.intent)
  if (!isStudioWrite(intent)) {
    throw new JdeConfigurationError('Select a Studio import, debug, workflow, or lifecycle action.')
  }
  const store = resolveStudioDurableJournalStore(options.journalStore)
  if (store === undefined) {
    throw new JdeConfigurationError(
      'Durable browser storage is unavailable for Studio writes. Enable site storage or provide a persistent journalStore. Nothing was sent to JD Edwards.',
    )
  }
  await assertNoTransitionStudioClaim(store, scopeKey)
  const result = await runDurableEffect({
    store,
    allowBestEffortMutations: false,
    terminal:
      options.journalStore === undefined || options.releaseOnTerminal === true
        ? 'release'
        : 'retain',
    scopeKey,
    expectedRevision: options.releaseOnTerminal
      ? await settledRevision(store, scopeKey)
      : undefined,
    payload: { intent },
    admit,
    async dispatch(attempt) {
      try {
        const output = await executeIntent(attempt, transports)
        return { outcome: 'confirmed', output }
      } catch (error) {
        if (
          hasNotSentEvidence(error) ||
          transports.studioLifecycle?.isNotSent(error) === true ||
          (isJdeError(error) && error.code === 'rejected')
        ) {
          return {
            outcome: 'rejected',
            dispatch: isJdeError(error) ? error.dispatch : 'not-sent',
            error,
          }
        }
        return { outcome: 'uncertain', error }
      }
    },
  })
  switch (result.outcome) {
    case 'confirmed':
      return result.output
    case 'rejected':
      throw (
        result.error ??
        new JdeError('rejected', { dispatch: result.dispatch, message: result.message })
      )
    case 'uncertain':
      throw isOutcomeUnknownError(result.error)
        ? result.error
        : unconfirmedStudioError(result.error)
    default:
      return assertNever(result)
  }
}
