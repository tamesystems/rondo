import { describeCell, type ContractCell, type HostTarget } from './axes.ts'
import {
  describeEmissionFormat,
  type ClassifiedEmission,
  type EmittedEnvelopeFormat,
} from './formats.ts'

export type ProducerId = 'studio-promotion' | 'studio-publish'

export const PRODUCER_IDS: readonly ProducerId[] = ['studio-promotion', 'studio-publish']

export interface CellEmissionObservation {
  readonly producer: ProducerId
  readonly format: EmittedEnvelopeFormat
  readonly algorithm?: string | undefined
  readonly keyId?: string | undefined
  readonly bytesLength: number
  readonly accepted: boolean
  readonly consumerSigned: boolean
  readonly consumerError?: string | undefined
  readonly producerNote?: string | undefined
}

export interface CellObservation {
  readonly cell: ContractCell
  emissions: CellEmissionObservation[]
  readonly blockedProducers: readonly ProducerId[]
}

export interface BootWiringObservation {
  readonly hostTarget: HostTarget
  readonly sourcePath: string
  readonly line: number
  readonly hasPinnedTrustWiring: boolean
  readonly detail: string
}

export interface RefusalProbeObservation {
  readonly cell: ContractCell
  readonly witnessId: string
  readonly witnessDescription: string
  readonly format: EmittedEnvelopeFormat
  accepted: boolean
  consumerSigned: boolean
  readonly consumerError?: string | undefined
}

export interface EnvironmentBindingRefusalProbeObservation {
  readonly cell: ContractCell
  readonly witnessId: string
  readonly witnessDescription: string
  readonly format: EmittedEnvelopeFormat
  readonly signedEnvironment: string
  readonly targetEnvironment: string
  accepted: boolean
  consumerSigned: boolean
  readonly consumerError?: string | undefined
}

export interface ContractObservation {
  readonly cells: readonly CellObservation[]
  bootWiring: BootWiringObservation[]
  readonly pdNoneRefusalProbes: readonly RefusalProbeObservation[]
  readonly environmentPolicyRefusalProbes?: readonly RefusalProbeObservation[] | undefined
  readonly environmentBindingRefusalProbes?:
    | readonly EnvironmentBindingRefusalProbeObservation[]
    | undefined
}

export type ContractProblemCode =
  | 'producer-consumer-mismatch'
  | 'missing-boot-trust-wiring'
  | 'pd-none-fail-open'
  | 'environment-policy-fail-open'
  | 'environment-binding-fail-open'
  | 'empty-matrix'

export interface ContractProblem {
  readonly code: ContractProblemCode
  readonly message: string
  readonly cell?: ContractCell | undefined
  readonly producer?: ProducerId | undefined
}

export interface ContractCheckResult {
  readonly ok: boolean
  readonly problems: readonly ContractProblem[]
  readonly checkedCells: number
  readonly checkedEmissions: number
  readonly checkedRefusals: number
}

function emissionDescription(emission: CellEmissionObservation): string {
  const classified: ClassifiedEmission = {
    format: emission.format,
    algorithm: emission.algorithm,
    keyId: emission.keyId,
  }
  return describeEmissionFormat(classified)
}

function producerMismatchProblem(
  cell: ContractCell,
  emission: CellEmissionObservation,
): ContractProblem {
  const reason =
    emission.consumerError ??
    (emission.format === 'malformed'
      ? 'emitted payload is neither a StackSpec nor a signed envelope'
      : 'consumer did not accept the emission')
  const producerNote = emission.producerNote === undefined ? '' : ` (${emission.producerNote})`
  return {
    code: 'producer-consumer-mismatch',
    producer: emission.producer,
    cell,
    message: `Broken pair [producer=${emission.producer} -> consumer=${cell.hostTarget}] ${describeCell(cell)}: producer emitted ${emissionDescription(emission)} (${emission.bytesLength} bytes), but consumer rejected it: ${reason}${producerNote}`,
  }
}

function bootWiringProblem(cell: ContractCell, wiring: BootWiringObservation): ContractProblem {
  let label = `${cell.hostTarget} host boot has no trust configuration`
  if (cell.hostTarget === 'classic-page') {
    label = 'Classic Player boot has no trust configuration'
  } else if (cell.hostTarget === 'android') {
    label = 'Android Player boot has no trust configuration'
  }
  return {
    code: 'missing-boot-trust-wiring',
    cell,
    message: `Broken pair [host=${cell.hostTarget} environment=${cell.environment.stage}/${cell.environment.jdeEnvironment} trust=${cell.trustConfig}]: ${label} (${wiring.sourcePath}:${wiring.line} ${wiring.detail})`,
  }
}

function refusalAcceptance(probe: RefusalProbeObservation): string {
  if (probe.format === 'unsigned') {
    return 'accepted unsigned StackSpec'
  }
  return probe.consumerSigned ? 'accepted with verified signature' : 'accepted unverified envelope'
}

function refusalProblem(probe: RefusalProbeObservation): ContractProblem {
  const acceptance = refusalAcceptance(probe)
  return {
    code: 'pd-none-fail-open',
    cell: probe.cell,
    message: `Broken pair [environment=PD with trust=none -> ${probe.cell.hostTarget}] ${describeCell(probe.cell)}: PD with pins absent ${acceptance} for refusal witness "${probe.witnessId}" (${probe.witnessDescription}, format=${probe.format}); PD must refuse everything`,
  }
}

function environmentLabel(cell: ContractCell): string {
  const environment = cell.environment.jdeEnvironment
  return environment === '' ? '(empty)' : environment
}

function policyRefusalProblem(probe: RefusalProbeObservation): ContractProblem {
  const acceptance = refusalAcceptance(probe)
  return {
    code: 'environment-policy-fail-open',
    cell: probe.cell,
    message: `Broken pair [environment-policy -> ${probe.cell.hostTarget}] ${describeCell(probe.cell)}: R9 item 5 (M6) unknown or missing environment "${environmentLabel(probe.cell)}" ${acceptance} for refusal witness "${probe.witnessId}" (${probe.witnessDescription}, format=${probe.format}); unknown/missing environments must use production signature policy`,
  }
}

function environmentBindingProblem(
  probe: EnvironmentBindingRefusalProbeObservation,
): ContractProblem {
  const acceptance = refusalAcceptance(probe)
  return {
    code: 'environment-binding-fail-open',
    cell: probe.cell,
    message: `Broken pair [environment-binding -> ${probe.cell.hostTarget}] ${describeCell(probe.cell)}: R9 item 16 (M6) consumer ${acceptance} for refusal witness "${probe.witnessId}" (${probe.witnessDescription}, format=${probe.format}) signed for environment "${probe.signedEnvironment}" but offered to target environment "${probe.targetEnvironment}"; the signed environment must match the target environment`,
  }
}

function productionWithoutPins(cell: ContractCell): boolean {
  return cell.environment.requireSignature && cell.trustConfig === 'none'
}

function emissionRefusalProblem(
  cell: ContractCell,
  emission: CellEmissionObservation,
): ContractProblem {
  const itemNote =
    cell.environment.stage === 'UNKNOWN' || cell.environment.stage === 'EMPTY'
      ? 'R9 item 5 (M6) unknown/missing environment'
      : 'environment'
  return {
    code: 'pd-none-fail-open',
    producer: emission.producer,
    cell,
    message: `Broken pair [environment=${cell.environment.stage}/${cell.environment.jdeEnvironment} with trust=none -> ${cell.hostTarget}] ${describeCell(cell)}: ${itemNote} with pins absent accepted producer ${emission.producer} emission ${emissionDescription(emission)} (${emission.bytesLength} bytes); production policy must refuse everything without pinned keys`,
  }
}

function evaluateCellObservation(
  observation: CellObservation,
  wiringByHost: ReadonlyMap<HostTarget, BootWiringObservation>,
): {
  problems: ContractProblem[]
  checkedEmissions: number
} {
  const problems: ContractProblem[] = []
  let checkedEmissions = 0
  const { cell } = observation
  const wiring = wiringByHost.get(cell.hostTarget)
  if (
    cell.trustConfig === 'pinned-ed25519' &&
    wiring !== undefined &&
    !wiring.hasPinnedTrustWiring
  ) {
    problems.push(bootWiringProblem(cell, wiring))
  }
  for (const emission of observation.emissions) {
    checkedEmissions += 1
    if (productionWithoutPins(cell)) {
      if (emission.accepted) {
        problems.push(emissionRefusalProblem(cell, emission))
      }
      continue
    }
    const requiresVerifiedSignature = cell.trustConfig === 'pinned-ed25519'
    const accepted =
      emission.accepted &&
      emission.format !== 'malformed' &&
      (!requiresVerifiedSignature || emission.consumerSigned)
    if (!accepted) {
      problems.push(producerMismatchProblem(cell, emission))
    }
  }
  return { problems, checkedEmissions }
}

function evaluateRefusalProbes(observation: ContractObservation): ContractProblem[] {
  const problems: ContractProblem[] = []
  for (const probe of observation.pdNoneRefusalProbes) {
    if (probe.accepted) {
      problems.push(refusalProblem(probe))
    }
  }
  for (const probe of observation.environmentPolicyRefusalProbes ?? []) {
    if (probe.accepted) {
      problems.push(policyRefusalProblem(probe))
    }
  }
  for (const probe of observation.environmentBindingRefusalProbes ?? []) {
    if (probe.accepted) {
      problems.push(environmentBindingProblem(probe))
    }
  }
  return problems
}

export function evaluateContractMatrix(observation: ContractObservation): ContractCheckResult {
  if (observation.cells.length === 0) {
    return {
      ok: false,
      problems: [
        {
          code: 'empty-matrix',
          message: 'Contract matrix declared zero cells; refusing to pass vacuously.',
        },
      ],
      checkedCells: 0,
      checkedEmissions: 0,
      checkedRefusals: 0,
    }
  }
  const wiringByHost = new Map<HostTarget, BootWiringObservation>()
  for (const wiring of observation.bootWiring) {
    wiringByHost.set(wiring.hostTarget, wiring)
  }
  const problems: ContractProblem[] = []
  let checkedEmissions = 0
  for (const cellObservation of observation.cells) {
    const result = evaluateCellObservation(cellObservation, wiringByHost)
    problems.push(...result.problems)
    checkedEmissions += result.checkedEmissions
  }
  problems.push(...evaluateRefusalProbes(observation))
  const checkedRefusals =
    observation.pdNoneRefusalProbes.length +
    (observation.environmentPolicyRefusalProbes?.length ?? 0) +
    (observation.environmentBindingRefusalProbes?.length ?? 0)
  return {
    ok: problems.length === 0,
    problems,
    checkedCells: observation.cells.length,
    checkedEmissions,
    checkedRefusals,
  }
}

function groupableProblemKey(problem: ContractProblem): string {
  return problem.message.replaceAll(/ jdeProfile=\S+/g, '').replaceAll(/ locale=\S+/g, '')
}

function formatContractProblems(problems: readonly ContractProblem[]): string[] {
  const groups = new Map<string, { readonly problem: ContractProblem; count: number }>()
  for (const problem of problems) {
    const key = `${problem.code}\u0000${groupableProblemKey(problem)}`
    const existing = groups.get(key)
    if (existing === undefined) {
      groups.set(key, { problem, count: 1 })
    } else {
      existing.count += 1
    }
  }
  return [...groups.values()].map(({ problem, count }) => {
    const suffix = count > 1 ? ` (affects ${count} axis cells across jdeProfile/locale)` : ''
    return `- [${problem.code}] ${problem.message}${suffix}`
  })
}

export function formatContractCheckResult(result: ContractCheckResult): string {
  const lines: string[] = []
  lines.push(
    `Contract matrix checked ${result.checkedCells} cells, ${result.checkedEmissions} producer emissions, and ${result.checkedRefusals} refusal probes.`,
  )
  if (result.ok) {
    lines.push('Contract matrix OK: every permitted emission is accepted by its routed consumer.')
    return lines.join('\n')
  }
  lines.push(`Contract matrix FAILED with ${result.problems.length} broken contract pair(s):`)
  lines.push(...formatContractProblems(result.problems))
  return lines.join('\n')
}
