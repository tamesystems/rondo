import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  isSpannedEstreeNode,
  lineOfOffset,
  parseModuleAst,
  programBody,
  unwrapExportedDeclaration,
  walkAstNodes,
  type EstreeNode,
} from './oxc-ast.ts'

const LEAF_DIR = 'packages/rondo-stacks/src/leaves'

const EXTERNAL_FORBIDDEN_IMPORTS = [
  'remix',
  'react',
  'react-native',
  'expo',
  '@tamesystems/rondo-ui',
  '@tamesystems/rondo-ui-native',
] as const

const EFFECTFUL_NAMES = new Set([
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'sendBeacon',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  'queueMicrotask',
  'process',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'console',
  'alert',
  'prompt',
  'confirm',
  'crypto',
  'performance',
])

const FORBIDDEN_IMPORT_TOKENS = [
  'client',
  'transport',
  'session',
  'host-controller',
  'jde-ais',
  'jde-jas',
  'jde-wire',
  'blocks/',
  'StackBlocks',
  'NativeStackBlocks',
  'action-descriptors',
  'lint',
]

const JSX_NODE_TYPES = new Set([
  'JSXElement',
  'JSXFragment',
  'JSXOpeningElement',
  'JSXClosingElement',
  'JSXSelfClosingElement',
])

const FORBIDDEN_KEYS = new Set(['actions', 'children', 'onClick', 'onChange', 'onPress'])

function lineAt(source: string, node: EstreeNode): number {
  return isSpannedEstreeNode(node) ? lineOfOffset(source, node.start) : 1
}

function importViolation(source: string, stmt: EstreeNode): string | undefined {
  const sourceNode = stmt.source
  const specifier =
    sourceNode !== undefined &&
    typeof sourceNode === 'object' &&
    sourceNode !== null &&
    'value' in sourceNode &&
    typeof sourceNode.value === 'string'
      ? sourceNode.value
      : ''
  if (specifier === '') {
    return undefined
  }
  const line = lineAt(source, stmt)
  if (
    EXTERNAL_FORBIDDEN_IMPORTS.some(
      (prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`),
    )
  ) {
    return `line ${line}: component or client import "${specifier}" is forbidden in leaves`
  }
  if (
    specifier.startsWith('node:') ||
    FORBIDDEN_IMPORT_TOKENS.some((token) => specifier.includes(token))
  ) {
    return `line ${line}: effectful or UI import "${specifier}" is forbidden in leaves`
  }
  return undefined
}

function propertyViolation(source: string, node: EstreeNode): string | undefined {
  if (
    node.type !== 'Property' &&
    node.type !== 'PropertySignature' &&
    node.type !== 'TSPropertySignature' &&
    node.type !== 'MethodDefinition'
  ) {
    return undefined
  }
  const key = node.key
  if (
    key === undefined ||
    typeof key !== 'object' ||
    key === null ||
    !('name' in key) ||
    typeof key.name !== 'string' ||
    !FORBIDDEN_KEYS.has(key.name)
  ) {
    return undefined
  }
  return `line ${lineAt(source, node)}: leaf definitions must not declare actions, children, or handlers ("${key.name}")`
}

function interfaceViolation(source: string, node: EstreeNode): string | undefined {
  if (node.type !== 'TSInterfaceDeclaration') {
    return undefined
  }
  const id = node.id
  if (id === undefined || typeof id !== 'object' || id === null || !('name' in id)) {
    return undefined
  }
  if (typeof id.name !== 'string') {
    return undefined
  }
  if (id.name === 'StackAction' || id.name.endsWith('BlockInputs')) {
    return `line ${lineAt(source, node)}: leaf definitions must not declare actions or child inputs`
  }
  return undefined
}

function identifierViolation(source: string, node: EstreeNode): string | undefined {
  if (
    node.type !== 'Identifier' ||
    typeof node.name !== 'string' ||
    !EFFECTFUL_NAMES.has(node.name)
  ) {
    return undefined
  }
  return `line ${lineAt(source, node)}: effectful reference "${node.name}" is forbidden in leaves`
}

function nodeViolation(source: string, node: EstreeNode): string | undefined {
  if (JSX_NODE_TYPES.has(node.type)) {
    return `line ${lineAt(source, node)}: JSX is forbidden in leaves`
  }
  if (node.type === 'ImportDeclaration') {
    return importViolation(source, node)
  }
  return (
    identifierViolation(source, node) ??
    propertyViolation(source, node) ??
    interfaceViolation(source, node)
  )
}

/** Returns every purity violation for one leaf source file (pure: no JSX, clients, actions, children, or effects). */
export function leafPurityViolations(file: string, source: string): readonly string[] {
  const violations: string[] = []
  if (file.endsWith('.tsx')) {
    violations.push(`${file}: leaf definitions must use .ts, not JSX .tsx`)
  }
  const parsed = parseModuleAst(file, source)
  if (parsed.program === undefined) {
    violations.push(`${file}: failed to parse leaf source: ${parsed.errors.join('; ')}`)
    return violations
  }
  for (const statement of programBody(parsed.program)) {
    const declaration = unwrapExportedDeclaration(statement)
    if (declaration?.type === 'VariableDeclaration' && declaration.kind !== 'const') {
      violations.push(
        `${file}: line ${lineAt(source, declaration)}: mutable module state (${String(declaration.kind)}) is forbidden in leaves`,
      )
    }
  }
  walkAstNodes(parsed.program, (node) => {
    const violation = nodeViolation(source, node)
    if (violation !== undefined) {
      violations.push(`${file}: ${violation}`)
    }
  })
  return violations
}

/** Checks every committed file under `packages/rondo-stacks/src/leaves/`. */
export function checkLeafPurity(root = resolve('.')): readonly string[] {
  const dir = resolve(root, LEAF_DIR)
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => entry.name)
    .toSorted()
  return files.flatMap((fileName) =>
    leafPurityViolations(`${LEAF_DIR}/${fileName}`, readFileSync(resolve(dir, fileName), 'utf8')),
  )
}
