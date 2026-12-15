import { parseStackSpec, type StackSpec } from './spec.ts'
import { generateStackSpecSchemaFromSource, STACK_SPEC_ROOT_SCHEMA } from './spec-schema-source.ts'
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

function rootObjectProperties(): {
  readonly required: readonly string[]
  readonly properties: Readonly<Record<string, unknown>>
} {
  if (STACK_SPEC_ROOT_SCHEMA.kind !== 'object') {
    throw new Error('StackSpec schema root must be an object schema.')
  }
  return {
    required: STACK_SPEC_ROOT_SCHEMA.required ?? [],
    properties: STACK_SPEC_ROOT_SCHEMA.properties,
  }
}

const ROOT_SCHEMA = rootObjectProperties()

/** Single-source top-level keys of `StackSpec` v1.x (verified against `schema/stackspec.schema.json`). */
export const STACK_SPEC_REQUIRED_KEYS: readonly string[] = [...ROOT_SCHEMA.required]

export const STACK_SPEC_TOP_LEVEL_PROPERTIES: readonly string[] = Object.keys(
  ROOT_SCHEMA.properties,
)

/** Generates the canonical JSON Schema 2020-12 descriptor for `StackSpec` v1.x. */
export function generateStackSpecJsonSchema(): Readonly<Record<string, unknown>> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://github.com/tamesystems/rondo/schemas/stackspec-v1.schema.json',
    title: 'Rondo StackSpec v1',
    description:
      'Declarative, data-only JD Edwards EnterpriseOne application specification targeting Classic Pages (e1), rugged handhelds (android/ios), and Ignition 8.3 Perspective HMIs (ignition).',
    ...generateStackSpecSchemaFromSource(),
  }
}
