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
  normalizedStatus: [[' Success '], [null]],
  inspectReply: [
    [{ status: 503 }, {}],
    [{ status: 'ERROR' }, {}],
  ],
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
    settleReplyError: [
      [{ status: 'ERROR' }, 'mutation', false],
      [{ status: 503 }, 'mutation', true],
    ],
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
    hasCompleteSuccessStructure: [[{ status: 'SUCCESS' }], [{ moreRecords: true }]],
    hasMutationAckStructure: [[{ status: 'SUCCESS' }], [{ errorCode: 'INFO' }]],
    isMutationConfirmationEvidence: [[{ requiredKeys: ['doc'] }], [{ minAffectedRows: 0 }]],
    meetsMutationEvidence: [
      [{ doc: '001' }, { requiredKeys: ['doc'] }],
      [{ affectedRows: 0 }, { minAffectedRows: 1 }],
    ],
    hasCompleteRejectionStructure: [
      [{ errors: ['Bad item'] }],
      [{ errors: ['Bad item'], moreRecords: true }],
    ],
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
  'rondo-stacks:project-run': {
    captureProjectedStepOutput: [
      [{ orderNo: '100' }, '100'],
      ['raw', 'ext'],
    ],
    buildForEachProjectedOutput: [
      [[{ unitKey: 'u1', tempId: 'T1', serverId: 'S1', status: 'confirmed' }]],
      [[{ unitKey: 'u2', tempId: 'T2', status: 'uncertain' }]],
    ],
    projectRun: [
      [
        {
          runId: 'run-a',
          specId: 'stk',
          transactionId: 'tx',
          label: 'Tx',
          initialStatus: 'running',
          createdAt: 100,
          steps: [
            {
              stepId: 's1',
              label: 'S1',
              kind: 'orchestration',
              requiresStepOutput: true,
              requiresServerId: false,
              dependsOnStepIds: [],
            },
          ],
          blobRefs: [],
        },
        [
          {
            target: { kind: 'step', stepId: 's1' },
            scopeKey: 'v2|tx-step|stk|M30|run-a|s1',
            attemptId: 'att-1',
            revision: 'rev-1',
            status: 'confirmed',
            output: { reply: { doc: '1' }, extracted: '1' },
            updatedAtMs: 120,
          },
        ],
        { mode: 'live' },
      ],
      [
        {
          runId: 'run-b',
          specId: 'stk',
          transactionId: 'tx',
          label: 'Tx',
          initialStatus: 'queued',
          createdAt: 100,
          steps: [
            {
              stepId: 's1',
              label: 'S1',
              kind: 'orchestration',
              requiresStepOutput: false,
              requiresServerId: false,
              dependsOnStepIds: [],
            },
          ],
          blobRefs: [],
        },
        [
          {
            target: { kind: 'step', stepId: 's1' },
            scopeKey: 'v2|tx-step|stk|M30|run-b|s1',
            attemptId: 'att-2',
            revision: 'rev-2',
            status: 'pending',
            updatedAtMs: 130,
          },
        ],
        { mode: 'reload' },
      ],
    ],
    areStepPrerequisitesConfirmed: [
      [
        {
          runId: 'run-a',
          specId: 'stk',
          transactionId: 'tx',
          label: 'Tx',
          initialStatus: 'running',
          createdAt: 100,
          steps: [
            {
              stepId: 's1',
              label: 'S1',
              kind: 'orchestration',
              requiresStepOutput: false,
              requiresServerId: false,
              dependsOnStepIds: [],
            },
            {
              stepId: 's2',
              label: 'S2',
              kind: 'orchestration',
              requiresStepOutput: false,
              requiresServerId: false,
              dependsOnStepIds: ['s1'],
            },
          ],
          blobRefs: [],
        },
        {
          runId: 'run-a',
          specId: 'stk',
          transactionId: 'tx',
          label: 'Tx',
          status: 'running',
          currentStepIndex: 1,
          steps: [
            {
              stepId: 's1',
              label: 'S1',
              kind: 'orchestration',
              status: 'confirmed',
              attempts: 1,
              updatedAt: 110,
            },
            {
              stepId: 's2',
              label: 'S2',
              kind: 'orchestration',
              status: 'pending',
              attempts: 0,
              updatedAt: 100,
            },
          ],
          stepOutputs: { s1: { doc: '1' } },
          blobRefs: [],
          createdAt: 100,
          updatedAt: 110,
        },
        's2',
      ],
      [
        {
          runId: 'run-b',
          specId: 'stk',
          transactionId: 'tx',
          label: 'Tx',
          initialStatus: 'running',
          createdAt: 100,
          steps: [
            {
              stepId: 's1',
              label: 'S1',
              kind: 'orchestration',
              requiresStepOutput: false,
              requiresServerId: false,
              dependsOnStepIds: [],
            },
            {
              stepId: 's2',
              label: 'S2',
              kind: 'orchestration',
              requiresStepOutput: false,
              requiresServerId: false,
              dependsOnStepIds: ['s1'],
            },
          ],
          blobRefs: [],
        },
        {
          runId: 'run-b',
          specId: 'stk',
          transactionId: 'tx',
          label: 'Tx',
          status: 'running',
          currentStepIndex: 0,
          steps: [
            {
              stepId: 's1',
              label: 'S1',
              kind: 'orchestration',
              status: 'pending',
              attempts: 0,
              updatedAt: 100,
            },
            {
              stepId: 's2',
              label: 'S2',
              kind: 'orchestration',
              status: 'pending',
              attempts: 0,
              updatedAt: 100,
            },
          ],
          stepOutputs: {},
          blobRefs: [],
          createdAt: 100,
          updatedAt: 100,
        },
        's2',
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

const FLOW_TREE_SAMPLE_INDEX_A = {
  entries: [
    {
      key: 'k1:a:b:0',
      path: ['orchestrationSteps', 0],
      parent: null,
      arm: null,
      rawIndex: 0,
    },
    {
      key: 'k1:a:b:1',
      path: ['orchestrationSteps', 1],
      parent: null,
      arm: null,
      rawIndex: 1,
    },
  ],
  keys: ['k1:a:b:0', 'k1:a:b:1'],
  byKey: new Map([
    [
      'k1:a:b:0',
      { key: 'k1:a:b:0', path: ['orchestrationSteps', 0], parent: null, arm: null, rawIndex: 0 },
    ],
    [
      'k1:a:b:1',
      { key: 'k1:a:b:1', path: ['orchestrationSteps', 1], parent: null, arm: null, rawIndex: 1 },
    ],
  ]),
}

const FLOW_TREE_SAMPLE_INDEX_B = {
  entries: [
    { key: 'k1:a:b:0', path: ['steps', 0], parent: null, arm: null, rawIndex: 0 },
    {
      key: 'k1:a:b:1',
      path: ['steps', 0, 'trueActions', 0],
      parent: 'k1:a:b:0',
      arm: 'true',
      rawIndex: 0,
    },
  ],
  keys: ['k1:a:b:0', 'k1:a:b:1'],
  byKey: new Map([
    ['k1:a:b:0', { key: 'k1:a:b:0', path: ['steps', 0], parent: null, arm: null, rawIndex: 0 }],
    [
      'k1:a:b:1',
      {
        key: 'k1:a:b:1',
        path: ['steps', 0, 'trueActions', 0],
        parent: 'k1:a:b:0',
        arm: 'true',
        rawIndex: 0,
      },
    ],
  ]),
}

const FLOW_TREE_SNAPSHOT_A = {
  orchestrationSteps: [
    { id: 'a', name: 'A', type: 'Notification' },
    { id: 'b', name: 'B', type: 'Notification' },
  ],
}

const FLOW_TREE_SNAPSHOT_B = {
  steps: [
    {
      id: 'r',
      name: 'R',
      type: 'Rule',
      trueActions: [{ id: 't', name: 'T', type: 'Notification' }],
    },
  ],
}

const FLOW_TREE_A = {
  rootField: 'orchestrationSteps',
  rows: [
    {
      key: 'k1:a:b:0',
      name: 'A',
      isRule: false,
      trueBranch: { state: 'absent', rows: [] },
      falseBranch: { state: 'absent', rows: [] },
    },
    {
      key: 'k1:a:b:1',
      name: 'B',
      isRule: false,
      trueBranch: { state: 'absent', rows: [] },
      falseBranch: { state: 'absent', rows: [] },
    },
  ],
}

const FLOW_TREE_B = {
  rootField: 'steps',
  rows: [
    {
      key: 'k1:a:b:0',
      name: 'R',
      isRule: true,
      trueBranch: {
        state: 'list',
        rows: [
          {
            key: 'k1:a:b:1',
            name: 'T',
            isRule: false,
            trueBranch: { state: 'absent', rows: [] },
            falseBranch: { state: 'absent', rows: [] },
          },
        ],
      },
      falseBranch: { state: 'absent', rows: [] },
    },
  ],
}

const CANVAS_DOC_SAMPLE_A = {
  family: 'orchestration',
  omwObjectName: 'ORC_A',
  revision: 1,
  baseFingerprint: 'fp-a',
  selection: { kind: 'start' },
  conflicted: false,
  stepIndex: { entries: [], keys: [], byKey: new Map() },
  snapshot: {},
  nativeStepIdHighWater: 0,
}

const CANVAS_DOC_SAMPLE_B = {
  ...CANVAS_DOC_SAMPLE_A,
  omwObjectName: 'ORC_B',
  revision: 2,
  baseFingerprint: 'fp-b',
  selection: { kind: 'end' },
}

const CANVAS_CONTEXT_SAMPLE = { sessionId: 1, docLoadId: 2 }

const CANVAS_TICKET_SAMPLE_A = {
  sessionId: 1,
  docLoadId: 2,
  family: 'orchestration',
  omwObjectName: 'ORC_A',
  revision: 1,
  baseFingerprint: 'fp-a',
}

const CANVAS_TICKET_SAMPLE_B = {
  sessionId: 1,
  docLoadId: 2,
  family: 'orchestration',
  omwObjectName: 'ORC_A',
  revision: 9,
  baseFingerprint: 'fp-a',
}

const FLOW_LAYOUT_TREE_A = {
  rootField: 'steps',
  rows: [
    {
      key: 'k1:a:b:0',
      name: 'A',
      isRule: false,
      trueBranch: { state: 'absent', rows: [] },
      falseBranch: { state: 'absent', rows: [] },
    },
    {
      key: 'k1:a:b:1',
      name: 'B',
      isRule: false,
      trueBranch: { state: 'absent', rows: [] },
      falseBranch: { state: 'absent', rows: [] },
    },
  ],
}

const FLOW_LAYOUT_TREE_B = {
  rootField: 'steps',
  rows: [
    {
      key: 'k1:a:b:0',
      name: 'R',
      isRule: true,
      trueBranch: {
        state: 'list',
        rows: [
          {
            key: 'k1:a:b:1',
            name: 'T',
            isRule: false,
            trueBranch: { state: 'absent', rows: [] },
            falseBranch: { state: 'absent', rows: [] },
          },
        ],
      },
      falseBranch: {
        state: 'list',
        rows: [
          {
            key: 'k1:a:b:2',
            name: 'F',
            isRule: false,
            trueBranch: { state: 'absent', rows: [] },
            falseBranch: { state: 'absent', rows: [] },
          },
        ],
      },
    },
    {
      key: 'k1:a:b:3',
      name: 'B',
      isRule: false,
      trueBranch: { state: 'absent', rows: [] },
      falseBranch: { state: 'absent', rows: [] },
    },
  ],
}

const FLOW_LAYOUT_METRICS_A = {
  cardHeight: 60,
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
  laneLabelHeight: 16,
}

const FLOW_LAYOUT_METRICS_B = {
  cardHeight: 44,
  rowGap: 6,
  laneGap: 12,
  branchGap: 6,
  horizontalPadding: 8,
  laneLabelHeight: 12,
}

const FLOW_LAYOUT_INPUT_A = {
  tree: FLOW_LAYOUT_TREE_A,
  metrics: FLOW_LAYOUT_METRICS_A,
  width: 600,
  cardWidth: 580,
  arrangement: 'lanes',
}

const FLOW_LAYOUT_INPUT_B = {
  tree: FLOW_LAYOUT_TREE_B,
  metrics: FLOW_LAYOUT_METRICS_B,
  width: 360,
  cardWidth: 344,
  arrangement: 'stacked',
}

const FLOW_LAYOUT_CANDIDATES_A = [
  { id: 'origin', label: 'Origin', move: null, state: () => FLOW_LAYOUT_TREE_A },
  {
    id: 'move:end',
    label: 'Move to end of root',
    move: { lane: { kind: 'root' }, before: null },
    state: () => FLOW_LAYOUT_TREE_A,
  },
]

const FLOW_LAYOUT_CANDIDATES_B = [
  { id: 'origin', label: 'Origin', move: null, state: () => FLOW_LAYOUT_TREE_B },
  {
    id: 'move:root',
    label: 'Move to end of root',
    move: { lane: { kind: 'root' }, before: null },
    state: () => FLOW_LAYOUT_TREE_B,
  },
]

const FLOW_LAYOUT_SAMPLES: Readonly<Record<string, SamplePair>> = {
  arrangementForWidth: [[479], [480]],
  flowCardWidth: [
    [
      {
        tree: FLOW_LAYOUT_TREE_A,
        metrics: FLOW_LAYOUT_METRICS_A,
        width: 600,
        arrangement: 'lanes',
      },
    ],
    [
      {
        tree: FLOW_LAYOUT_TREE_B,
        metrics: FLOW_LAYOUT_METRICS_B,
        width: 360,
        arrangement: 'stacked',
      },
    ],
  ],
  flowDragCardWidth: [
    [
      {
        tree: FLOW_LAYOUT_TREE_A,
        metrics: FLOW_LAYOUT_METRICS_A,
        width: 600,
        arrangement: 'lanes',
        candidates: FLOW_LAYOUT_CANDIDATES_A,
      },
    ],
    [
      {
        tree: FLOW_LAYOUT_TREE_B,
        metrics: FLOW_LAYOUT_METRICS_B,
        width: 600,
        arrangement: 'lanes',
        candidates: FLOW_LAYOUT_CANDIDATES_B,
      },
    ],
  ],
  layoutFlow: [[FLOW_LAYOUT_INPUT_A], [FLOW_LAYOUT_INPUT_B]],
  flowLandings: [
    [{ ...FLOW_LAYOUT_INPUT_A, key: 'k1:a:b:0', candidates: FLOW_LAYOUT_CANDIDATES_A }],
    [{ ...FLOW_LAYOUT_INPUT_B, key: 'k1:a:b:1', candidates: FLOW_LAYOUT_CANDIDATES_B }],
  ],
  worldToClient: [
    [
      { x: 100, y: 50 },
      { origin: { x: 10, y: 20 }, scroll: { x: 5, y: 7 }, zoom: 1.15 },
    ],
    [
      { x: 0, y: 0 },
      { origin: { x: 0, y: 0 }, scroll: { x: 0, y: 0 }, zoom: 1 },
    ],
  ],
  clientToWorld: [
    [
      { x: 120, y: 70.5 },
      { origin: { x: 10, y: 20 }, scroll: { x: 5, y: 7 }, zoom: 1.15 },
    ],
    [
      { x: 100, y: 50 },
      { origin: { x: 0, y: 0 }, scroll: { x: 0, y: 0 }, zoom: 1 },
    ],
  ],
}

const TABLE_READ = {
  kind: 'read-jde',
  label: 'Lookup',
  detail: 'SELECT',
  target: { kind: 'table', objectId: 'F4101' },
}
const TABLE_WRITE = { ...TABLE_READ, kind: 'write-jde', label: 'Adjust', detail: 'UPDATE' }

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
  'rondo-orchestrator:flow-tree': {
    buildFlowTree: [
      [FLOW_TREE_SNAPSHOT_A, FLOW_TREE_SAMPLE_INDEX_A],
      [FLOW_TREE_SNAPSHOT_B, FLOW_TREE_SAMPLE_INDEX_B],
    ],
    flowTreeHasKey: [
      [FLOW_TREE_A, 'k1:a:b:0'],
      [FLOW_TREE_B, 'missing'],
    ],
    flowTreeLane: [
      [FLOW_TREE_A, { kind: 'root' }],
      [FLOW_TREE_B, { kind: 'branch', parent: 'k1:a:b:0', arm: 'true' }],
    ],
    planFlowTreeMove: [
      [FLOW_TREE_A, 'k1:a:b:0', { lane: { kind: 'root' }, before: null }],
      [FLOW_TREE_B, 'k1:a:b:1', { lane: { kind: 'root' }, before: null }],
    ],
    moveInFlowTree: [
      [FLOW_TREE_A, 'k1:a:b:0', { lane: { kind: 'root' }, before: null }],
      [FLOW_TREE_B, 'k1:a:b:1', { lane: { kind: 'root' }, before: null }],
    ],
    declareMoves: [
      [FLOW_TREE_A, 'missing-a'],
      [FLOW_TREE_B, 'missing-b'],
    ],
    flowTreeNodeOrder: [[FLOW_TREE_A], [FLOW_TREE_B]],
    flowTreeStepKeys: [[FLOW_TREE_A], [FLOW_TREE_B]],
    adjacentFlowTreeNode: [
      [FLOW_TREE_A, { kind: 'start' }, 1],
      [FLOW_TREE_B, { kind: 'end' }, -1],
    ],
    nodeRefEquals: [
      [{ kind: 'start' }, { kind: 'start' }],
      [{ kind: 'start' }, { kind: 'end' }],
    ],
    flowTreeLeftTarget: [
      [FLOW_TREE_A, { kind: 'step', key: 'k1:a:b:0' }],
      [FLOW_TREE_B, { kind: 'step', key: 'k1:a:b:1' }],
    ],
    flowTreeRightTarget: [
      [FLOW_TREE_A, { kind: 'step', key: 'k1:a:b:0' }, undefined],
      [FLOW_TREE_B, { kind: 'step', key: 'k1:a:b:0' }, undefined],
    ],
    flowTreeLaneMoveTarget: [
      [FLOW_TREE_A, 'k1:a:b:0', 1],
      [FLOW_TREE_B, 'k1:a:b:1', -1],
    ],
    flowTreeSlotAfter: [
      [FLOW_TREE_A, { kind: 'step', key: 'k1:a:b:0' }],
      [FLOW_TREE_B, { kind: 'start' }],
    ],
  },
  'rondo-orchestrator:flow-layout': FLOW_LAYOUT_SAMPLES,
  'rondo-orchestrator:canvas-command': {
    selectCanvasStep: [['k1:a:b:0'], ['k1:a:b:1']],
    selectedStepKeyOf: [[{ kind: 'step', key: 'k1:a:b:0' }], [{ kind: 'start' }]],
    isCanvasTicketCurrent: [
      [CANVAS_DOC_SAMPLE_A, CANVAS_TICKET_SAMPLE_A, CANVAS_CONTEXT_SAMPLE, true],
      [CANVAS_DOC_SAMPLE_B, CANVAS_TICKET_SAMPLE_B, CANVAS_CONTEXT_SAMPLE, true],
    ],
    planCanvasCommand: [
      [
        CANVAS_DOC_SAMPLE_A,
        {
          ticket: CANVAS_TICKET_SAMPLE_A,
          action: { kind: 'select', to: { kind: 'end' } },
        },
        CANVAS_CONTEXT_SAMPLE,
      ],
      [
        CANVAS_DOC_SAMPLE_B,
        {
          ticket: CANVAS_TICKET_SAMPLE_B,
          action: { kind: 'select', to: { kind: 'start' } },
        },
        CANVAS_CONTEXT_SAMPLE,
      ],
    ],
  },
  'rondo-orchestrator:effects': {
    deploymentScopeKey: [
      ['https://ais.example', 'DV', 'ORCH', 'ORDERS'],
      ['https://ais.example', 'PY', 'LEX', 'ADJUST'],
    ],
    effectsOf: [
      ['orchestration', { steps: [{ type: 'Rule', trueActions: [{ type: 'Connector' }] }] }],
      [
        'logic_extension',
        { statements: [{ kind: 'TableIO', operation: 'SELECT', table: 'F4101' }] },
      ],
    ],
    foldEffects: [
      [[TABLE_READ], { hasCycle: false, unresolvedRefs: [] }],
      [[TABLE_WRITE], { hasCycle: true, unresolvedRefs: ['Z', 'A', 'Z'] }],
    ],
    extractEffectTouchpoints: [[[TABLE_READ, TABLE_WRITE]], [[TABLE_READ]]],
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

const SERVLET_EVIDENCE_MESSAGES = {
  rejectFallback: 'Rejected',
  uncertainFallback: 'Uncertain',
  contradictionFallback: 'Contradiction',
  missingPositiveFallback: 'Missing positive',
}

const SERVLET_EVIDENCE_SAMPLES: Readonly<Record<string, SamplePair>> = {
  combineServletEvidence: [
    [
      {
        effect: 'mutation',
        wire: { outcome: 'confirmed', replyStatus: 'ok', rawSummary: '{}' },
        endpoint: { positive: true, negative: false, ambiguous: false },
        messages: SERVLET_EVIDENCE_MESSAGES,
      },
    ],
    [
      {
        effect: 'read',
        wire: { outcome: 'rejected', replyStatus: 'error', message: 'Bad', rawSummary: '{}' },
        endpoint: { positive: false, negative: true, ambiguous: false, rejectMessage: 'No' },
        messages: SERVLET_EVIDENCE_MESSAGES,
      },
    ],
  ],
  classifyMediaObjectUploadReply: [
    [{ fileUploaded: true, sequence: 3 }],
    [{ fileUploaded: 'maybe', sequence: '0' }],
  ],
  classifyMediaObjectTextReply: [
    [{ addTextStatus: 'OK', sequence: 1 }],
    [{ addTextStatus: false }],
  ],
  parseValidUbeJobNumber: [['0009001'], [0]],
  classifyUbeSubmitReply: [
    [{ jobNumber: 9001, jobStatus: 'D' }],
    [{ jobNumber: '9001', jobNbr: '9002' }],
  ],
  classifyFormServiceReply: [
    [{ fs_P4210_W4210A: { errors: [] } }, 'mutation'],
    [{ fs_P4210_W4210A: { errors: [] } }, 'read', { errors: ['Bad'], warnings: ['Check'] }],
  ],
}

const CANONICAL_JSON_SAMPLES: Readonly<Record<string, SamplePair>> = {
  canonicalizeJsonValue: [[{ b: [1, { z: 1, a: 2 }], '10': 'x', '2': 'y' }], ['plain']],
  parseWireJsonValue: [[{ b: 1, a: [true, null] }], [{ a: { b: 1 } }, { maxDepth: 1 }]],
  canonicalJson: [[{ b: 1, '10': 2, '2': 3, nested: { z: [1], a: undefined } }], [undefined]],
  deepFreezeValue: [[{ a: [1, { b: 2 }] }], [null]],
  freezeCanonicalJson: [[{ b: 'x', a: [1] }], [{ bad: Number.NaN }]],
  fnv1aHex: [['hello'], ['hello', 0x9e3779b1]],
  stableHash64: [['hello'], ['hello', 'domain']],
  // A typed array with elements cannot be frozen, so input B is a frozen array-like of bytes.
  stableBytesDigest: [[new Uint8Array(0)], [{ byteLength: 3, 0: 10, 1: 20, 2: 30 }]],
}

const COLLECTIONS_DECISION_SAMPLES: Readonly<Record<string, SamplePair>> = {
  decideCollectionAction: [
    [
      [{ item: 'A', qty: 1 }],
      { op: 'upsert', identity: ['item'], mergeSumKeys: ['qty'], incoming: { item: 'A', qty: 2 } },
    ],
    [
      [{ item: 'A' }, { item: 'B' }],
      {
        op: 'patch',
        identity: ['item'],
        predicateMatches: [false, true],
        rowPatches: [{}, { item: 'A' }],
      },
    ],
  ],
}

const SESSION_EXECUTION_ENVELOPE = {
  schemaVersion: 2,
  environment: 'PROD',
  userId: 'operator',
  role: 'SHIPPING',
  branchPlant: '30',
  targetIdentity: 'ais-east',
  specId: 'shipping',
  specVersion: '4',
}

const EXECUTION_ENVELOPE_VERIFY_SAMPLES: Readonly<Record<string, SamplePair>> = {
  readOptionalTrimmedString: [[' SHIPPING '], [42]],
  isSessionExecutionEnvelope: [[SESSION_EXECUTION_ENVELOPE], [{ schemaVersion: 1 }]],
  isOfflineExecutionEnvelope: [
    [
      {
        ...SESSION_EXECUTION_ENVELOPE,
        kind: 'offline-command',
        bindingKey: 'ship',
        bindingHash: 'binding-hash',
        orchestration: 'ShipOrder',
        mode: 'mutation',
      },
    ],
    [{ ...SESSION_EXECUTION_ENVELOPE, kind: 'offline-command' }],
  ],
  isTransactionExecutionEnvelope: [
    [
      {
        ...SESSION_EXECUTION_ENVELOPE,
        kind: 'transaction',
        transactionId: 'ship',
        planHash: 'plan',
      },
    ],
    [{ ...SESSION_EXECUTION_ENVELOPE, kind: 'transaction', planHash: '' }],
  ],
  collectSharedContextMismatches: [
    [{ ...SESSION_EXECUTION_ENVELOPE }, SESSION_EXECUTION_ENVELOPE],
    [{ ...SESSION_EXECUTION_ENVELOPE, branchPlant: '40' }, SESSION_EXECUTION_ENVELOPE],
  ],
  missingEnvelopeFailure: [['record'], ['transaction']],
  verifySessionExecutionEnvelope: [
    [{ persisted: { ...SESSION_EXECUTION_ENVELOPE }, currentEnvelope: SESSION_EXECUTION_ENVELOPE }],
    [{ persisted: undefined, currentEnvelope: SESSION_EXECUTION_ENVELOPE }],
  ],
}

const TIER0_PURITY_SAMPLES: Readonly<Record<string, Readonly<Record<string, SamplePair>>>> = {
  'rondo-stacks:execution-envelope-verify': EXECUTION_ENVELOPE_VERIFY_SAMPLES,
  'jde-wire:servlet-evidence': SERVLET_EVIDENCE_SAMPLES,
  'durable-effects:canonical-json': CANONICAL_JSON_SAMPLES,
  'rondo-stacks:collections-decision': COLLECTIONS_DECISION_SAMPLES,
  ...JDE_WIRE_SAMPLES,
  'durable-effects:internal-utils': DURABLE_EFFECTS_SAMPLES,
  ...RONDO_STACKS_SAMPLES,
  'jde-orchestrator:scenario-count': ORCHESTRATOR_SCENARIO_SAMPLES,
  'jde-orchestrator:step-kinds': {
    getStepKindSpec: [['Attachment'], ['Unknown']],
    toNativeStepDiscriminator: [['DataRequest'], ['Rule']],
    fromNativeStepDiscriminator: [['ServiceRequest', 'FORM_REQUEST'], ['LEX']],
    isValidNativeWireStepType: [
      ['ServiceRequest', 'DATA_REQUEST'],
      ['Rule', 'DATA_REQUEST'],
    ],
  },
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
