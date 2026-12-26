import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  compileExecutablePlanAsync,
  isCompiledExecutablePlan,
  lintStackSpec,
  lintStackSpecForPublish,
  preflightStackSpecForPublishAsync,
  publishJdeStackSpec,
  type StackSpec,
} from './core.ts'

function baseSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 'gc3-m11-test', title: 'M11 Gate Test', targets: ['e1', 'ignition'] },
    initialCard: 'main',
    initialState: {
      qty: 5,
      flag: true,
      label: 'ALPHA',
      items: [],
    },
    orchestrations: {
      readItem: { name: 'ORCH_READ', label: 'Read', mode: 'query', inputFormat: 'inputs' },
      postItem: { name: 'ORCH_POST', label: 'Post', mode: 'mutation', inputFormat: 'inputs' },
      approveItem: {
        name: 'ORCH_APPROVE',
        label: 'Approve',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    tags: {
      ackTag: { label: 'Ack', defaultPath: '[default]Line1/Ack', mode: 'write' },
    },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
    ...overrides,
  }
}

describe('GC-3.3 / GC-3.4 / GC-3.5: M11 unified async publish gate, R13.B3 rules, and R13.B4 static type checking', () => {
  it('GC-3.3: blocks publishJdeStackSpec and preflightStackSpecForPublishAsync on broken Psychoscript syntax with zero JDE calls', async () => {
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const brokenScriptSpec = baseSpec({
      scripts: {
        badScript: {
          label: 'Broken Script',
          code: 'function oops( { return 1',
        },
      },
    })

    const preflight = await preflightStackSpecForPublishAsync(brokenScriptSpec)
    expect(preflight.ok).toBe(false)
    if (!preflight.ok) {
      expect(preflight.findings.some((f) => f.code === 'SCRIPT_SYNTAX_ERROR')).toBe(true)
    }

    await expect(
      publishJdeStackSpec({ invoke: invokeSpy }, brokenScriptSpec, {
        category: 'Operations',
        role: '*ALL',
        version: '1.0.0',
        environment: 'JDV920',
        reviewedLiveText: null,
        journalStore: createMemoryJournalStore({ durability: 'strict' }),
      }),
    ).rejects.toThrow(/preflight/i)
    expect(invokeSpy).not.toHaveBeenCalled()
  })

  it('GC-3.4: catches ungated attachments.uploadBinding, writeTag, printLabel, and runUbe on approval cards + invalid SLA + invalid script call targets', () => {
    const spec = baseSpec({
      meta: {
        id: 'gc3-m11-test',
        title: 'M11 Gate Test',
        targets: ['e1', 'ignition'],
      },
      approvals: {
        poApproval: {
          label: 'PO Approval',
          amountExpr: { $state: 'qty' },
          approveBinding: 'approveItem',
          approveInputs: {},
          tiers: [{ id: 't1', label: 'Lead', role: 'LEAD', slaHours: 0, escalateToRole: '   ' }],
        },
      },
      scripts: {
        badCaller: {
          label: 'Bad Caller',
          mutates: false,
          code: `call('missingOrch', {}); call('postItem', {});`,
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Approval Card',
          blocks: [
            { kind: 'decisionBar', id: 'db', policyId: 'poApproval' },
            {
              kind: 'attachments',
              id: 'att',
              title: 'Docs',
              binding: 'readItem',
              inputs: {},
              uploadBinding: 'postItem',
            },
            {
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'b1',
                  label: 'Bypass',
                  variant: 'primary',
                  actions: [
                    { type: 'writeTag', tag: 'ackTag', value: true },
                    { type: 'printLabel', label: 'Tag', format: 'zpl', zplTemplate: '^XA^XZ' },
                    { type: 'runUbe', reportName: 'R42565', reportVersion: 'ZJDE0001' },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: 'orphanCaller',
          title: 'Orphan Caller',
          blocks: [
            {
              kind: 'actions',
              id: 'orphan-acts',
              buttons: [
                {
                  id: 'open-dead-drawer',
                  label: 'Open Dead Drawer',
                  actions: [{ type: 'navigate', cardId: 'deadDrawer', presentation: 'drawer' }],
                },
              ],
            },
          ],
        },
        {
          id: 'deadDrawer',
          title: 'Unreachable Drawer',
          blocks: [],
        },
      ],
    })

    const findings = lintStackSpec(spec)
    const ungated = findings.filter((f) => f.code === 'APPROVAL_MUTATION_NOT_GATED')
    expect(ungated.length).toBeGreaterThanOrEqual(4)
    expect(findings.some((f) => f.code === 'INVALID_APPROVAL_SLA')).toBe(true)
    expect(
      findings.some(
        (f) => f.code === 'UNKNOWN_ORCHESTRATION' && f.location === 'scripts.badCaller',
      ),
    ).toBe(true)
    expect(findings.some((f) => f.code === 'SCRIPT_READONLY_MUTATION_CALL')).toBe(true)
    expect(
      findings.some((f) => f.code === 'UNREACHABLE_CARD' && f.location === 'cards.deadDrawer'),
    ).toBe(true)
    const strictFindings = lintStackSpecForPublish(spec)
    expect(
      strictFindings.some(
        (f) => f.code === 'UNREACHABLE_CARD' && f.location === 'cards.orphanCaller',
      ),
    ).toBe(true)
  })

  it('GC-3.4: strict publish policy enforces confirmationEvidence, reconcileBinding, onFailure, confirmation, and required inputs as errors by default', async () => {
    const spec = baseSpec({
      orchestrations: {
        postItem: {
          name: 'ORCH_POST',
          label: 'Post',
          mode: 'mutation',
          inputFormat: 'inputs',
          declaredInputs: [{ name: 'OrderNo', type: 'String', required: true }],
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'go',
                  label: 'Go',
                  variant: 'primary',
                  actions: [{ type: 'callOrchestration', binding: 'postItem', inputs: {} }],
                },
              ],
            },
          ],
        },
      ],
    })

    const preflight = await preflightStackSpecForPublishAsync(spec)
    expect(preflight.ok).toBe(false)
    const gateFindings = preflight.findings.filter((f) => f.severity === 'error')
    const codes = new Set(gateFindings.map((f) => f.code))
    expect(codes.has('MUTATION_MISSING_CONFIRMATION_EVIDENCE')).toBe(true)
    expect(codes.has('MUTATION_MISSING_RECONCILE')).toBe(true)
    expect(codes.has('MUTATION_MISSING_ON_FAILURE')).toBe(true)
    expect(codes.has('MUTATION_WITHOUT_CONFIRM')).toBe(true)
    expect(codes.has('MISSING_REQUIRED_INPUT')).toBe(true)

    const compiled = await compileExecutablePlanAsync(spec)
    expect(compiled.ok).toBe(false)
    expect(isCompiledExecutablePlan({ spec })).toBe(false)
  })

  it('GC-3.5: catches UNKNOWN_STEP_OUTPUT, UNKNOWN_FIELD_PATH, and TYPE_MISMATCH statically', () => {
    const spec = baseSpec({
      derived: {
        badMath: { $math: { op: 'add', left: { $state: 'flag' }, right: 1 } },
        badSum: { $sum: { from: 'qty', field: 'amount' } },
      },
      transactions: {
        tx1: {
          label: 'Bad Tx',
          steps: [
            {
              id: 'step1',
              label: 'Step 1',
              kind: 'printLabel',
              zplTemplate: '^XA^FD{{step.step2.orderNo}}^FS^XZ',
              copies: 1,
            },
            {
              id: 'step2',
              label: 'Step 2',
              kind: 'orchestration',
              binding: 'postItem',
              inputs: {
                BadPrintField: { $step: 'step1.nonExistentField' },
                MissingState: { $state: 'neverDeclaredKey' },
              },
            },
          ],
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'banner',
              id: 'b1',
              tone: 'info',
              message: 'Check',
              visible: { op: 'gt', left: { $state: 'flag' }, right: 10 },
            },
          ],
        },
      ],
    })

    const findings = lintStackSpecForPublish(spec)
    const codes = new Set(findings.map((f) => f.code))
    expect(codes.has('UNKNOWN_STEP_OUTPUT')).toBe(true)
    expect(codes.has('UNKNOWN_FIELD_PATH')).toBe(true)
    expect(codes.has('TYPE_MISMATCH')).toBe(true)
  })
})
