import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  buildStackTrustManifest,
  parseStackTrustManifestScript,
  readStackTrustManifestGlobal,
  renderStackTrustManifestScript,
  stringifyStackTrustManifest,
  TRUST_MANIFEST_GLOBAL,
  trustManifestToVerifyOptions,
  type EnterpriseOne,
  type OrchestrationClient,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  buildPromotionPlan,
  createMemoryStackRuntimeEnv,
  createStackMutationJournalStore,
  DEFAULT_ENVIRONMENT_PROFILES,
  DEFAULT_STACK_CATALOG_CONFIG,
  generateEd25519SigningKeyPair,
  HELD_ORDERS_STACK,
  loadJdeStackRevision,
  publishJdeStackSpec,
  resolveHostTrustPolicy,
  verifySignedStackEnvelope,
  type EnvironmentProfile,
  type PublishStackOptions,
  type StackSigningConfig,
  type StackSpec,
  type VerifyStackEnvelopeOptions,
} from '@tamesystems/rondo-stacks/core'

import { describeCell, enumerateContractCells, type ContractCell, type HostTarget } from './axes.ts'
import {
  evaluateContractMatrix,
  PRODUCER_IDS,
  type BootWiringObservation,
  type CellEmissionObservation,
  type CellObservation,
  type ContractCheckResult,
  type ContractObservation,
  type ProducerId,
  type RefusalProbeObservation,
} from './evaluator.ts'
import {
  classifyStackEmission,
  makeLegacyHmacEnvelope,
  makeUnverifiedV2Envelope,
  type ClassifiedEmission,
  type EmittedEnvelopeFormat,
} from './formats.ts'

const CONTRACT_SPEC: StackSpec = {
  ...HELD_ORDERS_STACK,
  meta: { ...HELD_ORDERS_STACK.meta, targets: ['e1', 'android', 'ignition'] },
}
const CONTRACT_VERSION = '1.0.0'
// Mirrors the Studio signing-pins flow: a generated Ed25519 key pair whose public key is pinned
// under the operator-entered key ID and packaged with allowed JDE environments.
const CONTRACT_SIGNING_KEYS = generateEd25519SigningKeyPair()
const CONTRACT_KEY_ID = 'pd-key-2026'
const CLASSIC_PAGE_BOOT = 'apps/player/app/main.tsx'
const CLASSIC_PAGE_TRUST = 'apps/player/app/player/trust.ts'
const IGNITION_HOST = 'packages/rondo-ignition-web/src/IgnitionStackHost.tsx'
const IGNITION_RUNTIME_ENV = 'packages/rondo-ignition-web/src/runtime-env.ts'
const ANDROID_MDM_CONFIG = 'apps/player-android/src/config/mdm-config.ts'
const ANDROID_CATALOG = 'apps/player-android/src/catalog.ts'
const STUDIO_QUICK_PUBLISH = 'apps/studio/app/stacks/quick-publish.ts'

export interface LiveContractCheckOptions {
  /** Returns a fresh, stateful catalog/F00165 backend for one producer capture. */
  readonly createCatalogClient: () => OrchestrationClient
}

let publishSequence = 0
const manifestCache = new Map<string, StackTrustManifest>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function lineAtOffset(source: string, offset: number): number {
  if (offset < 0) {
    return 0
  }
  let line = 1
  for (let i = 0; i < offset; i += 1) {
    if (source[i] === '\n') {
      line += 1
    }
  }
  return line
}

function readSource(rootDir: string, relativePath: string): string | undefined {
  try {
    return readFileSync(resolve(rootDir, relativePath), 'utf8')
  } catch {
    return undefined
  }
}

async function importWorkspaceModule<T>(rootDir: string, relativePath: string): Promise<T> {
  const url = pathToFileURL(resolve(rootDir, relativePath)).href
  const loaded: unknown = await import(url)
  return loaded as T
}

interface AndroidManagedConfigParseResult {
  readonly trustManifest?: StackTrustManifest | undefined
  readonly trustManifestError?: string | undefined
}

interface AndroidMdmConfigModule {
  readonly parseAndroidManagedConfig: (raw: unknown) => AndroidManagedConfigParseResult
}

interface AndroidCatalogResultShape {
  readonly stacks: readonly StackSpec[]
  readonly warning?: string | undefined
}

type AndroidCatalogTrustLoadShape =
  | { readonly status: 'refused'; readonly error: string }
  | {
      readonly status: 'loaded'
      readonly result: AndroidCatalogResultShape
      readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
    }

interface AndroidCatalogModule {
  readonly loadAndroidJdeCatalogWithTrust: (
    enterpriseOne: EnterpriseOne,
    options?: {
      readonly config?: typeof DEFAULT_STACK_CATALOG_CONFIG | undefined
      readonly deviceId?: string | undefined
      readonly manifest?: StackTrustManifest | undefined
      readonly manifestError?: string | undefined
    },
  ) => Promise<AndroidCatalogTrustLoadShape>
}

interface StudioQuickPublishFormShape {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly targetEnv: 'JDV920' | 'JPY920' | 'JPD920'
  readonly publishStatus: 'published' | 'draft'
  readonly category: string
  readonly role: string
  readonly version: string
  readonly notes: string
  readonly orchName: string
  readonly signingKeyId: string
  readonly signingPrivateKeyHex: string
  readonly reviewedLiveText: string | null
  readonly journalStore: NonNullable<PublishStackOptions['journalStore']>
  readonly admit: () => boolean
}

interface StudioQuickPublishOptionsShape {
  readonly signing?: StackSigningConfig | undefined
}

interface StudioQuickPublishResultShape {
  readonly status: 'success' | 'failure' | 'unknown'
  readonly message: string
}

interface StudioQuickPublishModule {
  readonly buildStudioQuickPublishOptions: (
    input: StudioQuickPublishFormShape,
  ) => StudioQuickPublishOptionsShape
  readonly publishStudioQuickStack: (
    input: StudioQuickPublishFormShape,
  ) => Promise<StudioQuickPublishResultShape>
}

export interface StudioPublishSigningObservation {
  readonly sourcePath: string
  readonly line: number
  readonly signsEnvelope: boolean
  readonly detail: string
}

function studioTargetEnv(profile: EnvironmentProfile): 'JDV920' | 'JPY920' | 'JPD920' {
  const environment = profile.jdeEnvironment
  if (environment === 'JDV920' || environment === 'JPY920' || environment === 'JPD920') {
    return environment
  }
  throw new Error(`Unsupported Studio promotion environment "${environment}" in contract matrix.`)
}

function createContractJournalStore(
  env: ReturnType<typeof createMemoryStackRuntimeEnv>,
): NonNullable<PublishStackOptions['journalStore']> {
  // Mirrors the strict IndexedDB journal Studio passes from resolveStudioCatalogJournal().
  return { ...createStackMutationJournalStore(env), durability: 'strict' }
}

function studioQuickPublishForm(input: {
  readonly client: OrchestrationClient
  readonly targetEnv: 'JDV920' | 'JPY920' | 'JPD920'
  readonly reviewedLiveText: string | null
  readonly env: ReturnType<typeof createMemoryStackRuntimeEnv>
}): StudioQuickPublishFormShape {
  const enterpriseOne: EnterpriseOne = {
    user: { userId: 'CONTRACTS_CHECK', environment: input.targetEnv, role: '*ALL' },
    client: input.client,
  }
  return {
    spec: CONTRACT_SPEC,
    enterpriseOne,
    targetEnv: input.targetEnv,
    publishStatus: 'published',
    category: 'Operations',
    role: '*ALL',
    version: CONTRACT_VERSION,
    notes: '',
    orchName: DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration ?? 'E1STACKS_ORCH_PUBLISH',
    signingKeyId: CONTRACT_KEY_ID,
    signingPrivateKeyHex: CONTRACT_SIGNING_KEYS.privateKeyHex,
    reviewedLiveText: input.reviewedLiveText,
    journalStore: createContractJournalStore(input.env),
    admit: () => true,
  }
}

/**
 * Calls the real Studio Quick Publish helper with the operator-entered signing key pair and
 * observes whether the publish options handed to publishJdeStackSpec carry Ed25519 signing.
 */
export async function observeStudioPublishSigning(
  rootDir = process.cwd(),
): Promise<StudioPublishSigningObservation> {
  try {
    const quickPublish = await importWorkspaceModule<StudioQuickPublishModule>(
      rootDir,
      STUDIO_QUICK_PUBLISH,
    )
    const env = createMemoryStackRuntimeEnv('contracts-check-studio-probe')
    const options = quickPublish.buildStudioQuickPublishOptions(
      studioQuickPublishForm({
        client: { invoke: async () => ({}) },
        targetEnv: 'JPD920',
        reviewedLiveText: null,
        env,
      }),
    )
    const signsEnvelope = options.signing !== undefined
    return {
      sourcePath: STUDIO_QUICK_PUBLISH,
      line: 0,
      signsEnvelope,
      detail: signsEnvelope
        ? `Studio Quick Publish helper at ${STUDIO_QUICK_PUBLISH} passes the operator Ed25519 signing key into publishJdeStackSpec`
        : `Studio Quick Publish helper at ${STUDIO_QUICK_PUBLISH} omits signing from publishJdeStackSpec options`,
    }
  } catch (caught: unknown) {
    return {
      sourcePath: STUDIO_QUICK_PUBLISH,
      line: 0,
      signsEnvelope: false,
      detail: `could not exercise Studio Quick Publish helper at ${STUDIO_QUICK_PUBLISH}: ${errorMessage(caught)}`,
    }
  }
}

function observeClassicPageWiring(rootDir: string): BootWiringObservation {
  const source = readSource(rootDir, CLASSIC_PAGE_BOOT)
  const trustSource = readSource(rootDir, CLASSIC_PAGE_TRUST)
  if (source === undefined) {
    return {
      hostTarget: 'classic-page',
      sourcePath: CLASSIC_PAGE_BOOT,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: 'source file is missing',
    }
  }
  if (trustSource === undefined) {
    return {
      hostTarget: 'classic-page',
      sourcePath: CLASSIC_PAGE_TRUST,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: 'trust boot module is missing',
    }
  }
  const tagStart = source.indexOf('<StackPlayerApp')
  if (tagStart < 0) {
    return {
      hostTarget: 'classic-page',
      sourcePath: CLASSIC_PAGE_BOOT,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: 'could not locate <StackPlayerApp render call',
    }
  }
  const tagEnd = source.indexOf('>', tagStart)
  const tagText = source.slice(tagStart, tagEnd < 0 ? tagStart + 200 : tagEnd + 1)
  const readsTrustConfig = /readPlayerTrustConfiguration\s*\(/.test(source)
  const passesVerifyOptions = /\bverifyOptions\s*=/.test(tagText)
  const readsTrustManifest = /readStackTrustManifestGlobal\s*\(/.test(trustSource)
  const mapsTrustManifest = /trustManifestToVerifyOptions\s*\(/.test(trustSource)
  const hasPinnedTrustWiring =
    readsTrustConfig && passesVerifyOptions && readsTrustManifest && mapsTrustManifest
  return {
    hostTarget: 'classic-page',
    sourcePath: CLASSIC_PAGE_BOOT,
    line: lineAtOffset(source, tagStart),
    hasPinnedTrustWiring,
    detail: hasPinnedTrustWiring
      ? 'readPlayerTrustConfiguration reads readStackTrustManifestGlobal/trustManifestToVerifyOptions and passes verifyOptions to <StackPlayerApp>'
      : 'main.tsx/trust.ts do not read the embedded trust manifest and pass verifyOptions to <StackPlayerApp>',
  }
}

function observeIgnitionWiring(rootDir: string): BootWiringObservation {
  const source = readSource(rootDir, IGNITION_HOST)
  const runtimeSource = readSource(rootDir, IGNITION_RUNTIME_ENV)
  if (source === undefined) {
    return {
      hostTarget: 'ignition-web',
      sourcePath: IGNITION_HOST,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: 'source file is missing',
    }
  }
  if (runtimeSource === undefined) {
    return {
      hostTarget: 'ignition-web',
      sourcePath: IGNITION_RUNTIME_ENV,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: 'runtime-env trust loader is missing',
    }
  }
  const loadMatch = /loadIgnitionTrustConfig\s*\(/.exec(source)
  const controllerStart = source.indexOf('createStackHostController(')
  const controllerArgs =
    controllerStart < 0 ? '' : source.slice(controllerStart, controllerStart + 800)
  const passesVerifyOptions =
    controllerStart >= 0 &&
    /createStackHostController\s*\(\s*\{[\s\S]*?\bverifyOptions\b/.test(controllerArgs)
  const parsesGatewayManifest = /parseStackTrustManifest\s*\(/.test(runtimeSource)
  const mapsGatewayManifest = /trustManifestToVerifyOptions\s*\(/.test(runtimeSource)
  const hasPinnedTrustWiring =
    loadMatch !== null && passesVerifyOptions && parsesGatewayManifest && mapsGatewayManifest
  return {
    hostTarget: 'ignition-web',
    sourcePath: IGNITION_HOST,
    line: loadMatch === null ? 0 : lineAtOffset(source, loadMatch.index),
    hasPinnedTrustWiring,
    detail: hasPinnedTrustWiring
      ? 'loads Gateway trust.json via loadIgnitionTrustConfig and passes verifyOptions into createStackHostController'
      : 'Ignition host does not load Gateway trust manifest and thread verifyOptions into createStackHostController',
  }
}

function probeCatalogBrowseReply(
  form: string,
  rowset: readonly Readonly<Record<string, unknown>>[],
): unknown {
  return {
    ServiceRequest1: {
      [form]: {
        data: {
          gridData: {
            rowset,
          },
        },
      },
    },
  }
}

async function observeAndroidBootWiring(rootDir: string): Promise<BootWiringObservation> {
  try {
    const mdmConfig = await importWorkspaceModule<AndroidMdmConfigModule>(
      rootDir,
      ANDROID_MDM_CONFIG,
    )
    const catalog = await importWorkspaceModule<AndroidCatalogModule>(rootDir, ANDROID_CATALOG)
    const manifestResult = buildStackTrustManifest({
      publicKeys: { [CONTRACT_KEY_ID]: CONTRACT_SIGNING_KEYS.publicKeyHex },
      allowedEnvironments: ['JPD920'],
    })
    if (!manifestResult.ok) {
      throw new Error(`Contract trust manifest failed validation: ${manifestResult.error}`)
    }
    const parsedConfig = mdmConfig.parseAndroidManagedConfig({
      trustManifest: stringifyStackTrustManifest(manifestResult.manifest),
    })
    const probeClient: OrchestrationClient = {
      supportsDispatchBarrier: true,
      invoke: async (orchestration) => {
        if (orchestration === DEFAULT_STACK_CATALOG_CONFIG.userRolesOrchestration) {
          return probeCatalogBrowseReply(DEFAULT_STACK_CATALOG_CONFIG.userRolesForm, [
            { F95921_FRROLE: '*ALL' },
          ])
        }
        if (orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
          return probeCatalogBrowseReply(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [])
        }
        return {}
      },
    }
    const load = await catalog.loadAndroidJdeCatalogWithTrust(
      {
        user: { userId: 'CONTRACTS_CHECK', environment: 'JPD920', role: '*ALL' },
        client: probeClient,
      },
      {
        ...(parsedConfig.trustManifest !== undefined
          ? { manifest: parsedConfig.trustManifest }
          : {}),
        ...(parsedConfig.trustManifestError !== undefined
          ? { manifestError: parsedConfig.trustManifestError }
          : {}),
      },
    )
    if (load.status === 'refused') {
      return {
        hostTarget: 'android',
        sourcePath: ANDROID_CATALOG,
        line: 0,
        hasPinnedTrustWiring: false,
        detail: `Android managed config trust path refused a valid JPD920 manifest: ${load.error}`,
      }
    }
    const warning = load.result.warning
    const hasPinnedTrustWiring =
      warning === undefined && parsedConfig.trustManifestError === undefined
    return {
      hostTarget: 'android',
      sourcePath: ANDROID_CATALOG,
      line: 0,
      hasPinnedTrustWiring,
      detail: hasPinnedTrustWiring
        ? 'parsed the embedded managed-config manifest and loaded the Android catalog with pinned Ed25519 verifyOptions'
        : `Android managed config trust path did not load cleanly: ${warning ?? parsedConfig.trustManifestError ?? 'unknown error'}`,
    }
  } catch (caught: unknown) {
    return {
      hostTarget: 'android',
      sourcePath: ANDROID_CATALOG,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: `could not exercise the real Android trust boot path: ${errorMessage(caught)}`,
    }
  }
}

export async function observeBootWiring(
  rootDir = process.cwd(),
): Promise<readonly BootWiringObservation[]> {
  return [
    observeClassicPageWiring(rootDir),
    observeIgnitionWiring(rootDir),
    await observeAndroidBootWiring(rootDir),
  ]
}

function environmentProfileFor(cell: ContractCell): EnvironmentProfile {
  const profile = DEFAULT_ENVIRONMENT_PROFILES.find(
    (candidate) => candidate.id === cell.environment.stage,
  )
  if (profile === undefined) {
    throw new Error(`Missing DEFAULT_ENVIRONMENT_PROFILES entry for ${cell.environment.stage}.`)
  }
  return profile
}

function extractSpecJsonFromPayload(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload['inputs'])) {
    throw new Error('Publish orchestration payload did not contain an inputs[] tuple list.')
  }
  for (const tuple of payload['inputs']) {
    if (isRecord(tuple) && tuple['name'] === 'SPEC_JSON' && typeof tuple['value'] === 'string') {
      return tuple['value']
    }
  }
  throw new Error('Publish orchestration payload did not contain a SPEC_JSON input.')
}

function trustManifestForCell(cell: ContractCell): StackTrustManifest {
  const environment = cell.environment.jdeEnvironment
  const cached = manifestCache.get(environment)
  if (cached !== undefined) {
    return cached
  }
  const parsed = buildStackTrustManifest({
    publicKeys: { [CONTRACT_KEY_ID]: CONTRACT_SIGNING_KEYS.publicKeyHex },
    allowedEnvironments: [environment],
  })
  if (!parsed.ok) {
    throw new Error(`Contract trust manifest failed validation: ${parsed.error}`)
  }
  manifestCache.set(environment, parsed.manifest)
  return parsed.manifest
}

/** Reads the pins back through the packaged trust-manifest.js script and the Player boot global. */
function pinnedVerifyOptionsForCell(
  cell: ContractCell,
): ReturnType<typeof trustManifestToVerifyOptions> {
  const manifest = trustManifestForCell(cell)
  const script = renderStackTrustManifestScript(manifest)
  const parsedScript = parseStackTrustManifestScript(script)
  if (!parsedScript.ok) {
    throw new Error(`Rendered trust-manifest.js did not parse: ${parsedScript.error}`)
  }
  const rawJson = stringifyStackTrustManifest(parsedScript.manifest)
  const bootRead = readStackTrustManifestGlobal({ [TRUST_MANIFEST_GLOBAL]: rawJson })
  if (bootRead.status !== 'ok') {
    throw new Error(
      bootRead.status === 'invalid'
        ? `Trust manifest boot read failed: ${bootRead.error}`
        : 'Trust manifest boot global was absent after rendering trust-manifest.js.',
    )
  }
  return trustManifestToVerifyOptions(bootRead.manifest)
}

interface CapturedProducer {
  readonly serialized?: string | undefined
  readonly emission?: ClassifiedEmission | undefined
  readonly catalogClient?: OrchestrationClient | undefined
}

function signingForProducer(
  cell: ContractCell,
  profile: EnvironmentProfile,
): StackSigningConfig | undefined {
  // Studio requires Ed25519 signing in production and signs pinned-trust promotions through the
  // generated key pair whose public key is pinned via signing-pins (keyId + public key hex).
  if (!profile.requireSignature && cell.trustConfig !== 'pinned-ed25519') {
    return undefined
  }
  return { privateKeyHex: CONTRACT_SIGNING_KEYS.privateKeyHex, keyId: CONTRACT_KEY_ID }
}

function captureStudioPromotion(options: {
  readonly profile: EnvironmentProfile
  readonly signing: StackSigningConfig | undefined
  readonly reviewedLiveText: string | null
  readonly env: ReturnType<typeof createMemoryStackRuntimeEnv>
}): PublishStackOptions {
  return {
    category: 'Operations',
    role: '*ALL',
    version: CONTRACT_VERSION,
    environment: options.profile.jdeEnvironment,
    status: 'published',
    notes: 'contracts-check',
    reviewedLiveText: options.reviewedLiveText,
    env: options.env,
    ...(options.signing === undefined ? {} : { signing: options.signing }),
  }
}

async function capturePublish(options: {
  readonly rootDir: string
  readonly cell: ContractCell
  readonly producer: ProducerId
  readonly studioPublish: StudioPublishSigningObservation
  readonly createCatalogClient: () => OrchestrationClient
}): Promise<CapturedProducer> {
  const profile = environmentProfileFor(options.cell)
  const signing = signingForProducer(options.cell, profile)
  if (options.producer === 'studio-promotion') {
    const plan = await buildPromotionPlan({
      spec: CONTRACT_SPEC,
      targetProfile: profile,
      version: CONTRACT_VERSION,
      releaseNotes: 'contracts-check',
      signedBy: 'CONTRACTS_CHECK',
      ...(signing === undefined ? {} : { signing }),
    })
    if (!plan.ready) {
      return {}
    }
  }
  const catalogClient = options.createCatalogClient()
  const reviewed = await loadJdeStackRevision(
    catalogClient,
    CONTRACT_SPEC.meta.id,
    DEFAULT_STACK_CATALOG_CONFIG,
    { ...resolveHostTrustPolicy(profile.jdeEnvironment), requireSignature: false },
  )
  const reviewedLiveText = reviewed.rawText
  let capturedSpec: string | undefined
  const client: OrchestrationClient = {
    supportsDispatchBarrier: true,
    invoke: async (orchestration, payload, dispatchOptions) => {
      if (orchestration === 'E1STACKS_ORCH_PUBLISH') {
        capturedSpec = extractSpecJsonFromPayload(payload)
      }
      return catalogClient.invoke(orchestration, payload, dispatchOptions)
    },
  }
  publishSequence += 1
  const env = createMemoryStackRuntimeEnv(`contracts-check-${publishSequence}`)
  if (options.producer === 'studio-promotion') {
    const publishOptions = captureStudioPromotion({
      profile,
      signing,
      reviewedLiveText,
      env,
    })
    const result = await publishJdeStackSpec(client, CONTRACT_SPEC, publishOptions)
    if (result.status !== 'success' || capturedSpec === undefined) {
      throw new Error(
        `Producer ${options.producer} failed for ${describeCell(options.cell)}: ${result.message}`,
      )
    }
    return {
      serialized: capturedSpec,
      emission: classifyStackEmission(capturedSpec),
      catalogClient,
    }
  }
  const quickPublish = await importWorkspaceModule<StudioQuickPublishModule>(
    options.rootDir,
    STUDIO_QUICK_PUBLISH,
  )
  const form = studioQuickPublishForm({
    client,
    targetEnv: studioTargetEnv(profile),
    reviewedLiveText,
    env,
  })
  const publishOptions = quickPublish.buildStudioQuickPublishOptions(form)
  const result = await quickPublish.publishStudioQuickStack(form)
  if (result.status !== 'success' || capturedSpec === undefined) {
    const unsignedProductionRefusal =
      publishOptions.signing === undefined &&
      profile.requireSignature &&
      result.status === 'failure'
    if (!unsignedProductionRefusal) {
      throw new Error(
        `Producer ${options.producer} failed for ${describeCell(options.cell)}: ${result.message}`,
      )
    }
    return {}
  }
  return {
    serialized: capturedSpec,
    emission: classifyStackEmission(capturedSpec),
    catalogClient,
  }
}

function trustWiringNote(cell: ContractCell, wiring: BootWiringObservation | undefined): string {
  if (
    cell.trustConfig !== 'pinned-ed25519' ||
    wiring === undefined ||
    wiring.hasPinnedTrustWiring
  ) {
    return ''
  }
  return ` [${wiring.sourcePath}:${wiring.line} ${wiring.detail}]`
}

function androidManagedConfigForCell(cell: ContractCell): Record<string, unknown> {
  if (cell.trustConfig !== 'pinned-ed25519') {
    return {}
  }
  return { trustManifest: stringifyStackTrustManifest(trustManifestForCell(cell)) }
}

export interface AndroidConsumerAcceptanceProbe {
  readonly rootDir: string
  readonly cell: ContractCell
  readonly serialized: string
  readonly catalogClient: OrchestrationClient
  /** Optional raw managed/app config override for negative fixtures. */
  readonly managedConfig?: unknown
}

/**
 * Exercises the real Android boot/config path: parses managed/app config with mdm-config.ts,
 * resolves trust with trust-config.ts through loadAndroidJdeCatalogWithTrust, and loads the
 * World catalog with the exact verifyOptions App.tsx passes to loadAndroidJdeCatalog.
 */
export async function observeAndroidCatalogConsumer(
  options: AndroidConsumerAcceptanceProbe,
): Promise<Pick<CellEmissionObservation, 'accepted' | 'consumerSigned' | 'consumerError'>> {
  try {
    const mdmConfig = await importWorkspaceModule<AndroidMdmConfigModule>(
      options.rootDir,
      ANDROID_MDM_CONFIG,
    )
    const catalog = await importWorkspaceModule<AndroidCatalogModule>(
      options.rootDir,
      ANDROID_CATALOG,
    )
    const parsedConfig = mdmConfig.parseAndroidManagedConfig(
      options.managedConfig ?? androidManagedConfigForCell(options.cell),
    )
    const enterpriseOne: EnterpriseOne = {
      user: {
        userId: 'CONTRACTS_CHECK',
        environment: options.cell.environment.jdeEnvironment,
        role: '*ALL',
      },
      client: options.catalogClient,
    }
    const load = await catalog.loadAndroidJdeCatalogWithTrust(enterpriseOne, {
      ...(parsedConfig.trustManifest !== undefined ? { manifest: parsedConfig.trustManifest } : {}),
      ...(parsedConfig.trustManifestError !== undefined
        ? { manifestError: parsedConfig.trustManifestError }
        : {}),
    })
    if (load.status === 'refused') {
      return { accepted: false, consumerSigned: false, consumerError: load.error }
    }
    if (!load.result.stacks.some((spec) => spec.meta.id === CONTRACT_SPEC.meta.id)) {
      return {
        accepted: false,
        consumerSigned: false,
        consumerError:
          load.result.warning ??
          `Android catalog did not load Stack "${CONTRACT_SPEC.meta.id}" for ${describeCell(options.cell)}.`,
      }
    }
    let raw: unknown
    try {
      raw = JSON.parse(options.serialized) as unknown
    } catch (caught: unknown) {
      return { accepted: false, consumerSigned: false, consumerError: errorMessage(caught) }
    }
    const effective = resolveHostTrustPolicy(
      options.cell.environment.jdeEnvironment,
      load.verifyOptions,
    )
    const verification = await verifySignedStackEnvelope(raw, effective)
    if (!verification.ok) {
      return {
        accepted: false,
        consumerSigned: false,
        consumerError: `Android catalog loaded the Stack but verification failed: ${verification.error}`,
      }
    }
    return { accepted: true, consumerSigned: verification.signed }
  } catch (caught: unknown) {
    return { accepted: false, consumerSigned: false, consumerError: errorMessage(caught) }
  }
}

type ConsumerAcceptanceObservation = Pick<
  CellEmissionObservation,
  'accepted' | 'consumerSigned' | 'consumerError'
>

async function observeEnvelopeConsumerAcceptance(options: {
  readonly cell: ContractCell
  readonly serialized: string
  readonly wiring: BootWiringObservation | undefined
  readonly wiringNote: string
}): Promise<ConsumerAcceptanceObservation> {
  const providesPinnedKeys =
    options.cell.trustConfig === 'pinned-ed25519' && options.wiring?.hasPinnedTrustWiring === true
  let verifyOptions: ReturnType<typeof trustManifestToVerifyOptions> | undefined
  if (providesPinnedKeys) {
    try {
      verifyOptions = pinnedVerifyOptionsForCell(options.cell)
    } catch (caught: unknown) {
      return {
        accepted: false,
        consumerSigned: false,
        consumerError: errorMessage(caught),
      }
    }
  }
  const effective = resolveHostTrustPolicy(options.cell.environment.jdeEnvironment, verifyOptions)
  let raw: unknown
  try {
    raw = JSON.parse(options.serialized) as unknown
  } catch (caught: unknown) {
    return {
      accepted: false,
      consumerSigned: false,
      consumerError: errorMessage(caught),
    }
  }
  const result = await verifySignedStackEnvelope(raw, effective)
  if (!result.ok) {
    return {
      accepted: false,
      consumerSigned: false,
      consumerError: `${result.error}${options.wiringNote}`,
    }
  }
  if (options.cell.trustConfig === 'pinned-ed25519' && !result.signed) {
    return {
      accepted: false,
      consumerSigned: false,
      consumerError: `consumer accepted an unverified payload without pinned public keys (fail-open)${options.wiringNote}`,
    }
  }
  return { accepted: true, consumerSigned: result.signed }
}

async function observeConsumerAcceptance(options: {
  readonly rootDir: string
  readonly cell: ContractCell
  readonly serialized: string
  readonly wiringByHost: ReadonlyMap<HostTarget, BootWiringObservation>
  readonly catalogClient: OrchestrationClient | undefined
}): Promise<ConsumerAcceptanceObservation> {
  const wiring = options.wiringByHost.get(options.cell.hostTarget)
  const wiringNote = trustWiringNote(options.cell, wiring)
  if (options.cell.hostTarget !== 'android') {
    return observeEnvelopeConsumerAcceptance({
      cell: options.cell,
      serialized: options.serialized,
      wiring,
      wiringNote,
    })
  }
  if (options.catalogClient === undefined) {
    return {
      accepted: false,
      consumerSigned: false,
      consumerError: `Android catalog client was not published for ${describeCell(options.cell)}.${wiringNote}`,
    }
  }
  const android = await observeAndroidCatalogConsumer({
    rootDir: options.rootDir,
    cell: options.cell,
    serialized: options.serialized,
    catalogClient: options.catalogClient,
  })
  return android.accepted || android.consumerError === undefined
    ? android
    : { ...android, consumerError: `${android.consumerError}${wiringNote}` }
}

interface RefusalWitness {
  readonly witnessId: string
  readonly witnessDescription: string
  readonly format: EmittedEnvelopeFormat
  readonly serialized: string
}

function refusalWitnesses(): readonly RefusalWitness[] {
  return [
    {
      witnessId: 'unsigned-stack-spec',
      witnessDescription: 'unsigned raw StackSpec JSON',
      format: 'unsigned',
      serialized: JSON.stringify(CONTRACT_SPEC),
    },
    {
      witnessId: 'legacy-hmac-v1',
      witnessDescription: 'legacy HMAC-SHA256 v1 signed envelope',
      format: 'hmac-v1',
      serialized: JSON.stringify(makeLegacyHmacEnvelope(CONTRACT_SPEC, 'JPD920')),
    },
    {
      witnessId: 'unverified-ed25519-v2',
      witnessDescription: 'structurally valid Ed25519 v2 envelope with unverified signature',
      format: 'ed25519-v2',
      serialized: JSON.stringify(
        makeUnverifiedV2Envelope(CONTRACT_SPEC, { environment: 'JPD920', keyId: 'unknown-key' }),
      ),
    },
  ]
}

async function observePdNoneRefusals(
  cells: readonly ContractCell[],
): Promise<readonly RefusalProbeObservation[]> {
  const probes: RefusalProbeObservation[] = []
  const witnesses = refusalWitnesses()
  for (const cell of cells) {
    if (cell.environment.stage !== 'PD' || cell.trustConfig !== 'none') {
      continue
    }
    const effective = resolveHostTrustPolicy(cell.environment.jdeEnvironment, undefined)
    for (const witness of witnesses) {
      const raw = JSON.parse(witness.serialized) as unknown
      const result = await verifySignedStackEnvelope(raw, effective)
      probes.push({
        cell,
        witnessId: witness.witnessId,
        witnessDescription: witness.witnessDescription,
        format: witness.format,
        accepted: result.ok,
        consumerSigned: result.ok ? result.signed : false,
        consumerError: result.ok ? undefined : result.error,
      })
    }
  }
  return probes
}

export async function buildLiveContractModel(
  rootDir: string,
  options: LiveContractCheckOptions,
): Promise<ContractObservation> {
  const cells = enumerateContractCells()
  const bootWiring = await observeBootWiring(rootDir)
  const studioPublish = await observeStudioPublishSigning(rootDir)
  const wiringByHost = new Map(bootWiring.map((entry) => [entry.hostTarget, entry]))
  const producerCache = new Map<string, CapturedProducer>()
  const observations: CellObservation[] = []
  for (const cell of cells) {
    const emissions: CellEmissionObservation[] = []
    const blockedProducers: ProducerId[] = []
    for (const producer of PRODUCER_IDS) {
      const cacheKey = `${producer}|${cell.environment.stage}|${cell.jdeProfile}|${cell.trustConfig}`
      let captured = producerCache.get(cacheKey)
      if (captured === undefined) {
        captured = await capturePublish({
          rootDir,
          cell,
          producer,
          studioPublish,
          createCatalogClient: options.createCatalogClient,
        })
        producerCache.set(cacheKey, captured)
      }
      if (captured.serialized === undefined || captured.emission === undefined) {
        blockedProducers.push(producer)
        continue
      }
      const consumer = await observeConsumerAcceptance({
        rootDir,
        cell,
        serialized: captured.serialized,
        wiringByHost,
        catalogClient: captured.catalogClient,
      })
      emissions.push({
        producer,
        format: captured.emission.format,
        algorithm: captured.emission.algorithm,
        keyId: captured.emission.keyId,
        bytesLength: captured.serialized.length,
        ...(producer === 'studio-publish' && !studioPublish.signsEnvelope
          ? { producerNote: studioPublish.detail }
          : {}),
        ...consumer,
      })
    }
    observations.push({ cell, emissions, blockedProducers })
  }
  return {
    cells: observations,
    bootWiring: [...bootWiring],
    pdNoneRefusalProbes: await observePdNoneRefusals(cells),
  }
}

export async function runLiveContractCheck(
  rootDir: string,
  options: LiveContractCheckOptions,
): Promise<ContractCheckResult> {
  return evaluateContractMatrix(await buildLiveContractModel(rootDir, options))
}
