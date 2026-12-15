// Declarative schema DSL shared by the runtime StackSpec validator and the JSON Schema generator.
// One source of truth: every object is strict (unknown keys rejected) unless explicitly a record or open object.

export type SpecSchemaScalar = string | number | boolean | null

export type SpecSchemaNode =
  | { readonly kind: 'any' }
  | { readonly kind: 'string'; readonly nonEmpty?: boolean | undefined }
  | {
      readonly kind: 'number'
      readonly integer?: boolean | undefined
      readonly minimum?: number | undefined
      readonly maximum?: number | undefined
    }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'null' }
  | { readonly kind: 'literal'; readonly value: SpecSchemaScalar }
  | { readonly kind: 'enum'; readonly values: readonly (string | number)[] }
  | {
      readonly kind: 'array'
      readonly items: SpecSchemaNode
      readonly minItems?: number | undefined
      readonly maxItems?: number | undefined
    }
  | {
      readonly kind: 'record'
      readonly values: SpecSchemaNode
      readonly nonEmptyKeys?: boolean | undefined
    }
  | {
      readonly kind: 'object'
      readonly properties: Readonly<Record<string, SpecSchemaNode>>
      readonly required?: readonly string[] | undefined
      readonly additionalProperties?: SpecSchemaNode | false | undefined
    }
  | { readonly kind: 'union'; readonly variants: readonly SpecSchemaNode[] }
  | {
      readonly kind: 'tagged'
      readonly variants: readonly { readonly tag: string; readonly schema: SpecSchemaNode }[]
    }
  | {
      readonly kind: 'discriminated'
      readonly key: string
      readonly variants: readonly {
        readonly values: readonly (string | number)[]
        readonly schema: SpecSchemaNode
      }[]
    }
  | { readonly kind: 'ref'; readonly name: string; readonly inline?: boolean | undefined }

export interface SpecSchemaDoc {
  readonly root: SpecSchemaNode
  readonly defs: Readonly<Record<string, SpecSchemaNode>>
}

const MAX_SCHEMA_DEPTH = 160

function label(path: string): string {
  return path === '' ? 'value' : path
}

function childPath(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`
}

function indexPath(path: string, index: number): string {
  return `${label(path)}[${index}]`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateNumber(
  node: Extract<SpecSchemaNode, { kind: 'number' }>,
  raw: unknown,
  path: string,
  errors: string[],
): void {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    errors.push(`${label(path)} must be a finite number.`)
    return
  }
  if (node.integer === true && !Number.isInteger(raw)) {
    errors.push(`${label(path)} must be an integer.`)
  }
  if (node.minimum !== undefined && raw < node.minimum) {
    errors.push(`${label(path)} must be at least ${node.minimum}.`)
  }
  if (node.maximum !== undefined && raw > node.maximum) {
    errors.push(`${label(path)} must be at most ${node.maximum}.`)
  }
}

function validateString(
  node: Extract<SpecSchemaNode, { kind: 'string' }>,
  raw: unknown,
  path: string,
  errors: string[],
): void {
  if (typeof raw !== 'string') {
    errors.push(`${label(path)} must be a string.`)
    return
  }
  if (node.nonEmpty === true && raw.trim() === '') {
    errors.push(`${label(path)} must be a non-empty string.`)
  }
}

function validateArray(
  node: Extract<SpecSchemaNode, { kind: 'array' }>,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  if (!Array.isArray(raw)) {
    errors.push(`${label(path)} must be an array.`)
    return
  }
  if (node.minItems !== undefined && raw.length < node.minItems) {
    errors.push(`${label(path)} must contain at least ${node.minItems} item(s).`)
  }
  if (node.maxItems !== undefined && raw.length > node.maxItems) {
    errors.push(`${label(path)} must contain at most ${node.maxItems} item(s).`)
  }
  raw.forEach((entry, index) =>
    validateSchemaNode(node.items, entry, indexPath(path, index), errors, defs, depth + 1),
  )
}

function validateRecord(
  node: Extract<SpecSchemaNode, { kind: 'record' }>,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  if (!isRecord(raw)) {
    errors.push(`${label(path)} must be an object.`)
    return
  }
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue
    }
    const next = childPath(path, key)
    if (node.nonEmptyKeys === true && key.trim() === '') {
      errors.push(`${next} key must be a non-empty string.`)
    }
    validateSchemaNode(node.values, value, next, errors, defs, depth + 1)
  }
}

function validateUnknownKeys(
  node: Extract<SpecSchemaNode, { kind: 'object' }>,
  raw: Record<string, unknown>,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  const additional = node.additionalProperties
  for (const [key, value] of Object.entries(raw)) {
    if (Object.hasOwn(node.properties, key)) {
      continue
    }
    if (value === undefined) {
      continue
    }
    const next = childPath(path, key)
    if (additional === undefined || additional === false) {
      errors.push(`${next} is an unknown property.`)
    } else {
      validateSchemaNode(additional, value, next, errors, defs, depth + 1)
    }
  }
}

function validateObject(
  node: Extract<SpecSchemaNode, { kind: 'object' }>,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  if (!isRecord(raw)) {
    errors.push(`${label(path)} must be an object.`)
    return
  }
  const required = node.required ?? []
  for (const key of required) {
    if (raw[key] === undefined) {
      errors.push(`${childPath(path, key)} is required.`)
    }
  }
  validateUnknownKeys(node, raw, path, errors, defs, depth)
  for (const [key, property] of Object.entries(node.properties)) {
    const value = raw[key]
    if (value === undefined) {
      continue
    }
    validateSchemaNode(property, value, childPath(path, key), errors, defs, depth + 1)
  }
}

function validateTagged(
  node: Extract<SpecSchemaNode, { kind: 'tagged' }>,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  if (!isRecord(raw)) {
    errors.push(`${label(path)} must be an object.`)
    return
  }
  const matches = node.variants.filter((variant) => Object.hasOwn(raw, variant.tag))
  if (matches.length === 0) {
    const tags = node.variants.map((variant) => variant.tag).join(', ')
    errors.push(`${label(path)} must contain one of "${tags}".`)
    return
  }
  const chosen = matches[0]
  if (chosen !== undefined) {
    validateSchemaNode(chosen.schema, raw, path, errors, defs, depth + 1)
  }
}

function validateDiscriminated(
  node: Extract<SpecSchemaNode, { kind: 'discriminated' }>,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  if (!isRecord(raw)) {
    errors.push(`${label(path)} must be an object.`)
    return
  }
  const discriminant = raw[node.key]
  if (discriminant === undefined) {
    errors.push(`${childPath(path, node.key)} is required.`)
    return
  }
  const variant = node.variants.find((candidate) =>
    candidate.values.some((value) => value === discriminant),
  )
  if (variant === undefined) {
    const allowed = node.variants.flatMap((candidate) => candidate.values)
    errors.push(
      `${childPath(path, node.key)} must be one of ${allowed.map((value) => JSON.stringify(value)).join(', ')}.`,
    )
    return
  }
  validateSchemaNode(variant.schema, raw, path, errors, defs, depth + 1)
}

function validateUnion(
  node: Extract<SpecSchemaNode, { kind: 'union' }>,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  let best: readonly string[] | undefined
  for (const variant of node.variants) {
    const attempt: string[] = []
    validateSchemaNode(variant, raw, path, attempt, defs, depth + 1)
    if (attempt.length === 0) {
      return
    }
    if (best === undefined || attempt.length < best.length) {
      best = attempt
    }
  }
  errors.push(...(best ?? [`${label(path)} does not match any allowed shape.`]))
}

function assertSchemaNever(value: never): never {
  throw new Error(`Unhandled schema node: ${JSON.stringify(value)}`)
}

export function validateAgainstSchema(
  doc: SpecSchemaDoc,
  raw: unknown,
  path = '',
  errors: string[] = [],
): readonly string[] {
  validateSchemaNode(doc.root, raw, path, errors, doc.defs, 0)
  return errors
}

export function validateNodeAgainstDoc(
  doc: SpecSchemaDoc,
  node: SpecSchemaNode,
  raw: unknown,
  path: string,
  errors: string[],
): void {
  validateSchemaNode(node, raw, path, errors, doc.defs, 0)
}

type ScalarSchemaNode = Extract<
  SpecSchemaNode,
  { readonly kind: 'any' | 'string' | 'number' | 'boolean' | 'null' | 'literal' | 'enum' }
>
type CompositeSchemaNode = Exclude<SpecSchemaNode, ScalarSchemaNode>

function isScalarSchemaNode(node: SpecSchemaNode): node is ScalarSchemaNode {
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

function validateScalarNode(
  node: ScalarSchemaNode,
  raw: unknown,
  path: string,
  errors: string[],
): void {
  switch (node.kind) {
    case 'any':
      return
    case 'string':
      validateString(node, raw, path, errors)
      return
    case 'number':
      validateNumber(node, raw, path, errors)
      return
    case 'boolean':
      if (typeof raw !== 'boolean') {
        errors.push(`${label(path)} must be a boolean.`)
      }
      return
    case 'null':
      if (raw !== null) {
        errors.push(`${label(path)} must be null.`)
      }
      return
    case 'literal':
      if (raw !== node.value) {
        errors.push(`${label(path)} must be ${JSON.stringify(node.value)}.`)
      }
      return
    case 'enum':
      if (!node.values.some((value) => value === raw)) {
        errors.push(
          `${label(path)} must be one of ${node.values.map((value) => JSON.stringify(value)).join(', ')}.`,
        )
      }
      return
    default:
      return assertSchemaNever(node)
  }
}

function validateCompositeNode(
  node: CompositeSchemaNode,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  switch (node.kind) {
    case 'array':
      validateArray(node, raw, path, errors, defs, depth)
      return
    case 'record':
      validateRecord(node, raw, path, errors, defs, depth)
      return
    case 'object':
      validateObject(node, raw, path, errors, defs, depth)
      return
    case 'union':
      validateUnion(node, raw, path, errors, defs, depth)
      return
    case 'tagged':
      validateTagged(node, raw, path, errors, defs, depth)
      return
    case 'discriminated':
      validateDiscriminated(node, raw, path, errors, defs, depth)
      return
    case 'ref': {
      const target = defs[node.name]
      if (target === undefined) {
        errors.push(`${label(path)} references unknown schema "${node.name}".`)
        return
      }
      validateSchemaNode(target, raw, path, errors, defs, depth + 1)
      return
    }
    default:
      return assertSchemaNever(node)
  }
}

// Generic node validation (shared by root and sub-node entry points).
export function validateSchemaNode(
  node: SpecSchemaNode,
  raw: unknown,
  path: string,
  errors: string[],
  defs: Readonly<Record<string, SpecSchemaNode>>,
  depth: number,
): void {
  if (depth > MAX_SCHEMA_DEPTH) {
    errors.push(`${label(path)} exceeds maximum schema validation depth (${MAX_SCHEMA_DEPTH}).`)
    return
  }
  if (isScalarSchemaNode(node)) {
    validateScalarNode(node, raw, path, errors)
    return
  }
  validateCompositeNode(node, raw, path, errors, defs, depth)
}

type JsonSchema = Readonly<Record<string, unknown>>

function numberToJson(node: Extract<ScalarSchemaNode, { kind: 'number' }>): JsonSchema {
  const out: Record<string, unknown> = { type: node.integer === true ? 'integer' : 'number' }
  if (node.minimum !== undefined) {
    out['minimum'] = node.minimum
  }
  if (node.maximum !== undefined) {
    out['maximum'] = node.maximum
  }
  return out
}

function scalarToJson(node: ScalarSchemaNode): JsonSchema {
  switch (node.kind) {
    case 'any':
      return {}
    case 'string':
      return node.nonEmpty === true ? { type: 'string', minLength: 1 } : { type: 'string' }
    case 'number':
      return numberToJson(node)
    case 'boolean':
      return { type: 'boolean' }
    case 'null':
      return { type: 'null' }
    case 'literal':
      return { const: node.value }
    case 'enum':
      return { enum: [...node.values] }
    default:
      return assertSchemaNever(node)
  }
}

function arrayToJson(
  node: Extract<CompositeSchemaNode, { kind: 'array' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
): JsonSchema {
  const out: Record<string, unknown> = {
    type: 'array',
    items: toJsonNode(node.items, defs),
  }
  if (node.minItems !== undefined) {
    out['minItems'] = node.minItems
  }
  if (node.maxItems !== undefined) {
    out['maxItems'] = node.maxItems
  }
  return out
}

function recordToJson(
  node: Extract<CompositeSchemaNode, { kind: 'record' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
): JsonSchema {
  const out: Record<string, unknown> = {
    type: 'object',
    additionalProperties: toJsonNode(node.values, defs),
  }
  if (node.nonEmptyKeys === true) {
    out['propertyNames'] = { minLength: 1 }
  }
  return out
}

function compositeToJson(
  node: CompositeSchemaNode,
  defs: Readonly<Record<string, SpecSchemaNode>>,
): JsonSchema {
  switch (node.kind) {
    case 'array':
      return arrayToJson(node, defs)
    case 'record':
      return recordToJson(node, defs)
    case 'object':
      return toJsonObject(node, defs)
    case 'union':
      return { anyOf: node.variants.map((variant) => toJsonNode(variant, defs)) }
    case 'tagged':
      return {
        oneOf: node.variants.map((variant) => toJsonNode(variant.schema, defs)),
      }
    case 'discriminated':
      return toJsonDiscriminated(node, defs)
    case 'ref':
      return node.inline === true
        ? toJsonNode(defs[node.name] ?? { kind: 'any' }, defs)
        : { $ref: `#/$defs/${node.name}` }
    default:
      return assertSchemaNever(node)
  }
}

function toJsonNode(
  node: SpecSchemaNode,
  defs: Readonly<Record<string, SpecSchemaNode>>,
): JsonSchema {
  if (isScalarSchemaNode(node)) {
    return scalarToJson(node)
  }
  return compositeToJson(node, defs)
}

function toJsonObject(
  node: Extract<SpecSchemaNode, { kind: 'object' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
): JsonSchema {
  const properties: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node.properties)) {
    properties[key] = toJsonNode(value, defs)
  }
  const out: Record<string, unknown> = { type: 'object' }
  if (node.required !== undefined && node.required.length > 0) {
    out['required'] = [...node.required]
  }
  out['properties'] = properties
  if (node.additionalProperties === undefined || node.additionalProperties === false) {
    out['additionalProperties'] = false
  } else {
    out['additionalProperties'] = toJsonNode(node.additionalProperties, defs)
  }
  return out
}

function combineDiscriminatorValues(
  node: Extract<SpecSchemaNode, { kind: 'discriminated' }>,
): (string | number)[] {
  const values: (string | number)[] = []
  for (const variant of node.variants) {
    for (const value of variant.values) {
      if (!values.includes(value)) {
        values.push(value)
      }
    }
  }
  return values
}

function variantPropertyMatches(
  variants: readonly JsonSchema[],
  key: string,
  serialized: string,
): boolean {
  return variants.every(
    (variant) =>
      JSON.stringify((variant['properties'] as Record<string, unknown>)[key]) === serialized,
  )
}

function commonProperties(
  node: Extract<SpecSchemaNode, { kind: 'discriminated' }>,
  variants: readonly JsonSchema[],
): Record<string, JsonSchema> {
  const first = variants[0]
  const firstProps = (first?.['properties'] ?? {}) as Record<string, JsonSchema>
  const common: Record<string, JsonSchema> = {}
  for (const [key, schema] of Object.entries(firstProps)) {
    if (key !== node.key && variantPropertyMatches(variants, key, JSON.stringify(schema))) {
      common[key] = schema
    }
  }
  const discriminator: Record<string, unknown> = { enum: combineDiscriminatorValues(node) }
  if (typeof node.variants[0]?.values[0] === 'string') {
    discriminator['type'] = 'string'
  }
  common[node.key] = discriminator
  return Object.fromEntries(Object.entries(common).toSorted(([a], [b]) => a.localeCompare(b)))
}

function commonRequired(variants: readonly JsonSchema[]): string[] {
  const required = variants[0]?.['required']
  const firstRequired = Array.isArray(required) ? (required as string[]) : []
  return firstRequired.filter((key) =>
    variants.every((variant) => {
      const list = variant['required']
      return Array.isArray(list) && (list as string[]).includes(key)
    }),
  )
}

function toJsonDiscriminated(
  node: Extract<SpecSchemaNode, { kind: 'discriminated' }>,
  defs: Readonly<Record<string, SpecSchemaNode>>,
): JsonSchema {
  const variants = node.variants.map((variant) => toJsonNode(variant.schema, defs))
  if (variants.length === 0) {
    return { oneOf: [] }
  }
  const properties = commonProperties(node, variants)
  const required = commonRequired(variants)
  return {
    type: 'object',
    ...(required.length > 0 ? { required } : {}),
    properties,
    oneOf: variants,
  }
}

export function generateJsonSchema(doc: SpecSchemaDoc): Readonly<Record<string, unknown>> {
  const defs: Record<string, unknown> = {}
  for (const [name, node] of Object.entries(doc.defs)) {
    defs[name] = toJsonNode(node, doc.defs)
  }
  const root = toJsonNode(doc.root, doc.defs) as Record<string, unknown>
  return { ...root, $defs: defs }
}
