import { describe, expect, it } from 'vite-plus/test'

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
