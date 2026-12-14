import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'

import { gitAt } from '../packages/rondo-packager/src/index.ts'
import { readRun } from './mutation-check.ts'
import { loadTier0Manifest, type Tier0KernelSpec } from './tier0-purity.ts'

// Native Oxc AST Mutation Engine + Plain-Text Ratchet (`docs/verifiability/ratchet-baseline.json`).
// Inspired by `mizchi/mutator` (Oxc AST instrumentation, diff-driven scoping, local verdict cache
// in `.verifiability-cache/`) and SQLite's TH3 qualification model.

const ROOT = resolve('.')
const BASELINE_PATH = resolve(ROOT, 'docs/verifiability/ratchet-baseline.json')
const Z3_PROOFS_PATH = resolve(ROOT, 'docs/verifiability/z3-proofs.json')
const CACHE_DIR = resolve(ROOT, '.verifiability-cache')
const CACHE_FILE = resolve(CACHE_DIR, 'ast-mutants-v1.json')
const MUTANT_TIMEOUT_MS = 60_000
const OUTPUT_BYTES_MAX = 32 * 1024 * 1024
const SKIPPED_ENTRIES = new Set([
  'node_modules',
  '.git',
  '.env.local',
  '.xstate-test',
  '.verifiability-cache',
  'mutants.test.ts',
])

export type AstMutantOperator =
  | 'BooleanLiteral'
  | 'ConditionalBoundary'
  | 'EqualityOperator'
  | 'LogicalOperator'
  | 'UnaryNegation'

export interface AstMutantSite {
  readonly id: string
  readonly file: string
  readonly operator: AstMutantOperator
  readonly enclosingSymbol: string
  readonly line: number
  readonly start: number
  readonly end: number
  readonly original: string
  readonly replacement: string
}

export type AstMutantStatus =
  | 'killed'
  | 'survived'
  | 'equivalent-with-proof'
  | 'compile-error'
  | 'timeout'
  | 'inconclusive'

export interface AstMutantOutcome {
  readonly id: string
  readonly operator: AstMutantOperator
  readonly line: number
  readonly enclosingSymbol: string
  readonly original: string
  readonly replacement: string
  readonly status: AstMutantStatus
  readonly killedBy?: string | undefined
  readonly proofId?: string | undefined
}

export interface KernelRatchetSummary {
  readonly file: string
  readonly total: number
  readonly killed: number
  readonly equivalentWithProof: number
  readonly compileError: number
  readonly survived: number
  readonly timeout: number
  readonly inconclusive: number
  readonly resolvedPct: number
  readonly maxSurvivedCeiling: number
}

export interface RatchetBaselineFile {
  readonly version: 1
  readonly operatorVersion: string
  readonly kernels: readonly KernelRatchetSummary[]
}

interface Z3EquivalenceProofEntry {
  readonly mutantId: string
  readonly proofId: string
  readonly domain: string
  readonly rationale: string
}

interface Z3ProofsFile {
  readonly equivalenceProofs?: readonly Z3EquivalenceProofEntry[] | undefined
}

interface EstreeNode {
  readonly type: string
  readonly start: number
  readonly end: number
  readonly [key: string]: unknown
}

function sha256Short(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12)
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
    typeof (value as { type?: unknown }).type === 'string' &&
    typeof (value as { start?: unknown }).start === 'number' &&
    typeof (value as { end?: unknown }).end === 'number'
  )
}

const BINARY_OPERATOR_REPLACEMENTS: Readonly<
  Record<string, { readonly op: AstMutantOperator; readonly next: string }>
> = {
  '<': { op: 'ConditionalBoundary', next: '<=' },
  '<=': { op: 'ConditionalBoundary', next: '<' },
  '>': { op: 'ConditionalBoundary', next: '>=' },
  '>=': { op: 'ConditionalBoundary', next: '>' },
  '===': { op: 'EqualityOperator', next: '!==' },
  '!==': { op: 'EqualityOperator', next: '===' },
  '&&': { op: 'LogicalOperator', next: '||' },
  '||': { op: 'LogicalOperator', next: '&&' },
}

function findOperatorSpan(
  sourceText: string,
  leftEnd: number,
  rightStart: number,
  operator: string,
): { readonly start: number; readonly end: number } | undefined {
  const between = sourceText.slice(leftEnd, rightStart)
  const idx = between.indexOf(operator)
  if (idx < 0) {
    return undefined
  }
  const start = leftEnd + idx
  return { start, end: start + operator.length }
}

function symbolNameForNode(node: EstreeNode, fallback: string): string {
  if (
    node.type === 'FunctionDeclaration' &&
    isEstreeNode(node.id) &&
    typeof node.id.name === 'string'
  ) {
    return node.id.name
  }
  if (
    node.type === 'VariableDeclarator' &&
    isEstreeNode(node.id) &&
    typeof node.id.name === 'string'
  ) {
    return node.id.name
  }
  return fallback
}

function isSkippedTypeNode(node: EstreeNode): boolean {
  return (
    node.type.startsWith('TS') &&
    node.type !== 'TSAsExpression' &&
    node.type !== 'TSSatisfiesExpression'
  )
}

type PushSiteFn = (
  sym: string,
  operator: AstMutantOperator,
  start: number,
  end: number,
  original: string,
  replacement: string,
) => void

function collectBinaryMutant(
  node: EstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (typeof node.operator !== 'string' || !isEstreeNode(node.left) || !isEstreeNode(node.right)) {
    return
  }
  const spec = BINARY_OPERATOR_REPLACEMENTS[node.operator]
  const span = spec
    ? findOperatorSpan(sourceText, node.left.end, node.right.start, node.operator)
    : undefined
  if (spec !== undefined && span !== undefined) {
    pushSite(sym, spec.op, span.start, span.end, node.operator, spec.next)
  }
}

function collectNodeMutant(
  node: EstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (node.type === 'Literal' && typeof node.value === 'boolean') {
    const orig = node.value ? 'true' : 'false'
    pushSite(sym, 'BooleanLiteral', node.start, node.end, orig, node.value ? 'false' : 'true')
    return
  }
  if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
    collectBinaryMutant(node, sym, sourceText, pushSite)
    return
  }
  if (node.type === 'UnaryExpression' && node.operator === '!' && isEstreeNode(node.argument)) {
    const argText = sourceText.slice(node.argument.start, node.argument.end)
    pushSite(sym, 'UnaryNegation', node.start, node.end, `!${argText}`, `(${argText})`)
  }
}

function walkChildEstree(
  node: EstreeNode,
  sym: string,
  visit: (child: EstreeNode, s: string) => void,
): void {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'typeAnnotation') {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isEstreeNode(item)) {
          visit(item, sym)
        }
      }
    } else if (isEstreeNode(value)) {
      visit(value, sym)
    }
  }
}

/** Deterministically enumerates AST mutation sites in a TypeScript file via native Oxc parser. */
export function enumerateAstMutants(
  file: string,
  sourceText: string,
  enabledOperators: ReadonlySet<string>,
): readonly AstMutantSite[] {
  const parsed = parseSync(file, sourceText)
  if (parsed.errors.length > 0) {
    return []
  }
  const sites: AstMutantSite[] = []
  const seenCount = new Map<string, number>()

  const pushSite = (
    sym: string,
    operator: AstMutantOperator,
    start: number,
    end: number,
    original: string,
    replacement: string,
  ) => {
    if (!enabledOperators.has(operator)) {
      return
    }
    const ctx = sourceText.slice(Math.max(0, start - 20), Math.min(sourceText.length, end + 20))
    const baseKey = `${file}::${sym}::${operator}::${sha256Short(`${original}=>${replacement}:${ctx}`)}`
    const ordinal = (seenCount.get(baseKey) ?? 0) + 1
    seenCount.set(baseKey, ordinal)
    const id = ordinal === 1 ? baseKey : `${baseKey}#${ordinal}`
    sites.push({
      id,
      file,
      operator,
      enclosingSymbol: sym,
      line: lineOfOffset(sourceText, start),
      start,
      end,
      original,
      replacement,
    })
  }

  const visit = (node: EstreeNode, currentSym: string): void => {
    if (isSkippedTypeNode(node)) {
      return
    }
    const sym = symbolNameForNode(node, currentSym)
    collectNodeMutant(node, sym, sourceText, pushSite)
    walkChildEstree(node, sym, visit)
  }

  visit(parsed.program as unknown as EstreeNode, '<module>')
  return sites
}

function applyMutantSource(sourceText: string, site: AstMutantSite): string {
  return `${sourceText.slice(0, site.start)}${site.replacement}${sourceText.slice(site.end)}`
}

function workspaceNodeModules(): string[] {
  const dirs = ['node_modules']
  for (const group of ['apps', 'packages']) {
    const groupPath = join(ROOT, group)
    if (!existsSync(groupPath)) {
      continue
    }
    for (const entry of readdirSync(groupPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const rel = join(group, entry.name, 'node_modules')
      if (existsSync(join(ROOT, rel))) {
        dirs.push(rel)
      }
    }
  }
  return dirs
}

function copyWorkspaceForMutants(): string {
  const copy = mkdtempSync(join(tmpdir(), 'e1-pages-ast-mut-'))
  cpSync(ROOT, copy, {
    recursive: true,
    filter: (path) => {
      const name = basename(path)
      return !SKIPPED_ENTRIES.has(name) && !name.startsWith('repomix') && !name.endsWith('.zip')
    },
  })
  for (const rel of workspaceNodeModules()) {
    symlinkSync(join(ROOT, rel), join(copy, rel), 'junction')
  }
  return copy
}

function removeCopy(copy: string): void {
  for (const rel of workspaceNodeModules()) {
    try {
      unlinkSync(join(copy, rel))
    } catch {
      return
    }
  }
  rmSync(copy, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
}

function runVitestTargetsAsync(
  copy: string,
  targets: readonly string[],
): Promise<ReturnType<typeof readRun>> {
  return new Promise((resolvePromise) => {
    const vp = join(copy, 'node_modules', 'vite-plus', 'bin', 'vp')
    const nodeOpts = [process.env.NODE_OPTIONS ?? '', '--no-experimental-webstorage']
      .join(' ')
      .trim()
    const child = spawn(
      process.execPath,
      [vp, 'test', 'run', '--bail', '1', '--maxWorkers=1', ...targets],
      {
        cwd: copy,
        env: { ...process.env, NO_COLOR: '1', NODE_OPTIONS: nodeOpts },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, MUTANT_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < OUTPUT_BYTES_MAX) {
        stdout += chunk.toString('utf8')
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < OUTPUT_BYTES_MAX) {
        stderr += chunk.toString('utf8')
      }
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise(readRun(timedOut ? null : code, `${stdout}\n${stderr}`))
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolvePromise(readRun(null, `${stdout}\n${stderr}`))
    })
  })
}

function loadCache(): Record<string, AstMutantOutcome> {
  if (!existsSync(CACHE_FILE)) {
    return {}
  }
  try {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as Record<string, AstMutantOutcome>
  } catch {
    return {}
  }
}

function saveCache(cache: Record<string, AstMutantOutcome>): void {
  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(CACHE_FILE, `${JSON.stringify(cache, null, 2)}\n`)
}

function loadEquivalenceProofs(): ReadonlyMap<string, Z3EquivalenceProofEntry> {
  const map = new Map<string, Z3EquivalenceProofEntry>()
  if (!existsSync(Z3_PROOFS_PATH)) {
    return map
  }
  const parsed = JSON.parse(readFileSync(Z3_PROOFS_PATH, 'utf8')) as Z3ProofsFile
  for (const entry of parsed.equivalenceProofs ?? []) {
    map.set(entry.mutantId, entry)
  }
  return map
}

function computeKernelCacheSalt(kernel: Tier0KernelSpec, operatorVersion: string): string {
  const hash = createHash('sha256').update(operatorVersion)
  hash.update(readFileSync(resolve(ROOT, kernel.file), 'utf8'))
  for (const testFile of kernel.tests) {
    hash.update(readFileSync(resolve(ROOT, testFile), 'utf8'))
  }
  return hash.digest('hex').slice(0, 16)
}

async function evaluateSingleSite(options: {
  readonly copy: string
  readonly absCopyPath: string
  readonly originalSource: string
  readonly kernel: Tier0KernelSpec
  readonly site: AstMutantSite
  readonly salt: string
  readonly cache: Record<string, AstMutantOutcome>
  readonly proofs: ReadonlyMap<string, Z3EquivalenceProofEntry>
  readonly fallbackDir: boolean
}): Promise<AstMutantOutcome> {
  const { copy, absCopyPath, originalSource, kernel, site, salt, cache, proofs, fallbackDir } =
    options
  const proof = proofs.get(site.id)
  if (proof !== undefined) {
    return {
      id: site.id,
      operator: site.operator,
      line: site.line,
      enclosingSymbol: site.enclosingSymbol,
      original: site.original,
      replacement: site.replacement,
      status: 'equivalent-with-proof',
      proofId: proof.proofId,
    }
  }
  const cacheKey = `${salt}:${site.id}`
  const cached = cache[cacheKey]
  if (cached !== undefined) {
    return cached
  }
  const mutated = applyMutantSource(originalSource, site)
  if (parseSync(kernel.file, mutated).errors.length > 0) {
    const outcome: AstMutantOutcome = {
      id: site.id,
      operator: site.operator,
      line: site.line,
      enclosingSymbol: site.enclosingSymbol,
      original: site.original,
      replacement: site.replacement,
      status: 'compile-error',
    }
    cache[cacheKey] = outcome
    return outcome
  }
  writeFileSync(absCopyPath, mutated)
  let verdict = await runVitestTargetsAsync(copy, kernel.tests)
  if (fallbackDir && verdict.kind === 'survived') {
    verdict = await runVitestTargetsAsync(copy, [dirname(kernel.file)])
  }
  writeFileSync(absCopyPath, originalSource)
  const status = classifyVerdictStatus(verdict)
  const outcome: AstMutantOutcome = {
    id: site.id,
    operator: site.operator,
    line: site.line,
    enclosingSymbol: site.enclosingSymbol,
    original: site.original,
    replacement: site.replacement,
    status,
    ...(verdict.kind === 'killed' || verdict.kind === 'crashed' ? { killedBy: verdict.by } : {}),
  }
  if (status !== 'inconclusive' && status !== 'timeout') {
    cache[cacheKey] = outcome
  }
  return outcome
}

async function evaluateKernelSites(options: {
  readonly copies: readonly string[]
  readonly kernel: Tier0KernelSpec
  readonly sites: readonly AstMutantSite[]
  readonly salt: string
  readonly cache: Record<string, AstMutantOutcome>
  readonly proofs: ReadonlyMap<string, Z3EquivalenceProofEntry>
  readonly fallbackDir: boolean
}): Promise<readonly AstMutantOutcome[]> {
  const { copies, kernel, sites, salt, cache, proofs, fallbackDir } = options
  const results: (AstMutantOutcome | undefined)[] = Array.from(
    { length: sites.length },
    () => undefined,
  )
  let cursor = 0

  const worker = async (copy: string): Promise<void> => {
    const absCopyPath = join(copy, kernel.file)
    const originalSource = readFileSync(absCopyPath, 'utf8')
    while (true) {
      const idx = cursor
      cursor += 1
      if (idx >= sites.length) {
        return
      }
      const site = sites[idx]
      if (site === undefined) {
        return
      }
      results[idx] = await evaluateSingleSite({
        copy,
        absCopyPath,
        originalSource,
        kernel,
        site,
        salt,
        cache,
        proofs,
        fallbackDir,
      })
    }
  }

  await Promise.all(copies.map((copy) => worker(copy)))
  return results.filter((item): item is AstMutantOutcome => item !== undefined)
}

function classifyVerdictStatus(verdict: ReturnType<typeof readRun>): AstMutantStatus {
  if (verdict.kind === 'killed' || verdict.kind === 'crashed') {
    return 'killed'
  }
  if (verdict.kind === 'survived') {
    return 'survived'
  }
  return verdict.reason === 'timed out' ? 'timeout' : 'inconclusive'
}

function summarizeKernel(
  file: string,
  outcomes: readonly AstMutantOutcome[],
): {
  readonly summary: KernelRatchetSummary
  readonly survivors: readonly AstMutantOutcome[]
} {
  const killed = outcomes.filter((o) => o.status === 'killed').length
  const equivalentWithProof = outcomes.filter((o) => o.status === 'equivalent-with-proof').length
  const compileError = outcomes.filter((o) => o.status === 'compile-error').length
  const survived = outcomes.filter((o) => o.status === 'survived').length
  const timeout = outcomes.filter((o) => o.status === 'timeout').length
  const inconclusive = outcomes.filter((o) => o.status === 'inconclusive').length
  const total = outcomes.length
  const resolved = killed + equivalentWithProof + compileError
  const resolvedPct = total === 0 ? 100 : Number(((resolved / total) * 100).toFixed(2))
  return {
    summary: {
      file,
      total,
      killed,
      equivalentWithProof,
      compileError,
      survived,
      timeout,
      inconclusive,
      resolvedPct,
      maxSurvivedCeiling: survived,
    },
    survivors: outcomes.filter((o) => o.status === 'survived' || o.status === 'inconclusive'),
  }
}

function selectTargetKernels(
  allKernels: readonly Tier0KernelSpec[],
  args: readonly string[],
): readonly Tier0KernelSpec[] {
  const fileFlag = args.find((arg) => arg.startsWith('--file='))
  if (fileFlag !== undefined) {
    const target = fileFlag.slice('--file='.length)
    return allKernels.filter((k) => k.file === target || k.file.endsWith(target))
  }
  if (args.includes('--changed')) {
    const git = gitAt(ROOT)
    const ref = git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*']) ?? 'HEAD~1'
    const diff = git(['diff', '--name-only', ref, '--']) ?? ''
    const changed = new Set(diff.split('\n').filter(Boolean))
    return allKernels.filter(
      (k) => changed.has(k.file) || k.tests.some((testFile) => changed.has(testFile)),
    )
  }
  return allKernels
}

function parseJobsArg(args: readonly string[], uncachedCount: number): number {
  const flag = args.find((arg) => arg.startsWith('--jobs='))
  if (flag !== undefined) {
    const parsed = Number.parseInt(flag.slice('--jobs='.length), 10)
    if (Number.isFinite(parsed) && parsed >= 1) {
      return Math.min(parsed, 8)
    }
  }
  if (uncachedCount <= 4) {
    return 1
  }
  return Math.min(4, Math.max(1, availableParallelism()))
}

function resolveCachedOutcomes(
  sites: readonly AstMutantSite[],
  salt: string,
  cache: Record<string, AstMutantOutcome>,
  proofs: ReadonlyMap<string, Z3EquivalenceProofEntry>,
): readonly AstMutantOutcome[] {
  const outcomes: AstMutantOutcome[] = []
  for (const site of sites) {
    const proof = proofs.get(site.id)
    if (proof !== undefined) {
      outcomes.push({
        id: site.id,
        operator: site.operator,
        line: site.line,
        enclosingSymbol: site.enclosingSymbol,
        original: site.original,
        replacement: site.replacement,
        status: 'equivalent-with-proof',
        proofId: proof.proofId,
      })
      continue
    }
    const cached = cache[`${salt}:${site.id}`]
    if (cached !== undefined) {
      outcomes.push(cached)
    }
  }
  return outcomes
}

function writeBaseline(
  baselineByFile: ReadonlyMap<string, KernelRatchetSummary>,
  summaries: readonly KernelRatchetSummary[],
  operatorVersion: string,
): void {
  const merged = new Map(baselineByFile)
  for (const summary of summaries) {
    merged.set(summary.file, summary)
  }
  const nextBaseline: RatchetBaselineFile = {
    version: 1,
    operatorVersion,
    kernels: [...merged.values()].sort((a, b) => a.file.localeCompare(b.file)),
  }
  writeFileSync(BASELINE_PATH, `${JSON.stringify(nextBaseline, null, 2)}\n`)
  process.stdout.write(`Updated plain-text ratchet baseline: ${BASELINE_PATH}\n`)
}

function printKernelReport(
  summary: KernelRatchetSummary,
  survivors: readonly AstMutantOutcome[],
): void {
  process.stdout.write(
    `${summary.file}: ${summary.resolvedPct}% resolved (${summary.killed} killed, ${summary.equivalentWithProof} Z3-equiv, ${summary.compileError} compile-err, ${summary.survived} survived, ${summary.timeout} timeout, ${summary.inconclusive} inconclusive / ${summary.total} total)\n`,
  )
  for (const s of survivors) {
    const tag = s.status === 'inconclusive' ? 'INCONCLUSIVE' : 'SURVIVOR'
    process.stdout.write(
      `  ${tag} [${s.id}] L${s.line} (${s.enclosingSymbol}): ${s.original} -> ${s.replacement}\n`,
    )
  }
}

function listSelectedKernels(
  selected: readonly Tier0KernelSpec[],
  enabledOps: ReadonlySet<string>,
): void {
  let totalSites = 0
  for (const kernel of selected) {
    const src = readFileSync(resolve(ROOT, kernel.file), 'utf8')
    const sites = enumerateAstMutants(kernel.file, src, enabledOps)
    totalSites += sites.length
    process.stdout.write(`${kernel.file}: ${sites.length} AST mutant site(s)\n`)
  }
  process.stdout.write(`Total Tier-0 AST mutant sites: ${totalSites}\n`)
}

function loadBaselineMap(): ReadonlyMap<string, KernelRatchetSummary> {
  if (!existsSync(BASELINE_PATH)) {
    return new Map()
  }
  const existing = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as RatchetBaselineFile
  return new Map((existing.kernels ?? []).map((entry) => [entry.file, entry]))
}

function collectKernelRegressions(
  summary: KernelRatchetSummary,
  prev: KernelRatchetSummary | undefined,
): readonly string[] {
  const issues: string[] = []
  if (summary.inconclusive > 0 || summary.timeout > 0) {
    issues.push(
      `${summary.file}: unresolved non-deterministic outcomes (${summary.timeout} timeout, ${summary.inconclusive} inconclusive)`,
    )
  }
  if (prev !== undefined && summary.survived > prev.maxSurvivedCeiling) {
    issues.push(
      `${summary.file}: survived count regressed (${summary.survived} > ceiling ${prev.maxSurvivedCeiling})`,
    )
  }
  return issues
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const updateBaseline = args.includes('--update-baseline')
  const fallbackDir = args.includes('--fallback-dir')
  const manifest = loadTier0Manifest(ROOT)
  const enabledOps = new Set(manifest.operators)
  const selected = selectTargetKernels(manifest.kernels, args)

  if (args.includes('--list')) {
    listSelectedKernels(selected, enabledOps)
    return
  }
  if (selected.length === 0) {
    process.stdout.write('No Tier-0 kernels selected for AST mutation check.\n')
    return
  }

  const cache = loadCache()
  const proofs = loadEquivalenceProofs()
  const prepared = selected.map((kernel) => {
    const src = readFileSync(resolve(ROOT, kernel.file), 'utf8')
    const sites = enumerateAstMutants(kernel.file, src, enabledOps)
    const salt = computeKernelCacheSalt(kernel, manifest.operatorVersion)
    const uncached = sites.filter(
      (site) => !proofs.has(site.id) && cache[`${salt}:${site.id}`] === undefined,
    ).length
    return { kernel, sites, salt, uncached }
  })
  const totalUncached = prepared.reduce((acc, item) => acc + item.uncached, 0)
  const jobCount = totalUncached === 0 ? 0 : parseJobsArg(args, totalUncached)
  const copies = Array.from({ length: jobCount }, () => copyWorkspaceForMutants())
  const baselineByFile = loadBaselineMap()
  const summaries: KernelRatchetSummary[] = []
  const regressions: string[] = []

  try {
    for (const item of prepared) {
      const outcomes =
        copies.length === 0
          ? resolveCachedOutcomes(item.sites, item.salt, cache, proofs)
          : await evaluateKernelSites({
              copies,
              kernel: item.kernel,
              sites: item.sites,
              salt: item.salt,
              cache,
              proofs,
              fallbackDir,
            })
      saveCache(cache)
      const { summary, survivors } = summarizeKernel(item.kernel.file, outcomes)
      summaries.push(summary)
      printKernelReport(summary, survivors)
      if (!updateBaseline) {
        regressions.push(...collectKernelRegressions(summary, baselineByFile.get(item.kernel.file)))
      }
    }
  } finally {
    for (const copy of copies) {
      removeCopy(copy)
    }
  }

  if (updateBaseline) {
    writeBaseline(baselineByFile, summaries, manifest.operatorVersion)
    return
  }
  if (regressions.length > 0) {
    process.stderr.write(`\nTier-0 AST mutation ratchet regressions:\n${regressions.join('\n')}\n`)
    process.exitCode = 1
  }
}

if (import.meta.main) {
  main().catch((caught: unknown) => {
    const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
    process.stderr.write(`${detail}\n`)
    process.exit(1)
  })
}
