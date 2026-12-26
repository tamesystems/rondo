import { describe, expect, it } from 'vite-plus/test'

import {
  analyzeStackDataFlow,
  classifyActionEffect,
  compileStackIR,
  lintStackSpec,
  parseStackSpec,
  projectReadOnlyActions,
  resolveActionIntentKinds,
  resolveTransactionStepIntentKinds,
  STACK_ACTION_DESCRIPTORS,
  STACK_TRANSACTION_STEP_DESCRIPTORS,
  transactionStepBindingKey,
  type StackAction,
  type StackSpec,
  type TransactionStepSpec,
} from './core.ts'

const ACTION_SAMPLES: Readonly<Record<StackAction['type'], StackAction>> = {
  setState: { type: 'setState', key: 'x', value: 1 },
  navigate: { type: 'navigate', cardId: 'main' },
  closeDrawer: { type: 'closeDrawer' },
  callOrchestration: { type: 'callOrchestration', binding: 'queryBind', inputs: {} },
  runScript: { type: 'runScript', scriptId: 'readScript' },
  openE1App: { type: 'openE1App', appId: 'P4101', formId: 'W4101A' },
  openE1Ube: { type: 'openE1Ube', ubeId: 'R42565' },
  openFastPath: { type: 'openFastPath', command: 'P4101' },
  openMessageCenter: { type: 'openMessageCenter' },
  sendE1Email: { type: 'sendE1Email', formTitle: 'Title', parameterizedURL: 'url' },
  sendE1MeetingInvite: { type: 'sendE1MeetingInvite', formTitle: 'Title', parameterizedURL: 'url' },
  printLabel: { type: 'printLabel', label: 'Tag', format: 'zpl', zplTemplate: '^XA^XZ' },
  runUbe: { type: 'runUbe', reportName: 'R42565', reportVersion: 'XJDE0001' },
  writeTag: { type: 'writeTag', tag: 'ackTag', value: true },
  runTransaction: { type: 'runTransaction', transactionId: 'tx' },
  collection: { type: 'collection', op: 'clear', target: 'rows' },
  scanMatch: { type: 'scanMatch', rowsPath: 'rows', keys: ['id'] },
  if: { type: 'if', when: { op: 'eq', left: true, right: true }, onTrue: [] },
  assert: { type: 'assert', when: { op: 'eq', left: true, right: true }, message: 'ok' },
  confirm: { type: 'confirm', title: 'Title', message: 'Message' },
  feedback: { type: 'feedback', tone: 'success' },
  focusField: { type: 'focusField', stateKey: 'x' },
  freshnessCheck: {
    type: 'freshnessCheck',
    binding: 'queryBind',
    inputs: {},
    stagedRowsPath: 'rows',
    keys: ['id'],
  },
  resetState: { type: 'resetState' },
}

const TRANSACTION_STEP_SAMPLES: Readonly<Record<TransactionStepSpec['kind'], TransactionStepSpec>> =
  {
    orchestration: {
      id: 's1',
      label: 'Post',
      kind: 'orchestration',
      binding: 'mutationBind',
      inputs: {},
    },
    mediaUpload: {
      id: 's2',
      label: 'Attach',
      kind: 'mediaUpload',
      structure: 'GT4311',
      keyInputs: ['1'],
      filesStateKey: 'photos',
    },
    forEach: {
      id: 's3',
      label: 'Rows',
      kind: 'forEach',
      rowsPath: 'rows',
      itemKeyFields: ['id'],
      binding: 'mutationBind',
      inputs: {},
    },
    printLabel: {
      id: 's4',
      label: 'Print',
      kind: 'printLabel',
      zplTemplate: '^XA^XZ',
    },
    freshness: {
      id: 's5',
      label: 'Fresh',
      kind: 'freshness',
      binding: 'queryBind',
      inputs: {},
      stagedRowsPath: 'rows',
      keys: ['id'],
    },
  }

function preflightSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 'r11-13-preflight', title: 'R11.13 Preflight' },
    orchestrations: {
      queryBind: {
        name: 'ORCH_QUERY',
        label: 'Query',
        mode: 'query',
        inputFormat: 'inputs',
      },
      mutationBind: {
        name: 'ORCH_MUTATION',
        label: 'Mutation',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      formBind: {
        name: 'FS_MUTATION',
        label: 'Form Mutation',
        mode: 'mutation',
        inputFormat: 'inputs',
        formService: { formName: 'P4101_W4101A', formServiceAction: 'C', submitControlId: '12' },
      },
    },
    scripts: {
      readScript: { label: 'Read', code: 'return 1' },
      writeScript: { label: 'Write', code: 'return 1', mutates: true },
    },
    tags: {
      ackTag: { label: 'Ack', mode: 'write', defaultPath: '[default]Line1/Ack' },
      readTag: { label: 'Read', mode: 'read', defaultPath: '[default]Line1/Read' },
    },
    transactions: {
      tx: {
        label: 'Tx',
        steps: [
          TRANSACTION_STEP_SAMPLES.orchestration,
          TRANSACTION_STEP_SAMPLES.mediaUpload,
          TRANSACTION_STEP_SAMPLES.forEach,
          TRANSACTION_STEP_SAMPLES.printLabel,
          TRANSACTION_STEP_SAMPLES.freshness,
        ],
      },
    },
    initialState: {},
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
    ...overrides,
  }
}

describe('R11.13 preflight — exhaustive action intent metadata', () => {
  it('declares intent metadata for every StackAction type', () => {
    const kinds = Object.keys(ACTION_SAMPLES)
    expect(Object.keys(STACK_ACTION_DESCRIPTORS).toSorted()).toEqual(kinds.toSorted())
    for (const kind of kinds) {
      const descriptor = STACK_ACTION_DESCRIPTORS[kind as StackAction['type']]
      expect(Object.hasOwn(descriptor, 'intentKinds'), `${kind} lacks intent metadata`).toBe(true)
      expect(Array.isArray(descriptor.intentKinds), `${kind} intentKinds must be an array`).toBe(
        true,
      )
      expect(descriptor.baseEffect, `${kind} effect class`).toBeTypeOf('string')
    }
  })

  it('resolves binding-dependent and nested intent kinds without authorizing dispatch', () => {
    const spec = preflightSpec()
    const intents = (action: StackAction) => resolveActionIntentKinds(spec, action)

    expect(intents({ type: 'setState', key: 'x', value: 1 })).toEqual([])
    expect(intents({ type: 'callOrchestration', binding: 'queryBind', inputs: {} })).toEqual([])
    expect(intents({ type: 'callOrchestration', binding: 'mutationBind', inputs: {} })).toEqual([
      'orchestration',
    ])
    expect(intents({ type: 'callOrchestration', binding: 'formBind', inputs: {} })).toEqual([
      'formService',
    ])
    expect(
      intents({
        type: 'callOrchestration',
        binding: 'mutationBind',
        inputs: {},
        onSuccess: [
          { type: 'printLabel', label: 'Tag', format: 'zpl', zplTemplate: '^XA^XZ' },
          { type: 'writeTag', tag: 'ackTag', value: true },
        ],
      }),
    ).toEqual(['orchestration', 'print', 'tag'])
    expect(
      intents({
        type: 'if',
        when: { op: 'eq', left: true, right: true },
        onTrue: [{ type: 'writeTag', tag: 'ackTag', value: true }],
      }),
    ).toEqual(['tag'])
    expect(intents({ type: 'runScript', scriptId: 'readScript' })).toEqual([])
    expect(intents({ type: 'runScript', scriptId: 'writeScript' })).toEqual([
      'orchestration',
      'formService',
    ])
    expect(
      intents({ type: 'printLabel', label: 'Tag', format: 'zpl', zplTemplate: '^XA^XZ' }),
    ).toEqual(['print'])
    expect(
      intents({
        type: 'printLabel',
        label: 'Report',
        format: 'jdeReport',
        binding: 'formBind',
      }),
    ).toEqual(['formService'])
    expect(
      intents({
        type: 'printLabel',
        label: 'Report',
        format: 'jdeReport',
        binding: 'queryBind',
      }),
    ).toEqual([])
    expect(intents({ type: 'runUbe', reportName: 'R42565', reportVersion: 'XJDE0001' })).toEqual([
      'ube',
    ])
    expect(intents({ type: 'writeTag', tag: 'ackTag', value: true })).toEqual(['tag'])
    expect(intents({ type: 'writeTag', tag: 'readTag', value: true })).toEqual([])
    expect(intents({ type: 'runTransaction', transactionId: 'tx' })).toEqual([
      'orchestration',
      'moUpload',
      'print',
    ])
    expect(
      intents({
        type: 'printLabel',
        label: 'Report',
        format: 'jdeReport',
        binding: 'mutationBind',
        inputs: {},
      }),
    ).toEqual(['orchestration'])
  })

  it('keeps print separate from host and preserves nested binding-dependent effect classification', () => {
    const spec = preflightSpec()
    expect(STACK_ACTION_DESCRIPTORS.printLabel.baseEffect).not.toBe('host')
    expect(
      classifyActionEffect(spec, {
        type: 'printLabel',
        label: 'Tag',
        format: 'zpl',
        zplTemplate: '^XA^XZ',
      }),
    ).toBe('print')
    expect(
      classifyActionEffect(spec, {
        type: 'printLabel',
        label: 'Report',
        format: 'jdeReport',
        binding: 'queryBind',
      }),
    ).toBe('read')
    expect(
      classifyActionEffect(spec, {
        type: 'callOrchestration',
        binding: 'queryBind',
        inputs: {},
        onSuccess: [{ type: 'writeTag', tag: 'ackTag', value: true }],
      }),
    ).toBe('mutation')
    expect(
      classifyActionEffect(spec, {
        type: 'callOrchestration',
        binding: 'queryBind',
        inputs: {},
        onSuccess: [{ type: 'printLabel', label: 'Tag', format: 'zpl', zplTemplate: '^XA^XZ' }],
      }),
    ).toBe('print')
    const projected = projectReadOnlyActions(spec, [
      { type: 'printLabel', label: 'Tag', format: 'zpl', zplTemplate: '^XA^XZ' },
      {
        type: 'callOrchestration',
        binding: 'queryBind',
        inputs: {},
        onSuccess: [
          { type: 'printLabel', label: 'Tag', format: 'zpl', zplTemplate: '^XA^XZ' },
          { type: 'writeTag', tag: 'ackTag', value: true },
          { type: 'setState', key: 'ok', value: true },
        ],
      },
    ])
    expect(projected).toHaveLength(1)
    expect(projected[0]?.type).toBe('callOrchestration')
    if (projected[0]?.type === 'callOrchestration') {
      expect(projected[0].onSuccess).toEqual([{ type: 'setState', key: 'ok', value: true }])
    }
  })
})

describe('R11.13 preflight — exhaustive transaction step metadata and gates', () => {
  it('declares validation, handling, editing and reference metadata for every step kind', () => {
    const kinds = Object.keys(TRANSACTION_STEP_SAMPLES)
    expect(Object.keys(STACK_TRANSACTION_STEP_DESCRIPTORS).toSorted()).toEqual(kinds.toSorted())
    for (const kind of kinds) {
      const descriptor = STACK_TRANSACTION_STEP_DESCRIPTORS[kind as TransactionStepSpec['kind']]
      expect(descriptor.validation, `${kind} validation metadata`).toBeTruthy()
      expect(descriptor.handling, `${kind} handling metadata`).toBeTruthy()
      expect(descriptor.editing, `${kind} editing metadata`).toBeTruthy()
      expect(descriptor.references, `${kind} references metadata`).toBeDefined()
      expect(Array.isArray(descriptor.intentKinds), `${kind} intentKinds`).toBe(true)
    }
  })

  it('resolves transaction step intent kinds with binding-dependent classification', () => {
    const spec = preflightSpec()
    expect(resolveTransactionStepIntentKinds(spec, TRANSACTION_STEP_SAMPLES.orchestration)).toEqual(
      ['orchestration'],
    )
    expect(
      resolveTransactionStepIntentKinds(spec, {
        id: 's1',
        label: 'Post',
        kind: 'orchestration',
        binding: 'formBind',
        inputs: {},
      }),
    ).toEqual(['formService'])
    expect(resolveTransactionStepIntentKinds(spec, TRANSACTION_STEP_SAMPLES.forEach)).toEqual([
      'orchestration',
    ])
    expect(resolveTransactionStepIntentKinds(spec, TRANSACTION_STEP_SAMPLES.mediaUpload)).toEqual([
      'moUpload',
    ])
    expect(resolveTransactionStepIntentKinds(spec, TRANSACTION_STEP_SAMPLES.printLabel)).toEqual([
      'print',
    ])
    expect(resolveTransactionStepIntentKinds(spec, TRANSACTION_STEP_SAMPLES.freshness)).toEqual([])
    expect(transactionStepBindingKey(TRANSACTION_STEP_SAMPLES.orchestration)).toBe('mutationBind')
    expect(transactionStepBindingKey(TRANSACTION_STEP_SAMPLES.forEach)).toBe('mutationBind')
    expect(transactionStepBindingKey(TRANSACTION_STEP_SAMPLES.freshness)).toBe('queryBind')
    expect(transactionStepBindingKey(TRANSACTION_STEP_SAMPLES.mediaUpload)).toBeUndefined()
    expect(transactionStepBindingKey(TRANSACTION_STEP_SAMPLES.printLabel)).toBeUndefined()
  })

  it('validates every transaction step kind exhaustively and rejects malformed steps', () => {
    expect(parseStackSpec(preflightSpec()).ok).toBe(true)
    const badSteps: readonly {
      readonly kind: TransactionStepSpec['kind']
      readonly raw: Record<string, unknown>
    }[] = [
      { kind: 'orchestration', raw: { id: 's1', label: 'Bad', kind: 'orchestration', inputs: {} } },
      {
        kind: 'mediaUpload',
        raw: {
          id: 's2',
          label: 'Bad',
          kind: 'mediaUpload',
          keyInputs: [],
          filesStateKey: 'photos',
        },
      },
      {
        kind: 'forEach',
        raw: {
          id: 's3',
          label: 'Bad',
          kind: 'forEach',
          rowsPath: 'rows',
          itemKeyFields: [],
          binding: 'mutationBind',
          inputs: {},
        },
      },
      { kind: 'printLabel', raw: { id: 's4', label: 'Bad', kind: 'printLabel' } },
      {
        kind: 'freshness',
        raw: {
          id: 's5',
          label: 'Bad',
          kind: 'freshness',
          binding: 'queryBind',
          inputs: {},
          stagedRowsPath: 'rows',
          keys: [],
        },
      },
    ]
    for (const { kind, raw } of badSteps) {
      const parsed = parseStackSpec({
        ...preflightSpec(),
        transactions: {
          bad: { label: 'Bad Tx', steps: [raw] },
        },
      })
      expect(parsed.ok, `${kind} malformed step must be rejected`).toBe(false)
      if (!parsed.ok) {
        expect(parsed.errors.join(' ')).toContain(`transactions.bad.steps[0]`)
      }
    }
  })

  it('wires transaction step references into lint, lineage, and compiled IR for every binding step kind', () => {
    const spec = preflightSpec({
      transactions: {
        tx: {
          label: 'Tx',
          steps: [
            {
              id: 's1',
              label: 'Post',
              kind: 'orchestration',
              binding: 'missingOrch',
              inputs: {},
            },
            {
              id: 's3',
              label: 'Rows',
              kind: 'forEach',
              rowsPath: 'rows',
              itemKeyFields: ['id'],
              binding: 'missingOrch',
              inputs: {},
            },
            {
              id: 's5',
              label: 'Fresh',
              kind: 'freshness',
              binding: 'missingOrch',
              inputs: {},
              stagedRowsPath: 'rows',
              keys: ['id'],
            },
          ],
        },
      },
    })
    const findings = lintStackSpec(spec)
    expect(findings.filter((finding) => finding.code === 'UNKNOWN_ORCHESTRATION')).toHaveLength(3)
    const flow = analyzeStackDataFlow(spec)
    expect(flow.byOrchestration['missingOrch']).toHaveLength(3)
    const ir = compileStackIR(spec)
    expect(ir.orchestrationCalls.filter((call) => call.bindingKey === 'missingOrch')).toHaveLength(
      3,
    )
  })
})
