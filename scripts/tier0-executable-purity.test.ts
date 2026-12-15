import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'

import { compareCodePoints } from './oxc-ast.ts'
import { loadTier0Manifest } from './tier0-purity.ts'

// Executable purity verification for every exported function across all Tier-0 decision kernels
// pinned in `docs/verifiability/tier0-manifest.json`:
// 1. Dynamically inspects every pinned kernel module and fails closed if any exported function
//    lacks executable purity test cases.
// 2. Deep-freezes every argument before invoking so any in-place input mutation throws immediately.
// 3. Evaluates distinct input tuples in repeated and interleaved order (A, B, A, B, A) and
//    asserts identical deterministic outputs (or identical thrown error name + message).

type ArgTuple = readonly unknown[]
type SamplePair = readonly [ArgTuple, ArgTuple]

type InvocationOutcome =
  | { readonly kind: 'return'; readonly value: unknown }
  | { readonly kind: 'throw'; readonly name: string; readonly message: string }

function deepFreeze<T>(value: T, seen = new Set<unknown>()): T {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return value
  }
  if (seen.has(value)) {
    return value
  }
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item, seen)
    }
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key], seen)
    }
  }
  return Object.freeze(value)
}

const FROZEN_MUTATION_RE =
  /read only property|not extensible|Cannot delete property|Cannot define property|Cannot add property/i

function invokePure(fn: (...args: unknown[]) => unknown, args: ArgTuple): InvocationOutcome {
  try {
    return { kind: 'return', value: fn(...args) }
  } catch (caught: unknown) {
    if (caught instanceof TypeError && FROZEN_MUTATION_RE.test(caught.message)) {
      throw new Error(`Pure function attempted to mutate a frozen input: ${caught.message}`, {
        cause: caught,
      })
    }
    if (caught instanceof Error) {
      return { kind: 'throw', name: caught.name, message: caught.message }
    }
    return { kind: 'throw', name: typeof caught, message: String(caught) }
  }
}

/**
 * Verifies frozen-input immutability and repeated/interleaved determinism (`A, B, A, B, A`)
 * for a pure function. Throws if any input is mutated or any repeated call diverges.
 */
export function assertExecutablePurity(
  label: string,
  fn: (...args: unknown[]) => unknown,
  samples: SamplePair,
): void {
  const argsA = deepFreeze(samples[0])
  const argsB = deepFreeze(samples[1])

  const rA1 = invokePure(fn, argsA)
  const rB1 = invokePure(fn, argsB)
  const rA2 = invokePure(fn, argsA)
  const rB2 = invokePure(fn, argsB)
  const rA3 = invokePure(fn, argsA)

  expect(rA2, `${label}: second call on input A diverged after interleaved call on B`).toEqual(rA1)
  expect(rA3, `${label}: third call on input A diverged after interleaved calls`).toEqual(rA1)
  expect(rB2, `${label}: second call on input B diverged after interleaved call on A`).toEqual(rB1)
}

const SAMPLE_RECORD_PENDING = {
  schemaVersion: '1',
  scopeKey: 'v2|single|stk|M30',
  attemptId: 'att-1',
  revision: 'rev-1',
  status: 'pending',
  stepIndex: 0,
  steps: [{ stepId: 's1', status: 'pending', updatedAtMs: 100 }],
  payload: { order: '100' },
  output: { prior: 1 },
  createdAtMs: 100,
  updatedAtMs: 100,
}

const SAMPLE_RECORD_CONFIRMED = {
  ...SAMPLE_RECORD_PENDING,
  status: 'confirmed',
  revision: 'rev-2',
}

const SAMPLE_RECORD_QUARANTINED = {
  ...SAMPLE_RECORD_PENDING,
  status: 'quarantined',
  revision: 'rev-q',
}

const REPLY_SCAN_SAMPLES: Readonly<Record<string, SamplePair>> = {
  isPlainRecord: [[{ a: 1 }], [[1, 2]]],
  ownField: [
    [{ a: 42 }, 'a'],
    [{ a: 42 }, 'toString'],
  ],
  summarizeReply: [[{ jde__status: 'SUCCESS', password: 'secret' }], [[1, 2, 3, { nested: true }]]],
  extractAisErrorMessage: [
    [{ message: 'Record locked' }],
    [{ fs_P4101: { errors: [{ DESC: 'Invalid branch' }] } }],
  ],
  isInvalidAisTokenReply: [[{ message: 'Invalid Token' }], [{ jde__status: 'SUCCESS' }]],
  hasContinueOnErrorWarning: [[{ jde__status: 'WARN' }], [{ jde__status: 'SUCCESS' }]],
  classifyReply: [
    [{ jde__status: 'SUCCESS' }, {}],
    [{ jde__status: 'ERROR', message: 'Failed' }, { treatWarningsAsError: true }],
  ],
  isJdeSuccess: [
    [{ jde__status: 'SUCCESS' }, {}],
    [{ jde__status: 'ERROR' }, {}],
  ],
}

const JDE_WIRE_SAMPLES: Readonly<Record<string, Readonly<Record<string, SamplePair>>>> = {
  'jde-wire:reply': {
    ...REPLY_SCAN_SAMPLES,
    classifyOutcome: [
      ['mutation', { jde__status: 'SUCCESS' }, {}],
      ['read', { rows: [{ ID: '1' }] }, {}],
    ],
    classifyReadOutcome: [
      [{ jde__status: 'SUCCESS' }, {}],
      [{ error: 'denied' }, {}],
    ],
    classifyMutationOutcome: [
      [{ jde__status: 'SUCCESS' }, {}],
      [{ foo: 1 }, {}],
    ],
  },
  'jde-wire:reply-scan': REPLY_SCAN_SAMPLES,
  'jde-wire:grid': {
    extractJdeGridRows: [
      [{ fs_P4101: { data: { gridData: { rowset: [{ ID: '1' }] } } } }, {}],
      [{ rows: [{ ID: '2' }] }, { maxRows: 10 }],
    ],
    jdeBrowseGrid: [
      [{ fs_P4101: { data: { gridData: { rowset: [{ ID: '1' }], summary: { records: 1 } } } } }],
      [{ jde__status: 'ERROR', message: 'Denied' }],
    ],
    isCompleteEnvelope: [
      [{ jde__status: 'SUCCESS', moreRecords: false }],
      [{ jde__status: 'SUCCESS', moreRecords: true }],
    ],
    isFormlessEnvelope: [[{ jde__status: 'SUCCESS' }], [{ fs_P4101: { errors: [] } }]],
    hasExplicitSuccessStatus: [[{ jde__status: 'SUCCESS' }], [{ foo: 1 }]],
    isMutationAck: [[{ jde__status: 'SUCCESS' }], [{ foo: 1 }]],
    isNamedFormAck: [
      [{ fs_P4101_W4101A: { errors: [] } }, 'fs_P4101_W4101A'],
      [{ fs_P4101_W4101A: { errors: ['bad'] } }, 'fs_P4101_W4101A'],
    ],
  },
}

const DURABLE_EFFECTS_SAMPLES: Readonly<Record<string, SamplePair>> = {
  isBlockingStatus: [['pending'], ['confirmed']],
  canSettleTransition: [
    ['pending', 'confirmed'],
    ['confirmed', 'rejected'],
  ],
  verdictToStepStatus: [['confirmed'], ['absent']],
  reconcileFallbackMessage: [['absent'], ['unknown']],
  isReconcileVerdictReleased: [['confirmed'], ['unknown']],
  shouldReleaseTerminalRecord: [
    ['confirmed', 'release'],
    ['uncertain', 'release'],
  ],
  resolveRejectedDispatchMode: [['not-sent'], ['sent']],
  resolveSettlementOutcome: [
    ['confirmed', 'sent'],
    ['rejected', 'sent'],
  ],
  decideThrownDispatchOutcome: [[true], [false]],
  isReconcilableRecord: [[SAMPLE_RECORD_PENDING], [SAMPLE_RECORD_CONFIRMED]],
  canDiscardQuarantinedRecord: [[SAMPLE_RECORD_QUARANTINED], [SAMPLE_RECORD_PENDING]],
  canReleaseTerminalRecord: [[SAMPLE_RECORD_CONFIRMED], [SAMPLE_RECORD_PENDING]],
  buildReconciledStepPatch: [
    [SAMPLE_RECORD_PENDING, 'confirmed', { doc: 1 }, 'Verified', 200],
    [SAMPLE_RECORD_PENDING, 'absent', undefined, 'Not found', 201],
  ],
  assertValidScopeKey: [['v2|single|stk|M30'], ['   ']],
  utf8ByteLength: [['hello'], ['café 🚀']],
  serializeCheckedRecord: [
    ['v2|single|stk|M30', SAMPLE_RECORD_PENDING],
    ['v2|single|stk|M30', SAMPLE_RECORD_CONFIRMED],
  ],
  computeClaimRecord: [
    [
      null,
      {
        scopeKey: 'v2|single|stk|M30',
        attemptId: 'att-1',
        nextRevision: 'rev-1',
        payload: { a: 1 },
        stepIndex: 0,
        steps: [],
        nowMs: 100,
      },
    ],
    [
      SAMPLE_RECORD_PENDING,
      {
        scopeKey: 'v2|single|stk|M30',
        attemptId: 'att-2',
        nextRevision: 'rev-2',
        payload: { a: 2 },
        stepIndex: 0,
        steps: [],
        nowMs: 101,
      },
    ],
  ],
  computeSettledRecord: [
    [
      SAMPLE_RECORD_PENDING,
      {
        scopeKey: 'v2|single|stk|M30',
        attemptId: 'att-1',
        expectedRevision: 'rev-1',
        nextRevision: 'rev-2',
        status: 'confirmed',
        output: { ok: true },
        nowMs: 200,
      },
    ],
    [
      SAMPLE_RECORD_PENDING,
      {
        scopeKey: 'v2|single|stk|M30',
        attemptId: 'att-1',
        expectedRevision: 'rev-wrong',
        nextRevision: 'rev-2',
        status: 'confirmed',
        nowMs: 200,
      },
    ],
  ],
  assertCanClearRecord: [
    ['v2|single|stk|M30', SAMPLE_RECORD_CONFIRMED, 'rev-2', false],
    ['v2|single|stk|M30', SAMPLE_RECORD_PENDING, 'rev-1', false],
  ],
}

const RONDO_STACKS_SAMPLES: Readonly<Record<string, Readonly<Record<string, SamplePair>>>> = {
  'rondo-stacks:approval-decision': {
    decideApproval: [
      [
        {
          tiers: [
            { id: 'low', label: 'Low', role: 'LOW', maxAmount: 1000, slaHours: 8 },
            { id: 'top', label: 'Top', role: 'TOP' },
          ],
          amountValue: 100,
          operatorRoles: ['LOW'],
          submittedAtMs: 1_700_000_000_000,
          nowMs: 1_700_003_600_000,
        },
      ],
      [
        {
          tiers: [{ id: 'top', label: 'Top', anyone: true }],
          amountValue: '1,250.50',
          operatorRoles: [],
          submittedAtMs: undefined,
          nowMs: 1_700_000_000_000,
        },
      ],
    ],
    resolveApprovalTier: [
      [
        [
          { id: 'low', label: 'Low', role: 'LOW', maxAmount: 1000 },
          { id: 'top', label: 'Top', role: 'TOP' },
        ],
        2500,
      ],
      [[{ id: 'top', label: 'Top', role: 'TOP' }], Number.NaN],
    ],
  },
  'rondo-stacks:values': {
    parseDecimal: [
      ['1,250.50', { allowCurrencyAndCommas: true }],
      ['not-a-number', {}],
    ],
    parseDecimalNumber: [
      ['42.5', {}],
      ['', {}],
    ],
    normalizeDecimal: [[0.1 + 0.2], [-0]],
    decimalAdd: [
      [0.1, 0.2],
      [10.5, 4.25],
    ],
    addDecimal: [
      ['1,250.50', 5, { allowCurrencyAndCommas: true }],
      [Number.MAX_VALUE, Number.MAX_VALUE],
    ],
    decimalSub: [
      [1.0, 0.9],
      [10, 3.5],
    ],
    decimalMul: [
      [0.1, 0.2],
      [3, 1.5],
    ],
    decimalDiv: [
      [10, 4],
      [10, 0],
    ],
    aggregate: [
      [[{ q: 1 }, { q: 2.5 }], 'sum', (r: { readonly q: number }) => r.q],
      [[{ q: 5 }, { q: 2 }], 'min', (r: { readonly q: number }) => r.q],
    ],
    formatDisplayValue: [[123.45], [{ id: 'A' }]],
  },
  'rondo-stacks:field-rules': {
    validateValue: [
      ['10', [{ kind: 'min', value: 5, message: 'Too small' }], 'Quantity'],
      ['-1', [{ kind: 'min', value: 0, message: 'Must be non-negative' }], 'Quantity'],
    ],
  },
  'rondo-stacks:identity-key': {
    canonicalKeyScalar: [
      ['00123', { numeric: false }],
      ['42.0', { numeric: true }],
    ],
    buildRowIdentityKey: [
      [{ ID: 'A-1', LINE: 1 }, ['ID', 'LINE']],
      [{ ID: '', LINE: 1 }, ['ID', 'LINE']],
    ],
  },
  'rondo-stacks:scope-key': {
    resolveStackScope: [
      [{ stackId: 'recv', branchPlant: 'M30' }],
      [{ stackId: 'recv', branchPlant: '' }],
    ],
    hasVerifiedBranchPlant: [
      [{ stackId: 'recv', branchPlant: 'M30', branchSource: 'user' }],
      [{ stackId: 'recv', branchPlant: '*NONE', branchSource: 'unspecified' }],
    ],
    buildStackScopeKey: [
      [{ stackId: 'recv', branchPlant: 'M30', branchSource: 'user' }],
      [{ stackId: 'recv', branchPlant: '*NONE', branchSource: 'unspecified' }],
    ],
    matchesStackScope: [
      [
        { stackId: 'recv', branchPlant: 'M30', branchSource: 'user' },
        { stackId: 'recv', branchPlant: 'M30', branchSource: 'user' },
      ],
      [
        { stackId: 'recv', branchPlant: 'M30', branchSource: 'user' },
        { stackId: 'recv', branchPlant: 'M40', branchSource: 'user' },
      ],
    ],
    resolveEffectScope: [['recv'], [{ stackId: 'recv', branchPlant: 'M30' }]],
    sameEffectScope: [
      ['recv', { stackId: 'recv', branchPlant: '*NONE' }],
      ['recv', { stackId: 'recv', branchPlant: 'M30' }],
    ],
    effectScopeKey: [
      ['single', { stackId: 'recv', branchPlant: 'M30' }],
      ['tx-step', { stackId: 'recv', branchPlant: 'M30' }, 'run-1', 'step-1'],
    ],
    effectScopePrefix: [
      ['single', { stackId: 'recv', branchPlant: 'M30' }],
      ['tx-run', 'recv'],
    ],
    parseEffectScopeKey: [['v2|single|recv|M30'], ['invalid.key']],
    matchEffectScopeKey: [
      ['v2|single|recv|M30', 'single', { stackId: 'recv', branchPlant: 'M30' }],
      ['v2|single|recv|M40', 'single', { stackId: 'recv', branchPlant: 'M30' }],
    ],
  },
  'rondo-stacks:scan-match-decision': {
    decideScanMatch: [
      [
        {
          rawBarcode: '001',
          pick: 'first',
          packEntries: [],
          packQuantityConfigured: false,
          rowQuantityConfigured: true,
          rows: [
            {
              row: { item: '001', qty: 2.5 },
              keyValues: [{ key: 'item', value: '001' }],
              eligible: true,
              quantity: 2.5,
            },
          ],
        },
      ],
      [
        {
          rawBarcode: 'MISSING',
          pick: 'unique',
          packEntries: [],
          packQuantityConfigured: false,
          rowQuantityConfigured: false,
          rows: [],
        },
      ],
    ],
  },
  'rondo-stacks:compare': {
    isTruncatedJdeReply: [[{ moreRecords: true }], [{ moreRecords: false }]],
    compareRows: [
      [[{ ID: '1', QTY: 5 }], [{ ID: '1', QTY: 5 }], { keys: ['ID'] }],
      [[{ ID: '1', QTY: 5 }], [{ ID: '1', QTY: 9 }], { keys: ['ID'], expect: [{ field: 'QTY' }] }],
    ],
    extractRowsForCompare: [[{ rows: [{ ID: '1' }] }], [[{ ID: '2' }]]],
    evaluateReconcileEvidence: [
      [
        {
          id: 'cp-1',
          specId: 'stk',
          bindingKey: 'save',
          orchestration: 'ORCH_SAVE',
          label: 'Save',
          inputsSummary: 'ID=1',
          status: 'uncertain',
          updatedAt: 100,
          reconcileInputs: { ID: '1', QTY: 5 },
        },
        { rows: [{ ID: '1', QTY: 5 }] },
        { keys: ['ID'], expect: [{ field: 'QTY' }] },
      ],
      [
        {
          id: 'cp-2',
          specId: 'stk',
          bindingKey: 'save',
          orchestration: 'ORCH_SAVE',
          label: 'Save',
          inputsSummary: 'ID=2',
          status: 'uncertain',
          updatedAt: 100,
          reconcileInputs: { ID: '2', QTY: 5 },
        },
        { rows: [{ ID: '1', QTY: 5 }] },
        { keys: ['ID'], expect: [{ field: 'QTY' }] },
      ],
    ],
  },
}

const ORCHESTRATOR_SCENARIO_SAMPLES: Readonly<Record<string, SamplePair>> = {
  composeScenarioPairs: [
    [
      { successful: 2n, failed: 3n },
      { successful: 4n, failed: 5n },
    ],
    [
      { successful: 1n, failed: 0n },
      { successful: 3n, failed: 2n },
    ],
  ],
  sumScenarioPairs: [
    [
      { successful: 2n, failed: 3n },
      { successful: 4n, failed: 5n },
    ],
    [
      { successful: 0n, failed: 0n },
      { successful: 1n, failed: 1n },
    ],
  ],
  countScenarioPairs: [
    [
      [
        {
          id: 'rule',
          name: 'Rule',
          type: 'Rule',
          transformations: [],
          trueActions: [
            {
              id: 'true',
              name: 'True',
              type: 'Notification',
              transformations: [],
              trueActions: [],
              falseActions: [],
              extra: {},
            },
          ],
          falseActions: [],
          extra: {},
        },
        {
          id: 'error',
          name: 'Error',
          type: 'Notification',
          transformations: [],
          trueActions: [],
          falseActions: [],
          extra: {},
          continueOnError: true,
        },
      ],
    ],
    [
      [
        {
          id: 'loop',
          name: 'Loop',
          type: 'Notification',
          transformations: [],
          trueActions: [],
          falseActions: [],
          extra: {},
          iterateOver: 'Rows',
        },
      ],
    ],
  ],
  formatScenarioTotal: [
    [1001n, 1000n],
    [999n, 1000n],
  ],
}

const RONDO_ORCHESTRATOR_SAMPLES: Readonly<Record<string, Readonly<Record<string, SamplePair>>>> = {
  'rondo-orchestrator:step-index': {
    allocateStepAllocationStamp: [[0], [41]],
    createStepBaseline: [
      [
        {
          namespace: 'a',
          snapshot: {
            orchestrationSteps: [{ id: 'a', trueActions: [{ id: 'a1' }] }],
          },
        },
      ],
      [
        {
          namespace: 'b',
          snapshot: {
            steps: [{ id: 'b' }],
          },
        },
      ],
    ],
    foldStepIdentity: [
      [
        {
          namespace: 'a',
          forest: [{ field: 'orchestrationSteps', rows: [{ key: 'k1:a:b:0', branches: [] }] }],
        },
        [
          {
            patch: {
              op: 'insert',
              path: ['orchestrationSteps'],
              index: 1,
              value: { id: 'n' },
            },
            allocationStamp: 1,
          },
        ],
      ],
      [
        {
          namespace: 'b',
          forest: [{ field: 'steps', rows: [{ key: 'k1:b:b:0', branches: [] }] }],
        },
        [
          {
            patch: { op: 'set', path: ['steps', 0, 'name'], value: 'Renamed' },
            allocationStamp: 2,
          },
        ],
      ],
    ],
    promoteStepIdentity: [
      [
        {
          namespace: 'a',
          forest: [{ field: 'steps', rows: [{ key: 'k1:a:b:0', branches: [] }] }],
          index: { entries: [], keys: [], byKey: new Map() },
        },
      ],
      [
        {
          namespace: 'b',
          forest: [],
          index: { entries: [], keys: [], byKey: new Map() },
        },
      ],
    ],
  },
}

const RONDO_UI_SAMPLES: Readonly<Record<string, SamplePair>> = {
  grabOffsetFromPointer: [
    [{ x: 50, y: 30 }, { x: 0, y: 0 }, 1],
    [{ x: 120, y: 60 }, { x: 20, y: 10 }, 0.85],
  ],
  projectLanding: [
    [
      { x: 100, y: 50 },
      { origin: { x: 10, y: 20 }, scroll: { x: 5, y: 5 }, zoom: 1.15 },
    ],
    [
      { x: 0, y: 0 },
      { origin: { x: 0, y: 0 }, scroll: { x: 0, y: 0 }, zoom: 1 },
    ],
  ],
  pointInRect: [
    [
      { x: 5, y: 5 },
      { left: 0, top: 0, right: 10, bottom: 10 },
    ],
    [
      { x: 50, y: 5 },
      { left: 0, top: 0, right: 10, bottom: 10 },
    ],
  ],
  pickClosestId: [
    [
      [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 10, y: 0 },
      ],
      { x: 3, y: 0 },
      'a',
      6,
    ],
    [
      [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 10, y: 0 },
      ],
      { x: 9, y: 0 },
      'a',
      6,
    ],
  ],
  chooseClosest: [
    [
      [
        { id: 'a', point: { x: 10, y: 10 } },
        { id: 'b', point: { x: 100, y: 10 } },
      ],
      { x: 50, y: 10 },
      { origin: { x: 0, y: 0 }, scroll: { x: 0, y: 0 }, zoom: 1 },
      'a',
      6,
    ],
    [
      [{ id: 'a', point: { x: 10, y: 10 } }],
      { x: 90, y: 10 },
      { origin: { x: 10, y: 0 }, scroll: { x: 5, y: 0 }, zoom: 1.15 },
      undefined,
      6,
    ],
  ],
  initialGestureState: [[], []],
  gestureTransition: [
    [
      {
        phase: 'idle',
        inside: true,
        prepared: false,
        shownId: undefined,
        shownMovable: false,
        outcome: 'pending',
      },
      { type: 'BEGIN', inside: true },
    ],
    [
      {
        phase: 'active',
        inside: true,
        prepared: true,
        shownId: 'b',
        shownMovable: true,
        outcome: 'pending',
      },
      { type: 'RELEASE', inside: true },
    ],
  ],
}

const TIER0_PURITY_SAMPLES: Readonly<Record<string, Readonly<Record<string, SamplePair>>>> = {
  ...JDE_WIRE_SAMPLES,
  'durable-effects:internal-utils': DURABLE_EFFECTS_SAMPLES,
  ...RONDO_STACKS_SAMPLES,
  'jde-orchestrator:scenario-count': ORCHESTRATOR_SCENARIO_SAMPLES,
  ...RONDO_ORCHESTRATOR_SAMPLES,
  'rondo-ui:drag-choice': RONDO_UI_SAMPLES,
}

describe('Tier-0 executable purity verification (frozen inputs + interleaved determinism)', () => {
  it('covers every exported runtime function across every kernel in tier0-manifest.json and proves frozen-input + interleaved purity', async () => {
    const rootDir = resolve('.')
    const manifest = loadTier0Manifest(rootDir)
    const missingCoverage: string[] = []
    let verifiedCount = 0

    for (const kernel of manifest.kernels) {
      const modUrl = pathToFileURL(resolve(rootDir, kernel.file)).href
      const mod = (await import(modUrl)) as Record<string, unknown>
      const exportedFunctions = Object.entries(mod)
        .filter(([, value]) => typeof value === 'function')
        .map(([name]) => name)
        .sort(compareCodePoints)

      const kernelSamples = TIER0_PURITY_SAMPLES[kernel.id]
      if (kernelSamples === undefined) {
        missingCoverage.push(`${kernel.id} (${kernel.file}): missing entire kernel sample table`)
        continue
      }

      for (const fnName of exportedFunctions) {
        const pair = kernelSamples[fnName]
        if (pair === undefined) {
          missingCoverage.push(`${kernel.id}#${fnName}: missing executable purity sample pair`)
          continue
        }
        const fn = mod[fnName] as (...args: unknown[]) => unknown
        assertExecutablePurity(`${kernel.id}#${fnName}`, fn, pair)
        verifiedCount += 1
      }
    }

    expect(missingCoverage).toEqual([])
    expect(verifiedCount).toBeGreaterThanOrEqual(50)
  })

  it('negative self-test: detects input mutation, hidden counters, and interleaved state leakage', () => {
    // 1. Input mutation throws immediately under deep-freeze
    const mutating = (input: { count: number }) => {
      input.count += 1
      return input.count
    }
    expect(() =>
      assertExecutablePurity('mutating', mutating as (...args: unknown[]) => unknown, [
        [{ count: 1 }],
        [{ count: 2 }],
      ]),
    ).toThrow(/attempted to mutate a frozen input/)

    // 2. Hidden counter diverges on repeated calls
    let counter = 0
    const statefulCounter = (x: number) => {
      counter += 1
      return x + counter
    }
    expect(() =>
      assertExecutablePurity(
        'statefulCounter',
        statefulCounter as (...args: unknown[]) => unknown,
        [[1], [2]],
      ),
    ).toThrow(/diverged/)

    // 3. Interleaved order-dependent state leakage diverges when A is followed by B then A
    let lastSeen = ''
    const leaky = (s: string) => {
      const out = `${lastSeen}:${s}`
      lastSeen = s
      return out
    }
    expect(() =>
      assertExecutablePurity('leaky', leaky as (...args: unknown[]) => unknown, [['A'], ['B']]),
    ).toThrow(/diverged/)
  })
})
