import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  checkKernelSourceAst,
  checkTier0Purity,
  createValueDependencyGraph,
  loadTier0Manifest,
  type Tier0Manifest,
} from './tier0-purity.ts'

// Negative fixtures for Tier-0 static escape hatches (Phase 4.1): each must fail closed, while
// every kernel pinned in `docs/verifiability/tier0-manifest.json` keeps passing.

const rules = loadTier0Manifest().purityRules
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function writeRel(root: string, relPath: string, content: string): void {
  const abs = join(root, relPath)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function violationsOf(source: string): readonly string[] {
  return checkKernelSourceAst('packages/alpha/src/kernel.ts', source, rules)
}

describe('Tier-0 purity escape hatches fail closed', () => {
  it.each([
    ['Date.now()', 'export enum Stamp { At = Date.now() }\n', 'forbidden ambient global "Date"'],
    ['Math.random()', 'export enum Roll { Value = Math.random() }\n', 'Math.random'],
    [
      'bare global',
      'export enum Leak { Root = globalThis }\n',
      'forbidden ambient global "globalThis"',
    ],
  ])('rejects an impure %s enum member initializer', (_label, source, expected) => {
    const violations = violationsOf(source)
    expect(violations.some((v) => v.includes(expected))).toBe(true)
  })

  it.each([
    ['delete MOD.x', 'const MOD = { x: 1 }\nexport function run(): void { delete MOD.x }\n'],
    [
      'Object.assign(MOD, ...)',
      'const MOD = { x: 1 }\nexport function run(): void { Object.assign(MOD, { x: 2 }) }\n',
    ],
    ['MOD.a.push(...)', 'const MOD = { a: [1] }\nexport function run(): void { MOD.a.push(2) }\n'],
    [
      'MOD.get(k).add(...)',
      'const MOD = new Map<string, Set<number>>()\nexport function run(k: string): void { MOD.get(k)?.add(1) }\n',
    ],
  ])('rejects mutation of a module-scoped binding via %s', (_label, source) => {
    const violations = violationsOf(source)
    expect(violations.some((v) => v.includes('"MOD'))).toBe(true)
  })

  it('still accepts the same operations on function-local bindings', () => {
    const source = [
      'export function run(k: string): number {',
      '  const local = { x: 1, a: [1] }',
      '  const map = new Map<string, Set<number>>()',
      '  delete (local as { x?: number }).x',
      '  Object.assign(local, { a: [] })',
      '  local.a.push(2)',
      '  map.get(k)?.add(1)',
      '  return local.a.length',
      '}',
      '',
    ].join('\n')
    expect(violationsOf(source)).toEqual([])
  })

  it('reports a manifest entry with an empty tests array', () => {
    const root = mkdtempSync(join(tmpdir(), 'e1-pages-tier0-purity-'))
    tempDirs.push(root)
    writeRel(root, 'packages/alpha/src/kernel.ts', 'export const run = (n: number) => n + 1\n')
    writeRel(root, 'packages/alpha/src/kernel.test.ts', 'export const ok = true\n')
    const manifest: Tier0Manifest = {
      version: 2,
      operatorVersion: 'oxc-ast-v3',
      operators: ['EqualityOperator'],
      purityRules: rules,
      kernels: [
        {
          id: 'alpha:kernel',
          file: 'packages/alpha/src/kernel.ts',
          owner: 'alpha',
          tests: [],
          tier: 0,
          guarantee: 'truthful-outcomes',
        },
      ],
    }
    writeRel(root, 'docs/verifiability/tier0-manifest.json', JSON.stringify(manifest))
    const violations = checkTier0Purity(root, createValueDependencyGraph(root))
    expect(violations).toEqual([
      'packages/alpha/src/kernel.ts: Tier-0 kernel must declare at least one owning test file',
    ])
  })

  it('passes every currently pinned Tier-0 kernel cleanly', () => {
    expect(loadTier0Manifest().kernels).toHaveLength(24)
    expect(checkTier0Purity()).toEqual([])
  })
})
