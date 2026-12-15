import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  buildPromotionPlan,
  createMemoryStackRuntimeEnv,
  DEFAULT_ENVIRONMENT_PROFILES,
  HELD_ORDERS_STACK,
  publishJdeStackSpec,
  resolveHostTrustPolicy,
  verifySignedStackEnvelope,
  type EnvironmentProfile,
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
const CONTRACT_SIGNING_SECRET = 'contracts-check-signing-secret'
const CONTRACT_PUBLIC_KEY_HEX = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'
const CONTRACT_PUBLIC_KEYS: Readonly<Record<string, string>> = {
  'dv-key': CONTRACT_PUBLIC_KEY_HEX,
  'py-key': CONTRACT_PUBLIC_KEY_HEX,
  'pd-key': CONTRACT_PUBLIC_KEY_HEX,
}
const CLASSIC_PAGE_BOOT = 'apps/player/app/main.tsx'
const IGNITION_HOST = 'packages/rondo-ignition-web/src/IgnitionStackHost.tsx'
const ANDROID_CATALOG = 'apps/player-android/src/catalog.ts'

let publishSequence = 0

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

function observeClassicPageWiring(rootDir: string): BootWiringObservation {
  const source = readSource(rootDir, CLASSIC_PAGE_BOOT)
  if (source === undefined) {
    return {
      hostTarget: 'classic-page',
      sourcePath: CLASSIC_PAGE_BOOT,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: 'source file is missing',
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
  const hasPinnedTrustWiring = /\bverifyOptions\s*=/.test(tagText) || /\bpublicKeys\b/.test(tagText)
  return {
    hostTarget: 'classic-page',
    sourcePath: CLASSIC_PAGE_BOOT,
    line: lineAtOffset(source, tagStart),
    hasPinnedTrustWiring,
    detail: hasPinnedTrustWiring
      ? 'passes verifyOptions/publicKeys to <StackPlayerApp>'
      : 'renders <StackPlayerApp /> without verifyOptions/publicKeys',
  }
}

function observePropWiring(options: {
  readonly rootDir: string
  readonly hostTarget: HostTarget
  readonly relativePath: string
  readonly pattern: RegExp
  readonly requireHostController: boolean
  readonly describeMissing: string
}): BootWiringObservation {
  const source = readSource(options.rootDir, options.relativePath)
  if (source === undefined) {
    return {
      hostTarget: options.hostTarget,
      sourcePath: options.relativePath,
      line: 0,
      hasPinnedTrustWiring: false,
      detail: 'source file is missing',
    }
  }
  const match = options.pattern.exec(source)
  const hasController =
    !options.requireHostController || source.includes('createStackHostController')
  const hasPinnedTrustWiring = match !== null && hasController
  return {
    hostTarget: options.hostTarget,
    sourcePath: options.relativePath,
    line: match === null ? 0 : lineAtOffset(source, match.index),
    hasPinnedTrustWiring,
    detail: hasPinnedTrustWiring ? options.describeMissing : 'verifyOptions is not threaded',
  }
}

export function observeBootWiring(rootDir = process.cwd()): readonly BootWiringObservation[] {
  return [
    observeClassicPageWiring(rootDir),
    observePropWiring({
      rootDir,
      hostTarget: 'ignition-web',
      relativePath: IGNITION_HOST,
      pattern: /verifyOptions\s*:\s*props\.verifyOptions/,
      requireHostController: true,
      describeMissing: 'passes props.verifyOptions into createStackHostController',
    }),
    observePropWiring({
      rootDir,
      hostTarget: 'android',
      relativePath: ANDROID_CATALOG,
      pattern: /resolveHostTrustPolicy\(\s*enterpriseOne\.user\.environment,\s*verifyOptions\s*\)/,
      requireHostController: false,
      describeMissing: 'threads verifyOptions through resolveHostTrustPolicy/loadJdeStackSpec',
    }),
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

interface CapturedProducer {
  readonly serialized?: string | undefined
  readonly emission?: ClassifiedEmission | undefined
}

async function capturePublish(options: {
  readonly cell: ContractCell
  readonly producer: ProducerId
}): Promise<CapturedProducer> {
  const profile = environmentProfileFor(options.cell)
  const signingSecret =
    options.producer === 'studio-promotion' && options.cell.trustConfig === 'pinned-ed25519'
      ? CONTRACT_SIGNING_SECRET
      : undefined
  if (options.producer === 'studio-promotion') {
    const plan = await buildPromotionPlan({
      spec: CONTRACT_SPEC,
      targetProfile: profile,
      version: CONTRACT_VERSION,
      releaseNotes: 'contracts-check',
      signedBy: 'CONTRACTS_CHECK',
      ...(signingSecret === undefined ? {} : { signingSecret }),
    })
    if (!plan.ready) {
      return {}
    }
  }
  let capturedSpec: string | undefined
  const client = {
    supportsDispatchBarrier: true as const,
    invoke: async (orchestration: string, payload: unknown): Promise<Record<string, unknown>> => {
      if (orchestration === 'E1STACKS_ORCH_PUBLISH') {
        capturedSpec = extractSpecJsonFromPayload(payload)
      }
      return { jde__status: 'SUCCESS' }
    },
  }
  publishSequence += 1
  const env = createMemoryStackRuntimeEnv(`contracts-check-${publishSequence}`)
  const signing =
    signingSecret === undefined
      ? undefined
      : { secret: signingSecret, keyId: `${options.cell.environment.stage.toLowerCase()}-key` }
  const result =
    options.producer === 'studio-promotion'
      ? await publishJdeStackSpec(client, CONTRACT_SPEC, {
          category: 'Operations',
          role: '*ALL',
          version: CONTRACT_VERSION,
          environment: profile.jdeEnvironment,
          status: 'published',
          notes: 'contracts-check',
          ...(signing === undefined ? {} : { signing }),
          env,
        })
      : await publishJdeStackSpec(client, CONTRACT_SPEC, {
          category: 'Operations',
          role: '*ALL',
          status: 'published',
          notes: `[${profile.jdeEnvironment}:PUBLISHED] contracts-check`,
          env,
        })
  if (result.status !== 'success' || capturedSpec === undefined) {
    throw new Error(
      `Producer ${options.producer} failed for ${describeCell(options.cell)}: ${result.message}`,
    )
  }
  return { serialized: capturedSpec, emission: classifyStackEmission(capturedSpec) }
}

async function observeConsumerAcceptance(options: {
  readonly cell: ContractCell
  readonly serialized: string
  readonly wiringByHost: ReadonlyMap<HostTarget, BootWiringObservation>
}): Promise<Pick<CellEmissionObservation, 'accepted' | 'consumerSigned' | 'consumerError'>> {
  const wiring = options.wiringByHost.get(options.cell.hostTarget)
  const providesPinnedKeys =
    options.cell.trustConfig === 'pinned-ed25519' && wiring?.hasPinnedTrustWiring === true
  const verifyOptions = providesPinnedKeys ? { publicKeys: CONTRACT_PUBLIC_KEYS } : undefined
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
    return { accepted: false, consumerSigned: false, consumerError: result.error }
  }
  if (options.cell.trustConfig === 'pinned-ed25519' && !result.signed) {
    return {
      accepted: false,
      consumerSigned: false,
      consumerError:
        'consumer accepted an unverified payload without pinned public keys (fail-open)',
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
  rootDir = process.cwd(),
): Promise<ContractObservation> {
  const cells = enumerateContractCells()
  const bootWiring = observeBootWiring(rootDir)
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
        captured = await capturePublish({ cell, producer })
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

export async function runLiveContractCheck(rootDir = process.cwd()): Promise<ContractCheckResult> {
  return evaluateContractMatrix(await buildLiveContractModel(rootDir))
}
