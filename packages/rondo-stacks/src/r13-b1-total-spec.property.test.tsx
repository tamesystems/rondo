// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import * as fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import type { EvalContext } from './eval.ts'
import { validateNodeAgainstDoc } from './spec-schema-dsl.ts'
import { STACK_SPEC_SCHEMA_DOC, STACK_SPEC_SCHEMA_DEFS } from './spec-schema-source.ts'
import type { BindingExpr, PredicateExpr, StackSpec } from './spec.ts'
import { parseStackSpec } from './spec.ts'
import { compileStackIR } from './stack-ir.ts'
import { StackSession } from './stack-session.ts'
import { renderStackBlock, type BlockCallbacks } from './StackBlocks.tsx'
import type { SpecSchemaNode } from './spec-schema-dsl.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

const MAX_DEPTH = 6

const safeString = fc.stringMatching(/^[a-z][a-z0-9-]{0,5}$/)
const plainString = fc.string({ maxLength: 8 })
const keyString = fc.stringMatching(/^[a-z][a-z0-9]{0,4}$/)
const jsonValue = fc.jsonValue({ maxDepth: 2 })

function numberArb(node: Extract<SpecSchemaNode, { kind: 'number' }>): fc.Arbitrary<number> {
  const min = node.minimum ?? -50
  const max = node.maximum ?? 50
  if (min > max) {
    return fc.constant(min)
  }
  if (node.integer === true) {
    return fc.integer({ min: Math.ceil(min), max: Math.floor(max) })
  }
  return fc.double({ min, max, noNaN: true, noDefaultInfinity: true })
}

function recordArb(
  node: Extract<SpecSchemaNode, { kind: 'record' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): fc.Arbitrary<unknown> {
  return fc.dictionary(keyString, arbFor(node.values, defs, depth + 1), {
    minKeys: 0,
    maxKeys: 2,
  })
}

function objectArb(
  node: Extract<SpecSchemaNode, { kind: 'object' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): fc.Arbitrary<unknown> {
  const required = node.required ?? []
  const requiredSpec: Record<string, fc.Arbitrary<unknown>> = {}
  for (const key of required) {
    requiredSpec[key] = arbFor(node.properties[key] ?? { kind: 'any' }, defs, depth + 1)
  }
  const base = fc.record(requiredSpec)
  const optional = Object.entries(node.properties).filter(([key]) => !required.includes(key))
  if (optional.length === 0 || depth > 4) {
    return base
  }
  const choices: fc.Arbitrary<Record<string, unknown>>[] = [fc.constant({})]
  for (const [key, schema] of optional) {
    choices.push(
      fc.record({ [key]: arbFor(schema, defs, depth + 1) }) as fc.Arbitrary<
        Record<string, unknown>
      >,
    )
  }
  return fc.tuple(base, fc.oneof(...choices)).map(([mandatory, extra]) => ({
    ...(mandatory as Record<string, unknown>),
    ...extra,
  }))
}

function taggedArb(
  node: Extract<SpecSchemaNode, { kind: 'tagged' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): fc.Arbitrary<unknown> {
  if (depth >= MAX_DEPTH - 1) {
    return fc.constantFrom<string | number | boolean | null>('x', 1, true, null)
  }
  return fc.oneof(...node.variants.map((variant) => arbFor(variant.schema, defs, depth + 1)))
}

function discriminatedArb(
  node: Extract<SpecSchemaNode, { kind: 'discriminated' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): fc.Arbitrary<unknown> {
  if (depth >= MAX_DEPTH - 1) {
    const first = node.variants[0]
    return first === undefined ? fc.constant({}) : arbFor(first.schema, defs, depth + 1)
  }
  return fc.oneof(...node.variants.map((variant) => arbFor(variant.schema, defs, depth + 1)))
}

function arrayArb(
  node: Extract<SpecSchemaNode, { kind: 'array' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): fc.Arbitrary<unknown> {
  const min = node.minItems ?? 0
  const max = node.maxItems ?? (depth >= 4 ? min : min + 1)
  return fc.array(arbFor(node.items, defs, depth + 1), {
    minLength: min,
    maxLength: Math.max(min, max),
  })
}

type ScalarNode = Extract<
  SpecSchemaNode,
  { readonly kind: 'any' | 'string' | 'number' | 'boolean' | 'null' | 'literal' | 'enum' }
>
type CompositeNode = Exclude<SpecSchemaNode, ScalarNode>

function isScalarNode(node: SpecSchemaNode): node is ScalarNode {
  return (
    node.kind === 'any' ||
    node.kind === 'string' ||
    node.kind === 'number' ||
    node.kind === 'boolean' ||
    node.kind === 'null' ||
    node.kind === 'literal' ||
    node.kind === 'enum'
  )
}

function arbScalar(node: ScalarNode): fc.Arbitrary<unknown> {
  switch (node.kind) {
    case 'any':
      return jsonValue
    case 'string':
      return node.nonEmpty === true ? safeString : plainString
    case 'number':
      return numberArb(node)
    case 'boolean':
      return fc.boolean()
    case 'null':
      return fc.constant(null)
    case 'literal':
      return fc.constant(node.value)
    case 'enum':
      return fc.constantFrom(...node.values)
    default:
      return fc.constant(null)
  }
}

function arbComposite(
  node: CompositeNode,
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): fc.Arbitrary<unknown> {
  switch (node.kind) {
    case 'array':
      return arrayArb(node, defs, depth)
    case 'record':
      return recordArb(node, defs, depth)
    case 'object':
      return objectArb(node, defs, depth)
    case 'union':
      return fc.oneof(...node.variants.map((variant) => arbFor(variant, defs, depth + 1)))
    case 'tagged':
      return taggedArb(node, defs, depth)
    case 'discriminated':
      return discriminatedArb(node, defs, depth)
    case 'ref': {
      const target = defs[node.name]
      if (target === undefined) {
        throw new Error(`missing schema ref ${node.name}`)
      }
      return arbFor(target, defs, depth + 1)
    }
    default:
      return fc.constant(null)
  }
}

function arbFor(
  node: SpecSchemaNode,
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): fc.Arbitrary<unknown> {
  return isScalarNode(node) ? arbScalar(node) : arbComposite(node, defs, depth)
}

interface PathEntry {
  readonly path: string
  readonly kind?: string
}

interface PathIndex {
  readonly objects: readonly string[]
  readonly expressions: readonly string[]
  readonly primitives: readonly PathEntry[]
}

function joinPath(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`
}

function indexPath(path: string, index: number): string {
  return `${path}[${index}]`
}

function deref(node: SpecSchemaNode): SpecSchemaNode {
  if (node.kind !== 'ref') {
    return node
  }
  return STACK_SPEC_SCHEMA_DEFS[node.name] ?? { kind: 'any' }
}

type PathCollectorOut = {
  objects: string[]
  expressions: string[]
  primitives: PathEntry[]
}

function collectObjectEntry(
  schema: Extract<SpecSchemaNode, { kind: 'object' }>,
  value: unknown,
  path: string,
  out: PathCollectorOut,
  insideExpression: boolean,
): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return
  }
  if (!out.objects.includes(path)) {
    out.objects.push(path)
  }
  const record = value as Record<string, unknown>
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (record[key] !== undefined) {
      collectPathEntries(prop, record[key], joinPath(path, key), out, insideExpression)
    }
  }
}

function collectRecordEntry(
  schema: Extract<SpecSchemaNode, { kind: 'record' }>,
  value: unknown,
  path: string,
  out: PathCollectorOut,
  insideExpression: boolean,
): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    collectPathEntries(schema.values, entry, joinPath(path, key), out, insideExpression)
  }
}

function collectArrayEntry(
  schema: Extract<SpecSchemaNode, { kind: 'array' }>,
  value: unknown,
  path: string,
  out: PathCollectorOut,
  insideExpression: boolean,
): void {
  if (!Array.isArray(value)) {
    return
  }
  value.forEach((entry, index) =>
    collectPathEntries(schema.items, entry, indexPath(path, index), out, insideExpression),
  )
}

function collectTaggedEntry(
  schema: Extract<SpecSchemaNode, { kind: 'tagged' }>,
  value: unknown,
  path: string,
  out: PathCollectorOut,
  insideExpression: boolean,
): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return
  }
  const record = value as Record<string, unknown>
  const matched = schema.variants.find((variant) => Object.hasOwn(record, variant.tag))
  if (matched !== undefined) {
    collectPathEntries(matched.schema, value, path, out, insideExpression)
  }
}

function collectDiscriminatedEntry(
  schema: Extract<SpecSchemaNode, { kind: 'discriminated' }>,
  value: unknown,
  path: string,
  out: PathCollectorOut,
  insideExpression: boolean,
): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return
  }
  const discriminant = (value as Record<string, unknown>)[schema.key]
  const variant = schema.variants.find((candidate) =>
    candidate.values.some((entry) => entry === discriminant),
  )
  if (variant !== undefined) {
    collectPathEntries(variant.schema, value, path, out, insideExpression)
  }
}

function collectCompositeEntry(
  schema: CompositeNode,
  value: unknown,
  path: string,
  out: PathCollectorOut,
  insideExpression: boolean,
): void {
  switch (schema.kind) {
    case 'object':
      collectObjectEntry(schema, value, path, out, insideExpression)
      return
    case 'record':
      collectRecordEntry(schema, value, path, out, insideExpression)
      return
    case 'array':
      collectArrayEntry(schema, value, path, out, insideExpression)
      return
    case 'union':
      for (const variant of schema.variants) {
        collectPathEntries(variant, value, path, out, insideExpression)
      }
      return
    case 'tagged':
      collectTaggedEntry(schema, value, path, out, insideExpression)
      return
    case 'discriminated':
      collectDiscriminatedEntry(schema, value, path, out, insideExpression)
      return
    case 'ref':
      return
    default:
      return
  }
}

function collectPathEntries(
  node: SpecSchemaNode,
  value: unknown,
  path: string,
  out: PathCollectorOut,
  inExpression = false,
): void {
  const expressionRoot =
    node.kind === 'ref' && (node.name === 'BindingExpr' || node.name === 'PredicateExpr')
  const insideExpression = inExpression || expressionRoot
  const schema = deref(node)
  if (expressionRoot && !out.expressions.includes(path)) {
    out.expressions.push(path)
  }
  if (isScalarNode(schema)) {
    if (!insideExpression && schema.kind !== 'any') {
      out.primitives.push({ path, kind: schema.kind })
    }
    return
  }
  collectCompositeEntry(schema, value, path, out, insideExpression)
}

function collectPaths(raw: unknown): PathIndex {
  const out: { objects: string[]; expressions: string[]; primitives: PathEntry[] } = {
    objects: [],
    expressions: [],
    primitives: [],
  }
  collectPathEntries(STACK_SPEC_SCHEMA_DOC.root, raw, '', out)
  return out
}

function readAtPath(raw: unknown, path: string): unknown {
  if (path === '') {
    return raw
  }
  let current: unknown = raw
  for (const segment of path.split('.')) {
    const match = /^([^[]+)((?:\[\d+\])*)$/.exec(segment)
    if (match === null) {
      return undefined
    }
    const key = match[1] ?? ''
    current = (current as Record<string, unknown>)[key]
    for (const indexMatch of (match[2] ?? '').matchAll(/\[(\d+)\]/g)) {
      const index = Number(indexMatch[1])
      current = (current as unknown[])[index]
    }
  }
  return current
}

function parsePathSegment(segment: string): {
  readonly key: string
  readonly indices: readonly number[]
} {
  const match = /^([^[]+)((?:\[\d+\])*)$/.exec(segment)
  if (match === null) {
    throw new Error(`bad path segment ${segment}`)
  }
  return {
    key: match[1] ?? '',
    indices: [...(match[2] ?? '').matchAll(/\[(\d+)\]/g)].map((entry) => Number(entry[1])),
  }
}

function descendPath(current: unknown, segment: string): unknown {
  const { key, indices } = parsePathSegment(segment)
  let value = (current as Record<string, unknown>)[key]
  for (const index of indices) {
    value = (value as unknown[])[index]
  }
  return value
}

function writeLastSegment(current: unknown, segment: string, value: unknown): void {
  const { key, indices } = parsePathSegment(segment)
  if (indices.length === 0) {
    ;(current as Record<string, unknown>)[key] = value
    return
  }
  let parent = (current as Record<string, unknown>)[key]
  for (const index of indices.slice(0, -1)) {
    parent = (parent as unknown[])[index]
  }
  const last = indices[indices.length - 1] ?? 0
  ;(parent as unknown[])[last] = value
}

function writeAtPath(raw: unknown, path: string, value: unknown): void {
  if (path === '') {
    Object.assign(raw as Record<string, unknown>, value as Record<string, unknown>)
    return
  }
  const segments = path.split('.')
  let current: unknown = raw
  for (const segment of segments.slice(0, -1)) {
    current = descendPath(current, segment)
  }
  writeLastSegment(current, segments[segments.length - 1] ?? '', value)
}

function wrongPrimitive(current: unknown): unknown {
  if (typeof current === 'string') {
    return 12345
  }
  if (typeof current === 'number') {
    return 'not-a-number'
  }
  if (typeof current === 'boolean') {
    return 'not-a-boolean'
  }
  if (current === null) {
    return 'not-null'
  }
  return 42
}

const MALFORMED_EXPRESSIONS = [
  { $cond: { op: 'xor', value: { $state: 'x' } }, whenTrue: 1, whenFalse: 0 },
  { $math: { op: 'pow', left: 1, right: 2 } },
  { $state: 42 },
  { $count: { from: 7 } },
  { $find: { from: 'rows', where: { op: 'nope', value: 1 } } },
  { $bogus: true },
] as const

function malformedExpression(seed: number): unknown {
  return MALFORMED_EXPRESSIONS[seed % MALFORMED_EXPRESSIONS.length]
}

function ensureExpressionPath(raw: Record<string, unknown>): string {
  const paths = collectPaths(raw)
  const existing = paths.expressions[0]
  if (existing !== undefined) {
    return existing
  }
  const derived = (raw['derived'] as Record<string, unknown> | undefined) ?? {}
  const key = '__r13Expr'
  derived[key] = 'seed'
  raw['derived'] = derived
  return `derived.${key}`
}

function buildMutated(
  spec: Record<string, unknown>,
  mode: 'valid' | 'unknownKey' | 'badExpr' | 'wrongPrimitive',
  seed: number,
): { readonly raw: unknown; readonly expectedPath?: string } {
  const paths = collectPaths(spec)
  if (mode === 'valid') {
    return { raw: spec }
  }
  if (mode === 'unknownKey') {
    const target = paths.objects[seed % Math.max(1, paths.objects.length)] ?? ''
    const key = '__r13UnknownKey'
    writeAtPath(spec, target, {
      ...(readAtPath(spec, target) as Record<string, unknown>),
      [key]: true,
    })
    const path = target === '' ? key : `${target}.${key}`
    return { raw: spec, expectedPath: path }
  }
  if (mode === 'badExpr') {
    const target = ensureExpressionPath(spec)
    writeAtPath(spec, target, malformedExpression(seed))
    return { raw: spec, expectedPath: target }
  }
  const primitive = paths.primitives[seed % Math.max(1, paths.primitives.length)]
  if (primitive === undefined) {
    return { raw: spec }
  }
  writeAtPath(spec, primitive.path, wrongPrimitive(readAtPath(spec, primitive.path)))
  return { raw: spec, expectedPath: primitive.path }
}

function runAcceptedSpec(spec: StackSpec): void {
  expect(() => compileStackIR(spec)).not.toThrow()
  const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
  const session = new StackSession(
    () => {},
    createMemoryStackRuntimeEnv(undefined, { effectMode: 'preview' }),
  )
  try {
    session.sync(spec, { client, user: { userId: 'R13', environment: 'JDV920' } })
    session.startCurrentCard()
    const snap = session.snapshot
    expect(snap.activeSpecId).toBe(spec.meta.id)
    const card = spec.cards.find((entry) => entry.id === snap.currentCardId) ?? spec.cards[0]
    if (card === undefined) {
      return
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const ctx: EvalContext = {
      state: snap.state,
      user: { userId: 'R13', environment: 'JDV920' },
      roles: ['R13'],
    }
    const callbacks: BlockCallbacks = {
      busy: false,
      cardId: card.id,
      approvals: spec.approvals,
      onSetState: () => {},
      onRunActions: () => {},
    }
    expect(() => {
      root.render(<div>{card.blocks.map((block) => renderStackBlock(block, ctx, callbacks))}</div>)
      root.flush()
    }).not.toThrow()
    root.dispose()
    container.remove()
  } finally {
    session.dispose()
  }
}

describe('R13 B1 schema-driven property validation', () => {
  it('every schema-generated spec with one mutation either renders cleanly or is rejected with a path', async () => {
    const specArb = arbFor(STACK_SPEC_SCHEMA_DOC.root, STACK_SPEC_SCHEMA_DEFS, 0)
    const property = fc.property(
      specArb,
      fc.constantFrom('unknownKey', 'badExpr', 'wrongPrimitive', 'valid'),
      fc.nat({ max: 1000 }),
      (generated, mode, seed) => {
        const spec = structuredClone(generated) as Record<string, unknown>
        const { raw, expectedPath } = buildMutated(spec, mode, seed)
        let parsed: ReturnType<typeof parseStackSpec> | undefined
        expect(() => {
          parsed = parseStackSpec(raw)
        }).not.toThrow()
        if (parsed === undefined) {
          return
        }
        if (parsed.ok) {
          if (mode === 'unknownKey' || mode === 'badExpr' || mode === 'wrongPrimitive') {
            expect(parsed.ok, `mutation ${mode} at ${String(expectedPath)} was accepted`).toBe(
              false,
            )
            return
          }
          runAcceptedSpec(parsed.spec)
          return
        }
        const combined = parsed.errors.join(' ')
        if (mode === 'valid') {
          throw new Error(`schema-generated valid spec was rejected: ${combined}`)
        }
        expect(combined).toMatch(/^[a-zA-Z_$][\w$]*(?:\[\d+\]|\.[\w$]+)*(?:\s|:)/)
        if (expectedPath !== undefined) {
          expect(combined, `expected path ${expectedPath}`).toContain(expectedPath)
        }
      },
    )
    await fc.assert(property, { numRuns: 80, seed: 20261215 })
  })

  it('exposes schema validation directly for every generated spec without throwing', async () => {
    const specArb = arbFor(STACK_SPEC_SCHEMA_DOC.root, STACK_SPEC_SCHEMA_DEFS, 0)
    await fc.assert(
      fc.property(specArb, (generated) => {
        const errors: string[] = []
        expect(() =>
          validateNodeAgainstDoc(
            STACK_SPEC_SCHEMA_DOC,
            STACK_SPEC_SCHEMA_DOC.root,
            generated,
            '',
            errors,
          ),
        ).not.toThrow()
        expect(errors).toEqual([])
      }),
      { numRuns: 50, seed: 20261215 },
    )
  })
})

// Keep type imports referenced for clarity of the generated expression shapes.
export type R13ExprCoverage = {
  readonly binding: BindingExpr
  readonly predicate: PredicateExpr
}
