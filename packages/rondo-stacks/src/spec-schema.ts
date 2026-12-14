import { STACK_BLOCK_KINDS } from './block-descriptors.ts'
import { parseStackSpec, type StackSpec } from './spec.ts'
import { parseStackPatch, parseStackPatches, type StackPatch } from './stack-patch.ts'

// Zero-dependency, strict-CSP-safe Standard Schema v1 (`~standard`) wrappers and single-source
// JSON Schema 2020-12 generator for `StackSpec` v1.2 and `StackPatch` payloads.
// Never uses `new Function` or `eval`; safe inside EnterpriseOne Classic Pages, browsers,
// React Native Hermes, Ignition Perspective, and Node tooling.

export interface StandardSchemaIssue {
  readonly message: string
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaIssue[] }

export interface RondoStandardSchema<Input, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: '@tamesystems/rondo-stacks'
    readonly validate: (value: unknown) => StandardSchemaResult<Output>
    readonly types?: { readonly input: Input; readonly output: Output } | undefined
  }
  readonly parse: (value: unknown) => StandardSchemaResult<Output>
}

function toStandardIssues(errors: readonly string[]): readonly StandardSchemaIssue[] {
  return errors.map((message) => {
    const colon = message.indexOf(':')
    if (colon > 0 && colon < 80 && !message.slice(0, colon).includes(' ')) {
      const rawPath = message.slice(0, colon)
      const segments = rawPath
        .split('.')
        .filter((part) => part !== '')
        .map((part) => (/^\d+$/.test(part) ? Number(part) : part))
      return { message, path: segments }
    }
    return { message }
  })
}

function makeStandardSchema<T>(
  validate: (value: unknown) => StandardSchemaResult<T>,
): RondoStandardSchema<unknown, T> {
  return {
    '~standard': {
      version: 1,
      vendor: '@tamesystems/rondo-stacks',
      validate,
    },
    parse: validate,
  }
}

/** Standard Schema v1 validator for complete `StackSpec` v1.x documents. */
export const stackSpecSchema: RondoStandardSchema<unknown, StackSpec> = makeStandardSchema(
  (value) => {
    const res = parseStackSpec(value)
    return res.ok ? { value: res.spec } : { issues: toStandardIssues(res.errors) }
  },
)

/** Standard Schema v1 validator for a single `StackPatch` operation. */
export const stackPatchSchema: RondoStandardSchema<unknown, StackPatch> = makeStandardSchema(
  (value) => {
    const res = parseStackPatch(value)
    return res.ok ? { value: res.patch } : { issues: toStandardIssues(res.errors) }
  },
)

/** Standard Schema v1 validator for an array of `StackPatch` operations. */
export const stackPatchesSchema: RondoStandardSchema<unknown, readonly StackPatch[]> =
  makeStandardSchema((value) => {
    const res = parseStackPatches(value)
    return res.ok ? { value: res.patches } : { issues: toStandardIssues(res.errors) }
  })

/** Single-source top-level keys of `StackSpec` v1.x (verified against `schema/stackspec.schema.json`). */
export const STACK_SPEC_REQUIRED_KEYS = [
  'version',
  'meta',
  'orchestrations',
  'initialState',
  'initialCard',
  'cards',
] as const

export const STACK_SPEC_TOP_LEVEL_PROPERTIES = [
  'version',
  'meta',
  'orchestrations',
  'approvals',
  'transactions',
  'resources',
  'signals',
  'tags',
  'scripts',
  'derived',
  'urlParams',
  'cafeOneParams',
  'initialState',
  'initialCard',
  'cards',
] as const

/** Generates the canonical JSON Schema 2020-12 descriptor for `StackSpec` v1.x. */
export function generateStackSpecJsonSchema(): Readonly<Record<string, unknown>> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://github.com/tamesystems/rondo/schemas/stackspec-v1.schema.json',
    title: 'Rondo StackSpec v1',
    type: 'object',
    required: [...STACK_SPEC_REQUIRED_KEYS],
    additionalProperties: false,
    properties: {
      version: { const: 1 },
      meta: { $ref: '#/$defs/StackMeta' },
      orchestrations: {
        type: 'object',
        additionalProperties: { $ref: '#/$defs/OrchestrationBinding' },
      },
      approvals: { type: 'object', additionalProperties: { type: 'object' } },
      transactions: { type: 'object', additionalProperties: { type: 'object' } },
      resources: { type: 'object', additionalProperties: { type: 'object' } },
      signals: { type: 'object', additionalProperties: { type: 'object' } },
      tags: { type: 'object', additionalProperties: { type: 'object' } },
      scripts: { type: 'object', additionalProperties: { type: 'object' } },
      derived: { type: 'object' },
      urlParams: { type: 'array', items: { type: 'string' } },
      cafeOneParams: { type: 'object', additionalProperties: { type: 'string' } },
      initialState: { type: 'object' },
      initialCard: { type: 'string', minLength: 1 },
      cards: { type: 'array', minItems: 1, items: { $ref: '#/$defs/StackCard' } },
    },
    $defs: {
      StackBlockKind: { enum: [...STACK_BLOCK_KINDS] },
      StackMeta: {
        type: 'object',
        required: ['id', 'title'],
        properties: {
          id: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1 },
          subtitle: { type: 'string' },
          description: { type: 'string' },
          docUrl: { type: 'string' },
          navigation: { enum: ['tabs', 'stepper'] },
          printable: { type: 'boolean' },
          emailBinding: { type: 'string' },
          targets: { type: 'array', items: { enum: ['e1', 'android', 'ios', 'ignition'] } },
          translations: { type: 'object' },
          watchlistAlerts: { type: 'array', items: { type: 'object' } },
          draft: { type: 'object' },
        },
      },
      OrchestrationBinding: {
        type: 'object',
        required: ['name', 'label', 'mode', 'inputFormat'],
        properties: {
          name: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
          mode: { enum: ['query', 'mutation'] },
          inputFormat: { enum: ['inputs', 'generic', 'repeating'] },
          resultPath: { type: 'string' },
          confirmMessage: { type: 'string' },
          offlineQueueable: { type: 'boolean' },
          dataService: { type: 'object' },
          formService: { type: 'object' },
          reconcile: { type: 'object' },
          declaredInputs: { type: 'array', items: { type: 'object' } },
          declaredOutputs: { type: 'array', items: { type: 'object' } },
        },
      },
      StackCard: {
        type: 'object',
        required: ['id', 'title', 'blocks'],
        properties: {
          id: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          guard: { type: 'object' },
          onEnter: { type: 'array', items: { type: 'object' } },
          refreshSeconds: { type: 'number' },
          speakOnEnter: { type: 'string' },
          blocks: {
            type: 'array',
            items: {
              type: 'object',
              required: ['kind', 'id'],
              properties: {
                kind: { $ref: '#/$defs/StackBlockKind' },
                id: { type: 'string', minLength: 1 },
              },
            },
          },
        },
      },
    },
  }
}
