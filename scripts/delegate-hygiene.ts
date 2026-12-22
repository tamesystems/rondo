import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { parse as parseYaml } from 'yaml'

import { git, readLineState, sha256 } from './line-state.ts'

export { git }

// Diff-scoped hygiene checks for delegated (agent-written) branches. Each rule encodes a defect
// class that orchestrator review kept catching by hand on 2026-12-15 (see
// docs/verifiability/defect-ledger.jsonl). Only lines the branch adds or removes are checked, so
// existing code never fails. Agents cannot exempt themselves: only the orchestrator can, with
// `--allow=<rule>[@<path>]` or DELEGATE_ALLOW, and every allowance is printed in the gate log.

export const HYGIENE_RULES = {
  'legacy-name': 'Legacy, back-compat or deprecated code added; this product has no legacy users.',
  'test-hook-global': 'A `__NAME__` or `globalThis.__` hook added to production source.',
  'swallowed-error': 'A catch block that is empty or only returns; failures must reach the user.',
  'live-default': "A mode or environment defaulting to live or production (`?? 'live'`).",
  'optional-safety-option':
    'A safety option (require/verify/reviewed/revision/approval/signature/mode) made optional.',
  'lint-suppression': 'A lint or type-check suppression added.',
  'focused-or-skipped-test': 'A focused, skipped, todo or expected-fail test added.',
  'test-file-deleted': 'A test file deleted.',
  'assertions-removed': 'A test file lost more `expect(` calls than it gained.',
  'guard-weakened': 'Lines removed from a verification guard (architecture tests, gates, lint).',
  'evidence-gap-removed': 'An open gap in the guarantee evidence map was removed or reworded.',
  'evidence-ref-removed': 'An evidence reference was removed from the guarantee evidence map.',
  'gap-ceiling-changed': 'The guarantee evidence maxGaps ceiling changed.',
  'tier0-weakened':
    'A Tier-0 kernel, its tests, operators or purity rules were removed or changed.',
  'mutation-baseline-weakened':
    'A mutation ratchet kernel was removed, a ceiling raised, or a new kernel allows survivors or crashes.',
  'effect-allowlist-grown': 'New entries in the effect gateway allowlist.',
  'workflow-shell': 'A workflow shell script fails shellcheck or cannot run as written.',
  'batch-too-large':
    'Too many production lines changed for one task; split it so a reset loses little work.',
  'locked-test-edited': 'A locked acceptance test from the brief was changed or deleted.',
} as const

/** Production lines (added plus removed) one delegated task may change before it must be split. */
export const DEFAULT_MAX_PRODUCTION_LINES = 400

export type HygieneRule = keyof typeof HYGIENE_RULES

export interface HygieneFinding {
  readonly rule: HygieneRule
  readonly file: string
  readonly line?: number | undefined
  readonly detail: string
}

export interface AddedLine {
  readonly line: number
  readonly text: string
}

export interface DiffFile {
  readonly path: string
  readonly oldPath: string
  readonly status: 'added' | 'deleted' | 'modified' | 'renamed'
  readonly added: readonly AddedLine[]
  readonly removed: readonly string[]
}

// ---------------------------------------------------------------------------------------------
// Diff parsing

interface MutableDiffFile {
  path: string
  oldPath: string
  status: DiffFile['status']
  added: AddedLine[]
  removed: string[]
  nextLine: number
}

function stripPrefix(path: string): string {
  return path.replace(/^[ab]\//, '')
}

function applyHeaderLine(file: MutableDiffFile, line: string): boolean {
  if (line.startsWith('new file mode')) {
    file.status = 'added'
  } else if (line.startsWith('deleted file mode')) {
    file.status = 'deleted'
  } else if (line.startsWith('rename from ')) {
    file.status = 'renamed'
    file.oldPath = line.slice('rename from '.length)
  } else if (line.startsWith('rename to ')) {
    file.path = line.slice('rename to '.length)
  } else {
    return false
  }
  return true
}

function applyBodyLine(file: MutableDiffFile, line: string): void {
  const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
  if (hunk !== null) {
    file.nextLine = Number(hunk[1])
  } else if (line.startsWith('+') && !line.startsWith('+++')) {
    file.added.push({ line: file.nextLine, text: line.slice(1) })
    file.nextLine += 1
  } else if (line.startsWith('-') && !line.startsWith('---')) {
    file.removed.push(line.slice(1))
  } else if (line.startsWith(' ')) {
    file.nextLine += 1
  }
}

/** Parses `git diff --no-color -U0 --find-renames` output into per-file added and removed lines. */
export function parseUnifiedDiff(text: string): readonly DiffFile[] {
  const files: MutableDiffFile[] = []
  let current: MutableDiffFile | undefined
  for (const line of text.split('\n')) {
    const header = /^diff --git (\S+) (\S+)$/.exec(line)
    if (header !== null) {
      current = {
        path: stripPrefix(header[2] ?? ''),
        oldPath: stripPrefix(header[1] ?? ''),
        status: 'modified',
        added: [],
        removed: [],
        nextLine: 0,
      }
      files.push(current)
    } else if (current !== undefined && !applyHeaderLine(current, line)) {
      applyBodyLine(current, line)
    }
  }
  return files.map(({ nextLine: _nextLine, ...file }) => file)
}

// ---------------------------------------------------------------------------------------------
// File classes

const SOURCE_EXT = /\.(?:ts|tsx|mts|cts|js|mjs|jsx)$/
const TEST_PATH =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:^|\/)(?:test|tests|__tests__|fixtures?|testing)(?:\/|\.[cm]?[jt]sx?$)/

export function isTestFile(path: string): boolean {
  return SOURCE_EXT.test(path) && TEST_PATH.test(path)
}

export function isProductionSource(path: string): boolean {
  if (!SOURCE_EXT.test(path) || isTestFile(path) || path.endsWith('.d.ts')) {
    return false
  }
  return /^(?:apps\/[^/]+\/(?:app|src)\/|packages\/[^/]+\/src\/)/.test(path)
}

/** Files whose removed lines weaken verification. Additions are fine; removals need review. */
const GUARD_FILES: readonly RegExp[] = [
  /^scripts\/architecture\.test\.ts$/,
  /^scripts\/(?:leaf-purity|tier0-purity|tier0-executable-purity)(?:\.test)?\.ts$/,
  /^scripts\/(?:guarantee-evidence|effect-gateway|inventory-gate|delegate-hygiene|delegate-gate|merge-gated)\.ts$/,
  /^scripts\/(?:ast-mutate|mutation-check|mutation-runner|mutants)\.ts$/,
  /^scripts\/oxlint-e1-rules-plugin\.mjs$/,
  /^vite\.config\.ts$/,
]

// ---------------------------------------------------------------------------------------------
// Line rules

interface LineRule {
  readonly rule: HygieneRule
  readonly pattern: RegExp
  readonly applies: (path: string) => boolean
}

const anySource = (path: string): boolean => SOURCE_EXT.test(path)

const LINE_RULES: readonly LineRule[] = [
  {
    rule: 'legacy-name',
    pattern: /\w*(?:[Ll]egacy|LEGACY|[Bb]ack[Cc]ompat|BACK_COMPAT|[Dd]eprecated|DEPRECATED)\w*/,
    applies: isProductionSource,
  },
  {
    rule: 'test-hook-global',
    pattern: /\b__[A-Z][A-Z0-9_]*__\b|\b(?:globalThis|window|self)\s*\.\s*__\w/,
    applies: isProductionSource,
  },
  {
    rule: 'live-default',
    pattern:
      /(?:\?\?|\|\|)\s*['"](?:live|production|prod)['"]|\b\w*[Mm]ode\s*=\s*['"](?:live|production)['"]/,
    applies: isProductionSource,
  },
  {
    rule: 'live-default',
    // The Studio write policy grants access to development and sandbox environments.
    pattern:
      /(?:\?\?|\|\||readTrimmedEnv\(env,\s*['"](?:AIS|E1_STUDIO)_ENV['"],)\s*['"](?:J?DV|DEV|SANDBOX)[\w-]*['"]/i,
    applies: isProductionSource,
  },
  {
    rule: 'optional-safety-option',
    pattern:
      /\b(?:require[sd]?[A-Z]\w*|verify\w*|enforce\w*|reviewed\w*|expected\w*Revision|\w*(?:Revision|Signature|Approval|Epoch|Fence)|(?:effect|write)?[Mm]ode)\?\s*:/,
    applies: isProductionSource,
  },
  {
    rule: 'lint-suppression',
    pattern: /(?:eslint|oxlint)-disable|@ts-(?:ignore|nocheck)/,
    applies: anySource,
  },
  {
    rule: 'lint-suppression',
    pattern: /@ts-expect-error/,
    applies: isProductionSource,
  },
  {
    rule: 'focused-or-skipped-test',
    pattern:
      /\b(?:it|test|describe)\.(?:only|skip|todo|fails|skipIf|runIf)\b|\b(?:xit|xdescribe|fit|fdescribe)\s*\(/,
    applies: isTestFile,
  },
]

/** One finding per rule and file: the first matching line, with how many lines matched. */
function lineFindings(file: DiffFile): HygieneFinding[] {
  const findings: HygieneFinding[] = []
  for (const rule of LINE_RULES) {
    if (!rule.applies(file.path)) {
      continue
    }
    const hits = file.added.flatMap((added) => {
      const match = rule.pattern.exec(added.text)
      return match === null ? [] : [{ line: added.line, text: match[0] }]
    })
    const first = hits[0]
    if (first !== undefined) {
      const more = hits.length > 1 ? ` (+${hits.length - 1} more line(s))` : ''
      findings.push({
        rule: rule.rule,
        file: file.path,
        line: first.line,
        detail: `${first.text}${more}`,
      })
    }
  }
  return findings
}

const SWALLOWED_CATCH =
  /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:return(?:\s+(?:undefined|null|false|true|void 0|\[\]|\{\}))?\s*;?\s*)?\}/g

/** Finds catch blocks in runs of consecutive added lines whose body is empty or a bare return. */
export function swallowedErrorFindings(file: DiffFile): HygieneFinding[] {
  if (!isProductionSource(file.path)) {
    return []
  }
  const findings: HygieneFinding[] = []
  for (const run of consecutiveRuns(file.added)) {
    const text = run.map((entry) => entry.text).join('\n')
    for (const match of text.matchAll(SWALLOWED_CATCH)) {
      const offsetLines = text.slice(0, match.index).split('\n').length - 1
      findings.push({
        rule: 'swallowed-error',
        file: file.path,
        line: (run[0]?.line ?? 0) + offsetLines,
        detail: match[0].replace(/\s+/g, ' '),
      })
    }
  }
  return findings
}

function consecutiveRuns(lines: readonly AddedLine[]): AddedLine[][] {
  const runs: AddedLine[][] = []
  for (const entry of lines) {
    const run = runs.at(-1)
    const previous = run?.at(-1)
    if (run !== undefined && previous !== undefined && previous.line + 1 === entry.line) {
      run.push(entry)
    } else {
      runs.push([entry])
    }
  }
  return runs
}

// ---------------------------------------------------------------------------------------------
// Test and guard rules

function countExpects(lines: readonly string[]): number {
  return lines.reduce(
    (total, line) => total + (line.match(/\bexpect(?:\.\w+)?\s*\(/g)?.length ?? 0),
    0,
  )
}

function testFindings(file: DiffFile): HygieneFinding[] {
  if (!isTestFile(file.path) && !isTestFile(file.oldPath)) {
    return []
  }
  if (file.status === 'deleted') {
    return [{ rule: 'test-file-deleted', file: file.path, detail: 'deleted' }]
  }
  const removed = countExpects(file.removed)
  const added = countExpects(file.added.map((entry) => entry.text))
  if (removed > added) {
    return [
      {
        rule: 'assertions-removed',
        file: file.path,
        detail: `${removed} expect calls removed, ${added} added`,
      },
    ]
  }
  return []
}

function guardFindings(file: DiffFile): HygieneFinding[] {
  const path = file.status === 'renamed' ? file.oldPath : file.path
  if (!GUARD_FILES.some((pattern) => pattern.test(path))) {
    return []
  }
  const removed = file.removed.filter((line) => line.trim() !== '')
  if (removed.length === 0) {
    return []
  }
  const sample = removed[0]?.trim().slice(0, 100) ?? ''
  return [
    {
      rule: 'guard-weakened',
      file: path,
      detail: `${removed.length} line(s) removed or changed, e.g. "${sample}"`,
    },
  ]
}

/** All rules that need only the diff. */
export function diffFindings(files: readonly DiffFile[]): HygieneFinding[] {
  return files.flatMap((file) => [
    ...lineFindings(file),
    ...swallowedErrorFindings(file),
    ...testFindings(file),
    ...guardFindings(file),
  ])
}

// ---------------------------------------------------------------------------------------------
// Verifiability data rules: compare the base and head JSON documents.

type Json = unknown

function isRecord(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function arrayOf(value: Json): readonly Json[] {
  return Array.isArray(value) ? value : []
}

function idMap(entries: Json, key = 'id'): Map<string, Record<string, Json>> {
  const map = new Map<string, Record<string, Json>>()
  for (const entry of arrayOf(entries)) {
    if (isRecord(entry) && typeof entry[key] === 'string') {
      map.set(entry[key], entry)
    }
  }
  return map
}

function evidenceRefs(entry: Record<string, Json>): Set<string> {
  const refs = new Set<string>()
  const evidence = isRecord(entry['evidence']) ? entry['evidence'] : {}
  for (const [kind, list] of Object.entries(evidence)) {
    for (const ref of arrayOf(list)) {
      refs.add(`${kind}:${JSON.stringify(ref)}`)
    }
  }
  return refs
}

function gapTexts(entry: Record<string, Json>): Set<string> {
  return new Set(arrayOf(entry['gaps']).map((gap) => JSON.stringify(gap)))
}

const EVIDENCE_FILE = 'docs/verifiability/guarantee-evidence.json'

export function guaranteeEvidenceFindings(base: Json, head: Json): HygieneFinding[] {
  const findings: HygieneFinding[] = []
  const headEntries = idMap(isRecord(head) ? head['entries'] : undefined)
  for (const [id, baseEntry] of idMap(isRecord(base) ? base['entries'] : undefined)) {
    const headEntry = headEntries.get(id)
    if (headEntry === undefined) {
      findings.push({
        rule: 'evidence-ref-removed',
        file: EVIDENCE_FILE,
        detail: `entry ${id} removed`,
      })
      continue
    }
    const headGaps = gapTexts(headEntry)
    for (const gap of gapTexts(baseEntry)) {
      if (!headGaps.has(gap)) {
        findings.push({
          rule: 'evidence-gap-removed',
          file: EVIDENCE_FILE,
          detail: `${id}: ${gap.slice(0, 160)}`,
        })
      }
    }
    const headRefs = evidenceRefs(headEntry)
    for (const ref of evidenceRefs(baseEntry)) {
      if (!headRefs.has(ref)) {
        findings.push({
          rule: 'evidence-ref-removed',
          file: EVIDENCE_FILE,
          detail: `${id}: ${ref.slice(0, 160)}`,
        })
      }
    }
  }
  return findings
}

export function gapCeilingFindings(base: Json, head: Json): HygieneFinding[] {
  const before = isRecord(base) ? base['maxGaps'] : undefined
  const after = isRecord(head) ? head['maxGaps'] : undefined
  if (before === after) {
    return []
  }
  return [
    {
      rule: 'gap-ceiling-changed',
      file: 'docs/verifiability/guarantee-evidence-ratchet.json',
      detail: `maxGaps ${String(before)} -> ${String(after)}`,
    },
  ]
}

const TIER0_FILE = 'docs/verifiability/tier0-manifest.json'

export function tier0Findings(base: Json, head: Json): HygieneFinding[] {
  if (!isRecord(base)) {
    return []
  }
  const headRecord = isRecord(head) ? head : {}
  const findings: HygieneFinding[] = []
  for (const key of ['operators', 'purityRules', 'operatorVersion']) {
    if (JSON.stringify(base[key]) !== JSON.stringify(headRecord[key])) {
      findings.push({ rule: 'tier0-weakened', file: TIER0_FILE, detail: `${key} changed` })
    }
  }
  const headKernels = idMap(headRecord['kernels'])
  for (const [id, kernel] of idMap(base['kernels'])) {
    const headKernel = headKernels.get(id)
    if (headKernel === undefined) {
      findings.push({ rule: 'tier0-weakened', file: TIER0_FILE, detail: `kernel ${id} removed` })
      continue
    }
    const headTests = new Set(arrayOf(headKernel['tests']).map(String))
    for (const test of arrayOf(kernel['tests']).map(String)) {
      if (!headTests.has(test)) {
        findings.push({
          rule: 'tier0-weakened',
          file: TIER0_FILE,
          detail: `kernel ${id} lost test ${test}`,
        })
      }
    }
  }
  return findings
}

const BASELINE_FILE = 'docs/verifiability/ratchet-baseline.json'
const CEILINGS = ['maxSurvivedCeiling', 'maxCrashedCeiling'] as const

function ceilingOf(kernel: Record<string, Json>, key: string): number {
  const value = kernel[key]
  return typeof value === 'number' ? value : 0
}

export function mutationBaselineFindings(base: Json, head: Json): HygieneFinding[] {
  const findings: HygieneFinding[] = []
  const baseKernels = idMap(isRecord(base) ? base['kernels'] : undefined)
  const headKernels = idMap(isRecord(head) ? head['kernels'] : undefined)
  for (const id of baseKernels.keys()) {
    if (!headKernels.has(id)) {
      findings.push({
        rule: 'mutation-baseline-weakened',
        file: BASELINE_FILE,
        detail: `kernel ${id} removed`,
      })
    }
  }
  for (const [id, kernel] of headKernels) {
    const before = baseKernels.get(id)
    for (const key of CEILINGS) {
      const after = ceilingOf(kernel, key)
      const limit = before === undefined ? 0 : ceilingOf(before, key)
      if (after > limit) {
        const what = before === undefined ? 'new kernel allows' : 'raised'
        findings.push({
          rule: 'mutation-baseline-weakened',
          file: BASELINE_FILE,
          detail: `${id}: ${what} ${key} ${after}`,
        })
      }
    }
  }
  return findings
}

function allowlistKey(entry: Json): string {
  if (!isRecord(entry)) {
    return JSON.stringify(entry)
  }
  return [entry['file'], entry['symbol'], entry['locator']].map(String).join('#')
}

export function effectAllowlistFindings(base: Json, head: Json): HygieneFinding[] {
  const before = new Set(arrayOf(isRecord(base) ? base['entries'] : undefined).map(allowlistKey))
  return arrayOf(isRecord(head) ? head['entries'] : undefined)
    .map(allowlistKey)
    .filter((key) => !before.has(key))
    .map((key) => ({
      rule: 'effect-allowlist-grown' as const,
      file: 'docs/verifiability/effect-gateway-allowlist.json',
      detail: `added ${key}`,
    }))
}

const DATA_RULES: Readonly<Record<string, (base: Json, head: Json) => HygieneFinding[]>> = {
  [EVIDENCE_FILE]: guaranteeEvidenceFindings,
  'docs/verifiability/guarantee-evidence-ratchet.json': gapCeilingFindings,
  [TIER0_FILE]: tier0Findings,
  [BASELINE_FILE]: mutationBaselineFindings,
  'docs/verifiability/effect-gateway-allowlist.json': effectAllowlistFindings,
}

// ---------------------------------------------------------------------------------------------
// Workflow rules

const EMULATOR_ACTION = /reactivecircus\/android-emulator-runner/
const MULTILINE_SHELL =
  /^\s*(?:if|then|else|elif|fi|for|while|until|do|done|case|esac)\b|\\\s*$|[{(]\s*$/m

interface WorkflowScript {
  readonly where: string
  readonly script: string
  readonly kind: 'run' | 'emulator'
}

function stepScripts(job: string, steps: Json): WorkflowScript[] {
  const scripts: WorkflowScript[] = []
  arrayOf(steps).forEach((step, index) => {
    if (!isRecord(step)) {
      return
    }
    const where = `jobs.${job}.steps[${index}]${typeof step['name'] === 'string' ? ` (${step['name']})` : ''}`
    if (typeof step['run'] === 'string') {
      scripts.push({ where, script: step['run'], kind: 'run' })
    }
    const withBlock = isRecord(step['with']) ? step['with'] : {}
    if (
      typeof step['uses'] === 'string' &&
      EMULATOR_ACTION.test(step['uses']) &&
      typeof withBlock['script'] === 'string'
    ) {
      scripts.push({ where, script: withBlock['script'], kind: 'emulator' })
    }
  })
  return scripts
}

export function workflowScripts(yamlText: string): readonly WorkflowScript[] {
  const doc: Json = parseYaml(yamlText)
  const jobs = isRecord(doc) && isRecord(doc['jobs']) ? doc['jobs'] : {}
  return Object.entries(jobs).flatMap(([name, job]) =>
    isRecord(job) ? stepScripts(name, job['steps']) : [],
  )
}

export type ShellChecker = (script: string) => string | undefined

/** android-emulator-runner runs each `script:` line as its own `sh -c`; multi-line shell breaks. */
export function workflowFindings(
  path: string,
  yamlText: string,
  shellcheck: ShellChecker,
): HygieneFinding[] {
  const findings: HygieneFinding[] = []
  for (const entry of workflowScripts(yamlText)) {
    if (entry.kind === 'emulator' && MULTILINE_SHELL.test(entry.script)) {
      findings.push({
        rule: 'workflow-shell',
        file: path,
        detail: `${entry.where}: android-emulator-runner runs each script line separately; move multi-line shell into a script file`,
      })
    }
    const problem = shellcheck(entry.script.replace(/\$\{\{[^}]*\}\}/g, 'GHEXPR'))
    if (problem !== undefined) {
      findings.push({ rule: 'workflow-shell', file: path, detail: `${entry.where}: ${problem}` })
    }
  }
  return findings
}

function runShellcheck(script: string): string | undefined {
  const dir = mkdtempSync(join(tmpdir(), 'delegate-hygiene-'))
  try {
    const file = join(dir, 'step.sh')
    writeFileSync(file, `#!/usr/bin/env bash\n${script}\n`)
    const run = spawnSync('shellcheck', ['-s', 'bash', '-S', 'warning', '-f', 'gcc', file], {
      encoding: 'utf8',
    })
    if (run.error !== undefined) {
      return `shellcheck could not run (${run.error.message}); install shellcheck`
    }
    return run.status === 0
      ? undefined
      : run.stdout.replaceAll(`${file}:`, 'line ').trim().split('\n').slice(0, 3).join(' | ')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------------------------
// Batch size and locked acceptance tests

export function batchFindings(files: readonly DiffFile[], maxLines: number): HygieneFinding[] {
  const changed = files
    .filter((file) => isProductionSource(file.path) || isProductionSource(file.oldPath))
    .reduce((total, file) => total + file.added.length + file.removed.length, 0)
  if (changed <= maxLines) {
    return []
  }
  return [
    {
      rule: 'batch-too-large',
      file: '(production source)',
      detail: `${changed} production lines changed; the limit is ${maxLines}`,
    },
  ]
}

/** `locked` maps a test path to the sha256 of its content when the brief went out. */
export function lockedTestFindings(
  locked: Readonly<Record<string, string>>,
  contentAt: (path: string) => string | undefined,
): HygieneFinding[] {
  return Object.entries(locked).flatMap(([path, hash]) => {
    const content = contentAt(path)
    if (content === undefined) {
      return [{ rule: 'locked-test-edited' as const, file: path, detail: 'deleted' }]
    }
    return sha256(content) === hash
      ? []
      : [{ rule: 'locked-test-edited' as const, file: path, detail: 'content changed' }]
  })
}

// ---------------------------------------------------------------------------------------------
// Allowances and evaluation

export interface Allowance {
  readonly rule: string
  readonly path?: string | undefined
}

export function parseAllowances(values: readonly string[]): readonly Allowance[] {
  return values
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value !== '')
    .map((value) => {
      const [rule = '', path] = value.split('@')
      if (!(rule in HYGIENE_RULES)) {
        throw new Error(`Unknown hygiene rule "${rule}" in allowance "${value}"`)
      }
      return { rule, path }
    })
}

export function isAllowed(finding: HygieneFinding, allowances: readonly Allowance[]): boolean {
  return allowances.some(
    (allow) =>
      allow.rule === finding.rule && (allow.path === undefined || allow.path === finding.file),
  )
}

export function formatFinding(finding: HygieneFinding): string {
  const at = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`
  return `${finding.rule}  ${at}  ${finding.detail}`
}

export interface HygieneReport {
  readonly base: string
  readonly blocking: readonly HygieneFinding[]
  readonly allowed: readonly HygieneFinding[]
}

/** Resolves the merge-base of `ref` and HEAD, so later commits on main never count as changes. */
export function resolveMergeBase(root: string, ref: string, head = 'HEAD'): string {
  const mergeBase = git(root, ['merge-base', ref, head])?.trim()
  if (mergeBase === undefined || mergeBase === '') {
    throw new Error(`Could not find the merge-base of ${ref} and ${head}.`)
  }
  return mergeBase
}

function showAt(root: string, commit: string, path: string): Json {
  const text = git(root, ['show', `${commit}:${path}`])
  return text === undefined ? undefined : (JSON.parse(text) as Json)
}

function textAt(root: string, commit: string, path: string): string | undefined {
  return git(root, ['show', `${commit}:${path}`])
}

/** Rules that need the file's content: verifiability data and workflow scripts. */
function fileContentFindings(
  root: string,
  base: string,
  head: string,
  file: DiffFile,
): HygieneFinding[] {
  const after = file.status === 'deleted' ? undefined : textAt(root, head, file.path)
  const dataRule = DATA_RULES[file.path]
  if (dataRule !== undefined) {
    return dataRule(showAt(root, base, file.path), JSON.parse(after ?? 'null') as Json)
  }
  if (/^\.github\/workflows\/.+\.ya?ml$/.test(file.path) && after !== undefined) {
    return workflowFindings(file.path, after, runShellcheck)
  }
  return []
}

export interface HygieneOptions {
  readonly allowances: readonly Allowance[]
  readonly headRef?: string | undefined
  readonly locked?: Readonly<Record<string, string>> | undefined
  readonly maxProductionLines?: number | undefined
}

export function runHygiene(root: string, baseRef: string, options: HygieneOptions): HygieneReport {
  const { allowances, headRef = 'HEAD', locked = {} } = options
  const base = resolveMergeBase(root, baseRef, headRef)
  const head = git(root, ['rev-parse', '--verify', `${headRef}^{commit}`])?.trim() ?? headRef
  const diff = git(root, [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '-U0',
    '--find-renames',
    base,
    head,
    '--',
  ])
  if (diff === undefined) {
    throw new Error('git diff failed; no hygiene check was run.')
  }
  const files = parseUnifiedDiff(diff)
  const findings = [
    ...diffFindings(files),
    ...batchFindings(files, options.maxProductionLines ?? DEFAULT_MAX_PRODUCTION_LINES),
    ...lockedTestFindings(locked, (path) => textAt(root, head, path)),
  ]
  for (const file of files) {
    findings.push(...fileContentFindings(root, base, head, file))
  }
  return {
    base,
    blocking: findings.filter((finding) => !isAllowed(finding, allowances)),
    allowed: findings.filter((finding) => isAllowed(finding, allowances)),
  }
}

function cliOptions(root: string, args: readonly string[]): HygieneOptions & { baseRef: string } {
  const flag = (name: string): string | undefined =>
    args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  const task = flag('task')
  const maxLines = Number(process.env['DELEGATE_MAX_LINES'] ?? DEFAULT_MAX_PRODUCTION_LINES)
  return {
    baseRef: flag('base') ?? process.env['DELEGATE_BASE'] ?? 'main',
    headRef: flag('head') ?? 'HEAD',
    allowances: parseAllowances([
      ...args
        .filter((arg) => arg.startsWith('--allow='))
        .map((arg) => arg.slice('--allow='.length)),
      process.env['DELEGATE_ALLOW'] ?? '',
    ]),
    locked: task === undefined ? {} : (readLineState(root).tasks[task]?.locked ?? {}),
    maxProductionLines: Number.isFinite(maxLines) ? maxLines : DEFAULT_MAX_PRODUCTION_LINES,
  }
}

function printReport(
  report: HygieneReport,
  options: { baseRef: string; headRef?: string | undefined },
): void {
  process.stdout.write(
    `Delegate hygiene of ${options.headRef ?? 'HEAD'} against ${options.baseRef} (merge-base ${report.base.slice(0, 12)})\n`,
  )
  for (const finding of report.allowed) {
    process.stdout.write(`  ALLOWED BY ORCHESTRATOR  ${formatFinding(finding)}\n`)
  }
  for (const finding of report.blocking) {
    process.stdout.write(
      `  FAIL  ${formatFinding(finding)}\n         ${HYGIENE_RULES[finding.rule]}\n`,
    )
  }
}

function main(): void {
  const root = resolve('.')
  const options = cliOptions(root, process.argv.slice(2))
  const report = runHygiene(root, options.baseRef, options)
  printReport(report, options)
  if (report.blocking.length > 0) {
    process.stdout.write(
      `\n${report.blocking.length} hygiene finding(s). Fix them; only the orchestrator may pass --allow=<rule>[@<path>] after review.\n`,
    )
    process.exit(1)
  }
  process.stdout.write('  No hygiene findings.\n')
}

if (import.meta.main) {
  main()
}
