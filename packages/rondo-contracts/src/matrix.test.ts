import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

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
  type RefusalProbeObservation,
} from './evaluator.ts'
import { classifyStackEmission, makeUnverifiedV2Envelope } from './formats.ts'
import { buildLiveContractModel, observeBootWiring, observeStudioPublishSigning } from './live.ts'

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
  for (const cell of cells) {
    if (cell.environment.stage !== 'PD' || cell.trustConfig !== 'none') {
      continue
    }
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
  return { cells: cellObservations, bootWiring, pdNoneRefusalProbes }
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
const PUBLISH_MODAL_SOURCE = 'apps/studio/app/stacks/PublishPlayerModal.tsx'
const ANDROID_APP_SOURCE = 'apps/player-android/src/App.tsx'
const LIVE_SOURCE_FILES = [
  PUBLISH_MODAL_SOURCE,
  'apps/player/app/main.tsx',
  'apps/player/app/player/trust.ts',
  'packages/rondo-ignition-web/src/IgnitionStackHost.tsx',
  'packages/rondo-ignition-web/src/runtime-env.ts',
  ANDROID_APP_SOURCE,
  'apps/player-android/src/catalog.ts',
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
  readonly wireAndroidTrust?: boolean
}): string {
  const root = mkdtempSync(join(tmpdir(), 'rondo-contracts-fixture-'))
  fixtureRoots.push(root)
  for (const relativePath of LIVE_SOURCE_FILES) {
    const target = join(root, relativePath)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(resolve(PROJECT_ROOT, relativePath), target)
  }
  if (options?.omitQuickPublishSigning === true) {
    const modalPath = join(root, PUBLISH_MODAL_SOURCE)
    const original = readFileSync(modalPath, 'utf8')
    const unsigned = original.replace('    signing: resolvePublishSigning(st),\n', '')
    if (unsigned === original) {
      throw new Error('Fixture PublishPlayerModal did not contain the signing option.')
    }
    writeFileSync(modalPath, unsigned)
  }
  if (options?.wireAndroidTrust === true) {
    const appPath = join(root, ANDROID_APP_SOURCE)
    const original = readFileSync(appPath, 'utf8')
    const wired = original
      .replace(
        'function useCatalogState(',
        'const androidVerifyOptions = trustManifestToVerifyOptions(readStackTrustManifestGlobal({}))\n\nfunction useCatalogState(',
      )
      .replace(
        '        deviceId,\n      })',
        '        deviceId,\n        verifyOptions: androidVerifyOptions,\n      })',
      )
    if (wired === original || !wired.includes('verifyOptions: androidVerifyOptions')) {
      throw new Error('Fixture Android App did not contain the catalog refresh call.')
    }
    writeFileSync(appPath, wired)
  }
  return root
}

describe('contract matrix static evaluator', () => {
  it('derives the environment axis from DEFAULT_ENVIRONMENT_PROFILES', () => {
    expect(
      ENVIRONMENT_AXES.map((entry) => [entry.stage, entry.jdeEnvironment, entry.requireSignature]),
    ).toEqual([
      ['DV', 'JDV920', false],
      ['PY', 'JPY920', false],
      ['PD', 'JPD920', true],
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

describe('contract matrix source derivation', () => {
  it('derives studio-publish from PublishPlayerModal.tsx, is green while the real call site signs, and red without signing', async () => {
    const realSigning = observeStudioPublishSigning(PROJECT_ROOT)
    expect(realSigning.sourcePath).toBe(PUBLISH_MODAL_SOURCE)
    expect(realSigning.signsEnvelope).toBe(true)
    expect(realSigning.line).toBeGreaterThan(0)
    expect(realSigning.detail).toContain('passes signing')

    const realResult = evaluateContractMatrix(await buildModel(PROJECT_ROOT))
    expect(realResult.ok).toBe(false)
    expect(
      realResult.problems.filter(
        (problem) =>
          problem.producer === 'studio-publish' && problem.cell?.hostTarget !== 'android',
      ),
    ).toEqual([])
    for (const problem of realResult.problems) {
      expect(problem.cell?.hostTarget).toBe('android')
      expect(problem.cell?.trustConfig).toBe('pinned-ed25519')
      expect(problem.message).toContain('backlog item 4 (Android remainder)')
      expect(problem.message).toContain(ANDROID_APP_SOURCE)
    }

    const fixtureRoot = makeLiveFixtureRoot({ omitQuickPublishSigning: true })
    const fixtureSigning = observeStudioPublishSigning(fixtureRoot)
    expect(fixtureSigning.signsEnvelope).toBe(false)
    expect(fixtureSigning.detail).toContain('backlog item 13')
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
      expect(problem.message).toContain('backlog item 13')
      expect(problem.message).toContain(PUBLISH_MODAL_SOURCE)
    }
  })

  it('derives Android trust boot from App.tsx -> catalog.ts and reports backlog item 4 at the real call site', async () => {
    const androidWiring = observeBootWiring(PROJECT_ROOT).find(
      (wiring) => wiring.hostTarget === 'android',
    )
    expect(androidWiring?.sourcePath).toBe(ANDROID_APP_SOURCE)
    expect(androidWiring?.hasPinnedTrustWiring).toBe(false)
    expect(androidWiring?.line).toBeGreaterThan(0)
    expect(androidWiring?.detail).toContain('backlog item 4 (Android remainder)')

    const appSource = readFileSync(resolve(PROJECT_ROOT, ANDROID_APP_SOURCE), 'utf8')
    const expectedLine = appSource
      .slice(0, appSource.indexOf('loadAndroidJdeCatalog('))
      .split('\n').length
    expect(androidWiring?.line).toBe(expectedLine)

    const realResult = evaluateContractMatrix(await buildModel(PROJECT_ROOT))
    const androidPinnedProblems = realResult.problems.filter(
      (problem) =>
        problem.cell?.hostTarget === 'android' && problem.cell?.trustConfig === 'pinned-ed25519',
    )
    expect(
      androidPinnedProblems.some((problem) => problem.code === 'missing-boot-trust-wiring'),
    ).toBe(true)
    for (const problem of androidPinnedProblems) {
      expect(problem.message).toContain('backlog item 4 (Android remainder)')
      expect(problem.message).toContain(`${ANDROID_APP_SOURCE}:${expectedLine}`)
    }

    const fixtureRoot = makeLiveFixtureRoot({ wireAndroidTrust: true })
    const fixtureWiring = observeBootWiring(fixtureRoot).find(
      (wiring) => wiring.hostTarget === 'android',
    )
    expect(fixtureWiring?.hasPinnedTrustWiring).toBe(true)
    const fixtureResult = evaluateContractMatrix(await buildModel(fixtureRoot))
    expect(
      fixtureResult.problems.filter(
        (problem) =>
          problem.code === 'missing-boot-trust-wiring' && problem.cell?.hostTarget === 'android',
      ),
    ).toEqual([])
  })

  it('turns the whole matrix green when both fixture sources are fixed', async () => {
    const fixtureRoot = makeLiveFixtureRoot({ wireAndroidTrust: true })
    const result = evaluateContractMatrix(await buildModel(fixtureRoot))
    expect(result.problems).toEqual([])
    expect(result.ok).toBe(true)
  })
})
