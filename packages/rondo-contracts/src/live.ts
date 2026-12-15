import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  buildStackTrustManifest,
  parseStackTrustManifestScript,
  readStackTrustManifestGlobal,
  renderStackTrustManifestScript,
  stringifyStackTrustManifest,
  TRUST_MANIFEST_GLOBAL,
  trustManifestToVerifyOptions,
  type OrchestrationClient,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  buildPromotionPlan,
  createMemoryStackRuntimeEnv,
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

const CONTRACT_SPEC: StackSpec = HELD_ORDERS_STACK
const CONTRACT_VERSION = '1.0.0'
// Mirrors the Studio signing-pins flow: a generated Ed25519 key pair whose public key is pinned
// under the operator-entered key ID and packaged with allowed JDE environments.
const CONTRACT_SIGNING_KEYS = generateEd25519SigningKeyPair()
const CONTRACT_KEY_ID = 'pd-key-2026'
const CLASSIC_PAGE_BOOT = 'apps/player/app/main.tsx'
const CLASSIC_PAGE_TRUST = 'apps/player/app/player/trust.ts'
const IGNITION_HOST = 'packages/rondo-ignition-web/src/IgnitionStackHost.tsx'
const IGNITION_RUNTIME_ENV = 'packages/rondo-ignition-web/src/runtime-env.ts'
const ANDROID_APP = 'apps/player-android/src/App.tsx'
const ANDROID_CATALOG = 'apps/player-android/src/catalog.ts'
const STUDIO_PUBLISH_MODAL = 'apps/studio/app/stacks/PublishPlayerModal.tsx'
const STUDIO_PUBLISH_BACKLOG =
  'backlog item 13 in docs/GUARANTEES.md §6 (Quick Publish never signs)'
const ANDROID_TRUST_BACKLOG = 'backlog item 4 (Android remainder)'

export interface LiveContractCheckOptions {
  /** Returns a fresh, stateful catalog/F00165 backend for one producer capture. */
  readonly createCatalogClient: () => OrchestrationClient
}

let publishSequence = 0
const manifestCache = new Map<string, StackTrustManifest>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function skipQuoted(source: string, start: number, quote: string): number {
  let index = start + 1
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2
      continue
    }
    if (source[index] === quote) {
      return index + 1
    }
    index += 1
  }
  return source.length
}

function skipNonCode(source: string, index: number): number | undefined {
  const ch = source[index]
  if (ch === "'" || ch === '"' || ch === '`') {
    return skipQuoted(source, index, ch)
  }
  if (ch === '/' && source[index + 1] === '/') {
    const newline = source.indexOf('\n', index + 2)
    return newline < 0 ? source.length : newline + 1
  }
  if (ch === '/' && source[index + 1] === '*') {
    const commentEnd = source.indexOf('*/', index + 2)
    return commentEnd < 0 ? source.length : commentEnd + 2
  }
  return undefined
}

function findMatchingParen(source: string, openIndex: number): number {
  let depth = 0
  let index = openIndex
  while (index < source.length) {
    const skipped = skipNonCode(source, index)
    if (skipped !== undefined) {
      index = skipped
      continue
    }
    if (source[index] === '(') {
      depth += 1
    } else if (source[index] === ')') {
      depth -= 1
      if (depth === 0) {
        return index
      }
    }
    index += 1
  }
  return -1
}

function findCallArguments(
  source: string,
  callee: string,
): { readonly callIndex: number; readonly args: string } | undefined {
  const pattern = new RegExp(`\\b${callee}\\s*\\(`, 'g')
  let match = pattern.exec(source)
  while (match !== null) {
    const openIndex = source.indexOf('(', match.index)
    if (openIndex >= 0) {
      const closeIndex = findMatchingParen(source, openIndex)
      if (closeIndex >= 0) {
        return { callIndex: match.index, args: source.slice(openIndex + 1, closeIndex) }
      }
    }
    match = pattern.exec(source)
  }
  return undefined
}

export interface StudioPublishSigningObservation {
  readonly sourcePath: string
  readonly line: number
  readonly signsEnvelope: boolean
  readonly detail: string
}

/** Derives whether Studio Quick Publish currently passes Ed25519 signing to publishJdeStackSpec. */
export function observeStudioPublishSigning(
  rootDir = process.cwd(),
): StudioPublishSigningObservation {
  const source = readSource(rootDir, STUDIO_PUBLISH_MODAL)
  if (source === undefined) {
    return {
      sourcePath: STUDIO_PUBLISH_MODAL,
      line: 0,
      signsEnvelope: false,
      detail: `${STUDIO_PUBLISH_MODAL} is missing; ${STUDIO_PUBLISH_BACKLOG}`,
    }
  }
  const call = findCallArguments(source, 'publishJdeStackSpec')
  if (call === undefined) {
    return {
      sourcePath: STUDIO_PUBLISH_MODAL,
      line: 0,
      signsEnvelope: false,
      detail: `could not locate publishJdeStackSpec call in ${STUDIO_PUBLISH_MODAL}; ${STUDIO_PUBLISH_BACKLOG}`,
    }
  }
  const line = lineAtOffset(source, call.callIndex)
  const signsEnvelope = /\bsigning\s*(?::|,|\})/.test(call.args)
  return {
    sourcePath: STUDIO_PUBLISH_MODAL,
    line,
    signsEnvelope,
    detail: signsEnvelope
      ? `publishJdeStackSpec call at ${STUDIO_PUBLISH_MODAL}:${line} passes signing`
      : `publishJdeStackSpec call at ${STUDIO_PUBLISH_MODAL}:${line} omits signing; Studio Quick Publish sends unsigned payloads; ${STUDIO_PUBLISH_BACKLOG}`,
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

function androidCatalogThreadsVerifyOptions(catalogSource: string): boolean {
  const resolveMatch =
    /resolveHostTrustPolicy\(\s*enterpriseOne\.user\.environment,\s*verifyOptions\s*\)/.exec(
      catalogSource,
    )
  return (
    resolveMatch !== null &&
    /loadJdeStackSpec(?:ForCatalogEntry)?\([\s\S]{0,300}?\beffectiveVerify\b/.test(catalogSource)
  )
}

function androidTrustWiringDetail(input: {
  readonly callFound: boolean
  readonly passesVerifyOptions: boolean
  readonly readsTrustManifest: boolean
  readonly catalogThreads: boolean
}): string {
  if (
    input.callFound &&
    input.passesVerifyOptions &&
    input.readsTrustManifest &&
    input.catalogThreads
  ) {
    return 'App.tsx passes verifyOptions from an embedded trust manifest into loadAndroidJdeCatalog and catalog.ts threads it through resolveHostTrustPolicy/loadJdeStackSpec'
  }
  const missing: string[] = []
  if (!input.callFound) {
    missing.push(`could not locate loadAndroidJdeCatalog call in ${ANDROID_APP}`)
  } else {
    if (!input.passesVerifyOptions) {
      missing.push('loadAndroidJdeCatalog call omits verifyOptions')
    }
    if (!input.readsTrustManifest) {
      missing.push('App.tsx never reads an embedded trust manifest')
    }
  }
  if (!input.catalogThreads) {
    missing.push(
      'catalog.ts does not thread verifyOptions through resolveHostTrustPolicy/loadJdeStackSpec',
    )
  }
  return `${missing.join('; ')}; ${ANDROID_TRUST_BACKLOG}`
}

function observeAndroidCatalogWiring(rootDir: string): BootWiringObservation {
  const appSource = readSource(rootDir, ANDROID_APP)
  const catalogSource = readSource(rootDir, ANDROID_CATALOG)
  if (appSource === undefined) {
    return {
      hostTarget: 'android',
      sourcePath: ANDROID_APP,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: `source file is missing; ${ANDROID_TRUST_BACKLOG}`,
    }
  }
  if (catalogSource === undefined) {
    return {
      hostTarget: 'android',
      sourcePath: ANDROID_CATALOG,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: `Android catalog module is missing; ${ANDROID_TRUST_BACKLOG}`,
    }
  }
  const call = findCallArguments(appSource, 'loadAndroidJdeCatalog')
  const line = call === undefined ? 0 : lineAtOffset(appSource, call.callIndex)
  const passesVerifyOptions = call !== undefined && /\bverifyOptions\b/.test(call.args)
  const readsTrustManifest =
    /readStackTrustManifestGlobal\s*\(/.test(appSource) &&
    /trustManifestToVerifyOptions\s*\(/.test(appSource)
  const catalogThreads = androidCatalogThreadsVerifyOptions(catalogSource)
  const hasPinnedTrustWiring =
    catalogThreads && call !== undefined && passesVerifyOptions && readsTrustManifest
  return {
    hostTarget: 'android',
    sourcePath: ANDROID_APP,
    line,
    hasPinnedTrustWiring,
    detail: androidTrustWiringDetail({
      callFound: call !== undefined,
      passesVerifyOptions,
      readsTrustManifest,
      catalogThreads,
    }),
  }
}

export function observeBootWiring(rootDir = process.cwd()): readonly BootWiringObservation[] {
  return [
    observeClassicPageWiring(rootDir),
    observeIgnitionWiring(rootDir),
    observeAndroidCatalogWiring(rootDir),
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

function producerPublishOptions(input: {
  readonly producer: ProducerId
  readonly profile: EnvironmentProfile
  readonly signing: StackSigningConfig | undefined
  readonly publishSigning: StackSigningConfig | undefined
  readonly reviewedLiveText: string | null
  readonly env: ReturnType<typeof createMemoryStackRuntimeEnv>
}): PublishStackOptions {
  const base = {
    category: 'Operations',
    role: '*ALL',
    version: CONTRACT_VERSION,
    environment: input.profile.jdeEnvironment,
    status: 'published' as const,
    reviewedLiveText: input.reviewedLiveText,
    env: input.env,
  }
  if (input.producer === 'studio-promotion') {
    return {
      ...base,
      notes: 'contracts-check',
      ...(input.signing === undefined ? {} : { signing: input.signing }),
    }
  }
  return {
    ...base,
    notes: `[${input.profile.jdeEnvironment}:PUBLISHED] contracts-check`,
    ...(input.publishSigning === undefined ? {} : { signing: input.publishSigning }),
  }
}

async function capturePublish(options: {
  readonly cell: ContractCell
  readonly producer: ProducerId
  readonly studioPublish: StudioPublishSigningObservation
  readonly createCatalogClient: () => OrchestrationClient
}): Promise<CapturedProducer> {
  const profile = environmentProfileFor(options.cell)
  const signing = signingForProducer(options.cell, profile)
  const publishSigning: StackSigningConfig | undefined = options.studioPublish.signsEnvelope
    ? { privateKeyHex: CONTRACT_SIGNING_KEYS.privateKeyHex, keyId: CONTRACT_KEY_ID }
    : undefined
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
  const publishOptions = producerPublishOptions({
    producer: options.producer,
    profile,
    signing,
    publishSigning,
    reviewedLiveText,
    env,
  })
  const result = await publishJdeStackSpec(client, CONTRACT_SPEC, publishOptions)
  if (result.status !== 'success' || capturedSpec === undefined) {
    const unsignedProductionRefusal =
      options.producer === 'studio-publish' &&
      publishSigning === undefined &&
      profile.requireSignature &&
      result.status === 'failure'
    if (!unsignedProductionRefusal) {
      throw new Error(
        `Producer ${options.producer} failed for ${describeCell(options.cell)}: ${result.message}`,
      )
    }
    return {}
  }
  return { serialized: capturedSpec, emission: classifyStackEmission(capturedSpec) }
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

async function observeConsumerAcceptance(options: {
  readonly cell: ContractCell
  readonly serialized: string
  readonly wiringByHost: ReadonlyMap<HostTarget, BootWiringObservation>
}): Promise<Pick<CellEmissionObservation, 'accepted' | 'consumerSigned' | 'consumerError'>> {
  const wiring = options.wiringByHost.get(options.cell.hostTarget)
  const providesPinnedKeys =
    options.cell.trustConfig === 'pinned-ed25519' && wiring?.hasPinnedTrustWiring === true
  const wiringNote = trustWiringNote(options.cell, wiring)
  let verifyOptions: ReturnType<typeof trustManifestToVerifyOptions> | undefined
  if (providesPinnedKeys) {
    try {
      verifyOptions = pinnedVerifyOptionsForCell(options.cell)
    } catch (caught: unknown) {
      return {
        accepted: false,
        consumerSigned: false,
        consumerError: caught instanceof Error ? caught.message : String(caught),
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
      consumerError: caught instanceof Error ? caught.message : String(caught),
    }
  }
  const result = await verifySignedStackEnvelope(raw, effective)
  if (!result.ok) {
    return {
      accepted: false,
      consumerSigned: false,
      consumerError: `${result.error}${wiringNote}`,
    }
  }
  if (options.cell.trustConfig === 'pinned-ed25519' && !result.signed) {
    return {
      accepted: false,
      consumerSigned: false,
      consumerError: `consumer accepted an unverified payload without pinned public keys (fail-open)${wiringNote}`,
    }
  }
  return { accepted: true, consumerSigned: result.signed }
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
  const bootWiring = observeBootWiring(rootDir)
  const studioPublish = observeStudioPublishSigning(rootDir)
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
        cell,
        serialized: captured.serialized,
        wiringByHost,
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
