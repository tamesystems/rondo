import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import type { OrchestrationClient } from '@tamesystems/rondo-host'
import {
  generateEd25519SigningKeyPair,
  HELD_ORDERS_STACK,
  signStackSpecEd25519,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import { createWorldCatalogClient } from '@tamesystems/e2e-world/testing'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  ENVIRONMENT_AXES,
  enumerateContractCells,
  type ContractCell,
  type HostTarget,
} from './axes.ts'
import {
  evaluateContractMatrix,
  PRODUCER_IDS,
  type BootWiringObservation,
  type CellObservation,
  type ContractObservation,
  type EnvironmentBindingRefusalProbeObservation,
  type RefusalProbeObservation,
} from './evaluator.ts'
import { classifyStackEmission, makeUnverifiedV2Envelope } from './formats.ts'
import {
  buildLiveContractModel,
  observeAndroidCatalogConsumer,
  observeBootWiring,
  observeStudioPublishSigning,
} from './live.ts'

const HOSTS: readonly HostTarget[] = ['classic-page', 'ignition-web', 'android']

const REFUSAL_WITNESSES = [
  'unsigned-stack-spec',
  'legacy-hmac-v1',
  'unverified-ed25519-v2',
] as const

function refusalWitnessFormat(
  witnessId: (typeof REFUSAL_WITNESSES)[number],
): RefusalProbeObservation['format'] {
  if (witnessId === 'unsigned-stack-spec') {
    return 'unsigned'
  }
  return witnessId === 'legacy-hmac-v1' ? 'hmac-v1' : 'ed25519-v2'
}

function positiveObservation(): ContractObservation {
  const cells = enumerateContractCells()
  const cellObservations: CellObservation[] = cells.map((cell) => ({
    cell,
    blockedProducers: [],
    emissions: PRODUCER_IDS.map((producer) => {
      const productionWithoutPins = cell.environment.requireSignature && cell.trustConfig === 'none'
      return {
        producer,
        format: 'ed25519-v2',
        algorithm: 'Ed25519',
        keyId: 'pd-key-2026',
        bytesLength: 512,
        accepted: !productionWithoutPins,
        consumerSigned: !productionWithoutPins,
      }
    }),
  }))
  const bootWiring: BootWiringObservation[] = HOSTS.map((hostTarget) => ({
    hostTarget,
    sourcePath: 'source.ts',
    line: 1,
    hasPinnedTrustWiring: true,
    detail: 'pinned keys supplied',
  }))
  const pdNoneRefusalProbes: RefusalProbeObservation[] = []
  const environmentPolicyRefusalProbes: RefusalProbeObservation[] = []
  const environmentBindingRefusalProbes: EnvironmentBindingRefusalProbeObservation[] = []
  for (const cell of cells) {
    if (cell.environment.stage === 'PD' && cell.trustConfig === 'none') {
      for (const witnessId of REFUSAL_WITNESSES) {
        pdNoneRefusalProbes.push({
          cell,
          witnessId,
          witnessDescription: witnessId,
          format: refusalWitnessFormat(witnessId),
          accepted: false,
          consumerSigned: false,
          consumerError: 'refused',
        })
      }
    }
    if (cell.environment.stage === 'UNKNOWN' || cell.environment.stage === 'EMPTY') {
      for (const witnessId of ['unsigned-stack-spec', 'unverified-ed25519-v2'] as const) {
        environmentPolicyRefusalProbes.push({
          cell,
          witnessId,
          witnessDescription: witnessId,
          format: refusalWitnessFormat(witnessId),
          accepted: false,
          consumerSigned: false,
          consumerError: 'refused',
        })
      }
    }
    if (cell.environment.stage === 'PD') {
      for (const signedEnvironment of ['JDV920', 'JPY920']) {
        environmentBindingRefusalProbes.push({
          cell,
          witnessId: `signed-${signedEnvironment}-offered-to-PD`,
          witnessDescription: `valid Ed25519 v2 envelope signed for ${signedEnvironment} offered to PD`,
          format: 'ed25519-v2',
          signedEnvironment,
          targetEnvironment: cell.environment.jdeEnvironment,
          accepted: false,
          consumerSigned: false,
          consumerError: 'refused',
        })
      }
    }
    if (cell.environment.stage === 'DV') {
      environmentBindingRefusalProbes.push({
        cell,
        witnessId: 'signed-JPD920-offered-to-DV',
        witnessDescription: 'valid Ed25519 v2 envelope signed for JPD920 offered to DV',
        format: 'ed25519-v2',
        signedEnvironment: 'JPD920',
        targetEnvironment: cell.environment.jdeEnvironment,
        accepted: false,
        consumerSigned: false,
        consumerError: 'refused',
      })
    }
  }
  return {
    cells: cellObservations,
    bootWiring,
    pdNoneRefusalProbes,
    environmentPolicyRefusalProbes,
    environmentBindingRefusalProbes,
  }
}

function findCell(
  observation: ContractObservation,
  predicate: (cell: ContractCell) => boolean,
): CellObservation {
  const found = observation.cells.find((entry) => predicate(entry.cell))
  if (found === undefined) {
    throw new Error('Test cell missing')
  }
  return found
}

const PROJECT_ROOT = process.cwd()
const STUDIO_QUICK_PUBLISH_SOURCE = 'apps/studio/app/stacks/quick-publish.ts'
const ANDROID_CATALOG_SOURCE = 'apps/player-android/src/catalog.ts'
const ANDROID_TRUST_CONFIG_SOURCE = 'apps/player-android/src/config/trust-config.ts'
const LIVE_SOURCE_FILES = [
  STUDIO_QUICK_PUBLISH_SOURCE,
  'apps/player/app/main.tsx',
  'apps/player/app/player/trust.ts',
  'packages/rondo-ignition-web/src/IgnitionStackHost.tsx',
  'packages/rondo-ignition-web/src/runtime-env.ts',
  'packages/rondo-ignition-web/src/gateway-cps-coordinator.ts',
  'apps/player-android/src/App.tsx',
  ANDROID_CATALOG_SOURCE,
  'apps/player-android/src/config/mdm-config.ts',
  ANDROID_TRUST_CONFIG_SOURCE,
] as const

const fixtureRoots: string[] = []

afterEach(() => {
  while (fixtureRoots.length > 0) {
    const root = fixtureRoots.pop()
    if (root !== undefined) {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

function makeLiveFixtureRoot(options?: {
  readonly omitQuickPublishSigning?: boolean
  readonly omitAndroidTrustManifest?: boolean
  readonly ignoreSignedEnvironment?: boolean
  readonly treatUnknownEnvironmentAsNonProduction?: boolean
}): string {
  const cacheDir = join(PROJECT_ROOT, '.verifiability-cache')
  mkdirSync(cacheDir, { recursive: true })
  const root = mkdtempSync(join(cacheDir, 'contracts-fixture-'))
  fixtureRoots.push(root)
  for (const relativePath of LIVE_SOURCE_FILES) {
    const target = join(root, relativePath)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(resolve(PROJECT_ROOT, relativePath), target)
  }
  if (options?.omitQuickPublishSigning === true) {
    const quickPublishPath = join(root, STUDIO_QUICK_PUBLISH_SOURCE)
    const original = readFileSync(quickPublishPath, 'utf8')
    const unsigned = original.replace('    signing: resolvePublishSigning(input),\n', '')
    if (unsigned === original) {
      throw new Error('Fixture Quick Publish helper did not contain the signing option.')
    }
    writeFileSync(quickPublishPath, unsigned)
  }
  if (options?.omitAndroidTrustManifest === true) {
    const catalogPath = join(root, ANDROID_CATALOG_SOURCE)
    const original = readFileSync(catalogPath, 'utf8')
    const unwired = original.replace(
      '...(options?.manifest !== undefined ? { manifest: options.manifest } : {}),',
      '...(options?.manifest !== undefined ? { manifest: undefined } : {}),',
    )
    if (unwired === original) {
      throw new Error('Fixture Android catalog helper did not contain the manifest option.')
    }
    writeFileSync(catalogPath, unwired)
  }
  applyAndroidConsumerFixtureOptions(root, options)
  return root
}

function applyAndroidConsumerFixtureOptions(
  root: string,
  options?: {
    readonly ignoreSignedEnvironment?: boolean
    readonly treatUnknownEnvironmentAsNonProduction?: boolean
  },
): void {
  if (options?.ignoreSignedEnvironment === true) {
    replaceRequired(
      root,
      ANDROID_CATALOG_SOURCE,
      '    const effectiveVerify = resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions)',
      '    const effectiveVerify = { ...resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions), environment: undefined, allowedEnvironments: undefined }',
    )
  }
  if (options?.treatUnknownEnvironmentAsNonProduction === true) {
    weakenUnknownEnvironmentFixture(root)
  }
}

function replaceRequired(root: string, relativePath: string, from: string, to: string): void {
  const target = join(root, relativePath)
  const original = readFileSync(target, 'utf8')
  const next = original.replace(from, to)
  if (next === original) {
    throw new Error(`Fixture ${relativePath} did not contain the expected fragment.`)
  }
  writeFileSync(target, next)
}

const UNKNOWN_OR_MISSING =
  "(enterpriseOne.user.environment === 'PRODJDE' || enterpriseOne.user.environment === '')"

function weakenUnknownEnvironmentFixture(root: string): void {
  replaceRequired(
    root,
    ANDROID_CATALOG_SOURCE,
    '    const effectiveVerify = resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions)',
    `    const effectiveVerify = ${UNKNOWN_OR_MISSING} ? { ...resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions), environment: 'JDV920', requireSignature: false, allowedEnvironments: undefined } : resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions)`,
  )
  replaceRequired(
    root,
    ANDROID_CATALOG_SOURCE,
    '  const policy = resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions)',
    `  const policy = ${UNKNOWN_OR_MISSING} ? { ...resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions), requireSignature: false } : resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions)`,
  )
  replaceRequired(
    root,
    ANDROID_TRUST_CONFIG_SOURCE,
    '  const policy = resolveHostTrustPolicy(input.environment)',
    `  const policy = (input.environment === 'PRODJDE' || input.environment === '') ? { ...resolveHostTrustPolicy(input.environment), requireSignature: false } : resolveHostTrustPolicy(input.environment)`,
  )
}

describe('contract matrix static evaluator', () => {
  it('derives the environment axis from DEFAULT_ENVIRONMENT_PROFILES plus production unknown/missing entries', () => {
    expect(
      ENVIRONMENT_AXES.map((entry) => [entry.stage, entry.jdeEnvironment, entry.requireSignature]),
    ).toEqual([
      ['DV', 'JDV920', false],
      ['PY', 'JPY920', false],
      ['PD', 'JPD920', true],
      ['UNKNOWN', 'PRODJDE', true],
      ['EMPTY', '', true],
    ])
  })

  it('passes a complete positive fixture covering every axis cell', () => {
    const observation = positiveObservation()
    const result = evaluateContractMatrix(observation)
    expect(result.problems).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.checkedCells).toBe(observation.cells.length)
    expect(result.checkedEmissions).toBe(observation.cells.length * PRODUCER_IDS.length)
    expect(result.checkedRefusals).toBeGreaterThan(0)
  })

  it('fails a negative fixture where PD promotion emits HMAC v1 rejected by the PD player', () => {
    const observation = positiveObservation()
    const cell = findCell(
      observation,
      (entry) =>
        entry.environment.stage === 'PD' &&
        entry.hostTarget === 'classic-page' &&
        entry.trustConfig === 'pinned-ed25519' &&
        entry.jdeProfile === 'default' &&
        entry.locale === 'en-US',
    )
    cell.emissions = cell.emissions.map((emission) =>
      emission.producer === 'studio-promotion'
        ? {
            ...emission,
            format: 'hmac-v1',
            algorithm: 'HMAC-SHA256',
            accepted: false,
            consumerSigned: false,
            consumerError:
              'Legacy HMAC-SHA256 Stack envelopes are not accepted in Production. Re-sign with Ed25519 (e1-signed-stack-v2).',
          }
        : emission,
    )
    const result = evaluateContractMatrix(observation)
    expect(result.ok).toBe(false)
    expect(result.problems).toHaveLength(1)
    const problem = result.problems[0]
    expect(problem?.code).toBe('producer-consumer-mismatch')
    expect(problem?.producer).toBe('studio-promotion')
    expect(problem?.message).toContain('environment=PD/JPD920')
    expect(problem?.message).toContain('producer=studio-promotion')
    expect(problem?.message).toContain('hmac-v1 (HMAC-SHA256)')
    expect(problem?.message).toContain('Legacy HMAC-SHA256 Stack envelopes are not accepted')
  })

  it('fails a negative fixture where the Classic Player boot has no trust configuration', () => {
    const observation = positiveObservation()
    observation.bootWiring = observation.bootWiring.map((wiring) =>
      wiring.hostTarget === 'classic-page'
        ? {
            ...wiring,
            sourcePath: 'apps/player/app/main.tsx',
            line: 24,
            hasPinnedTrustWiring: false,
            detail: 'renders <StackPlayerApp /> without verifyOptions/publicKeys',
          }
        : wiring,
    )
    const cell = findCell(
      observation,
      (entry) =>
        entry.environment.stage === 'PD' &&
        entry.hostTarget === 'classic-page' &&
        entry.trustConfig === 'pinned-ed25519' &&
        entry.jdeProfile === 'default' &&
        entry.locale === 'en-US',
    )
    cell.emissions = cell.emissions.map((emission) =>
      emission.producer === 'studio-promotion'
        ? {
            ...emission,
            accepted: false,
            consumerSigned: false,
            consumerError: 'Pinned Ed25519 public keys are required for signature enforcement.',
          }
        : emission,
    )
    const result = evaluateContractMatrix(observation)
    expect(result.ok).toBe(false)
    const bootProblem = result.problems.find(
      (problem) => problem.code === 'missing-boot-trust-wiring',
    )
    expect(bootProblem?.message).toContain('Classic Player boot has no trust configuration')
    expect(bootProblem?.message).toContain('apps/player/app/main.tsx:24')
  })

  it('fails a negative fixture where PD with trust none accepts unsigned and unverified v2 payloads', () => {
    const observation = positiveObservation()
    const cell = findCell(
      observation,
      (entry) =>
        entry.environment.stage === 'PD' &&
        entry.hostTarget === 'classic-page' &&
        entry.trustConfig === 'none' &&
        entry.jdeProfile === 'default' &&
        entry.locale === 'en-US',
    )
    const unsigned = observation.pdNoneRefusalProbes.find(
      (probe) => probe.cell === cell.cell && probe.witnessId === 'unsigned-stack-spec',
    )
    const v2 = observation.pdNoneRefusalProbes.find(
      (probe) => probe.cell === cell.cell && probe.witnessId === 'unverified-ed25519-v2',
    )
    if (unsigned === undefined || v2 === undefined) {
      throw new Error('Expected refusal probes missing')
    }
    unsigned.accepted = true
    unsigned.consumerSigned = false
    v2.accepted = true
    v2.consumerSigned = false
    const result = evaluateContractMatrix(observation)
    expect(result.ok).toBe(false)
    const failOpen = result.problems.filter((problem) => problem.code === 'pd-none-fail-open')
    expect(failOpen).toHaveLength(2)
    expect(
      failOpen.some((problem) => problem.message.includes('accepted unsigned StackSpec')),
    ).toBe(true)
    expect(
      failOpen.some((problem) => problem.message.includes('accepted unverified envelope')),
    ).toBe(true)
  })

  it('fails a negative fixture when production trust-none accepts a producer emission', () => {
    const observation = positiveObservation()
    const cell = findCell(
      observation,
      (entry) =>
        entry.environment.stage === 'PD' &&
        entry.hostTarget === 'classic-page' &&
        entry.trustConfig === 'none' &&
        entry.jdeProfile === 'default' &&
        entry.locale === 'en-US',
    )
    cell.emissions = cell.emissions.map((emission) =>
      emission.producer === 'studio-promotion'
        ? { ...emission, accepted: true, consumerSigned: true }
        : emission,
    )
    const result = evaluateContractMatrix(observation)
    expect(result.ok).toBe(false)
    expect(result.problems).toEqual([
      expect.objectContaining({
        code: 'pd-none-fail-open',
        producer: 'studio-promotion',
      }),
    ])
    expect(result.problems[0]?.message).toContain('accepted producer studio-promotion emission')
  })

  it('fails a negative fixture when a consumer ignores the signed environment (item 16)', () => {
    const observation = positiveObservation()
    const probe = observation.environmentBindingRefusalProbes?.find(
      (entry) =>
        entry.cell.hostTarget === 'classic-page' &&
        entry.cell.trustConfig === 'pinned-ed25519' &&
        entry.cell.environment.stage === 'PD' &&
        entry.signedEnvironment === 'JDV920',
    )
    if (probe === undefined) {
      throw new Error('Expected environment-binding refusal probe missing')
    }
    probe.accepted = true
    probe.consumerSigned = true
    const result = evaluateContractMatrix(observation)
    expect(result.ok).toBe(false)
    const problem = result.problems.find((entry) => entry.code === 'environment-binding-fail-open')
    expect(problem?.message).toContain('R9 item 16')
    expect(problem?.message).toContain('signed for environment "JDV920"')
    expect(problem?.message).toContain('target environment "JPD920"')
    expect(problem?.cell?.hostTarget).toBe('classic-page')
  })

  it('fails a negative fixture when a consumer treats unknown or empty environments as non-production (item 5)', () => {
    const observation = positiveObservation()
    const unknown = observation.environmentPolicyRefusalProbes?.find(
      (entry) =>
        entry.cell.hostTarget === 'ignition-web' &&
        entry.cell.environment.stage === 'UNKNOWN' &&
        entry.witnessId === 'unsigned-stack-spec',
    )
    const emptyEnv = observation.environmentPolicyRefusalProbes?.find(
      (entry) =>
        entry.cell.hostTarget === 'android' &&
        entry.cell.environment.stage === 'EMPTY' &&
        entry.witnessId === 'unverified-ed25519-v2',
    )
    if (unknown === undefined || emptyEnv === undefined) {
      throw new Error('Expected environment policy refusal probes missing')
    }
    unknown.accepted = true
    emptyEnv.accepted = true
    const result = evaluateContractMatrix(observation)
    expect(result.ok).toBe(false)
    const problems = result.problems.filter(
      (entry) => entry.code === 'environment-policy-fail-open',
    )
    expect(problems).toHaveLength(2)
    expect(problems.every((entry) => entry.message.includes('R9 item 5'))).toBe(true)
    expect(problems.some((entry) => entry.message.includes('"PRODJDE"'))).toBe(true)
    expect(problems.some((entry) => entry.message.includes('"(empty)"'))).toBe(true)
  })

  it('refuses to pass an empty matrix and classifies envelope formats', () => {
    const empty = evaluateContractMatrix({
      cells: [],
      bootWiring: [],
      pdNoneRefusalProbes: [],
    })
    expect(empty.ok).toBe(false)
    expect(empty.problems[0]?.code).toBe('empty-matrix')
    expect(classifyStackEmission('{"version":1,"meta":{"id":"x"},"cards":[]}').format).toBe(
      'unsigned',
    )
    expect(classifyStackEmission('{"format":"e1-signed-stack-v1"}').format).toBe('hmac-v1')
    expect(
      classifyStackEmission(JSON.stringify(makeUnverifiedV2Envelope({} as never))).format,
    ).toBe('ed25519-v2')
    expect(classifyStackEmission('not json').format).toBe('malformed')
  })
})

function buildModel(rootDir: string) {
  return buildLiveContractModel(rootDir, {
    createCatalogClient: () => createWorldCatalogClient(),
  })
}

function pdAndroidPinnedCell(): ContractCell {
  const cell = enumerateContractCells().find(
    (candidate) =>
      candidate.environment.stage === 'PD' &&
      candidate.hostTarget === 'android' &&
      candidate.trustConfig === 'pinned-ed25519' &&
      candidate.jdeProfile === 'default' &&
      candidate.locale === 'en-US',
  )
  if (cell === undefined) {
    throw new Error('Expected PD Android pinned trust cell is missing.')
  }
  return cell
}

describe('contract matrix behavioural derivation', () => {
  it('exercises the real Studio Quick Publish helper and Android catalog boot and passes the real matrix', async () => {
    const realSigning = await observeStudioPublishSigning(PROJECT_ROOT)
    expect(realSigning.sourcePath).toBe(STUDIO_QUICK_PUBLISH_SOURCE)
    expect(realSigning.signsEnvelope).toBe(true)
    expect(realSigning.detail).toContain('passes')

    const androidWiring = (await observeBootWiring(PROJECT_ROOT)).find(
      (wiring) => wiring.hostTarget === 'android',
    )
    expect(androidWiring?.sourcePath).toBe(ANDROID_CATALOG_SOURCE)
    expect(androidWiring?.hasPinnedTrustWiring).toBe(true)
    expect(androidWiring?.detail).toContain('pinned Ed25519 verifyOptions')

    const model = await buildModel(PROJECT_ROOT)
    const result = evaluateContractMatrix(model)
    expect(result.problems).toEqual([])
    expect(result.ok).toBe(true)
    expect(model.environmentBindingRefusalProbes?.map((probe) => probe.cell.hostTarget)).toEqual(
      expect.arrayContaining([...HOSTS]),
    )
    expect(
      model.environmentBindingRefusalProbes?.some(
        (probe) =>
          probe.cell.environment.stage === 'PD' &&
          probe.signedEnvironment === 'JDV920' &&
          probe.targetEnvironment === 'JPD920',
      ),
    ).toBe(true)
    expect(
      model.environmentBindingRefusalProbes?.some(
        (probe) =>
          probe.cell.environment.stage === 'DV' &&
          probe.signedEnvironment === 'JPD920' &&
          probe.targetEnvironment === 'JDV920',
      ),
    ).toBe(true)
    expect(
      model.environmentPolicyRefusalProbes?.map((probe) => probe.cell.environment.stage),
    ).toEqual(expect.arrayContaining(['UNKNOWN', 'EMPTY']))
    expect(model.environmentPolicyRefusalProbes?.map((probe) => probe.cell.hostTarget)).toEqual(
      expect.arrayContaining([...HOSTS]),
    )
    const androidPinnedCells = model.cells.filter(
      (entry) =>
        entry.cell.hostTarget === 'android' &&
        entry.cell.trustConfig === 'pinned-ed25519' &&
        entry.cell.environment.stage !== 'EMPTY',
    )
    expect(androidPinnedCells.length).toBeGreaterThan(0)
    for (const cellObservation of androidPinnedCells) {
      expect(cellObservation.blockedProducers).toEqual([])
      expect(cellObservation.emissions).toHaveLength(PRODUCER_IDS.length)
      for (const emission of cellObservation.emissions) {
        expect(emission.accepted).toBe(true)
        expect(emission.consumerSigned).toBe(true)
        expect(emission.format).toBe('ed25519-v2')
      }
    }
    const emptyCells = model.cells.filter((entry) => entry.cell.environment.stage === 'EMPTY')
    expect(emptyCells.length).toBeGreaterThan(0)
    for (const cellObservation of emptyCells) {
      expect(cellObservation.blockedProducers).toEqual(PRODUCER_IDS)
    }
  })

  it('turns studio-publish pairs red when the real Quick Publish helper omits signing', async () => {
    const fixtureRoot = makeLiveFixtureRoot({ omitQuickPublishSigning: true })
    const fixtureSigning = await observeStudioPublishSigning(fixtureRoot)
    expect(fixtureSigning.sourcePath).toBe(STUDIO_QUICK_PUBLISH_SOURCE)
    expect(fixtureSigning.signsEnvelope).toBe(false)
    expect(fixtureSigning.detail).toContain('omits signing')

    const fixtureResult = evaluateContractMatrix(await buildModel(fixtureRoot))
    expect(fixtureResult.ok).toBe(false)
    const fixturePublishProblems = fixtureResult.problems.filter(
      (problem) => problem.producer === 'studio-publish',
    )
    expect(fixturePublishProblems.length).toBeGreaterThan(0)
    expect(new Set(fixturePublishProblems.map((problem) => problem.cell?.hostTarget))).toEqual(
      new Set(HOSTS),
    )
    for (const problem of fixturePublishProblems) {
      expect(problem.code).toBe('producer-consumer-mismatch')
      expect(problem.cell?.trustConfig).toBe('pinned-ed25519')
      expect(problem.message).toContain('omits signing')
    }
  })

  it('refuses a PD Android configuration without a trust manifest before any catalog call', async () => {
    const keys = generateEd25519SigningKeyPair()
    const spec: StackSpec = {
      ...HELD_ORDERS_STACK,
      meta: { ...HELD_ORDERS_STACK.meta, targets: ['e1', 'android', 'ignition'] },
    }
    const serialized = JSON.stringify(
      signStackSpecEd25519(spec, {
        privateKeyHex: keys.privateKeyHex,
        keyId: 'pd-key-2026',
        version: '1.0.0',
        environment: 'JPD920',
      }),
    )
    const world = createWorldCatalogClient()
    const calls: string[] = []
    const tracked: OrchestrationClient = {
      supportsDispatchBarrier: true,
      invoke: async (orchestration, payload, options) => {
        calls.push(orchestration)
        return world.invoke(orchestration, payload, options)
      },
    }
    const outcome = await observeAndroidCatalogConsumer({
      rootDir: PROJECT_ROOT,
      cell: pdAndroidPinnedCell(),
      serialized,
      catalogClient: tracked,
      managedConfig: {},
    })
    expect(outcome.accepted).toBe(false)
    expect(outcome.consumerSigned).toBe(false)
    expect(outcome.consumerError).toContain('trust manifest is missing')
    expect(outcome.consumerError).toContain('JPD920')
    expect(calls).toEqual([])
  })

  it('turns Android trust pairs red when the real Android boot path ignores the embedded manifest', async () => {
    const fixtureRoot = makeLiveFixtureRoot({ omitAndroidTrustManifest: true })
    const androidWiring = (await observeBootWiring(fixtureRoot)).find(
      (wiring) => wiring.hostTarget === 'android',
    )
    expect(androidWiring?.hasPinnedTrustWiring).toBe(false)

    const fixtureResult = evaluateContractMatrix(await buildModel(fixtureRoot))
    expect(fixtureResult.ok).toBe(false)
    const androidPinnedProblems = fixtureResult.problems.filter(
      (problem) =>
        problem.cell?.hostTarget === 'android' && problem.cell?.trustConfig === 'pinned-ed25519',
    )
    expect(androidPinnedProblems.length).toBeGreaterThan(0)
    expect(
      androidPinnedProblems.some((problem) => problem.code === 'missing-boot-trust-wiring'),
    ).toBe(true)
  })

  it('turns the matrix red with item 16 when the real Android catalog ignores the signed environment', async () => {
    const fixtureRoot = makeLiveFixtureRoot({ ignoreSignedEnvironment: true })
    const fixtureResult = evaluateContractMatrix(await buildModel(fixtureRoot))
    expect(fixtureResult.ok).toBe(false)
    const bindingProblems = fixtureResult.problems.filter(
      (problem) => problem.code === 'environment-binding-fail-open',
    )
    expect(bindingProblems.length).toBeGreaterThan(0)
    expect(
      bindingProblems.some(
        (problem) =>
          problem.cell?.hostTarget === 'android' &&
          problem.message.includes('R9 item 16') &&
          problem.message.includes('signed for environment "JDV920"') &&
          problem.message.includes('target environment "JPD920"'),
      ),
    ).toBe(true)
  })

  it('turns the matrix red with item 5 when the real Android catalog treats unknown/missing environments as non-production', async () => {
    const fixtureRoot = makeLiveFixtureRoot({ treatUnknownEnvironmentAsNonProduction: true })
    const fixtureResult = evaluateContractMatrix(await buildModel(fixtureRoot))
    expect(fixtureResult.ok).toBe(false)
    const policyProblems = fixtureResult.problems.filter(
      (problem) => problem.code === 'environment-policy-fail-open',
    )
    expect(policyProblems.length).toBeGreaterThan(0)
    expect(
      policyProblems.some(
        (problem) =>
          problem.cell?.hostTarget === 'android' &&
          problem.message.includes('R9 item 5') &&
          problem.message.includes('"PRODJDE"'),
      ),
    ).toBe(true)
    expect(policyProblems.some((problem) => problem.message.includes('"(empty)"'))).toBe(true)
  })
})
