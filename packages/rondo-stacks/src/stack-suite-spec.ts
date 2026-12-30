import type { JdeOutcomeStatus } from './classify.ts'
import { needsConfirmation } from './session-helpers.ts'
import type { MutationBinding, StackAction, StackSpec } from './spec.ts'
import { validateNodeAgainstDoc, type SpecSchemaNode } from './spec-schema-dsl.ts'
import { STACK_SPEC_SCHEMA_DOC } from './spec-schema-source.ts'
import { walkStackSpec } from './stack-ir.ts'

// R13.B5 author test suite model, boundary parser, and deterministic baseline generator.

export type StackTestOutcome = 'success' | 'failure' | 'unknown' | 'timeout'

export const STACK_TEST_OUTCOMES: readonly StackTestOutcome[] = [
  'success',
  'failure',
  'unknown',
  'timeout',
]

export type StackTestStep =
  | { readonly kind: 'navigate'; readonly cardId: string }
  | { readonly kind: 'setState'; readonly key: string; readonly value: unknown }
  | { readonly kind: 'press'; readonly buttonId: string }
  | { readonly kind: 'run'; readonly actions: readonly StackAction[] }
  | { readonly kind: 'confirm' }

export interface StackTestFixture {
  readonly state?: Readonly<Record<string, unknown>> | undefined
  /** Scripted reply outcome per mutation binding key; an unscripted write fails the case. */
  readonly replies?: Readonly<Record<string, StackTestOutcome>> | undefined
  /** Raw reply bodies per query binding key (unlisted reads reply with an empty success). */
  readonly queryReplies?: Readonly<Record<string, unknown>> | undefined
}

export interface StackTestExpectation {
  readonly activeCard?: string | undefined
  /** Dot-path → expected value (deep JSON equality). */
  readonly state?: Readonly<Record<string, unknown>> | undefined
  /** Exact ordered mutation binding keys the case must send; any other write fails the case. */
  readonly mutations: readonly string[]
  /** Last observed outcome status per mutation binding key. */
  readonly mutationStatus?: Readonly<Record<string, JdeOutcomeStatus>> | undefined
}

export interface StackTestCase {
  readonly id: string
  readonly title: string
  readonly fixture: StackTestFixture
  readonly steps: readonly StackTestStep[]
  readonly expect: StackTestExpectation
}

export interface StackTestSuite {
  readonly specId: string
  readonly seed: number
  readonly cases: readonly StackTestCase[]
}

const nstr: SpecSchemaNode = { kind: 'string', nonEmpty: true }
const anyRecord: SpecSchemaNode = { kind: 'record', values: { kind: 'any' } }
const o = (properties: Record<string, SpecSchemaNode>, required: string[]): SpecSchemaNode => ({
  kind: 'object',
  properties,
  required,
})
const stepOf = (kind: string, props: Record<string, SpecSchemaNode>): SpecSchemaNode =>
  o({ kind: { kind: 'literal', value: kind }, ...props }, ['kind', ...Object.keys(props)])

const STACK_TEST_SUITE_SCHEMA: SpecSchemaNode = o(
  {
    specId: nstr,
    seed: { kind: 'number', integer: true, minimum: 0 },
    cases: {
      kind: 'array',
      items: o(
        {
          id: nstr,
          title: { kind: 'string' },
          fixture: o(
            {
              state: anyRecord,
              replies: {
                kind: 'record',
                values: { kind: 'enum', values: [...STACK_TEST_OUTCOMES] },
              },
              queryReplies: anyRecord,
            },
            [],
          ),
          steps: {
            kind: 'array',
            items: {
              kind: 'discriminated',
              key: 'kind',
              variants: [
                { values: ['navigate'], schema: stepOf('navigate', { cardId: nstr }) },
                {
                  values: ['setState'],
                  schema: stepOf('setState', { key: nstr, value: { kind: 'any' } }),
                },
                { values: ['press'], schema: stepOf('press', { buttonId: nstr }) },
                {
                  values: ['run'],
                  schema: stepOf('run', {
                    actions: { kind: 'array', items: { kind: 'ref', name: 'StackAction' } },
                  }),
                },
                { values: ['confirm'], schema: stepOf('confirm', {}) },
              ],
            },
          },
          expect: o(
            {
              activeCard: nstr,
              state: anyRecord,
              mutations: { kind: 'array', items: nstr },
              mutationStatus: {
                kind: 'record',
                values: { kind: 'enum', values: ['success', 'failure', 'unknown'] },
              },
            },
            ['mutations'],
          ),
        },
        ['id', 'title', 'fixture', 'steps', 'expect'],
      ),
    },
  },
  ['specId', 'seed', 'cases'],
)

export type ParseStackTestSuiteResult =
  | { readonly ok: true; readonly suite: StackTestSuite }
  | { readonly ok: false; readonly errors: readonly string[] }

/** Validates an untrusted `StackTestSuite` (e.g. MCP arguments) once at the boundary. */
export function parseStackTestSuite(raw: unknown): ParseStackTestSuiteResult {
  const errors: string[] = []
  validateNodeAgainstDoc(STACK_SPEC_SCHEMA_DOC, STACK_TEST_SUITE_SCHEMA, raw, 'suite', errors)
  return errors.length === 0 ? { ok: true, suite: raw as StackTestSuite } : { ok: false, errors }
}

function hashSeed(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  }
  return hash >>> 0
}

function findMutationCallSite(
  spec: StackSpec,
  bindingKey: string,
): { cardId: string; action: StackAction } | undefined {
  let found: { cardId: string; action: StackAction } | undefined
  walkStackSpec(spec, {
    onAction: (action, _trigger, ctx) => {
      if (
        found === undefined &&
        action.type === 'callOrchestration' &&
        action.binding === bindingKey
      ) {
        found = { cardId: ctx.card.id, action }
      }
    },
  })
  return found
}

function expectedStatus(binding: MutationBinding, outcome: StackTestOutcome): JdeOutcomeStatus {
  if (outcome === 'failure') {
    return 'failure'
  }
  const confirmed = outcome === 'success' && binding.confirmationEvidence?.requireReadback !== true
  return confirmed ? 'success' : 'unknown'
}

function mutationCase(
  spec: StackSpec,
  key: string,
  binding: MutationBinding,
  outcome: StackTestOutcome,
): StackTestCase {
  const site = findMutationCallSite(spec, key) ?? {
    cardId: spec.initialCard,
    action: { type: 'callOrchestration', binding: key, inputs: {}, confirm: true },
  }
  const confirm =
    site.action.type === 'callOrchestration' && needsConfirmation(site.action, binding)
  const status = expectedStatus(binding, outcome)
  return {
    id: `mutation:${key}:${outcome}`,
    title: `Send "${binding.label}" and settle as ${outcome}`,
    fixture: { replies: { [key]: outcome } },
    steps: [
      ...(site.cardId === spec.initialCard
        ? []
        : [{ kind: 'navigate', cardId: site.cardId } as const]),
      { kind: 'run', actions: [site.action] },
      ...(confirm ? [{ kind: 'confirm' } as const] : []),
    ],
    expect: { mutations: [key], mutationStatus: { [key]: status } },
  }
}

/** Deterministic baseline suite: one visit per card plus every mutation × every reply outcome. */
export function generateBaselineStackSuite(
  spec: StackSpec,
  options?: { readonly seed?: number | undefined },
): StackTestSuite {
  const cardCases: StackTestCase[] = spec.cards.map((card) => ({
    id: `card:${card.id}`,
    title: `Open card "${card.title}"`,
    fixture: {},
    steps: card.id === spec.initialCard ? [] : [{ kind: 'navigate', cardId: card.id }],
    expect: { activeCard: card.id, mutations: [] },
  }))
  const mutationCases = Object.entries(spec.orchestrations).flatMap(([key, binding]) =>
    binding.mode === 'mutation'
      ? STACK_TEST_OUTCOMES.map((outcome) => mutationCase(spec, key, binding, outcome))
      : [],
  )
  return {
    specId: spec.meta.id,
    seed: options?.seed ?? hashSeed(spec.meta.id),
    cases: [...cardCases, ...mutationCases],
  }
}
