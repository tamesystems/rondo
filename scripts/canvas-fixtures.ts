import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Deterministic synthetic fixtures for the Orchestrator flow canvas benchmarks and work-counter
// baselines. Every fixture is labelled synthetic; none is a captured JDE sample. Files are
// committed under fixtures/orchestrator/canvas and checked for exact drift by
// scripts/canvas-fixtures.test.ts.

export const CANVAS_FIXTURE_DIR = resolve(
  import.meta.dirname,
  '..',
  'fixtures',
  'orchestrator',
  'canvas',
)

export const CANVAS_FIXTURE_NAMES = ['steps-15', 'steps-50', 'steps-200', 'rules-16'] as const

export type CanvasFixtureName = (typeof CANVAS_FIXTURE_NAMES)[number]

export interface CanvasFixtureStep {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly omwObjectName?: string
  readonly description?: string
  readonly transformations?: readonly {
    readonly input: string
    readonly output: string
  }[]
  readonly trueActions?: readonly CanvasFixtureStep[]
  readonly falseActions?: readonly CanvasFixtureStep[]
}

export interface CanvasFixtureCounts {
  readonly steps: number
  readonly rules: number
  readonly nestedRules: number
  readonly emptyArms: number
  readonly sideBySideLanes: number
  readonly branchDepth: number
  readonly lanes: number
}

export interface CanvasFixtureFile {
  readonly schemaVersion: 1
  readonly fixture: CanvasFixtureName
  readonly synthetic: true
  readonly provenance: 'synthetic'
  readonly label: string
  readonly expectedSteps: number
  readonly dragStepId: string
  readonly counts: CanvasFixtureCounts
  readonly metaData: {
    readonly name: string
    readonly shortDesc: string
    readonly description: string
    readonly productCode: string
    readonly inputTypes: readonly Record<string, unknown>[]
    readonly outputs: readonly Record<string, unknown>[]
    readonly orchestrationSteps: readonly CanvasFixtureStep[]
  }
}

const ORDINARY_TYPES = ['Notification', 'DataRequest', 'FormRequest', 'Connector', 'Pause'] as const
const ORDINARY_UDOS = [
  'NTF_SyntheticStep',
  'SREQ_SyntheticRead',
  'SREQ_SyntheticForm',
  'CONN_SyntheticHook',
] as const

function ordinaryStep(id: string, label: string, ordinal: number): CanvasFixtureStep {
  const type = ORDINARY_TYPES[ordinal % ORDINARY_TYPES.length] ?? 'Notification'
  const udoBase = ORDINARY_UDOS[ordinal % ORDINARY_UDOS.length] ?? 'NTF_SyntheticStep'
  return {
    id,
    name: `${label} ${ordinal + 1}`,
    type,
    omwObjectName: `${udoBase}_${id}`,
    description: `Synthetic ${type} step ${label} ${ordinal + 1}.`,
    transformations:
      ordinal % 3 === 0 ? [{ input: 'Input1', output: `Target_${ordinal + 1}` }] : [],
  }
}

function ruleStep(
  id: string,
  label: string,
  trueActions: readonly CanvasFixtureStep[],
  falseActions: readonly CanvasFixtureStep[],
): CanvasFixtureStep {
  return {
    id,
    name: `${label} Rule`,
    type: 'Rule',
    omwObjectName: `RULE_${id}`,
    description: `Synthetic rule ${label}.`,
    transformations: [],
    trueActions,
    falseActions,
  }
}

interface WalkCounts {
  steps: number
  rules: number
  nestedRules: number
  emptyArms: number
  sideBySideLanes: number
  branchDepth: number
}

function collectCounts(steps: readonly CanvasFixtureStep[], depth: number, seed: WalkCounts): void {
  for (const step of steps) {
    seed.steps += 1
    if (step.type !== 'Rule') {
      continue
    }
    seed.rules += 1
    if (depth > 0) {
      seed.nestedRules += 1
    }
    seed.branchDepth = Math.max(seed.branchDepth, depth + 1)
    const trueActions = step.trueActions ?? []
    const falseActions = step.falseActions ?? []
    if (trueActions.length === 0) {
      seed.emptyArms += 1
    }
    if (falseActions.length === 0) {
      seed.emptyArms += 1
    }
    if (trueActions.length > 0 && falseActions.length > 0) {
      seed.sideBySideLanes += 1
    }
    collectCounts(trueActions, depth + 1, seed)
    collectCounts(falseActions, depth + 1, seed)
  }
}

function countFixtureSteps(steps: readonly CanvasFixtureStep[]): CanvasFixtureCounts {
  const seed: WalkCounts = {
    steps: 0,
    rules: 0,
    nestedRules: 0,
    emptyArms: 0,
    sideBySideLanes: 0,
    branchDepth: 0,
  }
  collectCounts(steps, 0, seed)
  return { ...seed, lanes: 1 + seed.rules * 2 }
}

function buildMixedSteps(
  stepCount: number,
  ruleCount: number,
  prefix: string,
): {
  readonly steps: readonly CanvasFixtureStep[]
  readonly dragStepId: string
} {
  if (ruleCount < 3) {
    throw new RangeError('Mixed fixture needs at least three rules for nested and empty arms')
  }
  const lead = ordinaryStep(`${prefix}-lead`, 'Synthetic Lead', 0)
  const nestedRule2 = ruleStep(
    `${prefix}-rule-2`,
    'Nested Empty Arm',
    [ordinaryStep(`${prefix}-r2-t`, 'Synthetic Nested True', 2)],
    [],
  )
  const nestedRule1 = ruleStep(
    `${prefix}-rule-1`,
    'Nested Lane',
    [ordinaryStep(`${prefix}-r1-t`, 'Synthetic Nested Lane True', 1)],
    [nestedRule2],
  )
  const rootRule0 = ruleStep(
    `${prefix}-rule-0`,
    'Side By Side',
    [nestedRule1],
    [ordinaryStep(`${prefix}-r0-f`, 'Synthetic Lane False', 3)],
  )
  const extraRules: CanvasFixtureStep[] = []
  for (let index = 3; index < ruleCount; index += 1) {
    extraRules.push(
      ruleStep(
        `${prefix}-rule-${index}`,
        `Sequential Empty ${index + 1}`,
        [ordinaryStep(`${prefix}-r${index}-t`, 'Synthetic Rule Arm', index + 3)],
        [],
      ),
    )
  }
  const fixedRoot: CanvasFixtureStep[] = [lead, rootRule0, ...extraRules]
  const fixed: CanvasFixtureStep[] = [...fixedRoot]
  const fixedCounts = countFixtureSteps(fixed)
  const remaining = stepCount - fixedCounts.steps
  if (remaining < 0) {
    throw new RangeError(`Fixture ${prefix} needs at least ${fixedCounts.steps} steps`)
  }
  const trailing: CanvasFixtureStep[] = []
  for (let index = 0; index < remaining; index += 1) {
    trailing.push(
      ordinaryStep(`${prefix}-s-${index + 1}`, 'Synthetic Step', fixedCounts.steps + index),
    )
  }
  return { steps: [...fixedRoot, ...trailing], dragStepId: lead.id }
}

function buildRules16Steps(): {
  readonly steps: readonly CanvasFixtureStep[]
  readonly dragStepId: string
} {
  const steps: CanvasFixtureStep[] = []
  let dragStepId = ''
  for (let index = 1; index <= 16; index += 1) {
    const truePause: CanvasFixtureStep = {
      id: `rules16-r${String(index).padStart(2, '0')}-true-pause`,
      name: `Rule ${index} True Pause`,
      type: 'Pause',
      description: `Synthetic true-arm pause for rule ${index}.`,
      transformations: [],
    }
    const falsePause: CanvasFixtureStep = {
      id: `rules16-r${String(index).padStart(2, '0')}-false-pause`,
      name: `Rule ${index} False Pause`,
      type: 'Pause',
      description: `Synthetic false-arm pause for rule ${index}.`,
      transformations: [],
    }
    if (index === 1) {
      dragStepId = truePause.id
    }
    steps.push(
      ruleStep(
        `rules16-r${String(index).padStart(2, '0')}`,
        `Rule ${index}`,
        [truePause],
        [falsePause],
      ),
    )
  }
  return { steps, dragStepId }
}

function createFixture(
  fixture: CanvasFixtureName,
  steps: readonly CanvasFixtureStep[],
  dragStepId: string,
  summary: string,
): CanvasFixtureFile {
  const counts = countFixtureSteps(steps)
  const metaName = `ORCH_CANVAS_SYNTHETIC_${fixture.toUpperCase().replaceAll('-', '_')}`
  return {
    schemaVersion: 1,
    fixture,
    synthetic: true,
    provenance: 'synthetic',
    label: `Synthetic canvas fixture ${fixture}: ${summary}. Not a captured JD Edwards orchestration.`,
    expectedSteps: counts.steps,
    dragStepId,
    counts,
    metaData: {
      name: metaName,
      shortDesc: `Synthetic ${summary}`,
      description: `Synthetic benchmark fixture for the Orchestrator flow canvas (${summary}). Not captured from EnterpriseOne.`,
      productCode: '55',
      inputTypes: [
        { name: 'BranchPlant', type: 'String', required: true, defaultValue: 'M30' },
        { name: 'Quantity', type: 'Numeric', defaultValue: '1' },
      ],
      outputs: [{ name: 'SyntheticResult', source: 'Synthetic.Output', type: 'String' }],
      orchestrationSteps: steps,
    },
  }
}

export function buildCanvasFixtures(): Readonly<Record<CanvasFixtureName, CanvasFixtureFile>> {
  const mixed15 = buildMixedSteps(15, 3, 's15')
  const mixed50 = buildMixedSteps(50, 10, 's50')
  const mixed200 = buildMixedSteps(200, 5, 's200')
  const rules16 = buildRules16Steps()
  return {
    'steps-15': createFixture(
      'steps-15',
      mixed15.steps,
      mixed15.dragStepId,
      '15 steps with mixed sequences and nested rules',
    ),
    'steps-50': createFixture(
      'steps-50',
      mixed50.steps,
      mixed50.dragStepId,
      '50 steps with mixed sequences and ten rules',
    ),
    'steps-200': createFixture(
      'steps-200',
      mixed200.steps,
      mixed200.dragStepId,
      '200 steps with mixed sequences and five rules',
    ),
    'rules-16': createFixture(
      'rules-16',
      rules16.steps,
      rules16.dragStepId,
      '16 sequential rules each with one Pause per arm',
    ),
  }
}

export function canvasFixtureFilename(name: CanvasFixtureName): string {
  return `${name}.json`
}

export function serializeCanvasFixture(fixture: CanvasFixtureFile): string {
  return `${JSON.stringify(fixture, null, 2)}\n`
}

export function writeCanvasFixtures(): readonly string[] {
  mkdirSync(CANVAS_FIXTURE_DIR, { recursive: true })
  const fixtureSet = buildCanvasFixtures()
  const written: string[] = []
  for (const name of CANVAS_FIXTURE_NAMES) {
    const path = resolve(CANVAS_FIXTURE_DIR, canvasFixtureFilename(name))
    writeFileSync(path, serializeCanvasFixture(fixtureSet[name]), 'utf8')
    written.push(path)
  }
  return written
}

if (import.meta.main) {
  for (const path of writeCanvasFixtures()) {
    process.stdout.write(`Wrote ${path}\n`)
  }
}
