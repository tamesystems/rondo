import { readFileSync } from 'node:fs'
import { parseSync } from 'oxc-parser'

// Shared Oxc AST utilities used across `scripts/tier0-purity.ts`, `scripts/ast-mutate.ts`, and
// `scripts/architecture.test.ts` so every static gate parses TypeScript with one AST authority.

/** Deterministic locale-independent UTF-16 code-point string comparator. */
export function compareCodePoints(left: string, right: string): number {
  if (left < right) {
    return -1
  }
  return left > right ? 1 : 0
}

export interface EstreeNode {
  readonly type: string
  readonly start?: number
  readonly end?: number
  readonly [key: string]: unknown
}

export interface SpannedEstreeNode extends EstreeNode {
  readonly start: number
  readonly end: number
}

export const TS_EXPRESSION_WRAPPERS: ReadonlySet<string> = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ChainExpression',
])

export function isEstreeNode(value: unknown): value is EstreeNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === 'string'
  )
}

export function isSpannedEstreeNode(value: unknown): value is SpannedEstreeNode {
  return isEstreeNode(value) && typeof value.start === 'number' && typeof value.end === 'number'
}

export function lineOfOffset(sourceText: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < sourceText.length; i += 1) {
    if (sourceText.charCodeAt(i) === 10) {
      line += 1
    }
  }
  return line
}

export function unwrapExpression(node: EstreeNode): EstreeNode {
  let current = node
  while (TS_EXPRESSION_WRAPPERS.has(current.type) && isEstreeNode(current.expression)) {
    current = current.expression
  }
  return current
}

export function parseModuleAst(
  file: string,
  sourceText: string,
): { readonly program: EstreeNode | undefined; readonly errors: readonly string[] } {
  const parsed = parseSync(file, sourceText, { sourceType: 'module' })
  const errors = parsed.errors.map((err) => err.message)
  return {
    program: errors.length === 0 ? (parsed.program as unknown as EstreeNode) : undefined,
    errors,
  }
}

export function parseFileAst(file: string): {
  readonly sourceText: string
  readonly program: EstreeNode
} {
  const sourceText = readFileSync(file, 'utf8')
  const parsed = parseModuleAst(file, sourceText)
  if (parsed.program === undefined) {
    throw new Error(`Failed to parse ${file}: ${parsed.errors.join('; ')}`)
  }
  return { sourceText, program: parsed.program }
}

export function programBody(program: EstreeNode): readonly EstreeNode[] {
  return Array.isArray(program.body) ? program.body.filter(isEstreeNode) : []
}

export function readIdentifierName(node: unknown): string | undefined {
  return isEstreeNode(node) && node.type === 'Identifier' && typeof node.name === 'string'
    ? node.name
    : undefined
}

export function staticTemplateStringValue(node: EstreeNode): string | undefined {
  if (node.type !== 'TemplateLiteral' || !Array.isArray(node.expressions)) {
    return undefined
  }
  if (node.expressions.length !== 0 || !Array.isArray(node.quasis) || node.quasis.length !== 1) {
    return undefined
  }
  const quasi: unknown = node.quasis[0]
  if (!isEstreeNode(quasi) || typeof quasi.value !== 'object' || quasi.value === null) {
    return undefined
  }
  const val = quasi.value as { readonly cooked?: unknown; readonly raw?: unknown }
  if (typeof val.cooked === 'string') {
    return val.cooked
  }
  return typeof val.raw === 'string' ? val.raw : undefined
}

export function staticStringValue(node: EstreeNode): string | undefined {
  const unwrapped = unwrapExpression(node)
  if (unwrapped.type === 'Literal' && typeof unwrapped.value === 'string') {
    return unwrapped.value
  }
  return staticTemplateStringValue(unwrapped)
}

function isAstChildKey(key: string): boolean {
  return key !== 'type' && key !== 'start' && key !== 'end'
}

export function walkAstNodes(node: unknown, visit: (entry: EstreeNode) => void): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      walkAstNodes(node[i], visit)
    }
    return
  }
  if (!isEstreeNode(node)) {
    return
  }
  visit(node)
  for (const key in node) {
    if (!isAstChildKey(key)) {
      continue
    }
    const value = node[key]
    if (typeof value === 'object' && value !== null) {
      walkAstNodes(value, visit)
    }
  }
}

function hasMatchingChild(node: EstreeNode, predicate: (entry: EstreeNode) => boolean): boolean {
  for (const key in node) {
    if (!isAstChildKey(key)) {
      continue
    }
    const value = node[key]
    if (typeof value === 'object' && value !== null && hasMatchingAstNode(value, predicate)) {
      return true
    }
  }
  return false
}

export function hasMatchingAstNode(
  root: unknown,
  predicate: (node: EstreeNode) => boolean,
): boolean {
  if (Array.isArray(root)) {
    return root.some((item) => hasMatchingAstNode(item, predicate))
  }
  if (!isEstreeNode(root)) {
    return false
  }
  return predicate(root) || hasMatchingChild(root, predicate)
}

export function unwrapExportedDeclaration(stmt: unknown): EstreeNode | undefined {
  if (!isEstreeNode(stmt)) {
    return undefined
  }
  const candidate = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt
  return isEstreeNode(candidate) ? candidate : undefined
}

export function findNamedFunctionDecl(program: EstreeNode, name: string): EstreeNode | undefined {
  for (const stmt of programBody(program)) {
    const candidate = unwrapExportedDeclaration(stmt)
    if (candidate?.type === 'FunctionDeclaration' && readIdentifierName(candidate.id) === name) {
      return candidate
    }
  }
  return undefined
}

function collectImportSpecNames(stmt: EstreeNode, bucket: Set<string>): void {
  const specs = Array.isArray(stmt.specifiers) ? stmt.specifiers : []
  for (const spec of specs) {
    if (!isEstreeNode(spec) || spec.importKind === 'type' || spec.type !== 'ImportSpecifier') {
      continue
    }
    const imported = readIdentifierName(spec.imported)
    if (imported !== undefined) {
      bucket.add(imported)
    }
  }
}

export function collectProgramValueImports(program: EstreeNode): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const stmt of programBody(program)) {
    if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') {
      continue
    }
    const sourceNode = stmt.source
    const source =
      isEstreeNode(sourceNode) && typeof sourceNode.value === 'string' ? sourceNode.value : ''
    if (source === '') {
      continue
    }
    const bucket = out.get(source) ?? new Set<string>()
    collectImportSpecNames(stmt, bucket)
    out.set(source, bucket)
  }
  return out
}

const DECL_ID_NODE_TYPES = new Set([
  'FunctionDeclaration',
  'VariableDeclarator',
  'ClassDeclaration',
])
const DECL_KEY_NODE_TYPES = new Set(['MethodDefinition', 'PropertyDefinition'])

function readDeclaredName(entry: EstreeNode): string | undefined {
  if (DECL_ID_NODE_TYPES.has(entry.type)) {
    return readIdentifierName(entry.id)
  }
  if (!DECL_KEY_NODE_TYPES.has(entry.type)) {
    return undefined
  }
  const plain = readIdentifierName(entry.key)
  if (plain !== undefined) {
    return plain
  }
  return isEstreeNode(entry.key) &&
    entry.key.type === 'PrivateIdentifier' &&
    typeof entry.key.name === 'string'
    ? `#${entry.key.name}`
    : undefined
}

export function collectDeclaredNamesInAst(node: unknown): Set<string> {
  const out = new Set<string>()
  walkAstNodes(node, (entry) => {
    const id = readDeclaredName(entry)
    if (id !== undefined) {
      out.add(id)
    }
  })
  return out
}

export function extractCalledName(callee: EstreeNode): string | undefined {
  const unwrapped = unwrapExpression(callee)
  if (unwrapped.type === 'Identifier' && typeof unwrapped.name === 'string') {
    return unwrapped.name
  }
  if (unwrapped.type === 'MemberExpression' && isEstreeNode(unwrapped.property)) {
    if (unwrapped.computed !== true) {
      if (unwrapped.property.type === 'Identifier' && typeof unwrapped.property.name === 'string') {
        return unwrapped.property.name
      }
      if (
        unwrapped.property.type === 'PrivateIdentifier' &&
        typeof unwrapped.property.name === 'string'
      ) {
        return `#${unwrapped.property.name}`
      }
    }
    return staticStringValue(unwrapped.property)
  }
  return undefined
}

export function collectCallNamesInAst(node: unknown): Map<string, number[]> {
  const out = new Map<string, number[]>()
  walkAstNodes(node, (entry) => {
    if (entry.type !== 'CallExpression' || typeof entry.start !== 'number') {
      return
    }
    const calleeName = isEstreeNode(entry.callee) ? readIdentifierName(entry.callee) : undefined
    if (calleeName !== undefined) {
      const positions = out.get(calleeName) ?? []
      positions.push(entry.start)
      out.set(calleeName, positions)
    }
  })
  return out
}

export function collectAllCalledNamesInAst(node: unknown): Set<string> {
  const out = new Set<string>()
  walkAstNodes(node, (entry) => {
    if (entry.type !== 'CallExpression' || !isEstreeNode(entry.callee)) {
      return
    }
    const name = extractCalledName(entry.callee)
    if (name !== undefined) {
      out.add(name)
    }
  })
  return out
}

function readExportedSpecifierName(spec: unknown): string | undefined {
  if (!isEstreeNode(spec) || !isEstreeNode(spec.exported)) {
    return undefined
  }
  if (spec.exported.type === 'Identifier' && typeof spec.exported.name === 'string') {
    return spec.exported.name
  }
  return spec.exported.type === 'Literal' && typeof spec.exported.value === 'string'
    ? spec.exported.value
    : undefined
}

function collectDeclarationExportNames(decl: EstreeNode, names: string[]): void {
  if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') {
    const id = readIdentifierName(decl.id)
    if (id !== undefined) {
      names.push(id)
    }
    return
  }
  if (decl.type === 'VariableDeclaration' && Array.isArray(decl.declarations)) {
    for (const entry of decl.declarations) {
      const id = isEstreeNode(entry) ? readIdentifierName(entry.id) : undefined
      if (id !== undefined) {
        names.push(id)
      }
    }
  }
}

export function collectDeclaredExportNames(stmt: EstreeNode): string[] {
  const names: string[] = []
  const specifiers = Array.isArray(stmt.specifiers) ? stmt.specifiers : []
  for (const spec of specifiers) {
    const exportedName = readExportedSpecifierName(spec)
    if (exportedName !== undefined) {
      names.push(exportedName)
    }
  }
  if (isEstreeNode(stmt.declaration)) {
    collectDeclarationExportNames(stmt.declaration, names)
  }
  return names
}

export function exportedSymbolSpans(
  filePath: string,
): ReadonlyMap<string, { readonly start: number; readonly end: number }> {
  const { sourceText, program } = parseFileAst(filePath)
  const spans = new Map<string, { readonly start: number; readonly end: number }>()
  for (const stmt of programBody(program)) {
    if (stmt.type !== 'ExportNamedDeclaration') {
      continue
    }
    const span = {
      start: lineOfOffset(sourceText, stmt.start ?? 0),
      end: lineOfOffset(sourceText, stmt.end ?? 0),
    }
    for (const name of collectDeclaredExportNames(stmt)) {
      spans.set(name, span)
    }
  }
  return spans
}

export function findInterfacePropOptional(
  program: EstreeNode,
  interfaceName: string,
  propName: string,
): boolean | undefined {
  for (const stmt of programBody(program)) {
    const decl = unwrapExportedDeclaration(stmt)
    if (decl?.type !== 'TSInterfaceDeclaration' || readIdentifierName(decl.id) !== interfaceName) {
      continue
    }
    const bodyNode = decl.body
    const members: readonly unknown[] =
      isEstreeNode(bodyNode) && Array.isArray(bodyNode.body) ? bodyNode.body : []
    const matched = members.find(
      (m): m is EstreeNode => isEstreeNode(m) && readIdentifierName(m.key) === propName,
    )
    if (matched !== undefined) {
      return matched.optional === true
    }
  }
  return undefined
}
