import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseSync } from 'oxc-parser'

// Native Oxc AST purity & verifiability gate for Tier-0 decision kernels.
// Ensures every kernel pinned in `docs/verifiability/tier0-manifest.json` stays strictly pure
// (zero IO, DOM, network, storage, UI, clock, or randomness dependencies) so it can be
// exhaustively AST-mutated and formally verified with Z3 SMT.

export interface Tier0KernelSpec {
  readonly file: string
  readonly owner: string
  readonly tests: readonly string[]
  readonly tier: number
  readonly guarantee: string
}

export interface Tier0Manifest {
  readonly version: number
  readonly operatorVersion: string
  readonly operators: readonly string[]
  readonly purityRules: {
    readonly forbiddenImportPrefixes: readonly string[]
    readonly forbiddenGlobals: readonly string[]
    readonly forbiddenMemberCalls: readonly string[]
  }
  readonly kernels: readonly Tier0KernelSpec[]
}

interface EstreeNode {
  readonly type: string
  readonly start?: number
  readonly end?: number
  readonly [key: string]: unknown
}

export function loadTier0Manifest(rootDir = resolve('.')): Tier0Manifest {
  const manifestPath = resolve(rootDir, 'docs/verifiability/tier0-manifest.json')
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as Tier0Manifest
}

function lineOfOffset(sourceText: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < sourceText.length; i += 1) {
    if (sourceText.charCodeAt(i) === 10) {
      line += 1
    }
  }
  return line
}

function isEstreeNode(value: unknown): value is EstreeNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === 'string'
  )
}

const DECL_PARENT_TYPES = new Set(['FunctionDeclaration', 'ImportSpecifier', 'ExportSpecifier'])
const DECL_KEYS = new Set(['id', 'local', 'imported'])

function isNonValueIdentifierPosition(parent: EstreeNode | undefined, key: string): boolean {
  if (parent === undefined) {
    return false
  }
  if (parent.type.startsWith('TS')) {
    return true
  }
  if (parent.type === 'MemberExpression' && key === 'property') {
    return parent.computed !== true
  }
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition') && key === 'key') {
    return parent.computed !== true
  }
  if (parent.type === 'VariableDeclarator') {
    return key === 'id'
  }
  return DECL_PARENT_TYPES.has(parent.type) && DECL_KEYS.has(key)
}

function walkEstree(
  node: EstreeNode,
  parent: EstreeNode | undefined,
  parentKey: string,
  visitor: (node: EstreeNode, parent: EstreeNode | undefined, parentKey: string) => void,
): void {
  visitor(node, parent, parentKey)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end') {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isEstreeNode(item)) {
          walkEstree(item, node, key, visitor)
        }
      }
    } else if (isEstreeNode(value)) {
      walkEstree(value, node, key, visitor)
    }
  }
}

function checkImportViolation(
  file: string,
  node: EstreeNode,
  forbiddenPrefixes: readonly string[],
  violations: string[],
): void {
  if (!isEstreeNode(node.source)) {
    return
  }
  const spec = typeof node.source.value === 'string' ? node.source.value : ''
  for (const prefix of forbiddenPrefixes) {
    if (spec === prefix || spec.startsWith(prefix)) {
      violations.push(`${file}: forbidden Tier-0 import "${spec}"`)
    }
  }
}

function checkMemberViolation(
  file: string,
  sourceText: string,
  node: EstreeNode,
  forbiddenMembers: ReadonlySet<string>,
  violations: string[],
): void {
  if (
    node.computed === true ||
    !isEstreeNode(node.object) ||
    node.object.type !== 'Identifier' ||
    !isEstreeNode(node.property) ||
    node.property.type !== 'Identifier'
  ) {
    return
  }
  const member = `${String(node.object.name)}.${String(node.property.name)}`
  if (forbiddenMembers.has(member)) {
    const line = lineOfOffset(sourceText, node.start ?? 0)
    violations.push(`${file}:${line}: forbidden non-deterministic call "${member}"`)
  }
}

export function checkKernelSourceAst(
  file: string,
  sourceText: string,
  rules: Tier0Manifest['purityRules'],
): readonly string[] {
  const violations: string[] = []
  const parsed = parseSync(file, sourceText)
  if (parsed.errors.length > 0) {
    return [`${file}: Oxc parse failed (${parsed.errors[0]?.message ?? 'syntax error'})`]
  }
  const forbiddenGlobals = new Set(rules.forbiddenGlobals)
  const forbiddenMembers = new Set(rules.forbiddenMemberCalls)

  walkEstree(parsed.program as unknown as EstreeNode, undefined, '', (node, parent, parentKey) => {
    if (node.type === 'ImportDeclaration') {
      checkImportViolation(file, node, rules.forbiddenImportPrefixes, violations)
      return
    }
    if (node.type === 'MemberExpression') {
      checkMemberViolation(file, sourceText, node, forbiddenMembers, violations)
      return
    }
    if (
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      forbiddenGlobals.has(node.name) &&
      !isNonValueIdentifierPosition(parent, parentKey)
    ) {
      const line = lineOfOffset(sourceText, node.start ?? 0)
      violations.push(`${file}:${line}: forbidden ambient global "${node.name}" in Tier-0 kernel`)
    }
  })

  return violations
}

/** Verifies AST purity and test-mapping integrity for every Tier-0 kernel in `tier0-manifest.json`. */
export function checkTier0Purity(rootDir = resolve('.')): readonly string[] {
  const manifest = loadTier0Manifest(rootDir)
  const violations: string[] = []
  for (const kernel of manifest.kernels) {
    const absPath = resolve(rootDir, kernel.file)
    if (!existsSync(absPath)) {
      violations.push(`${kernel.file}: Tier-0 kernel file is missing`)
      continue
    }
    for (const testFile of kernel.tests) {
      if (!existsSync(resolve(rootDir, testFile))) {
        violations.push(`${kernel.file}: declared test "${testFile}" does not exist`)
      }
    }
    const sourceText = readFileSync(absPath, 'utf8')
    violations.push(...checkKernelSourceAst(kernel.file, sourceText, manifest.purityRules))
  }
  return violations
}
